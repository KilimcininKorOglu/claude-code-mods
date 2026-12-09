# action-pin

![](.claude-plugin/icon.png)

GitHub Actions'ta `actions/checkout@v4` olarak yazılan bir adım, workflow'un çalıştığı gün bu tag'in gösterdiği kodu çalıştırır. Bir tag ya da branch, siz adımı inceledikten sonra başka bir koda taşınabilir. Bu mod, modelin düzenlediği workflow'ları izler. Bir düzenleme değişken bir ref'e bağlı bir adım eklerse mod, modele bunun yerine yazacağı commit SHA'sını verir. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda ise bütün ref'ler sabitlenene kadar commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Dosya path'i `.github/workflows/<ad>.yml` ya da `.github/actions/<ad>/action.yml` ise çağrı kontrol edilir. `.yaml` uzantısı da kabul edilir.
2. Mod sadece düzenlemenin eklediği satırları okur. `uses:` değerindeki ref 40 ya da 64 karakterlik hex bir commit ise ref zaten sabittir ve kabul edilir. Yerel action'ların (`./.github/actions/setup`) ve container'ların (`docker://alpine:3.20`) sabitlenecek bir commit'i yoktur. Bu yüzden bunlar da kabul edilir. Mod diğer bütün ref'leri sorun olarak gösterir: `@v4` gibi bir tag ya da `@main` gibi bir branch. `actions/*` ve `github/*` de bu kapsamdadır.
3. Mod, sorun olarak gösterilen her action için `https://api.github.com/repos/<owner>/<repo>/commits/<ref>` adresine istek gönderir. İstek `Accept: application/vnd.github.sha` header'ını taşır. GitHub commit'i düz metin olarak döndürür. Token gönderilmez. Bu yüzden anonim rate limit geçerlidir: her IP adresi için saatte 60 istek. Her action ve ref bir session'da sadece bir kez sorgulanır.
4. Tool sonucunun hemen ardından model şu notu okur:

       action-pin: this edit uses actions by a moving ref: actions/checkout@v4 → 08c6903cd8c0fde910a37f88322edcfb5dd907a8. A tag or a branch can be moved to other code after a review, so a workflow with write access runs whatever it points at then. Write each as the SHA with the tag as a comment, for example: uses: actions/checkout@08c6903cd8c0fde910a37f88322edcfb5dd907a8 # v4

   Not en fazla 10 action'ın adını yazar ve sadece bunlar GitHub'da sorgulanır. Geri kalanların sayısı yazılır. GitHub cevap vermezse action SHA olmadan yazılır. Ancak not yine de sabitlemeyi ister. Her hata log'a ilk geldiğinde bir kez yazılır. Bir düzenlemede birkaç action hata verirse (örneğin rate limit yüzünden) her biri bir kez yazılır. Sonraki düzenlemelerde tekrar yazılmaz. Bütün sorguları çözülen bir düzenlemeden sonra hata yeniden yazılır.
5. Aynı anda transcript'e tek bir satır yazılır. Bu satırla modele ne söylendiğini görürsünüz. Satır workflow'un adını ve action'larını içerir, talimat içermez. Workflow'un adı yazılır, çünkü düzenlemeyi siz değil, model gördü:

       action-pin: .github/workflows/ci.yml uses actions by a moving ref: actions/checkout@v4 → 08c6903cd8c0fde910a37f88322edcfb5dd907a8

   Not ve satır ayrı kanallardan gider. Model satırı görmez. Siz de notu görmezsiniz. Workflow path'i, session'ın başladığı git repository'sinin köküne göre yazılır. Dosya repository dışındaysa path, session'ın dizinine göre yazılır. Bu path aynı zamanda sidebar kaydının key'idir. Böylece her workflow'un kendi kaydı olur. Kök dizin session başında bir kez okunur, çünkü Bash'te çalışan bir `cd` session'ın dizinini değiştirir.
6. [sidebar](../sidebar) açıksa sorun transcript yerine sidebar'ın stream'ine yazılır. Böylece transcript temiz kalır. Önce workflow kırmızı renkte yazılır. Ardından her action için bir satır gelir. Bu satırda action adı varsayılan renkte, değişken ref kırmızı, ref'in gösterdiği commit gri renktedir. Sidebar yoksa satır yukarıdaki gibi transcript'e yazılır.
7. Sorun, workflow bu action'ları sabitleyene kadar açık kalır. Mod sonraki her Edit ve Write çağrısından sonra açık bütün workflow'ları yeniden okur. Bütün ref'leri sabitlenen workflow'un sorunu kapanır. Silinen bir workflow'un sorunu da kapanır, çünkü dosya artık hiçbir action kullanmaz. Dosya yerinde duruyor ama okunamıyorsa sorun açık kalır, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz:

       action-pin: every action of .github/workflows/ci.yml is pinned to a commit now: actions/checkout@v4
       action-pin: .github/workflows/ci.yml is no longer there: actions/checkout@v4

   Sidebar'da kırmızı kayıt silinir ve yerine yeşil bir kayıt yazılır. Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü SHA'yı kendisi yazdı.
8. Model bir sorunu kapatmazsa sorun her main loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir. SHA'lar zaten bellekte olduğu için bu ölçüm GitHub'a istek göndermez:

       action-pin: 1 action(s) are still used by a moving ref: actions/checkout@v4. Pin each to the commit SHA of that ref, or take the step out.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Bu not olmasaydı sorun sadece düzenleme anında bir kez söylenirdi. Sonra pane'de kalırdı ve model onu unuturdu. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.
9. `deny` modunda bir workflow değişken bir ref ile action kullandığı sürece mod `git commit`, `git push` ve `git merge` komutlarını durdurur. Mod bir komutu durdurmadan önce açık bütün workflow'ları yeniden okur. Model dosyayı sabitlediyse gate otomatik olarak açılır. Bir `git commit` sadece kendi dosyalarından sorumludur. Mod bunun için açık her workflow'u index'e sorar (`git diff --cached --name-only -z -- <workflow>`). Böylece sembolik linkli bir dizin üzerinden yazılan path'i git kendisi çözer. Commit açık workflow'ların hiçbirini içermiyorsa çalışır. Kaç sorunun hâlâ açık olduğu size tek bir satırla gösterilir. `push` ve `merge` için okunacak bir index yoktur. Bu yüzden bu komutlarda bütün sorunlar geçerlidir. Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/action-pin mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

## Komut

    /action-pin                 açık mı kapalı mı, mod ve hâlâ değişken ref kullanan workflow'lar
    /action-pin on | off        varsayılan açık
    /action-pin mode note       sadece not verir; varsayılan
    /action-pin mode deny       bir ref değişken kaldığı sürece commit, push ve merge de durdurulur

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
    ❯ ./register.ts calls: $.command.register, $.fs.exists (via isThere), $.fs.read (via stillMoving), $.http.fetch (via resolveSha), $.process.run (via isStaged, shownRootOf), $.session.cwd (via heldByIndex), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via gate, logOnce, report, toPerson)

Reach L3: network'e erişir.

    1. Okur:         her Edit ve Write çağrısının path'ini ve eklediği metni; Bash komutunun metnini; sorun açık kaldığı sürece ve turn sonunda açık her workflow'u yeniden
    2. Çalıştırır:   session başında bir kez git rev-parse --show-toplevel (workflow'ları repository köküne göre göstermek için); deny modunda bir commit sırasında açık her workflow için bir kez git diff --cached --name-only -z -- <workflow> (commit'in o workflow'u içerip içermediğini okumak için)
    3. Gönderir:     herkese açık action adını ve ref'ini (örneğin actions/checkout ve v4) api.github.com'a; her düzenleme için en fazla 10 tane, her biri session başına bir kez; token, repository içeriği ya da dosya path'i göndermez
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde; çözülen SHA'lar session boyunca bellekte kalır
    5. Düşman girdi: owner veya repository adı GitHub'ın ad kurallarına uymayan bir action (`a/..`, `a/b?x`) hiç gönderilmez; cevap sadece 40 hex karakterden oluşuyorsa kullanılır ve sadece notun içine yazılır; mod hiçbir dosyayı düzenlemez

## Sınırlar

- Kontrol metin üzerinden yapılır. Bir block comment ya da bir YAML string içindeki `uses:` satırı da sayılır.
- Repository'de zaten bulunan workflow'lar kontrol edilmez. Sadece bir düzenlemenin eklediği satırlar kontrol edilir. Write ise yeni metnin tamamını gönderir, eski metni göndermez. Bu yüzden Write'taki her satır eklenmiş sayılır: yeniden yazılan bir workflow'daki her değişken ref bildirilir.
- Bir action anonim rate limit'e takılırsa ya da private bir repository'deyse not SHA olmadan gönderilir.
- Bir kez çözülen SHA session boyunca saklanır. Bu yüzden session sırasında taşınan bir tag için ilk cevap kullanılır.
- Sorun, workflow bu action'ları bir ref ile kullanmayı bıraktığında kapanır. Okunamayan bir dosya sorunu açık tutar.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/action-pin mode note` ile siz kapatırsınız.
- Gate'in kendisi hata verirse ya da hook'un süresi dolarsa komut `deny` modunda `stopped: the gate could not measure the open workflows (<neden>)` metniyle durdurulur. Komut yeniden çalıştırılınca ölçüm tekrarlanır. Kontrolü hata veren bir Edit veya Write çağrısı ise geçerli kalır ve size `the edit was not checked: <neden>` satırı gösterilir. Bu satır, kontrol farklı bir nedenle hata verene kadar bir kez yazılır. Sorgu hatası ve kontrol hatası kendi satırlarını ayrı tutar. Bu yüzden ikisi sırayla hata verse de her biri bir kez yazılır. Edit veya Write çağrısının kendisi başarısız olursa hata size olduğu gibi ulaşır. Mod bu durumda satır yazmaz.
- Gate komutun metnini okur. `git commit` komutunu gizleyen bir script ya da alias ile yapılan commit durdurulmaz.
- Yalnız session'ın repository'sinde çalışan tek ve düz bir `git commit` komutu index'e göre daraltılır. `-a`, `-i`, `-o`, `-p`, `--pathspec-from-file` veya pathspec verilen bir commit, index'te henüz olmayan dosyaları da commit eder. Zincirlenmiş bir komut (`git add x && git commit`) commit'ten önce dosya ekler. Bu yüzden önceden okunan index, commit'in kullandığı index değildir. `-C`, `--git-dir`, `--work-tree`, `GIT_DIR` veya `GIT_INDEX_FILE` ile çalışan bir commit başka bir index kullanır. Bu commit'lerde açık sorunların hepsi geçerlidir. Deny metni modele önce dosyaları stage etmesini, sonra `git commit` komutunu tek başına çalıştırmasını söyler.
- Kendi `--dry-run`, `--help` veya `-h` seçeneğiyle çalışan bir `git commit`, `git push` ya da `git merge` komutu `deny` modunda da çalışır, çünkü hiçbir şeyi değiştirmez. Bu kural yalnız komut tek bir git çağrısıysa geçerlidir. Aynı kelime zincirlenmiş bir komutta, tırnak içindeki bir mesajda, bir seçeneğin değeri olarak veya `--` işaretinden sonra yazılırsa gate açılmaz.
- Index, session'ın kendi dizinindeki repository'den okunur. Başka bir repository'deki bir workflow'un sorunu bu index ile eşleşmez. Bu yüzden böyle bir commit çalışır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
