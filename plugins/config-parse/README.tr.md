# config-parse

![](.claude-plugin/icon.png)

`package.json` dosyasında unutulan bir virgül ya da bir YAML dosyasında kayan bir girinti, yapıldığı anda hiçbir sorun çıkarmaz. Hata bir sonraki build'de ya da bir servis açılmadığında fark edilir. Bu çoğu zaman hatayı yapan düzenlemeden çok sonra olur. Bu mod, bir Edit ya da Write çağrısının değiştirdiği her JSON, YAML, TOML ya da `.env` dosyasını hemen parse eder. Bir parse hatası varsa modele bunu o anda söyler.

## Ne yapar

1. Engine'in çalıştırdığı her Edit ya da Write çağrısından sonra mod dosyanın path'ine bakar. `.json`, `.jsonc`, `.yml`, `.yaml`, `.toml`, `.env` ya da `.env.<ad>` dosyaları parse edilir. Diğer dosyalara dokunulmaz. Bazı dosyaları kendi aracı yorumlu JSON olarak okur: `.jsonc`, `tsconfig*.json`, `jsconfig*.json`, `.vscode/*.json` ve `devcontainer.json`. Bu dosyalarda `//` ve `/* */` yorumlarına ve sondaki virgüllere izin verilir. Diğer bütün JSON dosyaları katı kurallarla parse edilir.
2. JSON dosyalarını mod kendisi parse eder. `.env` dosyası satır satır okunur. Boş olmayan, yorum olmayan ve `KEY=value` biçiminde olmayan bir satır sorun olarak gösterilir. Satır numarası da yazılır. Satırın başındaki `export` kabul edilir.
3. YAML ve TOML dosyalarını `python3` parse eder. Güvenli bir loader ile `yaml.load_all` ve `tomllib.load` kullanılır. Dosya path'i tek bir argv öğesi olarak verilir. `---` ile ayrılmış bir akıştaki her doküman okunur. `!Ref` ya da `!vault` gibi uygulama tag'leri de kabul edilir, çünkü ikisi de geçerli YAML'dır. Python ya da modül yoksa o dosya türü session boyunca atlanır. Bu durum tek bir satırla gösterilir.
4. Parse edilemeyen bir dosya iki kanaldan gösterilir. Model, dosyanın adını ve hatayı içeren bir `context` notu alır. Siz [sidebar](../sidebar) stream'inde kırmızı bir kayıt görürsünüz: önce dosya, ardından hata. Parser'ın verdiği konum (örneğin `line 2` ya da `(line 3, column 5)`) sarı renktedir. Sidebar kapalıysa bir transcript satırı görürsünüz. Dosyanın path'i, session'ın başladığı git repository'sinin köküne göre yazılır. Repository dışında path, session'ın dizinine göre yazılır. Bu kök dizin session başında bir kez okunur, çünkü Bash'te çalışan bir `cd` session'ın dizinini değiştirir. Mod önce dosyanın dizinini gerçek path'ine çevirir. Bu yüzden `/tmp/x/a.json` ve `/private/tmp/x/a.json` tek bir dosyadır ve tek bir sorun açar.
5. Sonraki bir düzenleme aynı dosyayı yeniden parse edilebilir hâle getirirse mevcut kayıt silinir. Yerine bunu söyleyen yeşil bir satır yazılır. Bu satırı sadece siz görürsünüz, çünkü dosyayı model kendisi düzeltmiştir. Sorunu açıkken silinen bir dosyanın sorunu da bir sonraki ölçümde aynı şekilde kapanır: `<dosya> is gone, and its parse error with it`. Yerinde duran ama okunamayan bir dosyanın sorunu açık kalır.
6. Mod hiçbir düzenlemeyi reddetmez. Dosya önce yazılır, ardından okunur.
7. Modelin kapatmadığı bir sorun her main loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       config-parse: 1 file(s) still do not parse: package.json. Fix them.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Bu not olmasaydı sorun sadece düzenleme anında bir kez gösterilirdi. Sonra pane'de kalırdı ve model onu unuturdu. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.
8. `deny` modunda bir dosya parse edilemediği sürece `git commit`, `git push` ve `git merge` komutları da durdurulur. Mod bir komutu durdurmadan önce açık bütün dosyaları yeniden parse eder. Model dosyaları düzelttiyse komut otomatik olarak çalışır. Tek başına çalışan ve index'i commit eden bir `git commit` sadece kendi dosyalarından sorumludur (bkz. Sınırlar). Mod bunun için açık her dosyayı git'e sorar. Git, session'ın şu an bulunduğu repository'nin index'inde bu dosyanın olup olmadığını söyler (`git --literal-pathspecs diff --cached --name-only -z -- <dosya>`). Index açık dosyaların hiçbirini içermiyorsa commit çalışır. Kaç sorunun hâlâ açık olduğu tek bir satırla gösterilir. `push` ve `merge` için okunacak bir index yoktur. Bu yüzden bu komutlarda bütün sorunlar geçerlidir. Bu gate'i atlamanın bir yolu yoktur. Tek başına çalışan bir `git commit`, `git push` veya `git merge` komutu, kendi seçenekleri sadece bilgi istiyorsa çalışır. Bu seçenekler `-h`, `--help` ya da sonrasında bir `--no-dry-run` ile iptal edilmeyen `--dry-run` seçeneğidir. Ancak bozuk bir dosyanın gerçek commit'i dosya düzeltilene kadar bekler. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Canlı testte sonunda fazladan bir virgül olan bir JSON dosyası için not gönderildi (`Property name must be a string literal`). `a: 1: 2` ile bozulan bir YAML dosyası için python hatası gösterildi. Ardından yapılan `a: 1` Write çağrısı sorunu `parses as YAML again` ile kapattı.

## Komut

    /config-parse                 açık mı kapalı mı, mod ve parse edilemeyen dosyalar
    /config-parse on | off        varsayılan açık
    /config-parse mode note       sadece not verir; varsayılan
    /config-parse mode deny       bir dosya parse edilemediği sürece commit, push ve merge de durdurulur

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
    ❯ ./register.ts calls: $.command.register, $.fs.exists (via isGone), $.fs.read (via fileText), $.fs.stat (via landedPath), $.process.run (via isStaged, pythonCheck, shownRootOf), $.session.cwd, $.sidebar.clear (via closeOne), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log

Reach L2: mod dosya okur ve bir process çalıştırır.

    1. Okur:         her Edit ve Write çağrısının path'ini, düzenlenen her yapılandırma dosyasının dizininin gerçek path'ini, her Bash çağrısının komutunu, düzenlenen JSON ve .env dosyalarının metnini; turn sonunda açık her dosyayı yeniden
    2. Çalıştırır:   YAML ve TOML dosyaları için argv ile python3 -c; dosyaları repository köküne göre göstermek için session başında bir kez git rev-parse --show-toplevel; deny modunda bir commit sırasında açık her dosya için bir kez LC_ALL=C ile git --literal-pathspecs diff --cached --name-only -z -- <dosya>
    3. Gönderir:     modele dosya adını ve parse hatasını; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: path tool çağrısından gelir ve python'a hiçbir zaman bir shell üzerinden değil, tek bir argv öğesi olarak verilir; python programı sabit bir metindir ve sys.argv[1] değerini okur; git path'i -- sonrasında tek bir argv öğesi olarak alır ve harfi harfine okur

## Sınırlar

- Kontrol yazma işleminden sonra çalışır. Bu yüzden bozuk dosya, bir sonraki düzenleme onu düzeltene kadar diskte kalır. Hiçbir düzenleme reddedilmez. `deny` modunda sadece commit, push ve merge durdurulur.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/config-parse mode note` ile siz kapatırsınız.
- Bilgi isteyen bir seçenek gate'i sadece git çağrısının kendi seçeneğiyse açar. Tırnak içindeki bir mesajda, bir seçeneğin değerinde (`-m -h`, `--mess -h`, `-Sh`), `--` sonrasında ya da başka bir komutla birleşen bir çağrıda (`&&`, `;`, `|`, `>`, `<`) bulunan `--dry-run` veya `-h` komutu durdurur, çünkü git bu komutu gerçekten çalıştırır. Shell'in kelimeleri git'e vermeden önce değiştirdiği bir işareti (`#`, `$`, `*`, `?`, `[`, `{`, `(`, `` ` ``) içeren bir çağrıda da `--dry-run` veya `-h` gate'i açmaz, çünkü shell bu çağrıyı gerçek bir commit'e çevirebilir.
- Bir git komutu modun `git commit|push|merge` olarak tanıyamadığı bir wrapper, alias ya da script ile çalışırsa gate'ten geçer.
- Bir commit, sadece tek başına çalışıyorsa ve index'i olduğu gibi commit ediyorsa index'e göre daraltılır. Şu commit'ler daraltılmaz ve bunlarda açık sorunların hepsi geçerlidir: başka bir komutla zincirlenen commit (`git add x && git commit -m y`); pathspec verilen commit; `-a`, `-i`, `-o`, `-p`, `--all`, `--include`, `--only`, `--interactive`, `--patch` veya `--pathspec-from-file` seçeneğini alan commit (`--patc` gibi kısaltılmış biçimler de dahil); başka bir repository, work tree veya index üzerinde çalışan commit (`-C`, `--git-dir`, `--work-tree`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`). Bu commit'lerin her biri, önceden okunan index'te olmayan dosyaları commit edebilir.
- Index komut çalışmadan önce, session'ın o an bulunduğu dizinde okunur. Bu okuma ile komutun çalışması arasında dosyaları değişen bir commit, okuma anındaki index'e göre ölçülür. Git bir dosya için cevap vermezse (repository yoksa, index bozuksa ya da komut zamanında bitmezse) commit daraltılmaz.
- Kendisi bir link olan yapılandırma dosyası kendi adını korur. Bu yüzden link üzerinden yapılan düzenleme ile link'in gösterdiği dosyanın düzenlenmesi iki ayrı sorun açar.
- `.env` satırının sadece biçimi kontrol edilir. Yanlış bir değer, eksik bir tırnak ya da tekrarlanan bir key sorun sayılmaz.
- Yorumlu bir JSON dosyası, modun tanımadığı bir adla kaydedilmişse bozuk olarak gösterilir. Bu, 1. maddedeki listenin dışındaki bir `.json` adıdır. Böyle bir dosya katı kurallarla okunur.
- YAML ve TOML için `python3` gerekir. `python3` olmayan bir bilgisayarda bu dosyalar hiçbir zaman kontrol edilmez.
- Edit ve Write dışında yapılan bir düzenleme fark edilmez, örneğin Bash'te çalışan bir `sed`.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
