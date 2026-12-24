# lockfile-sync

![](.claude-plugin/icon.png)

Model `package.json` dosyasına bir dependency ekler ve sadece bu dosyayı commit eder. Lockfile ise eski hâlinde kalır. Sonraki `npm ci` CI'da başarısız olur ya da bir ekip arkadaşınız sizin denediğinizden farklı bir sürüm yükler. Bu mod, bir commit bir manifest'in dependency'lerini değiştirip lockfile'ını değiştirmediğinde bunu modele söyler. Modelin çalıştırdığı her `git commit` komutundan sonra, commit'in lockfile'ını dışarıda bıraktığı manifest'ler commit'in sonucuna eklenir. Commit'in kendisi çalışır. Bir commit'i sadece isteğe bağlı `deny` modu durdurur ve bunu sadece önceki bir commit'in lockfile'ı geride kaldığı sürece yapar.

## Ne yapar

1. Mod Bash tool'unu izler. `git commit` çalıştıran komutlar kontrol edilir. `git -C <dizin> commit`, önünde git'in global seçenekleri olan biçimler ve tırnak, backquote ya da bash'in kurduğu bir kelime içindeki commit'ler de kontrol edilir (`bash -c "git commit"`, `g"i"t commit`). Kontrol git'i gate ile aynı üç şekilde okur. `--dry-run`, `--help` ya da commit'in yalnızca adını geçiren bir metin de okunur, ama bir şey söylemez, çünkü `HEAD` ilerlemez.
2. Komut çalışmadan önce mod, commit'in çalışabileceği bütün dizinleri listeler. Liste session'ın diziniyle başlar. Metindeki her `cd`, `pushd` ve commit'in `git -C` değeri, listedeki her dizinden yeni bir dizine götürür ve bu dizin de listeye eklenir. Mod bunları metindeki sırayla uygular. Tırnak, backquote ve `eval` içindekiler de okunur. Bir `cd` yalnızca bash'in komut adı okuduğu yerde sayılır: `git add ci/cd` ve `echo cd` dizin değiştirmez. Her dizin kelimesi bash'in okuduğu gibi okunur (`"my dir"/sub`, `my\ dir`). Shell'in hangi `cd` komutunu nerede çalıştıracağı metinden anlaşılmaz (subshell, `$(...)`, heredoc, bir `if` dalı). Bu yüzden mod her `cd` komutunu izler ve shell'in commit yaptığı dizin her zaman listede olur. Mod listedeki her dizinin repository'sini ve `HEAD` değerini kaydeder. Henüz olmayan bir dizin, üstündeki ilk mevcut dizinden okunur. Böylece komutun bir repository içinde oluşturduğu dizin o repository'ye ait sayılır. Dizin henüz bir repository değilse bu bir hata sayılmaz, çünkü komut onu oluşturabilir.
3. Komut bitince mod listedeki her dizini git'e tekrar sorar. Commit'ten sonra başarısız olan bir komut da buna dahildir (`git commit && npm test`). `HEAD` değeri ilerleyen her repository'de, komutun yaptığı commit'ler reflog'dan okunur. En fazla son 100 hareket okunur. İki repository'deki commit'ler de bir repository'deki iki commit de kontrol edilir. `HEAD`'in artık içermediği bir commit (`git commit && git checkout main`) kontrol edilmez. Mod her commit'in eklediği ve değiştirdiği dosyaları `git show --name-only -z` ile listeler. Ardından her manifest'i lockfile'ıyla eşleştirir:

   | Manifest         | Lockfile                                                                    |
   |------------------|-----------------------------------------------------------------------------|
   | `package.json`   | `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb` |
   | `composer.json`  | `composer.lock`                                                             |
   | `Cargo.toml`     | `Cargo.lock`                                                                |
   | `go.mod`         | `go.sum`                                                                    |
   | `pyproject.toml` | `poetry.lock`, `uv.lock`, `pdm.lock`                                        |
   | `Pipfile`        | `Pipfile.lock`                                                              |
   | `Gemfile`        | `Gemfile.lock`                                                              |
   | `pubspec.yaml`   | `pubspec.lock`                                                              |
   | `mix.exs`        | `mix.lock`                                                                  |

   Lockfile, manifest'in dizininden repository köküne doğru diskte bulunan ilk lockfile'dır. Bu yüzden bir workspace package'ı kök dizindeki lockfile ile eşleşir. Bir `go.mod` ise sadece yanındaki `go.sum` ile eşleşir. Diskte lockfile'ı olmayan ya da lockfile'ı git'in yok saydığı bir manifest kontrol edilmez, çünkü proje bir lockfile kullanmaz.
4. Lockfile ne bu commit'te ne de aynı komutun sonraki bir commit'inde varsa mod önce lockfile'ın kendi package manager'ına sorar: lockfile manifest'e hâlâ uyuyor mu? Kontrol argv ile, lockfile'ın dizininde ve 60 saniyelik bir sınırla çalıştırılır:

   | Lockfile                | Kontrol                                                                             | Geride sayıldığı durum                                                    |
   |-------------------------|-------------------------------------------------------------------------------------|---------------------------------------------------------------------------|
   | `Cargo.lock`            | `cargo metadata --locked --format-version 1 --manifest-path <manifest>`             | `cannot update the lock file` ya da `the lock file … needs to be updated` |
   | `package-lock.json`     | `npm ci --dry-run --ignore-scripts`                                                 | hata metninde `are in sync`                                               |
   | `pnpm-lock.yaml`        | `pnpm install --frozen-lockfile --lockfile-only --ignore-pnpmfile --ignore-scripts` | `don't match specifiers` ya da `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`        |
   | `bun.lock`, `bun.lockb` | `bun install --frozen-lockfile --dry-run --ignore-scripts`                          | `lockfile had changes`                                                    |
   | `yarn.lock` (v1)        | `yarn check`                                                                        | `Lockfile does not contain pattern`                                       |
   | `composer.lock`         | `composer validate --no-check-all --no-check-publish --check-lock --no-plugins`     | `lock file is not up to date`                                             |
   | `go.sum`                | `go mod tidy -diff`                                                                 | diff `go.sum` dosyasına bir satır ekliyor                                 |
   | `uv.lock`               | `uv lock --check`                                                                   | `needs to be updated`                                                     |
   | `poetry.lock`           | `poetry check --lock`                                                               | `changed significantly`                                                   |
   | `pdm.lock`              | `pdm lock --check`                                                                  | `satisfy the project requirements`                                        |
   | `Pipfile.lock`          | `pipenv verify`                                                                     | `out-of-date`                                                             |
   | `Gemfile.lock`          | `bundle lock --print`                                                               | yazdırılan lockfile, platformlar ve Bundler sürümü dışında farklı         |
   | `pubspec.lock`          | `dart pub get --enforce-lockfile --dry-run`                                         | `Unable to satisfy`                                                       |
   | `mix.lock`              | `mix deps.get --check-locked`, `MIX_DEPS_PATH` `$TMPDIR/lockfile-sync` altında      | `mix.lock is out of date`                                                 |

   Her kontrolün repository'ye hiçbir şey yazmadığı ölçüldü. Başarılı bir kontrol, lockfile'ın manifest'e uyduğunu gösterir ve sorun açılmaz. Örneğin `Cargo.toml` içinde yeni bir crate eklemeyen bir `features` değişikliği sorun açmaz. `serde_derive` ekleyen bir `features = ["derive"]` değişikliği sorun açar. Kendi workspace'i olan ve içinde lockfile bulunmayan bir crate ile sadece fazladan satır içeren bir `go.sum` da uyumlu sayılır. Lockfile'ın geride olduğunu söyleyen bir hata sorunu açar.

   Diğer her cevap hiçbir şeyi kanıtlamaz. Bu cevaplar şunlardır:

   - araç yüklü değildir,
   - araç süre sınırını aşmıştır,
   - araç başka bir nedenle başarısız olmuştur,
   - lockfile bir Yarn 2+ `yarn.lock` dosyasıdır,
   - manifest ya da lockfile working tree'de `HEAD`'den farklıdır. Kontrol working tree'yi okur, sorun ise commit ile ilgilidir. Bu yüzden yazılmış ancak commit'e eklenmemiş bir lockfile uyumlu okunurdu.

   Başlatılamayan bir araç log'a bir kez yazılır:

       lockfile-sync: cargo did not run: <reason>; the manifest's dependencies decide

   Ardından mod manifest'in tam metinlerini karşılaştırır. Her metni `git cat-file blob` ile okur. `HEAD`'deki metni önce komutun lockfile'ı dışarıda bırakan ilk commit'inden önceki metinle, sonra lockfile'ı en son yazan commit'teki metinle karşılaştırır. İkisi de farklıysa sorun açılır. Bu yüzden bir dependency'yi sadece lockfile'ın yazıldığı hâline döndüren bir commit sorun açmaz. Sadece lockfile'ın izlediği bölüm karşılaştırılır:

   | Manifest                                  | Karşılaştırılır                                                                                                                                                                                             | Karşılaştırılmaz                         |
   |-------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------|
   | `package.json`, `composer.json`           | `dependencies`, `devDependencies`, `peerDependencies`, `optionalDependencies`, `overrides`, `resolutions`, `require`, `require-dev` ve benzerleri                                                           | `scripts`, `version`, diğer key'ler      |
   | `Cargo.toml`, `pyproject.toml`, `Pipfile` | `[dependencies]`, `[dev-dependencies]`, `[target.*.dependencies]`, `[project]`, `[tool.poetry.dependencies]`, `[packages]` ve benzerleri; `[package]` ve `[workspace.package]` içindeki `name` ve `version` | `[tool.ruff]`, diğer table'lar, yorumlar |
   | `go.mod`                                  | `require`, `replace`, `exclude`, `retract` satırları ve blokları                                                                                                                                            | `go 1.22`, `module`, yorumlar            |
   | `pubspec.yaml`                            | `dependencies`, `dev_dependencies`, `dependency_overrides`                                                                                                                                                  | diğer key'ler, yorumlar                  |
   | `Gemfile`, `mix.exs`                      | dosyanın tamamı                                                                                                                                                                                             | yorumlar                                 |

   Parse edilemeyen bir JSON manifest'in tamamı karşılaştırılır. Bu yüzden o dosyadaki her değişiklik sayılır.
5. Model, commit'in sonucundan sonra şu notu okur:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum. Run the package manager's install so the lockfile matches, and commit it.

6. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satır talimat içermez, sadece dosya çiftlerini içerir:

       lockfile-sync: this commit changes package.json but not package-lock.json · go.mod but not go.sum

   Yazılmış ama hiçbir commit'e girmemiş bir lockfile, satırda `(written, not committed)` ile işaretlenir. Not da sadece commit'i ister. Not ve satır ayrı kanallardan gider. Model satırı hiçbir zaman görmez, siz de notu hiçbir zaman görmezsiniz.
7. [sidebar](../sidebar) açıksa bu çiftler transcript yerine sidebar'ın stream'ine bir kayıt olarak yazılır. Her çift bir satırdadır: lockfile kırmızı, `but not` gri renktedir. Transcript temiz kalır. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satır yukarıdaki gibi transcript'e yazılır.

8. Bir lockfile'ı dışarıda bırakan her commit, kendi sorununu açar. Bu sorunun, manifest'lerine göre key'lenen kendi sidebar kaydı vardır. Sonraki bir commit kendi sorununu açık sorunların yanına ekler ve hiçbirinin üzerine yazmaz. Açık bir sorunun zaten içerdiği bir çift ikinci kez açılmaz. Her sorun kendi ölçümüyle kapanır.

   Her sorun, commit'inin yapıldığı repository'ye aittir ve shell sonradan nereye giderse gitsin orada ölçülür. Başka bir repository'ye giden bir `cd` sorunu kapatmaz ve onu orada ölçmez. Sorunun sidebar kaydı da bu repository'ye göre key'lenir. Bu yüzden iki repository hiçbir zaman aynı kaydı paylaşmaz. Her metin, session'ın başladığı repository'nin dosyalarını sadece adıyla yazar. Başka bir repository'nin dosyaları tam yoluyla yazılır (`/Users/you/lib/package-lock.json`). Böylece ne siz ne de model yanlış dizinde install çalıştırırsınız.

   Mod sorunu bellekteki eski bir cevaba göre tutmaz. Her ölçüm git'e ve package manager'a yeniden sorar. Ölçüm şu anlarda yapılır: sonraki her commit'ten sonra, her ana loop turn'ünün sonunda ve `deny` modunda korunan bir git komutundan önce. Ölçüm `HEAD`'in içeriğine bakar, çünkü push `HEAD`'i gönderir ve CI ondan install yapar. Bir çift dört yoldan kapanır:

   - Sonraki bir commit lockfile'ı değiştirmiştir ve package manager onu geride okumaz.
   - Package manager lockfile'ı manifest ile uyumlu okur (4. adımdaki kontrol).
   - Kontrol hiçbir şeyi kanıtlamaz ve `HEAD`'deki manifest'in dependency'leri, lockfile'ı en son yazan commit'teki ile aynıdır. Değişikliği geri alan bir commit bu şekilde okunur.
   - Manifest ya da lockfile artık projede yoktur.

   Sadece working tree'de olan bir düzeltme hiçbir şeyi kapatmaz. `git status` lockfile'ı yazılmış gösteriyorsa ya da dependency değişikliği diskte geri alındıysa çift açık kalır. Mod bu çifti yazılmış ama commit edilmemiş olarak işaretler. Package manager'ın geride okuduğu bir lockfile, bir commit onu ya da manifest'i değiştirene kadar açık kalır.

   Kayıt silinir ve yeşil yeni bir kayıt bu dört yoldan hangisinin gerçekleştiğini söyler. Sorunun başka bir çifti hâlâ açıksa kayıt hem kapanan çifti hem de açık kalan çifti yazar:

       lockfile-sync: a later change brought the lockfiles along: package-lock.json
       lockfile-sync: cargo reads Cargo.lock as in step with Cargo.toml
       lockfile-sync: the dependencies match the lockfile again: package.json
       lockfile-sync: the project no longer keeps package-lock.json

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü sorun modelin kendi yaptığı işle kapanmıştır. Bir not, modelin az önce yaptığı işi sadece tekrarlardı.

9. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       lockfile-sync: 1 lockfile(s) are still behind their manifest: package-lock.json behind package.json. Run the package manager's install so the lockfile is written and commit it, or take the dependency change back.
       lockfile-sync: The fix for 1 lockfile(s) is in the working tree but in no commit: package-lock.json behind package.json. Commit it.

   Bu not her turn için bir kez gönderilir, her prompt için değil. Bütün repository'lerin çiftleri tek bir notta gider. Bu not olmasaydı model sorunu sadece commit anında bir kez duyar ve ardından unuturdu. Sorun da pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir. Turn bittikten sonra mod kapatıldıysa hiçbir not gönderilmez. Başarısız olan ya da başka bir plugin'in durdurduğu bir prompt notu bir sonraki prompt'a bırakır. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Mod kapalıyken biten bir turn not göndermez.

10. `deny` modunda herhangi bir repository'de bir lockfile geride kaldığı sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur. Mod bir komutu durdurmadan önce her sorunu kendi repository'sinde yeniden ölçer. Açık sorunların hepsinin düzeltmesi working tree'deyse commit çalışır, çünkü düzeltme bir commit gerektirir. Push ve merge ise `HEAD` düzeltmeyi içerene kadar durur. Commit ile push'u birlikte içeren bir komut da durur:

        stopped: 1 lockfile(s) are behind their manifest: package-lock.json behind package.json. Install the dependencies so the lockfile is written, and commit it. Then run the command again; there is no way around this gate.
        stopped: The fix for 1 lockfile(s) is in the working tree but in no commit: package-lock.json behind package.json. Commit it in a command of its own. Then run the command again; there is no way around this gate.

    Bunun dışında mod her commit'i, push'u ve merge'ü aynı şekilde durdurur. Şunlar da durdurulur: `git add x && git commit`, bir `--dry-run` ya da `--help`, tırnak içinde ya da ters eğik çizgiden sonra yazılan bir git çağrısı (`bash -c "git push"`, `\git commit`) ve dizinini modun okuyamadığı bir komut (`cd $D && git commit`). Bunları birbirinden ayırmak için komutu shell gibi okumak gerekir. Tırnaklar, backquote'lar ve ters eğik çizgiler böyle bir çağrıyı her seferinde gerçek bir commit'e çevirdi. Ölçüm yapamayan bir gate de komutu durdurur. Örneğin store okunamaz ya da diskte duran bir repository'de git başarısız olur:

        stopped: the gate could not measure the open lockfiles (<neden>). Run the command again; there is no way around this gate.

    Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/lockfile-sync mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Bir git hatası sarı bir kayıt olarak yazılır (sidebar kapalıysa transcript'e). Kayıt, farklı bir hata gelene kadar sadece bir kez yazılır ve commit'in sonucu değiştirilmez. Aynı komut birkaç repository'de commit yaptıysa, birindeki git hatası diğerlerinin notlarını silmez. Git'in komuttan önce okuyamadığı bir repository o commit için not almaz. Önceki HEAD bilinmediği için eski bir commit bu commit sanılabilir. Turn sonunda da diğer repository'lerin sorunları yine ölçülür. Açık kalan sorunlar, ölçülemeyen de dahil, bir sonraki prompt'unuzla modele yine gönderilir. Modun bir adımı başarısız olursa (session başlangıcı, turn sonu, bir prompt) olay, mod hiç yokmuş gibi devam eder. Tek bir satır adımın adını yazar, örneğin `the turn end step failed, ...`. Bu satır, adım başka bir şekilde başarısız olana kadar bir kez yazılır. Bu satır da sarı bir kayıttır (sidebar kapalıysa transcript'e yazılır).

`deny` modundaki canlı testte model bir `package.json` dependency'sinin sürümünü yükseltti ve sadece bu dosyayı commit etti. Push durdu. `npm install` lockfile'ı yazdıktan sonra da durdu. Lockfile'ın commit'i çalıştı ve sorunu kapattı. Sonraki push git'e ulaştı.

## Komut

    /lockfile-sync                 açık mı kapalı mı, mod ve hâlâ geride olan ya da commit edilmemiş lockfile'lar
    /lockfile-sync on | off        varsayılan açık
    /lockfile-sync mode note       sadece not verir; varsayılan
    /lockfile-sync mode deny       bir lockfile geride kaldığı sürece commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install lockfile-sync@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=lockfile-sync}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.env.get (via beforeCommit, tmpDir), $.fs.exists (via isRepo, lockOnDisk, standingDir), $.fs.read (via treeText), $.process.run (via git, homeRootOf, lockVerdict, repoAt), $.session.cwd (via beforeCommit), $.session.root (via isHome, repoAt, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L3: mod network'e erişen process'ler çalıştırır.

    1. Okur:         Bash komutunun metnini; repository'de lockfile'ların olup olmadığını; komutun adını verdiği her dizinin ve `.git` dizini ile her repository kökünün var olup olmadığını; açık her sorunun manifest'ini ve lockfile'ını kendi repository'sinin working tree'sinde; git ile komutun yaptığı her commit'in dosya listesini ve her manifest'in bu commit'lerden önceki, HEAD'deki ve lockfile'ın son commit'indeki metnini; HOME ve TMPDIR'i
    2. Çalıştırır:   argv ile salt okunur git rev-parse, git reflog, git merge-base, git show, git status, git ls-tree, git rev-list ve git cat-file; 4. adımdaki package manager kontrolünü, commit sırasında lockfile'ı dışarıda kalan her manifest için bir kez ve her ölçümde, turn sonunda da, açık her çift için bir kez
    3. Gönderir:     commit'in sonucundan sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; package manager, çözümlediği paketlerin metadata'sı için kendi registry'sine istek gönderebilir
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde; package manager'lar kendi cache'lerini tutar ve mix $TMPDIR/lockfile-sync/mix-deps altına indirir
    5. Düşman girdi: dizin komutun metninden gelir ve git'e ve package manager'a hiçbir zaman bir shell üzerinden değil, sadece çalışma dizini olarak verilir; manifest path'leri tek bir argv öğesi olarak verilir ve git onları bir pattern olarak değil, yazıldığı gibi okur. Git'in 4 MiB'tan uzun bir cevabı kısa bir liste olarak değil, hata olarak sayılır. Kontrol, projenin içerdiği kodu çalıştırır: Gemfile Ruby, mix.exs Elixir kodudur ve ikisi de çalıştırılır. npm, pnpm ve bun --ignore-scripts ile, pnpm ayrıca --ignore-pnpmfile ile, composer --no-plugins ile çalışır; böylece projenin script'leri ve plugin'leri çalışmaz. cargo RUSTC, RUSTC_WRAPPER ve RUSTC_WORKSPACE_WRAPPER değerleri ayarlanarak, yarn YARN_IGNORE_PATH=1 ile çalışır; böylece ikisi de projenin kendi yerine gösterdiği bir programı başlatmaz

## Sınırlar

- Package manager kontrolünün hiçbir şeyi kanıtlamadığı durumda mod sadece dosya adlarını ve manifest'in dependency'lerini karşılaştırır. Lockfile'ın içeriğinin manifest'e uyup uymadığını kontrol etmez.
- Kararı package manager'ın kendisi verir: `npm ci` kök paketin `version` değerini karşılaştırmaz. `yarn check` de kaldırılmış bir dependency'yi hâlâ listeleyen bir lockfile'ı uyumlu okur.
- Yarn 2+ `yarn.lock` için burada bir kontrol yoktur: `yarn install --immutable` `node_modules` dizinini projeye bağlar ve `--mode=update-lockfile`, `--immutable` ile birlikte kullanılamaz.
- Bir sorun açık kaldığı sürece kontrolü her ana loop turn'ünün sonunda, her çift için en fazla 60 saniye olmak üzere yeniden çalışır. Bu sırada gönderdiğiniz bir prompt bekletilmez ve not ondan sonraki prompt'la gider. Bir `claude -p` çalıştırması ise ancak kontrol bitince kapanır.
- Manifest'inden önce tek başına commit edilen bir lockfile, hiçbir package manager cevap vermiyorsa dışarıda bırakılmış okunur. Çünkü lockfile'ın değişikliği, modun kontrol ettiği commit'ten öncedir. Böyle bir sorun, lockfile'ı değiştiren bir sonraki commit'le kapanır. `deny` modunda gate'i `/lockfile-sync mode note` ile siz kapatırsınız.
- Manifest dışında tutulan bir sürüm okunmaz, örneğin `pnpm-workspace.yaml` içindeki bir catalog. Sadece bu dosyayı değiştiren bir commit sorun açmaz.
- Aynı dizinde aynı package manager ekosistemine ait iki lockfile (bir `package-lock.json` yanında bir `yarn.lock`), tablodaki ilk lockfile ile eşleşir.
- Mod komutu metin olarak okur. Gate metni üç şekilde okur: yazıldığı gibi, tırnaklar ve ters eğik çizgiler çıkarılmış olarak ve her tırnak içindeki parçayı ayrı bir komut olarak. Ancak shell'in çalışma anında oluşturduğu bir ad (`$g commit`, `$(...)`), bir script ve bir git alias'ı (`git ci`) fark edilmez ve gate'ten geçer. Commit'ten sonraki kontrol de bunları görmez.
- Dizinini shell'in önce değiştirdiği bir `cd` ya da `git -C` (`cd $D`, `cd ~user`, `cd pkg-*`, `cd {a,b}`, bir backquote) moda gerçek dizini vermez. `~`, `~/x` ve yalın bir `cd` ise `HOME` dizinine götürür. `HOME` ayarlı değilse bunlar da bilinmez. Dizini bilinmeyen commit kontrol edilmez ve sarı satır bu kelimeyi gösterir, örneğin `the commit's directory is not known: cd $D`. Tek tırnak içindeki bir kelime olduğu gibi okunur. Böyle bir `cd`'den sonra commit'in yalnızca adını geçiren bir metin (`cd $D && echo "git commit"`) de aynı sarı satırı yazar, çünkü bu metin bir commit'ten ayırt edilemez. Commit çalıştırmayan tırnaklı bir metindeki (commit mesajı, `echo`) böyle bir kelime dizin olarak okunmaz.
- 16'dan fazla dizin adı geçen bir komut kontrol edilmez ve sarı satır `the command names more than 16 directories` der.
- `--git-dir`, `--work-tree`, `GIT_DIR=` ya da `GIT_WORK_TREE=` ile başka bir repository'ye gönderilen commit kontrol edilmez. Sarı satır `git --git-dir or --work-tree` ya da `GIT_DIR` der. Yalnızca tırnakları çıkarılmış metinde görünen bir `-C` (`g"i"t -C sub commit`) da kontrol edilmez. Sarı satır `git -C in quoted words` der.
- Metinde olmayan bir `cd` görülmez. Örneğin `source`, bir script, bir shell fonksiyonu, bir alias ya da bir değişkenin `eval` ile çalıştırılması. Böyle bir `cd`'den sonra başka bir repository'de yapılan commit kontrol edilmez. Shell'in birden çok kez çalıştırdığı bir `cd` (bir döngüde ya da iki kez çağrılan bir fonksiyonda) bir kez izlenir.
- Sadece `git commit`'in yaptığı commit'ler okunur. `git merge`, `git cherry-pick`, `git revert` ve `git rebase` commit'leri okunmaz. `git commit` ile tamamlanan bir merge'ün sadece her parent'tan farklı olan dosyaları okunur.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/lockfile-sync mode note` ile siz kapatırsınız.
- Lockfile yazılmış ama hiçbir commit'e girmemişken mod içeriğini kontrol etmez. Lockfile'daki herhangi bir değişiklik commit'in çalışmasına izin verir. Package manager lockfile'ı bir commit'e girdikten sonra okur.
- Herhangi bir repository'de geride kalan bir lockfile, zaten yazılmış başka bir lockfile'ın commit'ini de durdurur. Önce ikisini de yazın, sonra her birini commit edin.
- Sorunlar session'ın belleğinde durur. Bir `/clear` ya da bir compaction onları korur, çünkü lockfile diskte hâlâ geridedir. Sonraki main loop turn'ünün sonunda yeniden ölçülürler ve hâlâ duran ne varsa modele gönderilir. Yeniden başlatma ya da hook'ların yeniden yüklenmesi hiçbirini tutmaz. Bir sorun ancak sonraki bir commit o manifest'in dependency'lerini lockfile olmadan değiştirirse yeniden açılır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
