# dep-sentinel

![](.claude-plugin/icon.png)

Model bir paket yüklerken paketin adını hafızasından yazar. Bu ad yanlış yazılmış olabilir. Var olmayan bir paketi gösterebilir. Geçen hafta yayımlanmış bir taklit pakete ait olabilir. Bilinen güvenlik açıkları olan bir sürüme sabitlenmiş de olabilir. Bu mod her paketi yükleme çalışmadan önce kontrol eder. Paketin registry'sine ve OSV.dev'e sorar. Bir sorun varsa yüklemeyi durdurur. Model durdurma nedenini ve en güncel sürümü okur.

## Ne yapar

1. Mod Bash komutunu shell'e vermeden okur ve komutun yüklediği paketleri bulur:
   - npm: `npm install|add` ve npm'in bu komut için kabul ettiği diğer adlar (`i`, `in`), `pnpm add|install`, `yarn add`, `yarn global add`, `yarn workspace <ad> add`, `bun add|install`;
   - PyPI: `pip install`, `python -m pip install`, `uv add`, `uv pip install`, `uv tool install`, `pipx install`, `poetry add`;
   - Go: `go get`, `go install`;
   - crates.io: `cargo add`, `cargo install`;
   - Packagist: `composer require`, `composer global require`.

   Araç bir path ile (`.venv/bin/pip`) ya da sürümüyle (`pip3.12`) yazılmış olabilir. Önünde `VAR=değer`, `sudo`, `env` ya da `timeout` gibi bir komut bulunabilir. Bir subshell içinde de olabilir. Mod bunların hepsini okur. Bir seçenek ve değeri paket sayılmaz (`npm --prefix web install x`). Yorumlar, yönlendirmeler ve heredoc içindeki metin de paket sayılmaz. Bir npm alias'ında (`x@npm:react@18`) gerçekten yüklenen paket kontrol edilir. Yerel bir path, bir URL, bir git kaynağı, bir requirements dosyası (`-r`) ve editable yükleme (`-e`) kontrol edilmez. Komuttaki diğer bütün paketler onar onar kontrol edilir.
2. Mod her paket için registry'ye sorar: registry.npmjs.org, pypi.org, proxy.golang.org, crates.io ya da repo.packagist.org. Bir Go paket path'i kendi modülünde aranır. Bu, proxy'nin tanıdığı en yakın üst path'tir. Claude Code bir moda bir cevabın en fazla 4 MiB'ını verir. Geri kalanını hiçbir işaret bırakmadan keser. Ancak bir registry dokümanı bundan büyük olabilir (webpack 5 MB, vite 39 MB, PyPI'de grpcio 10 MB). Böyle bir npm paketi için mod bunun yerine `npm view --json -- <name> time.created dist-tags.latest versions` komutunu çalıştırır. PATH'te npm yoksa paket kontrol edilmeden kalır. crates.io'ya sürüm listesi olmadan yeniden sorulur. PyPI dokümanının kesilmeden önceki kısmı okunur, çünkü en güncel sürüm ve ilk yüklemeler bu kısımdadır. Packagist'ten gelen büyük bir cevapta paket, adıyla birlikte kontrol edilmemiş olarak gösterilir.
3. Mod yüklenecek sürüm için OSV.dev'e bilinen güvenlik açıklarını sorar. Sürüm sabitlenmişse o sürüm sorgulanır. Sabitlenmemişse en güncel sürüm sorgulanır. Bir Go paketi kendi modülünün adıyla sorgulanır.
4. Mod yüklemeyi şu durumlarda durdurur:
   - Registry paketi tanımıyorsa ya da paketin bütün sürümleri npm'den kaldırılmışsa. Komut kendi registry'sini belirtiyorsa (`--registry`, `--index-url`, `--find-links` ve benzerleri) tanınmayan bir paket durdurulmaz, çünkü paket o registry'de olabilir.
   - Ad, popüler bir paket adından bir ya da iki harf farklıysa. 7 karakterden kısa adlarda sadece bir harf farkı sayılır. 4 karakterden kısa adlarda hiç fark sayılmaz. Paket bir yıldan eski ve en az 10 sürüme sahipse yükleme durdurulmaz.
   - Paket ilk kez 7 günden kısa süre önce yayımlandıysa. Eski bir paketin yeni bir sürümü durdurulmaz.
   - Tam olarak sabitlenmiş bir sürüm (`lodash@4.17.15`, `requests==2.25.0`, `tokio@=1.38.0`, `go get x@v1.9.0`, `vendor/pkg:2.0.0`) en güncel sürüm değilse. Durdurma nedeni en güncel sürümü verir. Aynı major sürümdeki en güncel sürüm farklıysa onu da verir.
   - OSV.dev o sürüm için bilinen bir güvenlik açığı listeliyorsa. Durdurma nedeni açıkların id'lerini ve onları kapatan sürümleri verir.
5. Model nedenleri komutun hatası olarak okur. Hatanın yanında bir talimat vardır. Talimat modelden en güncel sürümü ya da doğru adı yüklemesini ister. Tam olarak o paketi istiyorsanız model size nedeni açıklar. Ardından komutu `DEP_SENTINEL_SKIP=1` önekiyle yeniden çalıştırır. Bu yükleme, kontrolün sonucu ne olursa olsun çalışır. Kontrol yüklemeyle aynı anda yapılır. Siz her paketin adını veren tek bir satır görürsünüz. Bilinen bir güvenlik açığı bu satırda yazar. Model de onu bir not olarak okur:

       dep-sentinel: skipped on request: lodash@4.17.15 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.21

   Diğer nedenler yazılmaz, çünkü önek onların cevabıdır. Kontrolü bitmeyen bir paket nedeniyle birlikte yazılır (`lodash (not checked: api.osv.dev answered HTTP 503)`). Bu paket aşağıda anlatılan kontrol edilmemiş paketlerden sayılmaz.
6. Registry'ye ya da OSV.dev'e ulaşılamazsa yükleme çalışır. Model hangi paketin neden kontrol edilmeden yüklendiğini okur. Aynı anda transcript'e size bir satır yazılır:

       dep-sentinel: the install ran unchecked for: lodash (api.osv.dev answered HTTP 503)

   Not ve satır ayrı kanallardan gider. Model satırı görmez, siz de notu görmezsiniz.
7. [sidebar](../sidebar) açıksa kontrol edilmeyen ve atlanan paketler transcript yerine sidebar'ın stream'ine yazılır. Her paket için bir satır yazılır. Böylece transcript temiz kalır. Kontrol edilmeyen bir paketin adı kırmızı, nedeni gri renktedir. İsteğinizle atlanan bir paket sarı renktedir, çünkü atlamayı siz istemişsinizdir. Paketin bilinen güvenlik açığı kırmızıdır. Bir kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satırlar yukarıdaki gibi transcript'e yazılır. Modun bir adımı başarısız olursa bu da aynı yere sarı tek bir satır olarak yazılır.

8. Kontrol edilmeyen bir paket için mod bellekteki eski bir cevaba güvenmez. Eksik kalan kontrol yeniden çalıştırılır. Sorun iki yoldan kapanır. Birincisi, aynı paketin aynı ekosistemde sonradan yüklenmesidir. Bu yükleme paketi kontrol eder. npm'deki `lodash`, PyPI'deki `lodash` sorununu kapatmaz. Durdurulan ya da komutu hata veren bir yükleme de sorunu kapatmaz. İkincisi, korunan bir git komutudur. Bu komut kontrolü kendisi çalıştırır. Bu iki modda da geçerlidir. Mevcut kayıt silinir ve yerine yenisi yazılır:

       dep-sentinel: a later install checked the packages that stayed unchecked: lodash
       dep-sentinel: the registry and OSV.dev answered for the packages that stayed unchecked: lodash

   Registry ve OSV.dev cevap verdiği anda paket kapanır. Başka bir paket açık kalsa da bu böyledir. Açık paket kalmayınca kapanış satırı bulgudaki bütün paketleri sayar. Geç gelen cevap bir sorun bulabilir. Bu sorun paket kapandığı anda ayrı bir kayıt olarak yazılır, çünkü cevabın ait olduğu yükleme zaten çalışmıştır. Bu kayıtta sabitlenmiş eski sürüm ve `has N known vulnerability(ies)` kırmızıdır. En güncel sürüm ve `fixed in X` yeşildir. `no fixed version is listed` ve yeni bir paketin yaşı sarı renktedir:

       dep-sentinel: the check that was owed says: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.22

   Sidebar kapalıysa aynı metinler transcript'e satır olarak yazılır. Model kapanış satırlarını okumaz. Geç gelen cevabın bulduğu sorun ise bir sonraki prompt ile modele de bir kez gönderilir, çünkü paketi değiştirecek olan modeldir:

       dep-sentinel checked packages after they were installed unchecked, and it would have stopped them: lodash@4.17.21 has 1 known vulnerability(ies) on OSV.dev: GHSA-29mw-wpgm-hmr9; fixed in 4.17.22. Install the latest version or the right name instead, or take the package out, and tell the user.

9. Aynı kontrol her main loop turn'ünün sonunda da çalışır. Hâlâ açık olan paketler bir sonraki prompt ile modele tek bir not olarak gönderilir:

       dep-sentinel: 1 package(s) are still installed unchecked: lodash. Run the install again so the registry and OSV.dev answer, or take the package out.

   Bu not her prompt'ta değil, her turn'de bir kez gönderilir. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Başka bir mod prompt'u durdurursa not ondan sonraki prompt ile gider. Mod kapalıyken biten bir turn not göndermez. Bu not olmasaydı model sorunu sadece yükleme anında bir kez duyardı. Sonra onu unuturdu ve sorun pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.

10. `deny` modunda mod `git commit`, `git push` ve `git merge` komutlarını da durdurur. Bu, bir paket kontrol edilmeden kaldığı sürece geçerlidir. Gate önce eksik kalan paket kontrolünü çalıştırır. Paket sadece network bağlantısı kesildiği için kontrol edilememişse gate otomatik olarak açılır. Registry'nin hâlâ cevap vermediği bir paket komutu durdurur. Gate'in hiçbir istisnası yoktur. Sadece bilgi isteyen bir çağrı da (`--dry-run`, `-h`, `--help`) durdurulur. Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/dep-sentinel mode note` ile kapatabilirsiniz. Tırnak, ters tırnak ya da ters bölü işaretinden sonra gelen `git` de durdurulur (`bash -c "git commit"`, `` `git push` ``, `\git merge`). Metninde sadece `git commit` geçen bir komut da durdurulur, örneğin `echo "git commit"`. Bash tırnakları ve ters bölüleri kaldırdıktan sonra `git commit` olarak çalışan bir yazım da durdurulur: `git "commit"`, `g"i"t push`, `git c\ommit` ve ters bölüyle biten satırın ardından gelen `commit`. Varsayılan mod `note` modudur ve hiçbir git komutunu durdurmaz. Ancak bu modda da git komutu sırasında aynı kontrol çalışır. Böylece çözülmüş bir sorun pane'de kalmaz. Yükleme ise yukarıda anlatıldığı gibi iki modda da durdurulur.

Canlı testte `npm install --dry-run lodash@4.17.15` komutu durduruldu. Durdurma nedeni en güncel sürüm 4.18.1 ve 5 OSV id'siydi. `npm install --dry-run lodahs` komutu lodash taklidi olarak durduruldu. OSV id'si MAL-2025-25502 idi. `npm install --dry-run left-pad` komutu çalıştı.

## Komut

    /dep-sentinel                 açık mı kapalı mı, mod ve hâlâ kontrol edilmemiş paketler
    /dep-sentinel on | off        varsayılan açık
    /dep-sentinel mode note       kontrol edilmemiş paket sadece gösterilir; varsayılan
    /dep-sentinel mode deny       kontrol edilmemiş bir paket varken commit, push ve merge de durdurulur

`off` ve `mode` sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve bu gate modeli denetler. Durum ve `on` her çağrıya yanıt verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install dep-sentinel@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=dep-sentinel}, turn.complete, prompt.submit, tool.call{tool=Bash}
    ❯ ./register.ts calls: $.clock.now (via checkInstall, gate, recheckNow, runSkipped), $.command.register (via startSteps), $.http.fetch (via fetchText, osvCheck), $.process.run (via npmView), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via toPerson)

Reach L3: mod network'e erişir.

    1. Okur:         Bash komutunun metnini
    2. Çalıştırır:   npm view; sadece registry dokümanı bir fetch'in okuyabildiği 4 MiB'ı aşan npm paketleri için
    3. Gönderir:     her paketin adını ve sürümünü kendi public registry'sine ve api.osv.dev'e; yüklemede ve sorun açık kaldığı sürece korunan git komutunda ve her turn'ün sonunda yeniden; bir kontrol başarısız olduğunda ya da atlanan bir yükleme bilinen bir güvenlik açığı getirdiğinde modele bir not ve transcript'e bir satır; sorun açık kaldığı sürece ya da geç gelen bir kontrol sorun bulduğunda bir sonraki prompt'la bir not daha; makineden dışarı başka hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: paket adı modelin komutundan gelir; registry'ye sadece bir URL path'i ya da bir JSON body içinde gönderilir; registry cevabı veri olarak okunur

## Sınırlar

- Popüler paket adları listesi `hooks/popular.ts` içinde sabittir. Liste npm ve PyPI için yaklaşık 150 ad, diğer registry'ler için daha az ad içerir. Listede olmayan bir paketin taklidi fark edilmez.
- Bir sürüm aralığı (`^18`, `>=4`, `cargo add serde@1.0`) eski olduğu için durdurulmaz, çünkü aralığı yükleme aracı çözer. Aralığın en güncel sürümü OSV.dev'de kontrol edilir.
- npm paket dokümanları büyüktür (typescript için 16 MB, ölçüldü). Bu yüzden bir kontrol birkaç saniye sürebilir. Atlanan bir yüklemenin sonucu da kendi kontrolünü bekler. Cevap vermeyen bir registry sonucu her istekte 30 saniye, `npm view` en fazla 60 saniye bekletir.
- Bir script'in, alias'ın ya da lockfile'ın çalıştırdığı yükleme (`npm ci`, `pip install -r`) kontrol edilmez. Başka bir komutun metni içindeki yükleme (`bash -c "npm i x"`, `docker exec`, `ssh`) ve yüklenmeden çalıştırılan paket (`npx`, `pnpm dlx`, `uvx`) de kontrol edilmez.
- Bir dosyanın ya da ayarın belirttiği registry (`.npmrc`, `pip.conf`, `GOPRIVATE`) okunmaz. Bu yüzden oradaki private bir paket, tanınmadığı için durdurulur. Model bu yüklemeyi `DEP_SENTINEL_SKIP=1` önekiyle çalıştırır ya da registry'yi komutta belirtir.
- `cargo install x --version 1.2.3` komutunda en güncel sürüm kontrol edilir. `cargo install x@1.2.3` komutunda sabitlenen sürüm kontrol edilir.
- Etiketli sürümü olmayan bir Go modülünün (golang.org/x/exp) ilk yayım zamanı bilinmez. Bu yüzden modül yeni olduğu için durdurulmaz.
- Kontrol edilmemiş paketler pencerenin belleğinde tutulur. `/clear`, resume ve `/branch` sonrasında da kalırlar, çünkü paket hâlâ yüklüdür. Mod yeniden yüklendiğinde ya da Claude Code kapandığında silinirler.
- `deny` modunu atlamanın bir yolu yoktur. Registry'ye ulaşılamadığı sürece gate'i `/dep-sentinel mode note` ile siz kapatırsınız.
- Bir sorun açıkken çalışan bir git komutu bu kontrolün bitmesini bekler. Bu yüzden başarısız bir yüklemeden sonraki ilk commit, registry'nin cevap süresi kadar uzar.
- Gate yalnızca komutun metnini okur. Shell'in çalışma anında kurduğu bir ad (`$g commit`, `$(...)`, kurulan metnin `eval` ile çalıştırılması), bir script dosyası ya da bir git alias'ı (`git ci`) durdurulmaz.
- Gate hata verirse ya da hook'un süresi dolarsa, `deny` modunda açık bir paket varken komut `stopped: the gate could not measure the open packages (<reason>)` ile durdurulur. Komutu tekrar çalıştırdığınızda ölçüm yeniden yapılır. Kontrolü bu şekilde başarısız olan bir yükleme çalışır. Paketleri, registry'ye ulaşılamadığında olduğu gibi, bu nedenle birlikte kontrol edilmemiş olarak gösterilir.
- Mod'un session başında, turn sonunda ya da bir prompt'ta çalışan bir adımı başarısız olursa işlem devam eder. Siz `the turn end step failed, <reason>` gibi tek bir satır görürsünüz. Aynı hata tekrar olursa yeni satır yazılmaz.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
