# mod-doctor

![](.claude-plugin/icon.png)

`claude plugin marketplace update` komutunu çalıştırdığınızda clone yeni sürümleri alır. Ancak yüklü plugin'ler, her biri için ayrıca `claude plugin update` çalıştırılana kadar eski sürümde kalır. Bu ikinci adım kolayca unutulur.

Bu mod, yerel clone'u daha yeni bir sürüm sunan her yüklü plugin'i listeler. Plugin'in hangi marketplace'ten geldiğine bakmaz. Böylece marketplace için yapılıp plugin için yapılmayan bir güncelleme gözden kaçmaz.

## Ne yapar

1. Mod her session başında, her ana loop turn'ünün sonunda ve etkileşimli bir session'da 60 saniyede bir host'un diskte tuttuğu şu dosyaları okur:
   - `~/.claude/plugins/installed_plugins.json` (`CLAUDE_CONFIG_DIR` tanımlıysa, host'un okuduğu gibi `$CLAUDE_CONFIG_DIR/plugins/`). Bu dosya her `<plugin>@<marketplace>` için her scope'taki yüklü sürümü listeler: user kurulumu ve dosyanın adını verdiği proje için proje kurulumu. Başka bir projenin proje kurulumu okunmaz. Geçerli iki kurulum varsa eski sürüm karşılaştırılır.
   - Her marketplace'in clone'undaki kendi `.claude-plugin/marketplace.json` dosyası. Bu dosya plugin'in clone içindeki yerini verir: bir marketplace plugin'lerini `plugins/` altında tutar, bir başkası kökünde tek bir plugin barındırır.
   - O plugin'in `.claude-plugin/plugin.json` dosyası, yani clone'un sunduğu sürüm.
2. Yüklü sürüm, sunulan sürümle her parçanın sayısal değeri üzerinden karşılaştırılır. Bu yüzden `0.10.0`, `0.9.0`'dan yeni sayılır. Bir sürümün karşılaştırılabilmesi için en az bir nokta içermesi gerekir. Noktası olmayan bir etiket, örneğin bir commit sha'sı ya da yalnızca sayıdan oluşan bir değer, karşılaştırılamaz ve hiçbir zaman güncelleme istemez.
3. [sidebar](../sidebar) açıkken geride kalan plugin'ler, session boyunca kalan tek bir `update available` section'ında gösterilir:

       update available
       sidebar 0.4.1 → 0.5.0
       turkish-native 1.0.0 → 1.2.0
       claude plugin update sidebar@kilimcininkoroglu-mods turkish-native@turkish-native

   Her satırda yüklü sürüm gri renktedir. Sunulan sürümün rengi sürüm farkının büyüklüğünü gösterir:

   - yeni bir major sürüm kırmızı,
   - yeni bir minor sürüm sarı,
   - yeni bir patch yeşil.

   Sekizinci satırdan sonraki plugin'ler gri tek bir satırda sayılır. Altlarındaki gri update komutu ilk sekiz satırdaki plugin'leri içerir. Sidebar kapalıysa ya da yüklü değilse aynı sorun transcript'e tek bir satır olarak yazılır.
4. Bütün yüklü plugin'ler clone'larının sürümündeyken hiçbir şey çizilmez. Bu durum oluştuğu anda section kaldırılır.
5. Her turn sonundaki ve 60 saniyelik ölçüm, session başındaki ölçümün kaçırdıklarını yakalar:

   - bu session açıkken başka bir pencerede güncellediğiniz bir plugin ya da marketplace,
   - bu mod ilk ölçümü yaptığında pane'i henüz açılmamış bir sidebar.

   60 saniyelik ölçüm bunları bu session boştayken de yakalar. Sorun transcript'e bir kez yazılır. Aynı sorunun sonraki ölçümleri hiçbir şey yazmaz. Bir `/clear`, bir resume ya da bir fork yeni bir konuşma başlatır: mod eski sorunu bırakır ve yeniden ölçer, böylece yeni konuşma sorunu görür. Bir compaction konuşmayı sürdürür ve hiçbir şeyi tekrarlamaz.
6. `/mod-doctor` hemen yeniden ölçer. Ardından ayarı, kapsamı, kaç plugin'in kontrol edildiğini ve hangilerinin geride kaldığını yazar. Mod kapalıyken yalnızca ayarı ve kapsamı yazar, hiçbir şey ölçmez. `/mod-doctor marketplace <ad>` kapsamı tek bir marketplace ile sınırlar. `marketplace all` kapsamı yeniden genişletir. Tamamlanamayan bir okuma transcript'e bir kez tek satır olarak yazılır, bir ölçüm başarılı olana kadar tekrar yazılmaz ve mod kapalıyken hiç yazılmaz.

Clone sadece son `claude plugin marketplace update` kadar günceldir. Bu yüzden mod "Marketplace'i güncelledim, plugin'leri de güncelledim mi?" sorusunu cevaplar. "GitHub'da daha yeni bir sürüm var mı?" sorusunu cevaplamaz.

## Komut

    /mod-doctor                        ayar, kapsam ve geride kalan her plugin
    /mod-doctor on | off               varsayılan açık
    /mod-doctor marketplace my-mods    sadece o marketplace
    /mod-doctor marketplace all        host'un clone'ladığı her marketplace; varsayılan, session'lar arasında saklanır

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install mod-doctor@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Plugin başına satırlar için [sidebar](../sidebar) modunu yükleyin. Sidebar yüklü değilse mod bunun yerine transcript'e tek bir satır yazar.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=mod-doctor}, turn.complete, classic.SessionStart
    ❯ ./register.ts calls: $.clock.every, $.command.register, $.env.get, $.fs.read (via readText), $.session.root, $.sidebar.clear (via clearShown), $.sidebar.set (via toPerson), $.store.get (via readScope, readSettings), $.store.set (via setEnabled, setScope), $.ui.log (via reportFailure, toPerson)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1: mod dosya okur.

    1. Okur:         CLAUDE_CONFIG_DIR, HOME, host'un kurulum kaydı, her marketplace clone'unun manifest'i ve yüklü her plugin için bir plugin.json; proje dosyası, prompt ya da transcript okumaz
    2. Çalıştırır:   hiçbir şey; update komutu, sizin çalıştırmanız için yazılan bir metindir
    3. Gönderir:     modele ve network'e hiçbir şey; satırlar sadece sizin içindir
    4. Saklar:       açık/kapalı ayarını ve kapsamı $.store içinde
    5. Düşman girdi: her dosya veri olarak okunur; plugin@marketplace biçiminde iki güvenli ad olmayan bir kurulum kaydı kimliği atlanır (her biri ne . ne .., en çok 64 karakter), sürüm alfabesi dışında bir karakter taşıyan ya da 64 karakteri aşan bir sürüm reddedilir, mutlak olan ya da .. ile clone'dan çıkan bir marketplace source dışarıda bırakılır ve farklı biçimdeki bir dosya sorun göstermeden atlanır

## Sınırlar

- Ölçüm upstream repository'ye değil, clone'a göre yapılır. Önce `claude plugin marketplace update <marketplace>` komutunu çalıştırın. Aksi hâlde mod yeni bir şey göstermez.
- Plugin'lerinin sürümünü commit sha'sı ile belirleyen bir marketplace (resmî marketplace böyledir) için hiçbir şey gösterilmez, çünkü bir sha'da nokta yoktur ve karşılaştırılamaz.
- Marketplace'in başka bir repository'den git alt dizini olarak aldığı bir plugin'in clone'da sürümü yoktur. Bu yüzden bu plugin atlanır.
- Mod, çalışan session'ın yeni kodu yükleyip yüklemediğini göstermez. Session sırasında yapılan bir `claude plugin update`, `/reload-plugins` ya da yeniden başlatma yapılana kadar eski kodu yüklü bırakır.
- Mod sizin yerinize hiçbir şeyi güncellemez. Komutu gösterir. Komutu çalıştırmak size kalır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
