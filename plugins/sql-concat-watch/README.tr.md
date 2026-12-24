# sql-concat-watch

![](.claude-plugin/icon.png)

Model `` db.query(`SELECT * FROM users WHERE id = ${id}`) `` yazar. Sorgu testte çalışır, ancak koda bir SQL injection açığı girer. Bu mod, bir düzenleme query parameter kullanmak yerine string'leri birleştirerek SQL oluşturduğunda bunu modele söyler. Not, Edit çağrısının sonucuyla birlikte gelir ve her satırı gösterir. Böylece model sorguyu aynı turn'de yeniden yazar. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda bir dosya hâlâ SQL birleştirdiği sürece commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Bir kaynak dosyada (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.py`, `.php`, `.go`, `.rb`, `.java`, `.kt`, `.cs`, `.rs`) başarılı bir çağrıdan sonra düzenlemenin eklediği satırlar okunur: `new_string` içinde olup `old_string` içinde olmayan satırlar ya da bir Write çağrısının bütün satırları. Tool'un yazmayıp incelemeye bıraktığı bir düzenleme okunmaz.
2. Bir satır, SQL içeriyorsa ve bu SQL'e bir değer birleştiriyorsa sayılır:

   | SQL                                                                                                                           | Birleştirme                                                         |
   |-------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------|
   | Büyük harfli `SELECT … FROM`, `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `WHERE`, `VALUES`, `ORDER BY`, `GROUP BY`, `JOIN` | `"…" + x` ve `x + "…"` (JS, Java, Go, C#, Kotlin)                   |
   | Herhangi bir harf biçimiyle `select *` ya da `select a, b from`, `insert into t (`, `delete from t where`, `update t set a =` | Python f-string'leri, `%` ve `.format(`                             |
   |                                                                                                                               | PHP `"… $var"` ve `"…" . $var`, Kotlin `"… $var"`                   |
   |                                                                                                                               | C# `$"… {x}"`, Ruby `"… #{x}"`                                      |
   |                                                                                                                               | `fmt.Sprintf(`, `String.format(`, `format!(`                        |
   |                                                                                                                               | `${…}` içeren bir template literal, birden çok satıra yayılanlar da |

   Değerleri parameter olarak geçen tag'li bir template literal'e dokunulmaz. Tag'in bir type argument'ı olsa da sonuç aynıdır: `` sql`…` ``, `` sql<User[]>`…` ``, `` Prisma.sql`…` ``, `` prisma.$queryRaw`…` ``, `` $executeRaw`…` ``. `$queryRawUnsafe` böyle bir tag değildir. Yorum satırları ve İngilizce düz metin (`"select a file from the list: " + name`) sayılmaz.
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
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone), $.fs.read (via fileText), $.fs.stat (via landedPath), $.process.run (via isCommittable, shownRootOf), $.session.root (via noteFor, shownRootOf), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2: mod repository kökünü bulmak için git çalıştırır.

    1. Okur:         her Edit ve Write çağrısının metnini; Bash komutunun metnini; SQL birleştiren bir Edit çağrısından sonra satır numaraları için düzenlenen dosyayı ve dizininin gerçek path'ini; bir sorun açık kaldığı sürece açık her dosyayı yeniden
    2. Çalıştırır:   git rev-parse --show-toplevel; path'leri repository köküne göre göstermek için session başında bir kez, deny modunda korunan bir git komutundan önce açık her dosyanın dizininde birer kez
    3. Gönderir:     SQL birleştiren bir düzenlemeden sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: düzenlenen metin sadece regular expression'larla karşılaştırılır ve dosya:satır olarak yazılır, hiçbir zaman çalıştırılmaz

## Sınırlar

- Kontrol bir parser ile değil, regular expression'larla satır satır yapılır. Template literal dışında SQL ve birleştirilen değer aynı satırda olmalıdır. Template literal içinde `SELECT` ve `FROM` aynı satırda olmalıdır. Metin yukarıdaki tablodan başka bir biçim de içeriyorsa, örneğin `WHERE`, bu şart aranmaz. Şunlar fark edilmez: birden çok satıra yayılan bir Python `f"""…"""` string'i, bir heredoc, satırlara yayılan bir string, bir sonraki satırın başındaki `+` ya da `%`, string'i bir sonraki satırda başlayan bir `fmt.Sprintf(`, `String.format(` ya da `format!(`. PHP'nin `sprintf(` ve C#'ın `string.Format(` ile `$@"…"` biçimleri de fark edilmez.
- Bir Edit sadece kendi metniyle okunur. Bu yüzden bir template literal'in içindeki tek bir satırı (`WHERE id = ${id}`) değiştiren Edit fark edilmez. Bir değişkende birden çok ifadeyle oluşturulan bir sorgu da (`q = "SELECT …"; q += id`) fark edilmez.
- SQL içeren bir satırdaki her birleştirme sayılır. Bu yüzden bazı güvenli satırlar da gösterilir: sorgunun yanında bir değer birleştiren satır (bir `LIKE ?` için `["%" + q + "%"]`), başka bir string'in, bir blok yorumunun ya da bir docstring'in içindeki SQL metni, kodun ardından gelen bir yorum.
- Parameter kullanılamayan bir yere birleştirilen değer de gösterilir: bir tablo ya da sütun adı, bir placeholder listesi (`IN (${placeholders})`). `deny` modunda bu satır da diğer sorunlar gibi commit'i durdurur. Bu durumda gate'i sadece siz `/sql-concat-watch mode note` ile açabilirsiniz.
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
