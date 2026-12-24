# action-pin

![](.claude-plugin/icon.png)

GitHub Actions'ta `actions/checkout@v4` olarak yazılan bir adım, workflow'un çalıştığı gün bu tag'in gösterdiği kodu çalıştırır. Bir tag ya da branch, siz adımı inceledikten sonra başka bir koda taşınabilir. Bu mod, modelin düzenlediği workflow'ları izler. Bir düzenleme değişken bir ref'e bağlı bir adım eklerse mod, modele bunun yerine yazacağı commit SHA'sını verir. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda ise bütün ref'ler sabitlenene kadar commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Dosya path'i `.github/workflows/<ad>.yml` ya da `.github/actions/<ad>/action.yml` ise çağrı kontrol edilir. `.yaml` uzantısı da kabul edilir.
2. Mod workflow'u tool çalışmadan önce ve çalıştıktan sonra okur. Sadece düzenlemenin dosyaya eklediği satırlar sayılır. Sadece ref'i değişen bir satır da (`@v3` yerine `@v4`) sayılır. Bir workflow'un üzerine yazan Write çağrısında sadece eklenen ref'ler gösterilir. `uses:` değerindeki ref 40 ya da 64 karakterlik, küçük harfli hex bir commit ise ref zaten sabittir ve kabul edilir. Büyük harfle yazılmış bir commit GitHub'da sorgulanır ve not onun küçük harfli SHA'sını verir. Yerel action'ların (`./.github/actions/setup`) ve container'ların (`docker://alpine:3.20`) sabitlenecek bir commit'i yoktur. Bu yüzden bunlar da kabul edilir. Mod diğer bütün ref'leri sorun olarak gösterir: `@v4` gibi bir tag ya da `@main` gibi bir branch. `actions/*` ve `github/*` de bu kapsamdadır.
3. Mod, sorun olarak gösterilen her action için `https://api.github.com/repos/<owner>/<repo>/commits/<ref>` adresine istek gönderir. İstek `Accept: application/vnd.github.sha` header'ını taşır. GitHub commit'i düz metin olarak döndürür. Token gönderilmez. Bu yüzden anonim rate limit geçerlidir: her IP adresi için saatte 60 istek. Düzenleme bu cevabı en fazla 10 saniye bekler. GitHub'ın cevap verdiği bir ref bir session'da sadece bir kez sorgulanır. Sorgusu hata veren bir ref, onu ekleyen bir sonraki düzenlemede yeniden sorgulanır.
4. Tool sonucunun hemen ardından model şu notu okur:

       action-pin: this edit uses actions by a moving ref: actions/checkout@v4 → 08c6903cd8c0fde910a37f88322edcfb5dd907a8. A tag or a branch can be moved to other code after a review, so a workflow with write access runs whatever it points at then. Write each as the SHA with the tag as a comment, for example: uses: actions/checkout@08c6903cd8c0fde910a37f88322edcfb5dd907a8 # v4

   Not en fazla 10 action'ın adını yazar ve sadece bunlar GitHub'da sorgulanır. Geri kalanların sayısı yazılır. GitHub cevap vermezse action SHA olmadan yazılır. Ancak not yine de sabitlemeyi ister. Her hata log'a ilk geldiğinde bir kez yazılır. Bir düzenlemede birkaç action hata verirse (örneğin rate limit yüzünden) her biri bir kez yazılır. Sonraki düzenlemelerde tekrar yazılmaz. Bütün sorguları çözülen bir düzenlemeden sonra hata yeniden yazılır.
5. Aynı anda transcript'e tek bir satır yazılır. Bu satırla modele ne söylendiğini görürsünüz. Satır workflow'un adını ve action'larını içerir, talimat içermez. Workflow'un adı yazılır, çünkü düzenlemeyi siz değil, model gördü:

       action-pin: .github/workflows/ci.yml uses actions by a moving ref: actions/checkout@v4 → 08c6903cd8c0fde910a37f88322edcfb5dd907a8

   Not ve satır ayrı kanallardan gider. Model satırı görmez. Siz de notu görmezsiniz. Workflow path'i, session'ın başladığı git repository'sinin köküne göre yazılır. Dosya repository dışındaysa path, session'ın dizinine göre yazılır. Bu path aynı zamanda sidebar kaydının key'idir. Böylece her workflow'un kendi kaydı olur. Kök dizin session'ın başladığı dizinden alınır. Bu yüzden Bash'te çalışan bir `cd` komutu ve ondan sonraki bir yeniden yükleme onu değiştirmez. Mod önce workflow'un dizinini gerçek path'ine çevirir. Bu yüzden `/tmp/x/.github/workflows/ci.yml` ve `/private/tmp/x/.github/workflows/ci.yml` tek bir workflow'dur ve tek bir sorun açar.
6. [sidebar](../sidebar) açıksa sorun transcript yerine sidebar'ın stream'ine yazılır. Böylece transcript temiz kalır. Önce workflow kırmızı renkte yazılır. Ardından her action için bir satır gelir. Bu satırda action adı varsayılan renkte, değişken ref kırmızı, ref'in gösterdiği commit gri renktedir. Sidebar yoksa satır yukarıdaki gibi transcript'e yazılır. Modun bir adımı ya da bir SHA sorgusu başarısız olursa bu da aynı yere sarı tek bir satır olarak yazılır.
7. Sorun, workflow bu action'ları sabitleyene kadar açık kalır. Mod sonraki her Edit ve Write çağrısından sonra açık bütün workflow'ları yeniden okur. Bütün ref'leri sabitlenen workflow'un sorunu kapanır. Silinen bir workflow'un sorunu da kapanır, çünkü dosya artık hiçbir action kullanmaz. Dosya yerinde duruyor ama okunamıyorsa sorun açık kalır, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz:

       action-pin: every action of .github/workflows/ci.yml is pinned to a commit now: actions/checkout@v4
       action-pin: .github/workflows/ci.yml is no longer there: actions/checkout@v4

   Sidebar'da kırmızı kayıt silinir ve yerine yeşil bir kayıt yazılır. Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü SHA'yı kendisi yazdı.
8. Model bir sorunu kapatmazsa sorun her main loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir. SHA'lar zaten bellekte olduğu için bu ölçüm GitHub'a istek göndermez:

       action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Başka bir mod prompt'u durdurursa not ondan sonraki prompt ile gider. Mod kapalıyken biten bir turn not göndermez. Bu not olmasaydı sorun sadece düzenleme anında bir kez söylenirdi. Sonra pane'de kalırdı ve model onu unuturdu. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.
9. `deny` modunda bir workflow değişken bir ref ile action kullandığı sürece her `git commit`, `git push` ve `git merge` komutu da durdurulur. Mod bir komutu durdurmadan önce açık bütün workflow'ları yeniden okur. Model dosyayı sabitlediyse gate otomatik olarak açılır. Açık workflow'ların hiçbirini içermeyen bir commit de durdurulur. Sadece bilgi isteyen bir çağrı da (`--dry-run`, `-h`, `--help`) durdurulur. Hiçbir git repository'sinin içinde olmayan bir workflow, örneğin `/tmp` altındaki bir deneme dosyası, hiçbir commit'e giremez. Bu yüzden hiçbir commit'i durdurmaz. Sorunu yine size ve modele gösterilir. Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/action-pin mode note` ile kapatabilirsiniz. Tırnak, ters tırnak ya da ters bölü işaretinden sonra gelen `git` de durdurulur (`bash -c "git commit"`, `` `git push` ``, `\git merge`). Metninde sadece `git commit` geçen bir komut da durdurulur, örneğin `rg "git commit" .`. Bash tırnakları ve ters bölüleri kaldırdıktan sonra `git commit` olarak çalışan bir yazım da durdurulur: `git "commit"`, `g"i"t push`, `git c\ommit` ve ters bölüyle biten satırın ardından gelen `commit`. Gate yalnızca metni okur. Bu yüzden shell'in çalışırken kurduğu bir adı (`$g commit`, `$(...)`, kurulmuş metni çalıştıran `eval`), bir script dosyasını ve bir git alias'ını (`git ci`) görmez. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

## Komut

    /action-pin                 açık mı kapalı mı, mod ve hâlâ değişken ref kullanan workflow'lar
    /action-pin on | off        varsayılan açık
    /action-pin mode note       sadece not verir; varsayılan
    /action-pin mode deny       bir ref değişken kaldığı sürece commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install action-pin@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=action-pin}, turn.complete, prompt.submit, tool.call{tool=Bash}, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts answers its own command: command.run{command=action-pin}
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts gating hook with .catch: tool.call{tool=Bash}
    ❯ ./register.ts gating hook with .catch: tool.call{tool=Edit}
    ❯ ./register.ts gating hook with .catch: tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isThere, workflowText), $.fs.read (via stillMoving, workflowText), $.fs.stat (via landedPath), $.http.fetch (via resolveSha), $.process.run (via isCommittable, shownRootOf), $.session.root (via startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L3: network'e erişir.

    1. Okur:         her Edit ve Write çağrısının path'ini ve bu path'teki workflow'u tool çalışmadan önce ve sonra; düzenlemenin değişken ref eklediği her workflow'un dizininin gerçek path'ini; Bash komutunun metnini; sorun açık kaldığı sürece ve turn sonunda açık her workflow'u yeniden
    2. Çalıştırır:   git rev-parse --show-toplevel; workflow'ları repository köküne göre göstermek için session başında bir kez, deny modunda korunan bir git komutundan önce açık her workflow'un dizininde birer kez
    3. Gönderir:     herkese açık action adını ve ref'ini (örneğin actions/checkout ve v4) api.github.com'a; her düzenleme için en fazla 10 tane, her biri session başına bir kez; token, repository içeriği ya da dosya path'i göndermez
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde; çözülen SHA'lar session boyunca bellekte kalır
    5. Düşman girdi: owner veya repository adı GitHub'ın ad kurallarına uymayan (`a/..`, `a/b?x`) ya da ref'i boş, `.` veya `..` olan bir action hiç gönderilmez; `uses:` değeri ilk kontrol karakterinde biter, 255 karakterden uzun bir action ya da ref ilk 255 karakteriyle yazılır; cevap sadece 40 hex karakterden oluşuyorsa kullanılır ve sadece notun içine yazılır; mod hiçbir dosyayı düzenlemez

## Sınırlar

- Kontrol metin üzerinden yapılır. Bir block comment ya da bir YAML string içindeki `uses:` satırı da sayılır. Flow biçiminde yazılan bir adım, süslü parantezin içinde ilk key `uses:` ise sayılır (`- {uses: actions/cache@v4}`). Önünde başka bir key olan adım (`- {name: x, uses: ...}`) görülmez.
- Repository'de zaten bulunan workflow'lar kontrol edilmez. Sadece bir düzenlemenin workflow'a eklediği satırlar kontrol edilir.
- Bir action anonim rate limit'e takılırsa ya da private bir repository'deyse not SHA olmadan gönderilir.
- Bir kez çözülen SHA session boyunca saklanır. Bu yüzden session sırasında taşınan bir tag için ilk cevap kullanılır.
- Sorun, workflow bu action'ları bir ref ile kullanmayı bıraktığında kapanır. Okunamayan bir dosya sorunu açık tutar.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/action-pin mode note` ile siz kapatırsınız.
- Gate'in kendisi hata verirse ya da hook'un süresi dolarsa, açık bir bulgu varken komut `deny` modunda `stopped: the gate could not measure the open workflows (<neden>)` metniyle durdurulur. Komut yeniden çalıştırılınca ölçüm tekrarlanır. Gate son açık bulguyu kapattıktan sonra süresi dolarsa komut çalışır, çünkü durdurmak için bir bulgu kalmamıştır. Git, açık bir workflow'un bir repository içinde olup olmadığını söyleyemezse workflow sayılır ve size bunu anlatan bir satır gösterilir. Kontrolü hata veren bir Edit veya Write çağrısı ise geçerli kalır ve size `the edit was not checked: <neden>` satırı gösterilir. Bu satır, kontrol farklı bir nedenle hata verene kadar bir kez yazılır. Sorgu hatası ve kontrol hatası kendi satırlarını ayrı tutar. Bu yüzden ikisi sırayla hata verse de her biri bir kez yazılır. Edit veya Write çağrısının kendisi başarısız olursa hata size olduğu gibi ulaşır. Mod bu durumda satır yazmaz.
- Gate komutun metnini okur. `git commit` komutunu gizleyen bir script ya da alias ile yapılan commit durdurulmaz.
- `deny` modunda bir repository'deki workflow'da açık bir sorun olduğu sürece her commit durdurulur. Session'ın düzenlediği başka bir repository'deki sorun da buna dahildir.
- Session başında git çalışmazsa (kurulu değilse ya da süre sınırında kesilirse) workflow'lar session'ın dizinine göre gösterilir ve size bir kez `git did not run, so workflows are shown against <dizin>: <neden>` satırı gösterilir. Git'in repository bulmadığı bir dizin hata sayılmaz ve satır yazılmaz. Mod kapalıyken hiçbir hata satırı yazılmaz.
- Açık bir sorun `/clear`, resume ve fork edilen session sonrasında da kalır, çünkü diskteki workflow'un durumunu anlatır. Notu yeni konuşmanın modeline gider. `deny` modunda gate durdurmaya devam eder.
- Kendisi bir link olan workflow kendi adını korur. Bu yüzden link üzerinden yapılan düzenleme ile link'in gösterdiği dosyanın düzenlenmesi iki ayrı sorun açar.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
