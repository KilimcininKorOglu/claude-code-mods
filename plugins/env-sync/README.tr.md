# env-sync

![](.claude-plugin/icon.png)

Model koda `process.env.STRIPE_KEY` ekler ve commit eder. Ancak `.env.example` dosyası bu değişkeni hâlâ içermez. Repository'yi clone'layan bir sonraki kişi uygulamayı başlatır ve ödemelerin neden çalışmadığını anlamaz. Bu mod her commit'i kontrol eder. Modelin çalıştırdığı her `git commit` komutundan sonra commit'in eklediği satırları okur. Referans dosyasında listelenmeyen env değişkenleri commit'in sonucuna eklenir. Commit'in kendisi hiçbir zaman durdurulmaz.

## Ne yapar

1. Mod Bash tool'unu izler. `git commit` çalıştıran komutlar kontrol edilir. `git -C <dizin> commit`, önünde git'in global seçenekleri olan biçimler ve tırnak, backquote ya da bash'in kurduğu bir kelime içindeki commit'ler de kontrol edilir (`bash -c "git commit"`, `g"i"t commit`). Kontrol git'i gate ile aynı üç şekilde okur. `--dry-run`, `--help` ya da commit'in yalnızca adını geçiren bir metin de okunur, ama bir şey söylemez, çünkü `HEAD` ilerlemez.
2. Komut çalışmadan önce mod, commit'in çalışabileceği bütün dizinleri listeler. Liste session'ın diziniyle başlar. Metindeki her `cd`, `pushd` ve commit'in `git -C` değeri, listedeki her dizinden yeni bir dizine götürür ve bu dizin de listeye eklenir. Mod bunları metindeki sırayla uygular. Tırnak, backquote ve `eval` içindekiler de okunur. Bir `cd` yalnızca bash'in komut adı okuduğu yerde sayılır: `git add ci/cd` ve `echo cd` dizin değiştirmez. Her dizin kelimesi bash'in okuduğu gibi okunur (`"my dir"/sub`, `my\ dir`, `~/app`). Yalın bir `cd` home dizinine gider. Shell'in hangi `cd` komutunu nerede çalıştıracağı metinden anlaşılmaz (subshell, `$(...)`, heredoc, bir `if` dalı). Bu yüzden mod her `cd` komutunu izler ve shell'in commit yaptığı dizin her zaman listede olur. Mod listedeki her dizinin repository'sini ve `HEAD` değerini kaydeder. Henüz olmayan bir dizin, üstündeki ilk mevcut dizinden okunur. Böylece komutun bir repository içinde oluşturduğu dizin o repository'ye ait sayılır. Dizin henüz bir repository değilse bu bir hata sayılmaz, çünkü komut onu oluşturabilir.
3. Komuttan sonra mod listedeki her dizini git'e tekrar sorar. Başarısız olan bir komuttan sonra da sorar, çünkü commit'ten sonraki bir adım başarısız olmuş olabilir (`git commit -m x && npm test`). `HEAD` değeri değişen her repository'de komutun yaptığı commit'leri git'in reflog'u gösterir. Bunların hepsi kontrol edilir: bir komuttaki iki commit ve iki repository'deki commit'ler. Tek başına bir checkout, pull ya da clone commit sayılmaz. Reflog tutmayan bir repository'de `HEAD`'in geldiği commit kontrol edilir. Değişen her dosya, en yakın referans dosyasına göre kontrol edilir. Mod önce dosyanın kendi dizinine, sonra repository köküne kadar üstteki dizinlere bakar. Bir dizinde şu adlardan ilk bulunan geçerlidir: `.env.example`, `.env.sample`, `.env.dist`, `.env.template`, `.env.local.example`. Kendi referans dosyası olan bir monorepo paketi yalnızca o dosyaya göre kontrol edilir. Bu yüzden sadece kökteki dosyada listelenen bir değişken o pakette eksik sayılır. Köke kadar hiçbir referans dosyası bulunmayan bir dosya kontrol edilmez.
4. Mod eklenen satırları `git show` ile okur. Sizin diff ve log ayarlarınız bunu değiştirmez. Satırlarda şu env okumalarını arar:

   | Dil                    | Okumalar                                                                                                                                |
   |------------------------|-----------------------------------------------------------------------------------------------------------------------------------------|
   | JavaScript, TypeScript | `process.env.X`, `process.env['X']`, `const { X } = process.env`, aynı üç biçim `Bun.env` ve `import.meta.env` ile, `Deno.env.get('X')` |
   | Python                 | `os.getenv('X')`, `os.environ['X']`, `os.environ.get('X')`, `getenv('X')`, `environ['X']`, `environ.get('X')`                           |
   | Go                     | `os.Getenv("X")`, `os.LookupEnv("X")`                                                                                                   |
   | PHP, Laravel           | `env('X')`, `getenv('X')`, `$_ENV['X']`, `$_SERVER['X']`                                                                                |
   | Rust                   | `std::env::var("X")`, `env::var("X")`, `env::var_os("X")`                                                                               |
   | Ruby                   | `ENV['X']`, `ENV.fetch('X')`                                                                                                            |
   | Java, Kotlin           | `System.getenv("X")`, `System.getenv().get("X")`                                                                                        |

   Değişken adı büyük harflerden oluşur (`[A-Z][A-Z0-9_]*`). Şu adlar atlanır, çünkü hiçbir proje onları belgelemez:

   - `NODE_ENV`, `CI` ve sistemin koyduğu değişkenler: `HOME`, `PATH`, `USER`, `LOGNAME`, `PWD`, `SHELL`, `TMPDIR`, `TERM`, `COLUMNS`, `EDITOR`, `PAGER`, `LANG`, `LC_*`, Windows'ta `COMPUTERNAME`, `USERNAME`, `USERPROFILE`, `APPDATA`, `TEMP`, `TMP` ve benzerleri;
   - GitHub Actions'ın varsayılan değişkenleri (`GITHUB_SHA`, `RUNNER_TEMP` ve listesindeki diğerleri), ancak `GITHUB_TOKEN` atlanmaz;
   - `import.meta.env` üzerindeki `MODE`, `BASE_URL`, `PROD`, `DEV`, `SSR` ve `SITE`, çünkü bunları Vite ve Astro kendisi koyar;
   - web sunucusunun `$_SERVER` ve WSGI `environ` içine koyduğu request değerleri: `HTTP_*`, `REQUEST_*`, `SERVER_*` ve benzerleri, ayrıca ön eki olmayan `HTTPS`, `AUTH_TYPE` ve `UNIQUE_ID`.

   Değişkene değer veren ya da onu silen bir satır (`process.env.X = '1'`, `delete process.env.X`) okuma sayılmaz. Tamamı yorum olan bir satır da hiçbir şey okumaz. Düz metin dosyalarının (`.md`, `.txt`, `.rst` ve benzerleri) ve `.github/` altındaki dosyaların satırları okunmaz, çünkü bir workflow kendi adımlarının değişkenlerini kendisi verir.
5. Referans dosyasında `X=`, `export X=` ya da yorum satırı olarak `# X=` varsa değişken listelenmiş sayılır. Diğer değişkenler için model, commit'in sonucunun hemen ardından şu notu okur:

       env-sync: this commit reads env variables .env.example lacks: STRIPE_KEY (src/pay.ts:12) · REDIS_URL (app/cache.py:4). Add them to .env.example with a placeholder value, never a real secret.

   Her değişken her referans dosyası için bir kez, eklendiği ilk satırla birlikte yazılır. Her referans dosyası için en fazla 10 değişken adıyla yazılır. Geri kalanı sayı olarak verilir. Birden fazla referans dosyasında eksik değişken varsa model her dosya için ayrı bir not okur.
6. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satırda talimat yoktur, sadece değişkenler vardır:

       env-sync: env variables .env.example lacks: STRIPE_KEY (src/pay.ts:12) · REDIS_URL (app/cache.py:4)

   Birden fazla referans dosyası aynı satırda yazılır:

       env-sync: env variables apps/web/.env.example lacks: STRIPE_KEY (apps/web/src/pay.ts:12); .env.example lacks: REDIS_URL (app/cache.py:4)

   Not ve satır ayrı kanallardan gider. Model satırı görmez, siz de notu görmezsiniz.
7. [sidebar](../sidebar) açıksa değişkenler transcript yerine sidebar'ın stream'ine yazılır. Her değişken için bir satır yazılır ve transcript temiz kalır. Değişkenin adı kırmızı, okunduğu yer gri renktedir. Birden fazla referans dosyası varsa satır, değişkenin eksik olduğu dosyayı da yazar. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar yoksa satır yukarıdaki gibi transcript'e yazılır.
8. Mod sorunu bellekteki eski bir cevaba göre tutmaz. Her ölçüm iki kaynağı da yeniden okur ve en yakın referans dosyasını yeniden arar. Ölçüm, sonraki her commit'ten sonra ve korunan bir git komutundan önce yapılır. Bu yüzden sorun iki yoldan kapanır:

   - Referans dosyası artık değişkeni listeler.
   - Eklenen satırlarında değişkeni okuyan dosya artık değişkeni okumaz. Bunun nedeni kodun değişmesi ya da geri alınmasıdır. Silinen bir dosya da hiçbir şey okumaz. Commit okumayı aynı referans dosyasına bağlı başka bir dosyaya taşıdıysa (örneğin dosyanın adı değiştiyse) sorun açık kalır ve o dosyayı gösterir.

   Çözülen bir değişken sorundan hemen çıkarılır. Hiçbir değişken kalmayınca kayıt silinir. Yeşil bir kayıt nedeni söyler:

       env-sync: .env.example now lists the variables it lacked: STRIPE_KEY · REDIS_URL
       env-sync: the code no longer reads: STRIPE_KEY

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü sorun modelin kendi yaptığı işle kapanmıştır. Bir not, modelin az önce yaptığı işi sadece tekrarlardı. Yerinde duran ancak okunamayan bir dosya, değişkeni açık tutar, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz.

   Her repository kendi sorununu tutar. Her sorun, shell sonradan nereye giderse gitsin, geldiği repository'de ölçülür. Başka bir repository'ye giden bir `cd` sorunu kapatmaz ve onu orada ölçmez. Her repository'nin sidebar'da ayrı bir bölümü vardır. Bu yüzden bir repository'nin sorunu kapanınca diğerinin kaydı yerinde kalır. İki referans dosyasında birden eksik olan bir ad iki kez açık sayılır. Onu bir dosyaya eklemek diğerini kapatmaz. Her metin, session'ın başladığı repository'deki bir referans dosyasını kökten başlayan yoluyla yazar (`.env.example`, `apps/web/.env.example`). Başka bir repository'nin referans dosyası tam yoluyla yazılır (`/Users/you/lib/.env.example`). Böylece ne siz ne de model değişkeni yanlış dosyaya eklersiniz.
9. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele gönderilir. Her referans dosyası için bir not gider:

       env-sync: .env.example still lacks 1 env variable(s) the code reads: STRIPE_KEY (src/pay.ts). Add them to .env.example with a placeholder value, or take the reads out.

   Notlar her prompt için değil, her turn için bir kez gönderilir. Bu notlar olmasaydı model sorunu sadece commit anında bir kez duyardı. Sonra onu unuturdu ve sorun pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir. Turn bittikten sonra mod kapatıldıysa hiçbir not gönderilmez.
10. `deny` modunda herhangi bir repository'de bir sorun açık kaldığı sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur. Mod bir komutu durdurmadan önce bütün sorunları yeniden ölçer. Böylece değişkenleri ekleyen ya da okumaları kaldıran bir commit gate'i otomatik olarak açar. Mod her commit'i, push'u ve merge'ü aynı şekilde durdurur. Şunlar da durdurulur: `git add x && git commit`, bir `--dry-run` ya da `--help`, tırnak içinde ya da ters eğik çizgiden sonra yazılan bir git çağrısı (`bash -c "git push"`, `\git commit`) ve dizinini modun okuyamadığı bir komut (`cd $D && git commit`). Bunları birbirinden ayırmak için komutu shell gibi okumak gerekir. Tırnaklar, backquote'lar ve ters eğik çizgiler böyle bir çağrıyı her seferinde gerçek bir commit'e çevirdi. Ölçüm yapamayan bir gate de komutu durdurur, örneğin store okunamadığında:

        stopped: the gate could not measure the open variables (<neden>). Run the command again; there is no way around this gate.

    Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/env-sync mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Bir git hatası sarı bir kayıt olarak yazılır (sidebar kapalıysa transcript'e). Kayıt, farklı bir hata gelene kadar sadece bir kez yazılır. Commit'in sonucu değiştirilmez. Bir repository'de git veya referans dosyası hata verirse bu, diğer repository'leri etkilemez. Komut birkaç repository'de commit yaptıysa diğer her repository yine kendi notunu alır. Git'in komuttan önce okuyamadığı bir repository o commit için not almaz. Önceki HEAD bilinmediği için eski bir commit bu komutun commit'i sanılabilirdi. Turn sonunda diğer repository'ler yine ölçülür ve kapanır. Ölçülemeyen bir sorun açık kalır ve notu bir sonraki prompt'la yine modele gider. Modun bir adımı başarısız olursa (session başlangıcı, turn sonu, bir prompt) olay, mod hiç yokmuş gibi devam eder. Tek bir satır adımın adını yazar, örneğin `the turn end step failed, ...`. Bu satır, adım başka bir şekilde başarısız olana kadar bir kez yazılır. Bu satır da sarı bir kayıttır (sidebar kapalıysa transcript'e yazılır).

Canlı testte `.env.example` dosyası sadece `DB_URL` değişkenini listeleyen bir repository kullanıldı. Model bir dosyaya `process.env.STRIPE_KEY` ekledi, commit etti ve notu kelimesi kelimesine aktardı.

## Komut

    /env-sync                 açık mı kapalı mı, mod ve her referans dosyasında hâlâ eksik olan değişkenler
    /env-sync on | off        varsayılan açık
    /env-sync mode note       sadece not verir; varsayılan
    /env-sync mode deny       bir değişken eksik kaldığı sürece commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install env-sync@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=env-sync}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.env.get (via beforeCommit), $.fs.exists (via referenceIn, standingDir, stillRead), $.fs.read (via listedIn, stillRead), $.process.run (via git, homeRootOf, repoAt), $.session.cwd (via beforeCommit), $.session.root (via grouped, repoAt, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L2: mod process çalıştırır.

    1. Okur:         Bash komutunun metnini; içindeki bir `~` için HOME değişkenini; değişen her dosyanın üstündeki en yakın referans dosyasını, hiçbir zaman repository kökünün üstüne çıkmadan; açık bir sorunun geldiği her dosyayı yeniden, kendi repository'sinde, turn sonunda da; git ile commit'in eklediği satırları
    2. Çalıştırır:   argv ile salt okunur git rev-parse, git reflog ve git show: `git commit` geçen bir komutta listedeki her dizin için komuttan önce ve sonra birer rev-parse, sonra commit yapılan her repository'de birer reflog ve show, kökte referans dosyası yoksa önce değişen dosyaların adları için bir show daha; session başında bir kez git rev-parse; turn sonunda ve gate'te hiçbir şey çalıştırmaz
    3. Gönderir:     commit'in sonucundan sonra modele her referans dosyası için bir not; sorunu açık kalan her referans dosyası için bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: dizin komutun metninden gelir ve git'e hiçbir zaman bir shell üzerinden değil, sadece çalışma dizini olarak verilir; not sadece değişken adlarını yazar, .env.example içindeki hiçbir değeri yazmaz

## Sınırlar

- Bir config katmanı ile okunan bir değişken (Laravel `config('x')`, bir settings sınıfı, `dotenv` şema dosyaları) fark edilmez. Çalışma anında oluşturulan bir ad (`process.env[name]`) ve birkaç satıra yazılmış bir `const { ... } = process.env` da fark edilmez.
- Referans dosyası diskten okunur. Git'in yok saydığı bir dosya da okunur. Bu yüzden yok sayılan bir `apps/web/.env.template`, kökteki commit edilmiş `.env.example` dosyasından önce gelir.
- Mod, ortak bir paketi hangi uygulamanın yüklediğini bilmez. `packages/db` içinde okunan ve sadece `apps/web/.env.example` dosyasında listelenen bir değişken, `packages/db` dizininin üstündeki en yakın referans dosyasında eksik sayılır. Böyle bir dosya yoksa değişken kontrol edilmez.
- Mod komutu metin olarak okur. Gate metni üç şekilde okur: yazıldığı gibi, tırnaklar ve ters eğik çizgiler çıkarılmış olarak ve her tırnak içindeki parçayı ayrı bir komut olarak. Ancak shell'in çalışma anında oluşturduğu bir ad (`$g commit`, `$(...)`), bir script ve bir git alias'ı (`git ci`) fark edilmez ve gate'ten geçer. Commit'ten sonraki kontrol de bunları görmez.
- Dizinini shell'in önce değiştirdiği bir `cd` ya da `git -C` (`cd $D`, `cd ~other/x`, `cd pkg-*`, `cd {a,b}`, bir backquote) moda gerçek dizini vermez. Bu commit kontrol edilmez ve sarı satır bu kelimeyi gösterir, örneğin `the commit's directory is not known: cd $D`. Tek tırnak içindeki bir kelime olduğu gibi okunur. Böyle bir `cd`'den sonra commit'in yalnızca adını geçiren bir metin (`cd $D && echo "git commit"`) de aynı sarı satırı yazar, çünkü bu metin bir commit'ten ayırt edilemez. Commit çalıştırmayan tırnaklı bir metindeki (commit mesajı, `echo`) böyle bir kelime dizin olarak okunmaz.
- 16'dan fazla dizin adı geçen bir komut kontrol edilmez ve sarı satır `the command names more than 16 directories` der.
- `--git-dir`, `--work-tree`, `GIT_DIR=` ya da `GIT_WORK_TREE=` ile başka bir repository'ye gönderilen commit kontrol edilmez. Sarı satır `git --git-dir or --work-tree` ya da `GIT_DIR` der. Yalnızca tırnakları çıkarılmış metinde görünen bir `-C` (`g"i"t -C sub commit`) da kontrol edilmez. Sarı satır `git -C in quoted words` der.
- Metinde olmayan bir `cd` görülmez. Örneğin `source`, bir script, bir shell fonksiyonu, bir alias ya da bir değişkenin `eval` ile çalıştırılması. Böyle bir `cd`'den sonra başka bir repository'de yapılan commit kontrol edilmez. Shell'in birden çok kez çalıştırdığı bir `cd` (bir döngüde ya da iki kez çağrılan bir fonksiyonda) bir kez izlenir.
- Sorun diskteki dosyalara göre ölçülür. Kendi komutunun hemen ayrıldığı bir commit (`git commit -m x && git switch main`), yalnızca öbür branch'in dosyaları da değişkeni okuyorsa bildirilir. `HEAD` komutun başladığı commit'e dönerse hiç bildirilmez.
- Bir merge commit'inin birleşik diff'i okunmaz.
- Bir commit'in gösterilen dosyaları 4 MiB'ı aşarsa commit kontrol edilmez. Sarı satır `git's answer is too long to read whole` der. Yalnızca değişen satırları bir değişken okuyabilecek dosyalar gösterilir. Bu yüzden büyük bir lockfile bu sınıra sayılmaz.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/env-sync mode note` ile siz kapatırsınız.
- Sorunlar pencerenin belleğinde durur. `/clear`, resume ve `/branch` sonrasında da kalırlar, çünkü değişken hâlâ eksiktir. Yeniden başlatma ya da hook'ların yeniden yüklenmesi onları siler. Değişkenleri okuyan bir sonraki commit onları yeniden gösterir.
- Sorun, commit'in değişkeni okuduğu dosyaya göre ölçülür. Başka bir dosyaya taşınan bir okuma, bu taşıma commit edilene kadar kaldırılmış sayılır. Okumayı başka bir dosyaya ekleyen commit de onu yeniden gösterir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
