# lockfile-sync

![](.claude-plugin/icon.png)

Model `package.json` dosyasına bir dependency ekler ve sadece bu dosyayı commit eder. Lockfile ise eski hâlinde kalır. Sonraki `npm ci` CI'da başarısız olur ya da bir ekip arkadaşınız sizin denediğinizden farklı bir sürüm yükler. Bu mod, bir commit bir manifest'in dependency'lerini değiştirip lockfile'ını değiştirmediğinde bunu modele söyler. Modelin çalıştırdığı her `git commit` komutundan sonra, commit'in lockfile'ını dışarıda bıraktığı manifest'ler commit'in sonucuna eklenir. Commit'in kendisi hiçbir zaman durdurulmaz.

## Ne yapar

1. Mod Bash tool'unu izler. `git commit` çalıştıran komutlar kontrol edilir. `git -C <dizin> commit`, önünde git'in global seçenekleri olan biçimler ve tırnak, backquote ya da bash'in kurduğu bir kelime içindeki commit'ler de kontrol edilir (`bash -c "git commit"`, `g"i"t commit`). Kontrol git'i gate ile aynı üç şekilde okur. `--dry-run`, `--help` ya da commit'in yalnızca adını geçiren bir metin de okunur, ama bir şey söylemez, çünkü `HEAD` ilerlemez.
2. Komut çalışmadan önce mod, commit'in çalışabileceği bütün dizinleri listeler. Liste session'ın diziniyle başlar. Metindeki her `cd`, `pushd` ve commit'in `git -C` değeri, listedeki her dizinden yeni bir dizine götürür ve bu dizin de listeye eklenir. Mod bunları metindeki sırayla uygular. Tırnak, backquote ve `eval` içindekiler de okunur. Bir `cd` yalnızca bash'in komut adı okuduğu yerde sayılır: `git add ci/cd` ve `echo cd` dizin değiştirmez. Her dizin kelimesi bash'in okuduğu gibi okunur (`"my dir"/sub`, `my\ dir`). Shell'in hangi `cd` komutunu nerede çalıştıracağı metinden anlaşılmaz (subshell, `$(...)`, heredoc, bir `if` dalı). Bu yüzden mod her `cd` komutunu izler ve shell'in commit yaptığı dizin her zaman listede olur. Mod listedeki her dizinin repository'sini ve `HEAD` değerini kaydeder. Henüz olmayan bir dizin, üstündeki ilk mevcut dizinden okunur. Böylece komutun bir repository içinde oluşturduğu dizin o repository'ye ait sayılır. Dizin henüz bir repository değilse bu bir hata sayılmaz, çünkü komut onu oluşturabilir.
3. Başarılı bir komuttan sonra mod listedeki her dizini git'e tekrar sorar. `HEAD` değeri ilerleyen her repository'de commit yapılmış sayılır. Komutun oluşturduğu ya da clone ettiği bir repository'de ise `HEAD`'in son hareketi bir commit olmalıdır. İki repository'deki commit'lerin ikisi de kontrol edilir. Mod böyle her commit'in eklediği ve değiştirdiği dosyaları `git show --name-status HEAD` ile listeler. Ardından her manifest'i lockfile'ıyla eşleştirir:

   | Manifest | Lockfile |
   |---|---|
   | `package.json` | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb` |
   | `composer.json` | `composer.lock` |
   | `Cargo.toml` | `Cargo.lock` |
   | `go.mod` | `go.sum` |
   | `pyproject.toml` | `poetry.lock`, `uv.lock`, `pdm.lock` |
   | `Pipfile` | `Pipfile.lock` |
   | `Gemfile` | `Gemfile.lock` |
   | `pubspec.yaml` | `pubspec.lock` |
   | `mix.exs` | `mix.lock` |

   Lockfile, manifest'in dizininden repository köküne doğru diskte bulunan ilk lockfile'dır. Bu yüzden bir workspace package'ı kök dizindeki lockfile ile eşleşir. Diskte lockfile'ı olmayan bir manifest kontrol edilmez, çünkü proje bir lockfile kullanmaz.
4. Commit bu lockfile'ı dışarıda bıraktıysa mod önce lockfile'ın kendi package manager'ına, lockfile'ın manifest'e hâlâ uyup uymadığını sorar. Kontrol argv ile, lockfile'ın dizininde ve 60 saniyelik bir sınırla çalıştırılır:

   | Lockfile | Kontrol | Geride sayıldığı durum |
   |---|---|---|
   | `Cargo.lock` | `cargo metadata --locked --format-version 1 --manifest-path <manifest>` | `cannot update the lock file` |
   | `package-lock.json` | `npm ci --dry-run --ignore-scripts` | hata metninde `are in sync` |
   | `pnpm-lock.yaml` | `pnpm install --frozen-lockfile --lockfile-only --ignore-pnpmfile --ignore-scripts` | `don't match specifiers` |
   | `bun.lock`, `bun.lockb` | `bun install --frozen-lockfile --dry-run --ignore-scripts` | `lockfile had changes` |
   | `yarn.lock` (v1) | `yarn check` | `Lockfile does not contain pattern` |
   | `composer.lock` | `composer validate --no-check-all --no-check-publish --check-lock --no-plugins` | `lock file is not up to date` |
   | `go.sum` | `go mod tidy -diff` | diff'te bir `go.sum` hunk'ı var |
   | `uv.lock` | `uv lock --check` | `needs to be updated` |
   | `poetry.lock` | `poetry check --lock` | `changed significantly` |
   | `pdm.lock` | `pdm lock --check` | `satisfy the project requirements` |
   | `Pipfile.lock` | `pipenv verify` | `out-of-date` |
   | `Gemfile.lock` | `bundle lock --print` | yazdırılan lockfile, platformlar ve Bundler sürümü dışında farklı |
   | `pubspec.lock` | `dart pub get --enforce-lockfile --dry-run` | `Unable to satisfy` |
   | `mix.lock` | `mix deps.get --check-locked`, `MIX_DEPS_PATH` `$TMPDIR/lockfile-sync` altında | `mix.lock is out of date` |

   Her kontrolün repository'ye hiçbir şey yazmadığı ölçüldü. Başarılı bir kontrol, lockfile'ın manifest'e uyduğunu gösterir ve sorun açılmaz. Örneğin `Cargo.toml` içinde yeni bir crate eklemeyen bir `features` değişikliği sorun açmaz. `serde_derive` ekleyen bir `features = ["derive"]` değişikliği sorun açar. Lockfile'ın geride olduğunu söyleyen bir hata sorunu açar.

   Diğer her cevap hiçbir şeyi kanıtlamaz. Bu cevaplar şunlardır:

   - araç yüklü değildir,
   - araç süre sınırını aşmıştır,
   - araç başka bir nedenle başarısız olmuştur,
   - lockfile bir Yarn 2+ `yarn.lock` dosyasıdır,
   - manifest ya da lockfile working tree'de `HEAD`'den farklıdır. Kontrol working tree'yi okur, sorun ise commit ile ilgilidir. Bu yüzden yazılmış ancak commit'e eklenmemiş bir lockfile uyumlu okunurdu.

   Başlatılamayan bir araç log'a bir kez yazılır:

       lockfile-sync: cargo did not run: <reason>; the manifest's diff decides

   Ardından mod manifest'in diff'ini okur (`git show --unified=20 HEAD -- <manifest>`) ve değişen satırların hangi bölümde olduğuna bakar. Sadece lockfile'ı değiştirebilecek bir değişiklik sayılır:

   | Manifest | Sayılır | Sayılmaz |
   |---|---|---|
   | `package.json`, `composer.json` | `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `overrides`, `resolutions`, `require`, `require-dev` ve benzerleri | `scripts`, `version`, diğer key'ler |
   | `Cargo.toml`, `pyproject.toml`, `Pipfile` | `[dependencies]`, `[dev-dependencies]`, `[target.*.dependencies]`, `[project]`, `[tool.poetry.dependencies]`, `[packages]` ve benzerleri | `[package]`, `[tool.ruff]`, diğer table'lar |
   | `go.mod` | `require`, `replace`, `exclude` satırları ve blokları | `go 1.22`, `module` |
   | `Gemfile` | `gem`, `source`, `gemspec`, `group` satırları | yorumlar |
   | `pubspec.yaml` | `dependencies`, `dev_dependencies`, `dependency_overrides` | diğer key'ler |
   | `mix.exs` | her değişiklik | |

   Değişen bir satırın bölümü, diff'in kendi 20 satırlık context'inden değil, manifest'in tamamından (`git show HEAD:<manifest>`) okunur. Bunun nedeni şudur: bir `package.json` dosyasının 40. satırındaki bir değişikliğin hunk'ı kök `{` satırına hiç ulaşmaz ve kök seviyesindeki her key dependency olarak okunurdu. Manifest'te bir bölüme ait olmayan bir key ya da table sayılır. Bu yüzden okunamayan bir dosya için de not gönderilir.
5. Model, commit'in sonucundan sonra şu notu okur:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum. Run the package manager's install so the lockfile matches, and commit it.

6. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satır talimat içermez, sadece dosya çiftlerini içerir:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum

   Not ve satır ayrı kanallardan gider. Model satırı hiçbir zaman görmez, siz de notu hiçbir zaman görmezsiniz.
7. [sidebar](../sidebar) açıksa bu çiftler transcript yerine sidebar'ın stream'ine bir kayıt olarak yazılır. Her çift bir satırdadır: lockfile kırmızı, `but not` gri renktedir. Transcript temiz kalır. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satır yukarıdaki gibi transcript'e yazılır.

8. Bir lockfile'ı dışarıda bırakan her commit, kendi sorununu açar. Bu sorunun, manifest'lerine göre key'lenen kendi sidebar kaydı vardır. Sonraki bir commit kendi sorununu açık sorunların yanına ekler ve hiçbirinin üzerine yazmaz. Açık bir sorunun zaten içerdiği bir çift ikinci kez açılmaz. Her sorun kendi ölçümüyle kapanır.

   Her sorun, commit'inin yapıldığı repository'ye aittir ve shell sonradan nereye giderse gitsin orada ölçülür. Başka bir repository'ye giden bir `cd` sorunu kapatmaz ve onu orada ölçmez. Sorunun sidebar kaydı da bu repository'ye göre key'lenir. Bu yüzden iki repository hiçbir zaman aynı kaydı paylaşmaz. Her metin, session'ın başladığı repository'nin dosyalarını sadece adıyla yazar. Başka bir repository'nin dosyaları tam yoluyla yazılır (`/Users/you/lib/package-lock.json`). Böylece ne siz ne de model yanlış dizinde install çalıştırırsınız.

   Mod sorunu bellekteki eski bir cevaba göre tutmaz. Her ölçüm git'e ve package manager'a yeniden sorar. Ölçüm şu anlarda yapılır: sonraki her commit'ten sonra, her ana loop turn'ünün sonunda ve `deny` modunda korunan bir git komutundan önce. Sorun üç yoldan kapanır:

   - Lockfile yazılmıştır: sonraki bir commit lockfile'ı değiştirmiştir ya da `git status --porcelain` lockfile'ı working tree'de değişmiş olarak gösterir.
   - Package manager lockfile'ı manifest ile uyumlu okur (4. adımdaki kontrol).
   - Kontrol hiçbir şeyi kanıtlamaz ve manifest artık bir lockfile değişikliği gerektirmez: `git log -1 -- <lockfile>`, lockfile'ı en son yazan commit'i bulur ve manifest'in bu commit'e göre diff'i hiçbir dependency'yi değiştirmez. Geri alınan bir değişiklik bu şekilde okunur. Package manager'ın geride okuduğu bir lockfile, diff ne gösterirse göstersin açık kalır.

   Kayıt silinir ve yeşil yeni bir kayıt bu üç yoldan hangisinin gerçekleştiğini söyler:

       lockfile-sync: a later change brought the lockfiles along: package-lock.json
       lockfile-sync: cargo reads Cargo.lock as in step with Cargo.toml
       lockfile-sync: the dependencies match the lockfile again: package.json

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü sorun modelin kendi yaptığı işle kapanmıştır. Bir not, modelin az önce yaptığı işi sadece tekrarlardı.

9. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written, or take the dependency change back.

   Bu not her turn için bir kez gönderilir, her prompt için değil. Bütün repository'lerin çiftleri tek bir notta gider. Bu not olmasaydı model sorunu sadece commit anında bir kez duyar ve ardından unuturdu. Sorun da pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir. Turn bittikten sonra mod kapatıldıysa hiçbir not gönderilmez. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Mod kapalıyken biten bir turn not göndermez.

10. `deny` modunda herhangi bir repository'de bir lockfile geride kaldığı sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur. Mod bir komutu durdurmadan önce her sorun için iki ölçümü de, sorunun kendi repository'sinde çalıştırır. Böylece package manager'ın az önce yazdığı bir lockfile ya da geri alınmış bir dependency değişikliği gate'i otomatik olarak açar. Mod her commit'i, push'u ve merge'ü aynı şekilde durdurur. Şunlar da durdurulur: `git add x && git commit`, bir `--dry-run` ya da `--help`, tırnak içinde ya da ters eğik çizgiden sonra yazılan bir git çağrısı (`bash -c "git push"`, `\git commit`) ve dizinini modun okuyamadığı bir komut (`cd $D && git commit`). Bunları birbirinden ayırmak için komutu shell gibi okumak gerekir. Tırnaklar, backquote'lar ve ters eğik çizgiler böyle bir çağrıyı her seferinde gerçek bir commit'e çevirdi. Ölçüm yapamayan bir gate de komutu durdurur. Örneğin store okunamaz ya da diskte duran bir repository'de git başarısız olur:

        stopped: the gate could not measure the open lockfiles (<neden>). Run the command again; there is no way around this gate.

    Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/lockfile-sync mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Bir git hatası sarı bir kayıt olarak yazılır (sidebar kapalıysa transcript'e). Kayıt, farklı bir hata gelene kadar sadece bir kez yazılır ve commit'in sonucu değiştirilmez. Aynı komut birkaç repository'de commit yaptıysa, birindeki git hatası diğerlerinin notlarını silmez. Git'in komuttan önce okuyamadığı bir repository o commit için not almaz. Önceki HEAD bilinmediği için eski bir commit bu commit sanılabilir. Turn sonunda da diğer repository'lerin sorunları yine ölçülür. Açık kalan sorunlar, ölçülemeyen de dahil, bir sonraki prompt'unuzla modele yine gönderilir. Modun bir adımı başarısız olursa (session başlangıcı, turn sonu, bir prompt) olay, mod hiç yokmuş gibi devam eder. Tek bir satır adımın adını yazar, örneğin `the turn end step failed, ...`. Bu satır, adım başka bir şekilde başarısız olana kadar bir kez yazılır.

Canlı testte model bir `package.json` dependency'sinin sürümünü yükseltti, sadece bu dosyayı commit etti ve notu kelimesi kelimesine aktardı.

## Komut

    /lockfile-sync                 açık mı kapalı mı, mod ve hâlâ geride olan lockfile'lar
    /lockfile-sync on | off        varsayılan açık
    /lockfile-sync mode note       sadece not verir; varsayılan
    /lockfile-sync mode deny       bir lockfile geride kaldığı sürece commit, push ve merge de durdurulur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install lockfile-sync@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=lockfile-sync}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.env.get (via tmpDir), $.fs.exists (via isRepo, lockOnDisk, standingDir), $.fs.read (via treeText), $.process.run (via git, homeRootOf, lockVerdict, repoAt), $.session.cwd (via beforeCommit), $.session.root (via isHome, repoAt, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via logOnce, toPerson, toolFailed)

Reach L3: mod network'e erişen process'ler çalıştırır.

    1. Okur:         Bash komutunun metnini; repository'de lockfile'ların olup olmadığını; komutun adını verdiği her dizinin ve `.git` dizini ile her repository kökünün var olup olmadığını; açık her sorunun manifest'ini ve lockfile'ını kendi repository'sinin working tree'sinde; git ile commit'in dosya listesini, manifest diff'lerini ve HEAD'deki her manifest'i; TMPDIR'i
    2. Çalıştırır:   argv ile salt okunur git rev-parse, git reflog, git show, git status, git log ve git diff; 4. adımdaki package manager kontrolünü, commit sırasında lockfile'ı dışarıda kalan her manifest için bir kez ve her ölçümde, turn sonunda da, açık her çift için bir kez
    3. Gönderir:     commit'in sonucundan sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; package manager, çözümlediği paketlerin metadata'sı için kendi registry'sine istek gönderebilir
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde; package manager'lar kendi cache'lerini tutar ve mix $TMPDIR/lockfile-sync/mix-deps altına indirir
    5. Düşman girdi: dizin komutun metninden gelir ve git'e ve package manager'a hiçbir zaman bir shell üzerinden değil, sadece çalışma dizini olarak verilir; manifest path'leri tek bir argv öğesi olarak verilir. Kontrol, projenin içerdiği kodu çalıştırır: Gemfile Ruby, mix.exs Elixir kodudur ve ikisi de çalıştırılır. npm, pnpm ve bun --ignore-scripts ile, pnpm ayrıca --ignore-pnpmfile ile, composer --no-plugins ile çalışır; böylece projenin script'leri ve plugin'leri çalışmaz

## Sınırlar

- Package manager kontrolünün hiçbir şeyi kanıtlamadığı durumda mod sadece dosya adlarını ve diff bölümlerini karşılaştırır. Lockfile'ın içeriğinin manifest'e uyup uymadığını kontrol etmez.
- Kararı package manager'ın kendisi verir: `npm ci` kök paketin `version` değerini karşılaştırmaz. `yarn check` de kaldırılmış bir dependency'yi hâlâ listeleyen bir lockfile'ı uyumlu okur.
- Yarn 2+ `yarn.lock` için burada bir kontrol yoktur: `yarn install --immutable` `node_modules` dizinini projeye bağlar ve `--mode=update-lockfile`, `--immutable` ile birlikte kullanılamaz.
- Bir sorun açık kaldığı sürece kontrolü her ana loop turn'ünün sonunda, her çift için en fazla 60 saniye olmak üzere yeniden çalışır.
- Hiçbir commit'in yazmadığı bir lockfile için manifest'in karşılaştırılacağı bir commit yoktur. Bu yüzden bu sorunu sadece ilk ölçüm kapatabilir.
- Aynı dizinde aynı package manager ekosistemine ait iki lockfile (bir `package-lock.json` yanında bir `yarn.lock`), tablodaki ilk lockfile ile eşleşir.
- Mod komutu metin olarak okur. Gate metni üç şekilde okur: yazıldığı gibi, tırnaklar ve ters eğik çizgiler çıkarılmış olarak ve her tırnak içindeki parçayı ayrı bir komut olarak. Ancak shell'in çalışma anında oluşturduğu bir ad (`$g commit`, `$(...)`), bir script ve bir git alias'ı (`git ci`) fark edilmez ve gate'ten geçer. Commit'ten sonraki kontrol de bunları görmez.
- Dizinini shell'in önce değiştirdiği bir `cd` ya da `git -C` (`cd $D`, `cd ~/x`, `cd pkg-*`, `cd {a,b}`, bir backquote) moda gerçek dizini vermez. Home dizinine giden yalın bir `cd` de aynıdır. Bu commit kontrol edilmez ve sarı satır bu kelimeyi gösterir, örneğin `the commit's directory is not known: cd $D`. Tek tırnak içindeki bir kelime olduğu gibi okunur. Böyle bir `cd`'den sonra commit'in yalnızca adını geçiren bir metin (`cd $D && echo "git commit"`) de aynı sarı satırı yazar, çünkü bu metin bir commit'ten ayırt edilemez. Commit çalıştırmayan tırnaklı bir metindeki (commit mesajı, `echo`) böyle bir kelime dizin olarak okunmaz.
- 16'dan fazla dizin adı geçen bir komut kontrol edilmez ve sarı satır `the command names more than 16 directories` der.
- `--git-dir`, `--work-tree`, `GIT_DIR=` ya da `GIT_WORK_TREE=` ile başka bir repository'ye gönderilen commit kontrol edilmez. Sarı satır `git --git-dir or --work-tree` ya da `GIT_DIR` der. Yalnızca tırnakları çıkarılmış metinde görünen bir `-C` (`g"i"t -C sub commit`) da kontrol edilmez. Sarı satır `git -C in quoted words` der.
- Metinde olmayan bir `cd` görülmez. Örneğin `source`, bir script, bir shell fonksiyonu, bir alias ya da bir değişkenin `eval` ile çalıştırılması. Böyle bir `cd`'den sonra başka bir repository'de yapılan commit kontrol edilmez. Shell'in birden çok kez çalıştırdığı bir `cd` (bir döngüde ya da iki kez çağrılan bir fonksiyonda) bir kez izlenir.
- Bir merge commit'inin birleşik diff'i okunmaz.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/lockfile-sync mode note` ile siz kapatırsınız.
- Gate, lockfile'daki herhangi bir working tree değişikliğini düzeltme sayar. Değişikliğin içeriğini kontrol etmez.
- Sorunlar session'ın belleğinde durur. Bir `/clear` ya da bir compaction onları korur, çünkü lockfile diskte hâlâ geridedir. Sonraki main loop turn'ünün sonunda yeniden ölçülürler ve hâlâ duran ne varsa modele gönderilir. Yeniden başlatma ya da hook'ların yeniden yüklenmesi hiçbirini tutmaz. Bir sorun ancak sonraki bir commit o manifest'in dependency'lerini lockfile olmadan değiştirirse yeniden açılır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
