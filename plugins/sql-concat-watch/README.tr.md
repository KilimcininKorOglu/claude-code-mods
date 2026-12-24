# sql-concat-watch

![](.claude-plugin/icon.png)

Model `` db.query(`SELECT * FROM users WHERE id = ${id}`) `` yazar. Sorgu testte çalışır, ancak koda bir SQL injection açığı girer. Bu mod, bir düzenleme query parameter kullanmak yerine string'leri birleştirerek SQL oluşturduğunda bunu modele söyler. Not, Edit çağrısının sonucuyla birlikte gelir ve her satırı gösterir. Böylece model sorguyu aynı turn'de yeniden yazar. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda bir dosya hâlâ SQL birleştirdiği sürece commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Bir kaynak dosyada (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.php`, `.go`, `.rb`, `.java`, `.kt`, `.cs`, `.rs`) başarılı bir çağrıdan sonra dosya, çağrıdan önceki hâliyle karşılaştırılır ve çağrının eklediği yerler alınır. Bu yüzden birden çok satıra yayılan bir sorgunun tek satırını değiştiren düzenleme de, bir template'in `sql` tag'ini kaldıran düzenleme de sayılır. Dosyada önceden bulunan yerler gösterilmez. Tool'un yazmayıp incelemeye bıraktığı bir düzenleme okunmaz.
2. Bir string SQL içeriyorsa ve bu SQL'e bir değer birleştiriyorsa o yer sayılır. Mod her string'i ilk tırnağından birleştirilen son parçasına kadar bütün olarak okur. String birden çok satıra yayılabilir:

   | SQL                                                                                                                             | Birleştirme                                                                               |
   |---------------------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------|
   | Büyük harfli `SELECT … FROM`, `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `WHERE`, `VALUES (`, `ORDER BY`, `GROUP BY`, `JOIN` | `"…" + x` ve `"…" + x + "…"` (JS, Java, Go, C#, Kotlin)                                   |
   | Herhangi bir harf biçimiyle `select *` ya da `select a, b from`, `insert into t (`, `delete from t where`, `update t set a =`   | Python f-string'leri, `%` ve `.format(`                                                   |
   |                                                                                                                                 | PHP `"… $var"`, `"…" . $var` ve heredoc, Kotlin `"… $var"`                                |
   |                                                                                                                                 | C# `$"… {x}"` ve `$@"… {x}"`, Ruby `"… #{x}"` ve heredoc                                  |
   |                                                                                                                                 | `fmt.Sprintf(`, `sprintf(`, `String.format(`, `string.Format(`, `.formatted(`, `format!(` |
   |                                                                                                                                 | `${…}` içeren bir template literal                                                        |

   Değerleri parameter olarak geçen tag'li bir template literal'e dokunulmaz. Tag'in bir type argument'ı olsa da sonuç aynıdır: `` sql`…` ``, `` sql<User[]>`…` ``, `` Prisma.sql`…` ``, `` prisma.$queryRaw`…` ``, `` $executeRaw`…` ``. `$queryRawUnsafe` böyle bir tag değildir. Şunlar sayılmaz: yorumlar, docstring'ler, başka bir string'in içindeki SQL, sorgunun yanında birleştirilen bir değer (bir `LIKE ?` için `["%" + q + "%"]`) ve İngilizce düz metin (`"select a file from the list: " + name`).

   Birleştirilen parçanın ne olduğunu, SQL'de ondan önce gelen metin belirler. Parça bir karşılaştırmadan, `LIKE`, `LIMIT` ya da `VALUES (` ifadesinden ya da açık bir tırnaktan sonra geliyorsa değerdir ve yerine bir parameter yazılabilir. Tam bir sorgunun başka her yerinde bir ad ya da sorgu parçasıdır: bir tablo, bir sütun, bir koşul. Bunların yerine parameter yazılamaz. Mod bir adı modele bir kez söyler ve onun için sorun açmaz. Bu yüzden ad hiçbir commit'i durdurmaz ve size bir satır gösterilmez:

       sql-concat-watch: this edit joins a name, a clause or a list into SQL: src/db.ts:14. No query parameter can replace a name or a clause: choose it from names fixed in the code, never from outside input. A list must hold placeholders (?, ?), never the values.

   Tek bir değişkende tutulan bir liste (`IN ($ids)`) değerleri de, onların placeholder'larını da tutabilir. Sorgu, adı `query` ya da `exec` ile başlayan (`execute`, `executeQuery`) ve başka argümanı olmayan bir çağrıyla çalışıyorsa (`$conn->query("… IN ($ids)")`) liste değer sayılır, çünkü sorguyla birlikte parameter gönderilmez. Sorgu `prepare` ile, yanında parameter'larla ya da çağrının hemen ardından verilen parameter'larla (`.all(ids)`, `.bind(ids)`) çalışıyorsa veya önce bir değişkene yazılıyorsa bu, modele yukarıdaki gibi bir kez söylenir.

   Büyük harfli bir sabit (`TABLE`, `self::TABLE`), bir koşulla seçilen iki sabit metin (`isUp ? 'ASC' : 'DESC'`) ve bir placeholder listesi (`IN (${placeholders})`) ne değer ne de ad sayılır.
3. Model, Edit çağrısının sonucundan sonra şu notu okur:

       sql-concat-watch: this edit builds SQL from strings: src/db.ts:14 · src/db.ts:22. Pass values as query parameters (?, $1, :name) instead of joining them into the SQL text.

   - Satır numarası, düzenlemeden sonraki dosyadan alınır. Bir Write çağrısında numaralar çağrının kendi içeriğinden alınır.
   - En fazla 8 yer adıyla yazılır. Geri kalanı sayı olarak verilir.
   - Dosya okunamazsa path satır numarası olmadan yazılır. Hata, o dosya için bir kez gösterilir.
   - Dosya, session'ın başladığı git repository'sinin içindeyse path o repository'nin köküne göre yazılır. Örneğin `web/` içinde açılan bir session, `api/` altındaki bir dosyayı `api/db.ts` olarak yazar. Git repository'si dışında path, session'ın başladığı dizine göre yazılır.
   - Bu kök dizin session'ın başladığı dizinden alınır. Bu yüzden Bash'te çalışan bir `cd` komutu ve ondan sonraki bir yeniden yükleme onu değiştirmez.
   - Mod önce dosyanın dizinini gerçek path'ine çevirir. Bu yüzden `/tmp/x/db.ts` ve `/private/tmp/x/db.ts` tek bir dosyadır ve tek bir sorun açar.
4. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satır talimat içermez, sadece yerleri içerir:

       sql-concat-watch: SQL built from strings: src/db.ts:14 · src/db.ts:22

   Not ve satır ayrı kanallardan gider: model satırı, siz de notu hiçbir zaman görmezsiniz.
5. [sidebar](../sidebar) açıksa bu yerler transcript yerine sidebar'ın stream'ine bir kayıt olarak yazılır. Her yer kırmızı bir satırdadır. Sekizinci yerden sonrakiler gri tek bir sayı olarak gösterilir. Transcript temiz kalır. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satır yukarıdaki gibi transcript'e yazılır. Modun bir adımı başarısız olursa bu da aynı yere sarı tek bir satır olarak yazılır.

6. Sorun, dosya bu satırları artık içermeyene kadar açık kalır. Mod açık her dosyayı şu anlarda yeniden okur:
   - sonraki her Edit ya da Write çağrısından sonra,
   - her ana loop turn'ünün sonunda,
   - `deny` modunda korunan bir git komutundan önce.

   Sorunun kapanıp kapanmadığı şöyle belirlenir:
   - Bütün satırları kaldırılmış bir dosyanın sorunu kapanır. Bir satır artık string'lerden SQL oluşturmuyorsa kaldırılmış sayılır: silinmiştir, parameter'larla yeniden yazılmıştır ya da yorum satırına alınmıştır.
   - Satırlarının bir kısmını hâlâ içeren bir dosya sadece bu satırlarla, şu anki satır numaralarıyla açık kalır. Kayıt, dosyanın o anki içeriğiyle değiştirilir ve hiçbir zaman önceki hâliyle birleştirilmez.
   - Artık yerinde olmayan bir dosyanın sorunu da kapanır, çünkü bu dosya hiçbir satır içermez.
   - Yerinde duran ancak okunamayan bir dosyanın sorunu açık kalır, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz.

   Kapanan bir sorun yeşil bir kayıtla gösterilir:

       sql-concat-watch: the SQL built from strings is gone from src/db.ts: src/db.ts:14 · src/db.ts:22

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü sorguyu kendisi yeniden yazmıştır.

7. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       sql-concat-watch: 2 place(s) still build SQL from strings: src/db.ts:14 · src/db.ts:22. Pass the values as query parameters (?, $1, :name), or take the lines out.

   - Bu not her turn için bir kez gönderilir, her prompt için değil.
   - Başka bir mod prompt'u durdurursa not bir sonraki prompt'la gider.
   - Bu not olmasaydı model sorunu sadece düzenleme anında bir kez duyar ve ardından unuturdu. Sorun da pane'de kalırdı.
   - Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.

8. `deny` modunda bir dosya hâlâ string'lerden SQL oluşturduğu sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur.
   - Git'ten sadece bilgi isteyen bir komut da (`--dry-run`, `-h`, `--help`) durdurulur.
   - Mod bir komutu durdurmadan önce açık her dosyayı yeniden okur. Böylece modelin düzelttiği bir dosya gate'i otomatik olarak açar.
   - Hangi dosyaları içerirse içersin her commit durdurulur. Çünkü bir komut, index ne zaman okunursa okunsun, ardından bir dosyayı stage edebilir (`git add src/db.ts && git commit`).
   - Hiçbir git repository'sinin içinde olmayan bir dosya, örneğin `/tmp` altındaki bir deneme dosyası, hiçbir commit'e giremez. Bu yüzden hiçbir commit'i durdurmaz.
   - Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/sql-concat-watch mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Canlı testte model tek bir Edit çağrısıyla bir dosyaya `` db.query(`SELECT * FROM users WHERE id = ${id}`) `` ekledi. Ardından `src/users.ts:3` satırını gösteren notu okudu ve cevabında sorgunun parameter'lı biçimini yazdı.

## Komut

    /sql-concat-watch                 açık mı kapalı mı, mod ve hâlâ SQL birleştiren dosyaların sayısı
    /sql-concat-watch on | off        varsayılan açık
    /sql-concat-watch mode note       sadece not verir; varsayılan
    /sql-concat-watch mode deny       bir dosya SQL birleştirdiği sürece commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install sql-concat-watch@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=sql-concat-watch}, turn.complete, prompt.submit, tool.call{tool=Bash}, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone), $.fs.read (via fileText, textBefore), $.fs.stat (via landedPath), $.process.run (via isCommittable, shownRootOf), $.session.root (via notesFor, shownRootOf), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2: mod repository kökünü bulmak için git çalıştırır.

    1. Okur:         her Edit ve Write çağrısının metnini; Bash komutunun metnini; karşılaştırmak için bir kaynak dosyayı her Edit ve Write çağrısından önce ve her Edit çağrısından sonra; dosyanın dizininin gerçek path'ini; bir sorun açık kaldığı sürece açık her dosyayı yeniden
    2. Çalıştırır:   git rev-parse --show-toplevel; path'leri repository köküne göre göstermek için session başında bir kez, deny modunda korunan bir git komutundan önce açık her dosyanın dizininde birer kez
    3. Gönderir:     SQL'e bir değer, bir ad ya da bir sorgu parçası birleştiren bir düzenlemeden sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: düzenlenen metin sadece regular expression'larla karşılaştırılır ve dosya:satır olarak yazılır, hiçbir zaman çalıştırılmaz

## Sınırlar

- Mod string'leri ve onlara birleştirilen parçaları okur. Kodu çalıştırmaz ve tiplerini kontrol etmez. Ayrı bir ifadede eklenen bir parça sadece kendi metniyle değerlendirilir: `q += " WHERE id = " + id` sayılır, `q += id` sayılmaz. Bir metotla birleştirilen parçalar (`StringBuilder.append`, `.concat(`) ve ilk string'in önüne birleştirilen bir değer (`x + " FROM t"`) fark edilmez.
- Düzenleme, dosyada zaten bulunan bir satırın aynısını ikinci kez eklerse eski satır da yeniden gösterilir.
- Dışarıdan gelen değerleri tutan tek değişkenli bir liste, sorgu önce bir değişkene yazılıyorsa ya da bir format çağrısıyla oluşturuluyorsa hiçbir commit'i durdurmayan bir açıktır. Bu modele bir kez söylenir.
- Mod bir değerin nereden geldiğini bilmez. Bu yüzden bir cast ile güvenli hâle gelen bir sayı (`(int) $id`), küçük harfli bir sabitten gelen bir `LIMIT` ve bir fonksiyonun tırnakladığı bir değer de sayılır, çünkü bunların yerine parameter yazılabilir. `deny` modunda model bunları parameter olarak geçene kadar commit durdurulur.
- Dışarıdan gelen bir tablo adı, sütun adı ya da sorgu parçası da bir açıktır, ancak hiçbir commit'i durdurmaz. Bu modele bir kez söylenir. Adı sabit bir listeden seçmek modele kalır.
- Bir değişkende tutulan bir subquery (`IN ($subquery)`), parameter almayan bir `query` ya da `exec` çağrısında değer sayılır. Subquery'yi string'in içine yazın.
- Bir placeholder listesi adından (`placeholders`, `marks`, birleştirilen bir `ph`) ya da oluşturulduğu sabit metinden (`'?'`, `` `$${i}` ``) tanınır. Ad sadece bir listenin yazılabileceği yerde geçerlidir: karşılaştırmadan sonra sadece adı `placeholder` ya da `placeholders` ile biten bir değişken kabul edilir, tırnak içinde hiçbiri kabul edilmez. Bir çağrının içine yazılan parameter (`sprintf($cast, ':id')`) değer sayılmaz. Başka bir ad taşıyan birleştirilmiş bir liste (`IN (" + strings.Join(parts, ",") + ")`) değer sayılır.
- Dosya düzenlemeden önce ya da sonra okunamazsa düzenleme sadece kendi metniyle ölçülür. Bu durumda daha uzun bir sorgunun içindeki tek satırlık bir değişiklik fark edilmeyebilir.
- 1000 karakterden uzun bir ifade ve 20 seviyeden derin iç içe değerler sonuna kadar okunmaz. Kapanmayan 20'den fazla tırnaktan sonra dosyanın kalanı okunmaz. `.mts` ve `.cts` dosyaları okunmaz.
- Birleştirilmiş bir string içeren bir query builder çağrısı (`knex.raw`, `DB::raw`, `whereRaw`), sadece string'in kendisi SQL anahtar kelimeleri içeriyorsa fark edilir.
- Bash ile yapılan bir düzenleme kontrol edilmez.
- Gösterilen satırlar dosyadan kaldırıldığında sorun kapanır. Satırlar başka bir dosyaya taşındığında da kapanır. Onları oraya bir Edit ya da Write koyarsa o dosyada yeni bir sorun açılır. Bir Bash komutu taşırsa açılmaz.
- Açık bir sorun `/clear`, resume ve fork sonrasında da açık kalır, çünkü dosya bu satırları hâlâ içerir. Hook'lar yeniden yüklenince ya da yeni bir process başlayınca sorun unutulur. Böyle bir satır ekleyen bir sonraki düzenlemede yeniden açılır.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/sql-concat-watch mode note` ile siz kapatırsınız.
- `deny` modunda bir sorun açık kaldığı sürece hiçbir commit, push veya merge çalışmaz. Dosyayı içermeyen ya da git'ten sadece bilgi isteyen bir komut da durdurulur. Bu komutları ayırt etmek için komutu shell'in okuduğu gibi okumak gerekir. Süslü parantez, glob, `$X`, backquote ve backslash, böyle bir komutu her seferinde gerçek bir commit'e çevirdi.
- Gate'in kendisi hata verirse ya da hook'un süresi dolarsa, açık bir sorun varken komut `deny` modunda `stopped: the gate could not measure the open files (<neden>)` metniyle durdurulur. Komut yeniden çalıştırılınca ölçüm tekrarlanır. Gate son açık sorunu kapattıktan sonra süresi dolarsa komut çalışır, çünkü durdurmak için bir sorun kalmamıştır. Git, açık bir dosyanın bir repository içinde olup olmadığını söyleyemezse dosya sayılır ve size bunu anlatan bir satır gösterilir.
- Modun bir adımı hata verirse (session başı, bir düzenlemeden sonraki kontrol, turn sonu, prompt'la giden not) düzenleme, cevap ya da prompt bundan etkilenmez. Adımın adını taşıyan bir satır görürsünüz (`the edit was not checked: <neden>`). Aynı hata tekrar olursa yeni satır yazılmaz. Turn sonunda ölçüm yapılamazsa açık sorunlar ve notları bir sonraki prompt için korunur.
- Session başında git çalışmazsa (kurulu değilse ya da süre sınırında kesilirse) dosyalar session'ın dizinine göre gösterilir ve size bir kez `git did not run, so files are shown against <dizin>: <neden>` satırı gösterilir. Git'in repository bulmadığı bir dizin hata sayılmaz ve satır yazılmaz. Mod kapalıyken hiçbir hata satırı yazılmaz.
- Gate yalnızca komutun metnini okur. Bu yüzden shell'in çalışırken kurduğu bir adı (`$g commit`, `$(...)`, kurulmuş metni çalıştıran `eval`), bir script dosyasını ve bir git alias'ını (`git ci`) görmez.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
