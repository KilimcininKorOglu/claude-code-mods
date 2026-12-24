# config-parse

![](.claude-plugin/icon.png)

`package.json` dosyasında unutulan bir virgül ya da bir YAML dosyasında kayan bir girinti, yapıldığı anda hiçbir sorun çıkarmaz. Hata bir sonraki build'de ya da bir servis açılmadığında fark edilir. Bu çoğu zaman hatayı yapan düzenlemeden çok sonra olur. Bu mod, bir Edit ya da Write çağrısının değiştirdiği her JSON, YAML, TOML ya da `.env` dosyasını hemen parse eder. Bir parse hatası varsa modele bunu o anda söyler.

## Ne yapar

1. Engine'in çalıştırdığı her Edit ya da Write çağrısından sonra mod dosyanın path'ine bakar. `.json`, `.jsonc`, `.yml`, `.yaml`, `.toml`, `.env` ya da `.env.<ad>` dosyaları parse edilir. Diğer dosyalara dokunulmaz. Bazı dosyaları kendi aracı yorumlu JSON olarak okur. Bu dosyalarda `//` ve `/* */` yorumlarına ve sondaki virgüllere izin verilir: `.jsonc`, `tsconfig.json`, `tsconfig.*.json`, `tsconfig-*.json` ve aynı adların `jsconfig` ile başlayanları, `devcontainer.json`, `babel.config.json`, `.babelrc.json`, `.eslintrc.json`, `typedoc.json`, adı `language-configuration.json`, `icon-theme.json` ya da `color-theme.json` ile biten dosyalar ve doğrudan `.vscode/` içinde duran her `.json` dosyası. `.eslintrc.json` dosyasında sondaki virgül yine sorun sayılır, çünkü ESLint onu kabul etmez. Diğer bütün JSON dosyaları katı kurallarla parse edilir. Bir Helm chart'ının `templates/` dizinindeki dosyalar parse edilmez (o dizinin yanında bir `Chart.yaml` durur), çünkü bu dosyalar Helm onları render edene kadar YAML değildir.
2. JSON dosyalarını mod kendisi parse eder. `.env` dosyası satır satır okunur. Boş olmayan, yorum olmayan, `KEY=value` biçiminde olmayan ve tek başına bir `KEY` olmayan bir satır sorun olarak gösterilir. Satır numarası da yazılır. Satırın başındaki `export` kabul edilir. Bir key harf, rakam, `_`, `.` ve `-` içerebilir. Tırnak içindeki bir değer birden çok satıra yayılabilir. Dosya bitene kadar kapanmayan bir tırnak da sorun olarak gösterilir. Bu dosyaların başındaki bir byte order mark (BOM) hata sayılmaz.
3. YAML ve TOML dosyalarını `python3` parse eder. Güvenli bir loader ile `yaml.load_all` ve `tomllib.loads` kullanılır. Dosya path'i tek bir argv öğesi olarak verilir. `---` ile ayrılmış bir akıştaki her doküman okunur. `!Ref` ya da `!vault` gibi uygulama tag'leri de kabul edilir, çünkü ikisi de geçerli YAML'dır. Düz bir değer başka bir türe çevrilmez. Bu yüzden `2026-13-45` bir metindir ve hata değildir. Python ya da modül yoksa o dosya türü session boyunca atlanır. Bu durum tek bir satırla gösterilir. Python dosyayı parse etmeden biterse (durdurulduysa ya da dosya açılamadıysa) hiçbir sorun açılmaz ve kapanmaz. Siz `YAML file <path> was not checked: <neden>` satırını görürsünüz.
4. Parse edilemeyen bir dosya iki kanaldan gösterilir. Model, dosyanın adını ve hatayı içeren bir `context` notu alır. Siz [sidebar](../sidebar) stream'inde kırmızı bir kayıt görürsünüz: önce dosya, ardından hata. Parser'ın verdiği konum (örneğin `line 2` ya da `(line 3, column 5)`) sarı renktedir. Sidebar kapalıysa bir transcript satırı görürsünüz. Dosyanın path'i, session'ın başladığı git repository'sinin köküne göre yazılır. Repository dışında path, session'ın dizinine göre yazılır. Bu kök dizin session'ın başladığı dizinden alınır. Bu yüzden Bash'te çalışan bir `cd` komutu ve ondan sonraki bir yeniden yükleme onu değiştirmez. Mod önce dosyanın dizinini gerçek path'ine çevirir. Bu yüzden `/tmp/x/a.json` ve `/private/tmp/x/a.json` tek bir dosyadır ve tek bir sorun açar. Modun bir adımı başarısız olursa bu da aynı yere sarı tek bir satır olarak yazılır. Kontrol edilmeyen dosyalar için 3. adımda anlatılan satırlar her zaman transcript'e yazılır.
5. Sonraki bir düzenleme aynı dosyayı yeniden parse edilebilir hâle getirirse mevcut kayıt silinir. Yerine bunu söyleyen yeşil bir satır yazılır. Bu satırı sadece siz görürsünüz, çünkü dosyayı model kendisi düzeltmiştir. Sorunu açıkken silinen bir dosyanın sorunu da bir sonraki ölçümde aynı şekilde kapanır: `<dosya> is gone, and its parse error with it`. `Chart.yaml` dosyasından önce yazılan bir Helm template'inin sorunu, chart yazılınca `<dosya> is a Helm template, so it is not parsed` satırıyla kapanır. Yerinde duran ama okunamayan bir dosyanın sorunu açık kalır.
6. Mod hiçbir düzenlemeyi reddetmez. Dosya önce yazılır, ardından okunur.
7. Modelin kapatmadığı bir sorun her main loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       config-parse: 1 file(s) still do not parse: package.json. Fix them.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Başka bir mod prompt'u durdurursa not ondan sonraki prompt ile gider. Mod kapalıyken biten bir turn not göndermez. Bu not olmasaydı sorun sadece düzenleme anında bir kez gösterilirdi. Sonra pane'de kalırdı ve model onu unuturdu. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.
8. `deny` modunda bir dosya parse edilemediği sürece her `git commit`, `git push` ve `git merge` komutu da durdurulur. Mod bir komutu durdurmadan önce açık bütün dosyaları yeniden parse eder. Model dosyaları düzelttiyse komut otomatik olarak çalışır. Bozuk dosyaların hiçbirini içermeyen bir commit de durdurulur. Sadece bilgi isteyen bir çağrı da (`--dry-run`, `-h`, `--help`) durdurulur. Hiçbir git repository'sinin içinde olmayan bir dosya, örneğin `/tmp` altındaki bir deneme dosyası, hiçbir commit'e giremez. Bu yüzden hiçbir commit'i durdurmaz. Sorunu yine size ve modele gösterilir. Bu gate'i atlamanın bir yolu yoktur. Tırnak, ters tırnak ya da ters bölü işaretinden sonra gelen `git` de durdurulur (`bash -c "git commit"`, `` `git push` ``, `\git merge`). Metninde sadece `git commit` geçen bir komut da durdurulur, örneğin `echo "git commit"`. Bash tırnakları ve ters bölüleri kaldırdıktan sonra `git commit` olarak çalışan bir yazım da durdurulur: `git "commit"`, `g"i"t push`, `git c\ommit` ve ters bölüyle biten satırın ardından gelen `commit`. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Canlı testte sonunda fazladan bir virgül olan bir JSON dosyası için not gönderildi (`Property name must be a string literal`). `a: 1: 2` ile bozulan bir YAML dosyası için python hatası gösterildi. Ardından yapılan `a: 1` Write çağrısı sorunu `parses as YAML again` ile kapattı.

## Komut

    /config-parse                 açık mı kapalı mı, mod ve parse edilemeyen dosyalar
    /config-parse on | off        varsayılan açık
    /config-parse mode note       sadece not verir; varsayılan
    /config-parse mode deny       bir dosya parse edilemediği sürece commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install config-parse@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. YAML kontrolü için `python3` ve PyYAML yükleyin (`python3 -m pip install pyyaml`). TOML için standart kütüphanesinde `tomllib` olan bir python3 yeterlidir. Bunlar yoksa bu iki dosya türü atlanır. JSON ve `.env` kontrolleri yine çalışır.
2. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=config-parse}, tool.call{tool=Edit}, tool.call{tool=Write}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone, isTemplate), $.fs.read (via fileText), $.fs.stat (via landedPath), $.process.run (via isCommittable, pythonCheck, shownRootOf), $.session.root (via editedFile, startSteps), $.sidebar.clear (via closeOne), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via noteSkip, toPerson)

Reach L2: mod dosya okur ve bir process çalıştırır.

    1. Okur:         her Edit ve Write çağrısının path'ini, düzenlenen her yapılandırma dosyasının dizininin gerçek path'ini, o path'teki bir templates dizininin yanında Chart.yaml olup olmadığını, her Bash çağrısının komutunu, düzenlenen JSON ve .env dosyalarının metnini; turn sonunda açık her dosyayı yeniden
    2. Çalıştırır:   YAML ve TOML dosyaları için argv ile python3 -c; git rev-parse --show-toplevel, dosyaları repository köküne göre göstermek için session başında bir kez, deny modunda korunan bir git komutundan önce açık her dosyanın dizininde birer kez
    3. Gönderir:     modele dosya adını ve parse hatasını; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: path tool çağrısından gelir ve python'a hiçbir zaman bir shell üzerinden değil, tek bir argv öğesi olarak verilir; python programı sabit bir metindir ve sys.argv[1] değerini okur; Bash komutu sadece git commit, push ve merge ile karşılaştırılır ve mod onu hiçbir zaman çalıştırmaz

## Sınırlar

- Kontrol yazma işleminden sonra çalışır. Bu yüzden bozuk dosya, bir sonraki düzenleme onu düzeltene kadar diskte kalır. Hiçbir düzenleme reddedilmez. `deny` modunda sadece commit, push ve merge durdurulur.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/config-parse mode note` ile siz kapatırsınız.
- Gate'in kendisi hata verirse ya da hook'un süresi dolarsa, açık bir bulgu varken komut `deny` modunda `stopped: the gate could not measure the open files (<neden>)` metniyle durdurulur. Komut yeniden çalıştırılınca ölçüm tekrarlanır. Gate son açık bulguyu kapattıktan sonra süresi dolarsa komut çalışır, çünkü durdurmak için bir bulgu kalmamıştır. Git, açık bir dosyanın bir repository içinde olup olmadığını söyleyemezse dosya sayılır ve size bunu anlatan bir satır gösterilir.
- `deny` modunda bir repository'deki dosya bozuk kaldığı sürece hiçbir commit, push veya merge çalışmaz. Bozuk dosyayı içermeyen ya da git'ten sadece bilgi isteyen bir komut da durdurulur. Bu komutları ayırt etmek için komutu shell'in okuduğu gibi okumak gerekir. Süslü parantez, glob, `$X`, backquote ve backslash, böyle bir komutu her seferinde gerçek bir commit'e çevirdi.
- Gate yalnızca komutun metnini okur. Bu yüzden shell'in çalışırken kurduğu bir adı (`$g commit`, `$(...)`, kurulmuş metni çalıştıran `eval`), bir script dosyasını ve bir git alias'ını (`git ci`) görmez.
- Kendisi bir link olan yapılandırma dosyası kendi adını korur. Bu yüzden link üzerinden yapılan düzenleme ile link'in gösterdiği dosyanın düzenlenmesi iki ayrı sorun açar.
- Açık bir sorun `/clear`, resume ve fork sonrasında da açık kalır, çünkü dosya hâlâ bozuktur. Hook'lar yeniden yüklenince ya da yeni bir process başlayınca sorun unutulur. Dosya bir sonraki düzenlemede yeniden kontrol edilir.
- `.env` satırının sadece biçimi kontrol edilir. Yanlış bir değer ya da tekrarlanan bir key sorun sayılmaz. Shell'in kabul etmediği bir key de (`my-key`, `2FA`) sorun sayılmaz, çünkü python-dotenv ve Compose onu kabul eder. Ters eğik çizgi, shell'de olduğu gibi yalnızca çift tırnak içinde sonraki karakteri kaçırır.
- Tekrarlanan bir key içeren YAML dosyası sorun sayılmaz, çünkü PyYAML son değeri kullanır. Kendisi bir map ya da liste olan bir key ise sorundur, çünkü PyYAML onu oluşturamaz. Tırnaksız yazılan `{{ value }}` de böyle bir key olarak okunur.
- `Chart.yaml` dosyasından önce yazılan bir Helm template'i modele bozuk olarak bildirilir. Dosyanın template olduğunu söyleyen sonraki satırı sadece siz görürsünüz.
- Mod template olarak sadece Helm chart'larının template'lerini tanır. Başka bir aracın `.yml`, `.json` ya da `.toml` adıyla kaydedilen template'i bozuk olarak gösterilir, örneğin `{% if %}` içeren bir Jinja dosyası.
- Bir sorun açıkken python onu artık ölçemiyorsa (örneğin PyYAML kaldırıldıysa) sorun, python dosyayı yeniden parse edene kadar açık kalır.
- Yorumlu bir JSON dosyası, modun tanımadığı bir adla kaydedilmişse bozuk olarak gösterilir. Bu, 1. maddedeki listenin dışındaki bir `.json` adıdır. Böyle bir dosya katı kurallarla okunur.
- YAML ve TOML için `python3` gerekir. `python3` olmayan bir bilgisayarda bu dosyalar hiçbir zaman kontrol edilmez.
- Edit ve Write dışında yapılan bir düzenleme fark edilmez, örneğin Bash'te çalışan bir `sed`.
- Session başında git çalışmazsa (kurulu değilse ya da süre sınırında kesilirse) dosyalar session'ın dizinine göre gösterilir ve size bir kez `git did not run, so files are shown against <dizin>: <neden>` satırı gösterilir. Git'in repository bulmadığı bir dizin hata sayılmaz ve satır yazılmaz. Mod kapalıyken hiçbir hata satırı yazılmaz.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
