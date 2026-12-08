# contract-watch

![](.claude-plugin/icon.png)

Model bir fonksiyona parametre ekler. Düzenleme doğru görünür. Ancak kodun başka yerlerindeki üç çağıran artık bozulmuştur. Bunu build ya da bir test başarısız olduğunda öğrenirsiniz. Bu mod hatayı düzenleme anında yakalar. Bir Edit çağrısı bir fonksiyonun parametrelerini değiştirince mod, [ripwire](https://github.com/redhat-et/ripwire)'a bu fonksiyonu kimlerin çağırdığını sorar. Çağıranlar doğrudan Edit çağrısının sonucuna eklenir.

## Ne yapar

1. Mod Edit tool'unu izler. Başarılı bir düzenlemeden sonra `old_string` ve `new_string` içindeki tek satırlık fonksiyon tanımlarını karşılaştırır. Desteklenen tanımlar şunlardır: Go `func`, JS ve TS fonksiyonları, arrow fonksiyonları ve class metotları, Python `def`, Rust `fn`, Java metotları ve PHP fonksiyonları.
2. İki metin bir fonksiyonu farklı parametrelerle tanımlıyorsa bu fonksiyonun imzası değişmiştir. Sadece bir fonksiyonun gövdesini değiştiren bir düzenleme hiçbir şey çalıştırmaz.
3. Değişen her imza için argv ile `ripwire <repo kökü> --edit-check=<dosya>:<ad>` çalıştırılır. ripwire tanımı git HEAD ile karşılaştırır ve çağıranları listeler.
4. ripwire `status="contract-change"` cevabını verirse model, Edit çağrısının sonucunun hemen ardından şu notu okur:

       contract-watch: parse changed from 1 to 2 parameter(s) since the last commit; check each caller: main (main.go:5), other (main.go:9).

   Her çağıran, içinde bulunduğu tanımla birlikte yazılır. En fazla 10 çağıran adıyla yazılır. Geri kalanı sayı olarak verilir. ripwire bir çağıranı `incompatible="1"` ile işaretleyebilir. Bu, ripwire'ın gördüğü bütün tanımların yeni parametre sayısıyla çeliştiği anlamına gelir. Bu çağıranlar kendi cümleleriyle en başta yazılır:

       contract-watch: parse changed from 1 to 2 parameter(s) since the last commit; these callers do not match the new arity: main (main.go:5). Other callers of that name, which the call graph binds by name and may belong to another type: other (lib.go:9). Check each.

   İkinci grup, birden çok tipin aynı adla metot tanımladığı kod tabanlarında önemlidir. Call graph bir çağrıyı adına göre bağlar. Bu yüzden `Messaging::sendAlert` ile `SNMP_Monitor::sendAlert` aynı görünür. İki grup da nottan çıkarılmaz.
5. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satırda talimat yoktur, sadece sorun vardır:

       contract-watch: parse changed from 1 to 2 parameter(s); do not match: main (main.go:5); same name: other (lib.go:9)

   Not ve satır ayrı kanallardan gider. Model satırı görmez, siz de notu görmezsiniz.
6. [sidebar](../sidebar) açıksa sorun transcript yerine sidebar'ın stream'ine yazılır. Böylece transcript temiz kalır. İlk satır değişikliği gösterir: eski parametre sayısı gri, yeni parametre sayısı sarı renktedir. Altında işaretli çağıranların adları kırmızı renkte gelir. Ardından `same name, may be another type` satırı gelir. Bu satırdan sonra aynı adlı çağıranlar gri renkte yazılır. Her birinin `(dosya:satır)` kısmı gri renktedir. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar yoksa satır yukarıdaki gibi transcript'e yazılır.

Not sadece ripwire'ın uyumsuz olduğunu kanıtladığı çağıranları değil, bütün çağıranları listeler. Go üzerinde yapılan canlı bir testte ripwire `incompatible="0"` cevabını verdi. Ancak iki çağıran da hâlâ tek bir argüman veriyordu.

7. Mod gösterdiği her imzayı açık tutar ve iki modda da kendisi kapatır. Model bir sonraki `git commit`, `git push` ya da `git merge` komutunu çalıştırınca, komut çalışmadan önce ripwire açık her sembolü yeniden ölçer. Artık hiçbir çağıranı geride kalmayan sembol yeşil bir satırla kapanır. Sidebar kaydı da silinir:

       contract-watch: every caller matches parse again

   Bu satır, sözleşme son commit'teki hâliyle yeniden aynı olduğunda yazılır. Sözleşme hâlâ farklı olabilir ama hiçbir çağıranda ripwire'ın `incompatible` işareti kalmamış olabilir. Bu durumda kapanış satırı bu daha dar ölçümü söyler. Bunun nedeni, adına göre bağlayan bir call graph'ın her çağıranın doğru olduğunu kanıtlayamamasıdır:

       contract-watch: no caller of parse carries the mismatch mark any more

   Ölçüm komuttan sonra değil, önce yapılır. `--edit-check` working tree'yi git HEAD ile karşılaştırır. Commit yapıldıktan sonra karşılaştırılacak bir şey kalmaz. O zaman her sorun kapanmış görünürdü. Aynı nedenle açık bir sembolü sözleşmenin durumu değil, sadece ripwire'ın `incompatible` işareti açık tutar. Değişikliği içeren bir commit'ten sonra sözleşme HEAD ile aynı okunur. Ancak eski parametre sayısında kalan bir çağıran işareti taşımaya devam eder. Bu yüzden sorun, işaret kaybolana kadar turn sonlarında açık kalır.
8. Modelin kapatmadığı bir sorun her ana loop turn'ünün sonunda aynı şekilde ölçülür. Hâlâ açık olan sorunlar bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir. ripwire bu bilgisayarda, her açık sembol için bir kez çalışır:

       contract-watch: 1 changed signature(s) still leave a caller behind: parse changed from 1 to 2 parameter(s), 1 caller(s) do not match. Bring each caller to the new signature, or take the signature change back.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Bu not olmasaydı model sorunu sadece düzenleme anında bir kez duyardı. Sonra onu unuturdu ve sorun pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.
9. `deny` modunda git komutu da durdurulur. Bu, değişmiş bir imza bir çağıranı geride bıraktığı sürece geçerlidir. Gate nottan daha dar bir ölçüm kullanır. Gate'i sadece `incompatible` sayısı sıfırdan büyük olan bir kontrol kapalı tutar. Bu sayı, ripwire'ın sabit parametre sayısı kanıtıyla adlandırdığı çağıranlardır. Bir `git commit` sadece kendi dosyalarından sorumludur. Mod bunun için index'i okur (`git diff --cached --name-only -z`, her repository için bir kez). Commit bu imzaların bulunduğu dosyaların hiçbirini içermiyorsa çalışır. Kaç sorunun hâlâ açık olduğu size tek bir satırla gösterilir. `push` ve `merge` için okunacak bir index yoktur. Bu yüzden bu komutlarda bütün sorunlar geçerlidir. Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/contract-watch mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Canlı testte model, Edit çağrısından sonra notu okudu. Ardından iki çağıranın güncellenene kadar derlenmeyeceğini söyledi.

## Komut

    /contract-watch                 açık mı kapalı mı, mod ve bir çağıranı geride bırakan imzalar
    /contract-watch on | off        varsayılan açık
    /contract-watch mode note       sadece not verir; varsayılan
    /contract-watch mode deny       bir çağıran uyuşmadığı sürece commit, push ve merge de durdurulur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install contract-watch@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. [ripwire](https://github.com/redhat-et/ripwire)'ı yükleyin ve PATH'e ekleyin. ripwire yoksa değişen bir imza `the callers were not checked: ...` satırını sarı bir kayıt olarak yazar. Sidebar kapalıysa satır transcript'e yazılır. Bu satır farklı bir hata gelene kadar sadece bir kez yazılır. Düzenleme her zamanki gibi uygulanır.
2. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=contract-watch}, turn.complete, prompt.submit, tool.call{tool=Bash}, tool.call{tool=Edit}
    ❯ ./register.ts calls: $.command.register, $.process.run (via askRipwire, locate, stagedIn), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via isEnabled, readSettings), $.store.set (via runCommand, setMode), $.ui.log (via atGitCommand, toPerson)

Reach L2: mod process çalıştırır.

    1. Okur:         her Edit çağrısının eski ve yeni metnini; Bash komutunun metnini; ripwire ile repository'nin kaynak kodunu ve git HEAD'i
    2. Çalıştırır:   argv ile salt okunur git rev-parse, git diff --cached --name-only -z ve ripwire --edit-check; imzayı değiştiren bir düzenlemeden sonra; ayrıca bir git commit, push ya da merge öncesinde ve her turn sonunda her açık sembol için bir kez
    3. Gönderir:     Edit çağrısının sonucundan sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: fonksiyon adı düzenlenen metinden gelir ve ripwire'a hiçbir zaman bir shell üzerinden değil, tek bir argv öğesi olarak verilir

## Sınırlar

- Sadece tek satırlık tanımlar okunur. Parametreleri birden çok satıra yayılan bir imza fark edilmez.
- Adı değiştirilen bir fonksiyon kontrol edilmez. Eski ad artık yoktur ve ripwire'ın karşılaştıracağı bir şey kalmaz.
- Karşılaştırma git HEAD'e göre yapılır. Aynı fonksiyonun imzası commit'ten önce ikinci kez değişirse not tekrarlanır.
- Sadece Edit tool'u izlenir. Bir dosyayı baştan yazan Write çağrısı izlenmez.
- Bir git repository'si dışında hiçbir şey çalışmaz.
- ripwire'ın index'lemediği bir fonksiyon kontrol edilmez. Örnek olarak bir PHP dosyasının `<script>` bloğundaki bir JavaScript fonksiyonu verilebilir. Sidebar gri tek bir satır gösterir: `<name>: ripwire does not index it, its callers were not checked`. Model hiçbir şey okumaz. ripwire'ın artık index'lemediği açık bir sembol silinmiş ya da adı değiştirilmiştir. Bu sembolün sorunu kapanır.
- Gate ripwire'ın `incompatible` sayısına bakar. Bu sayı bir alt sınırdır. ripwire'ın adıyla bağlayamadığı bir çağıran gate'i kapalı tutmaz. Daha geniş ölçüm not olarak kalır.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/contract-watch mode note` ile siz kapatırsınız.
- Gate komutun metnini okur. `git commit` komutunu gizleyen bir script ya da alias ile yapılan bir commit durdurulmaz. Bu durumda sorun bir sonraki turn sonunda ölçülür.
- `git commit -a`, `-am` ve `--` işaretinden sonra pathspec verilen commit'ler index'e göre daraltılmaz. Bu komutlar index'te henüz olmayan dosyaları da commit eder. Bu yüzden bu commit'lerde açık sorunların hepsi geçerlidir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
