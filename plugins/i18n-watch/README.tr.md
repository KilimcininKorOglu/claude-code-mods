# i18n-watch

![](.claude-plugin/icon.png)

Model bir component'e `t('checkout.total')` ekler. Ancak bu key hiçbir locale dosyasında yoktur ya da sadece İngilizce dosyada vardır. Bu durumda sayfa ham key'i ya da Türkçe sayfada İngilizce metni gösterir. Bu hatayı bir kullanıcı görene kadar kimse fark etmez. Bu mod, bir düzenleme bir ya da birden çok locale dosyasında olmayan çeviri key'leri kullanınca bunu modele söyler. Not, Edit çağrısının sonucuyla birlikte gelir. Böylece model key'leri aynı turn'de ekler. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda bir key eksik kaldığı sürece commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Bir kaynak dosyada (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.vue`, `.svelte`, `.astro`, `.php`, `.py`, `.rb`, `.erb`, `.haml`, `.slim`) başarılı bir çağrıdan sonra düzenlemenin eklediği çeviri çağrıları okunur: `new_string` içinde olup `old_string` içinde olmayan çağrılar ya da bir Write çağrısının bütün çağrıları.
2. Okunan çağrılar, ilk argümanı tırnak içinde olan `t`, `$t`, `i18n.t`, `__`, `trans`, `trans_choice`, `@lang`, `_`, `gettext` ve `ngettext` çağrılarıdır. `this.`, `vm.`, `i18n.`, `$i18n.`, `I18n.` ve `i18n.global.` ön ekinden sonra gelen çağrılar da okunur. Değişken bir argüman, bir template literal ve bir Rails lazy key'i (`t('.title')`) atlanır.
3. Mod, session dizininin şu alt dizinlerindeki locale dosyalarını okur: `locales`, `lang`, `i18n`, `translations`, `locale`, `config/locales`, `resources/lang`, `src/locales`, `src/i18n`, `public/locales`. `node_modules` dizinini atlar. En fazla 4 seviye derine ve 200 locale dosyasına iner, 2 MB'ı aşan bir dosyayı okumaz. Bu şekilde okunmayan bir dosya (çok derin, sayı sınırının ötesinde ya da çok büyük) adlandırılır, böylece taramanın kısmi olduğu bilinir; dosyanın dili eksik kontrolünün dışında tutulur, çünkü key okunmayan kısımda olabilir. Böylece kullanıcının kaldıramayacağı bir tarama sınırı bir key'i hiçbir zaman eksik okumaz ve bir bulguyu açık tutmaz; bunu yalnızca kullanıcının düzeltebileceği bir okuma hatası yapar (madde 7). Yolunda dil parçası olmayan, bir tarama sınırının atladığı bir dizin tek bir dili değil her dili dışarıda bırakır. Yalnızca dışarıda tutulan bir dilin okunmamış dosyası tutuyor olabileceği için artık işaretlenmeyen bir key, kapanışta eklenmiş bir key gibi değil, `no longer reported missing` olarak bildirilir.

   Session dizini, session'ın başladığı dizindir. Bu yüzden Bash'te çalışan bir `cd` komutu ve ondan sonraki bir yeniden yükleme onu değiştirmez. Düzenlenen dosyanın path'i, session'ın başladığı git repository'sinin köküne göre yazılır. Örneğin `apps/web` içinde açılan bir session, `apps/api` altındaki bir dosyayı `apps/api/x.ts` olarak yazar. Git repository'si dışında path, session dizinine göre yazılır. Session başında çalışmayan bir git (kurulu değil ya da süre sınırında kesilmiş) de session dizinine düşer, ve bir kez `git did not run, so files are shown against <directory>: <reason>` okursunuz. Bu kök dizin de session'ın başladığı dizinden alınır.

   | Biçim | Örnek path | Key'ler |
   |---|---|---|
   | JSON (i18next, vue-i18n, Laravel) | `locales/tr.json`, `locales/tr/checkout.json`, `lang/tr.json` | iç içe key'ler noktalı path olarak; `item_one`, `item` key'ini de tanımlar |
   | PHP array (Laravel) | `lang/tr/messages.php` | `messages.key`, iç içe array'ler noktalı path olarak |
   | YAML (Rails, Symfony) | `config/locales/tr.yml`, `translations/messages.tr.yaml` | noktalı path'ler; Rails'in en üst key'i (`tr:`) dahil edilmez |
   | gettext | `locale/tr/LC_MESSAGES/django.po` | her `msgid` |

   Dil, bir dizin adından (`tr/`, `en-US/`) ya da dosya adından (`tr.json`, `messages.tr.yaml`) alınır. Bir namespace dosyasındaki bir key, `ns.key` ve `ns:key` olarak da sayılır.
4. Bir dilde olmayan ya da hiçbir dilde olmayan bir key eksik sayılır. Her key, çağrıldığı satırla birlikte yazılır. Böylece satırı doğrudan açabilirsiniz. Model, Edit çağrısının sonucundan sonra şu notu okur:

       i18n-watch: this edit uses translation keys the locale files lack: checkout.total:42 (missing in tr, de) · checkout.vat:58 (missing in every locale). Add them to each locale file.

   En fazla 10 key adıyla yazılır, geri kalanı sayı olarak verilir. Sadece bu düzenlemenin eklediği key'ler söylenir. Daha önce söylenmiş bir key sorunda kalır, ancak yeniden söylenmez.
5. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satır talimat içermez, sadece dosyayı ve key'lerini içerir. Dosyanın adı yazılır, çünkü düzenlemeyi model gördü, siz görmediniz:

       i18n-watch: keys src/Cart.vue uses that the locale files lack: checkout.total:42 (missing in tr, de) · checkout.vat:58 (missing in every locale)

   Not ve satır ayrı kanallardan gider. Model satırı hiçbir zaman görmez, siz de notu hiçbir zaman görmezsiniz.
6. [sidebar](../sidebar) açıksa bu key'ler transcript yerine sidebar'ın stream'ine bir kayıt olarak yazılır: önce dosya, ardından her key için bir satır. Key kırmızı, satır numarası gri, `every locale` kırmızı, birkaç locale'den oluşan bir liste sarı renktedir. Transcript temiz kalır. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satır yukarıdaki gibi transcript'e yazılır.

7. Mod sorunu bellekteki eski bir cevaba göre tutmaz. Sorundaki key'ler sadece bir iddiadır. Her ölçüm kaynak dosyayı diskten yeniden okur ve dosyanın artık çağırmadığı key'leri sorundan çıkarır. Ölçüm şu anlarda yapılır: her Edit ve Write çağrısından sonra, her ana loop turn'ünün sonunda ve korunan bir git komutundan önce. Sorun iki yoldan kapanır:

   - Her locale dosyası key'leri içerir.
   - Kod key'leri artık çağırmaz, çünkü düzenleme metni silmiş, başka bir metinle değiştirmiş ya da başka bir dosyaya taşımıştır. Artık yerinde olmayan bir dosyanın sorunu da kapanır.

   Kayıt silinir ve yeşil yeni bir kayıt bu iki yoldan hangisinin gerçekleştiğini söyler:

       i18n-watch: every locale now has the keys src/Cart.vue lacked: checkout.total · checkout.vat
       i18n-watch: index.php no longer uses: Unauthorized Access

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü sorun modelin kendi yaptığı işle kapanmıştır. Bir not, modelin az önce yaptığı işi sadece tekrarlardı. Yerinde duran ancak okunamayan bir dosyanın sorunu açık kalır, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz. Bu kural, yerinde duran ancak okunamayan ya da parse edilemeyen bir locale dosyası için de geçerlidir. Böyle bir dosya varken hiçbir key eklenmiş sayılmaz. Sorundan sadece kodun artık çağırmadığı key'ler çıkar. Not ve deny metni okunamayan dosyaların adını verir.

8. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       i18n-watch: 1 file(s) still use translation keys the locale files lack: index.php (Unauthorized Access:42). Add the keys to every locale file, or take the calls out.

   Bu not her turn için bir kez gönderilir, her prompt için değil. Turn sonunda ölçülemeyen bir sorun (ayarlar okunamadıysa) açık kalır. Notu yine bir sonraki prompt'unuzla modele gider. Mod kapalıyken biten bir turn not göndermez. Bu not olmasaydı model sorunu sadece düzenleme anında bir kez duyar ve ardından unuturdu. Sorun da pane'de kalırdı. Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.

9. `deny` modunda bir dosya, locale dosyalarında olmayan key'leri kullandığı sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur. Bir komutu durdurmadan önce bütün sorunları yeniden ölçer. Böylece key'leri ekleyen ya da çağrıları kaldıran bir commit gate'i kendiliğinden açar.

   Mod her commit, push ve merge komutunu aynı şekilde durdurur. Buna `git add x && git commit`, `--dry-run` ya da `--help` içeren bir komut ve tırnak içinde ya da ters bölüden sonra yazılan bir git çağrısı (`bash -c "git push"`, `\git commit`) da dahildir. Bunları birbirinden ayırmak için komutu shell gibi okumak gerekir. Tırnaklar, ters tırnaklar ve ters bölüler, böyle bir çağrıyı her seferinde gerçek bir commit'e çevirdi. Ölçüm yapamayan bir gate, örneğin store okunamadığında, komutu yine durdurur:

        stopped: the gate could not measure the files that lack translation keys (<reason>). Run the command again; there is no way around this gate.

   Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/i18n-watch mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz. Ancak bu mod da bir git komutunda sorunları ölçer. Böylece çözülmüş bir sorun pane'de kalmaz.

Locale dosyaları, bir turn'de bu dosyalara ihtiyaç duyan ilk düzenlemede okunur. Bir locale dosyasında yapılan bir Edit ya da Write çağrısından sonra da yeniden okunur. Bu dizinleri olmayan bir projede hiçbir şey yapılmaz. Okunamayan ya da parse edilemeyen bir locale dosyası atlanır. Madde 7'de anlatıldığı gibi bütün sorunları açık tutar. Bu dosya log'a bir kez yazılır ve farklı bir hata gelene kadar yeniden yazılmaz. Modun bir adımı başarısız olursa (session başlangıcı, bir düzenlemenin kontrolü, turn sonu, bir prompt), olay mod hiç yokmuş gibi devam eder. Tek bir satır adımın adını verir, örneğin `the turn end step failed, ...` ya da `the edit was not checked: ...`. Bu satır, adım başka bir şekilde başarısız olana kadar yeniden yazılmaz.

Canlı testte `locales/en.json` ve `locales/tr.json` dosyaları olan bir proje kullanıldı. Model bir dosyaya `t('cart.total')` ekledi, Edit çağrısından sonra notu okudu ve kelimesi kelimesine aktardı.

## Komut

    /i18n-watch                 açık mı kapalı mı, mod ve hâlâ key'i eksik olan dosyalar
    /i18n-watch on | off        varsayılan açık
    /i18n-watch mode note       sadece not verir; varsayılan
    /i18n-watch mode deny       bir key eksik kaldığı sürece commit, push ve merge de durdurulur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install i18n-watch@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=i18n-watch}, turn.start, tool.call{tool=Bash}, turn.complete, prompt.submit, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isDir, usedNow), $.fs.list (via walkLocales), $.fs.read (via loadCatalog, usedNow), $.fs.stat (via isDir), $.process.run (via shownRootOf), $.session.root (via rootOf, startSteps), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via logOnce, toPerson)

Reach L2: mod session başında bir kez git çalıştırır.

    1. Okur:         her Edit ve Write çağrısının metnini; Bash komutunun metnini; sorunu olan her kaynak dosyayı yeniden; session dizini altındaki locale dizinlerini ve dosyalarını
    2. Çalıştırır:   dosyaları repository köküne göre yazmak için session başında bir kez, sadece okuyan ve argv ile verilen git rev-parse --show-toplevel; bir düzenlemede, turn sonunda ve gate'te hiçbir şey
    3. Gönderir:     eksik key kullanan bir düzenlemeden sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde; locale key'leri bir turn boyunca bellekte tutulur
    5. Düşman girdi: locale dosyaları sadece veri olarak parse edilir (JSON.parse ve satır regex'leri), hiçbir zaman çalıştırılmaz; PHP dosyaları çalıştırılmaz

## Sınırlar

- Sadece session dizini altındaki locale dizinleri okunur. Locale dosyaları `apps/web/src/locales` içinde bulunan bir monorepo'da, session repository kökünde başlarsa bu dosyalar okunmaz.
- Laravel PHP dosyası çalıştırılmaz, satır satır okunur. Bu yüzden tek satırda açılıp kapanan bir array, hesaplanan bir key ve `include` ile eklenen bir array fark edilmez.
- YAML girintiye göre okunur. Anchor'lar, alias'lar ve flow mapping'ler (`{a: b}`) izlenmez.
- Çalışma anında oluşturulan bir key (`t(name)`, `` t(`a.${b}`) ``) kontrol edilmez.
- Dil kodu iki harftir ve isteğe bağlı olarak bir bölge ya da yazı sistemi içerebilir (`tr`, `pt_BR`, `zh-Hant`). `fil` gibi üç harfli bir kod tanınmaz.
- Düzenlemenin sadece yerini değiştirdiği bir key (`old_string` içinde de olan bir key) kontrol edilmez. Bash ile yapılan bir düzenleme de kontrol edilmez.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/i18n-watch mode note` ile siz kapatırsınız.
- Gate komutu metin olarak üç şekilde okur: yazıldığı gibi, tırnaklar ve ters bölüler çıkarılmış olarak ve tırnak içindeki her parçayı ayrı bir komut olarak. Shell'in çalışma anında oluşturduğu bir ad (`$g commit`, `$(...)`), bir script ve bir git alias'ı (`git ci`) görülmez ve gate'ten geçer.
- Bir locale dosyası okunamadığı sürece, sadece o dosyada eksik olan yeni bir key söylenmez, çünkü mod o dosyanın key'lerini göremez. Sorunun zaten tuttuğu key'ler, dosya düzeltilene kadar açık kalır.
- Sorunu dosyanın yaptığı çağrılar kapatır, locale dosyalarının durumu değil. Kodun artık çağırmadığı bir key, locale dosyalarında hâlâ eksik olsa da sorundan çıkarılır, çünkü artık hiçbir kod onu çağırmaz.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
