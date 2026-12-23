# desk-notify

![](.claude-plugin/icon.png)

Bir session'ı bir pencerede çalışır hâlde bırakıp başka bir pencereye geçtiğinizi düşünün. Bu sırada model size bir soru sorar, plan onayınızı ya da bir komut için izninizi bekler veya turn'ünü bitirir. Ancak size bunu haber veren bir şey yoktur. Bu mod bu anlarda bir masaüstü bildirimi gönderir. Böylece bunların hiçbiri siz fark etmeden beklemez.

## Ne yapar

1. Model `AskUserQuestion` ile size bir soru sorunca `Question awaiting your answer` bildirimi gönderilir. Bildirim, soru bir saniye bekledikten sonra gelir.
2. Model `ExitPlanMode` ile bir plan sununca `Plan awaiting your approval` bildirimi gönderilir. Bildirim, onay bir saniye bekledikten sonra gelir. Bir hook'un bu bir saniye içinde reddettiği soru ya da plan için bildirim gönderilmez.
3. Bir tool çağrısı, örneğin onaylamanız gereken bir Bash komutu, izninizi bekleyince `Tool call awaiting your permission` bildirimi gönderilir. Bildirim, izin sorusu bir saniye bekledikten sonra gelir. Bu bir saniye içinde cevap verirseniz bildirim gönderilmez. Bir subagent'ın tool çağrısı için de bildirim gelir, çünkü o soruyu da siz cevaplarsınız. Bildirimde komutun kendisi yazmaz.
4. Bir ana loop turn'ü bitince (`Stop`) `Turn finished` bildirimi gönderilir. Bir Stop hook'u modeli işe geri gönderirse turn bitmemiştir. Bu durumda bildirim bir kez, turn gerçekten bitince gelir. Bir subagent'ın bitişi `SubagentStop` olayıdır ve bildirim göndermez.
5. Bir API hatası turn'ü bitirince (`StopFailure`) `Turn failed` bildirimi gönderilir. Bildirimde hatanın ilk satırı bulunur. Satır 60 karakterde kesilir ve markdown işaretleri temizlenir. Hata metni yoksa satırın yerine turn'ün son kelimeleri kullanılır.
6. Her bildirim `Claude Code` alt başlığını ve proje adını taşır. Proje adı şu sırayla belirlenir: ana repository (git worktree içinde de), yoksa git kökü, o da yoksa session'ın başladığı dizin. Git'e bu dizinden sorulur. Bu yüzden shell'de çalışan bir `cd` ve ondan sonraki bir yeniden yükleme adı değiştirmez.

Bildirim komutu hemen döner ve 5 saniye sonra sonlandırılır. Böylece cevap vermeyen bir bildirim servisi hiçbir tool çağrısını bekletmez:

| Masaüstü | Komut                                                                  |
|----------|------------------------------------------------------------------------|
| macOS    | `osascript -e 'display notification ...'`                              |
| Linux    | `notify-send <başlık> <alt başlık ve gövde>` (alt başlık alanı yoktur) |
| Windows  | bir tıklamayı hiçbir zaman beklemeyen bir PowerShell toast'ı           |

Masaüstü türü her session'da bir kez okunur. `OS=Windows_NT` Windows anlamına gelir. Diğer durumlarda `uname -s` çıktısı `Darwin` ya da `Linux` olur. Başka bir sistemde mod bunu bir kez söyler ve hiçbir bildirim göndermez. Bildirim komutu başarısız olursa ya da bulunamazsa mod bunu transcript'e bir satırla bir kez yazar. Farklı bir hata gelene kadar aynı satır tekrarlanmaz.

Başarısız olan bir adım transcript'e bir satırla bir kez yazılır ve session'ı susturmaz. `uname` başarısız olursa masaüstü türü sonraki bildirimde yeniden okunur. Git başarısız olursa bildirimde klasörün adı yazar ve sonraki bildirimde git'e yeniden sorulur. Ayarlar okunamazsa son okunan ayarlar geçerli kalır.

macOS'taki canlı testte bir soru ve bir plan, çağrıdan bir saniye sonra birer bildirim gönderdi. Onay bekleyen bir Bash komutu bir bildirim gönderdi, onay gerektirmeyen bir komut göndermedi. Bir Stop hook'unun iki kez sürdürdüğü turn tek bildirim gönderdi. Escape ile durdurulan turn bildirim göndermedi.

## Komut

    /desk-notify                        masaüstü türü ve her olayın ayarı (/desk-notify status da olur)
    /desk-notify ask on | off           cevabınızı bekleyen bir soru
    /desk-notify plan on | off          onayınızı bekleyen bir plan
    /desk-notify permission on | off    izninizi bekleyen bir tool çağrısı
    /desk-notify stop on | off          biten ya da başarısız olan bir turn

Her olay varsayılan olarak açıktır. Ayarı session'lar arasında korunur. Tek başına bir `on` ya da `off` komutu yoktur. Olaylar tek tek açılır ve kapatılır. Dördü de kapalıysa mod hiçbir şey çalıştırmaz ve hiçbir şey yazmaz. `permission` olayını ekleyen güncellemeden önce `ask`, `plan` ve `stop` olaylarının üçünü de kapattıysanız `permission` da kapalı kalır. Onu siz açana kadar bildirim gelmez.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install desk-notify@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. macOS'ta bildirim görünmüyorsa Sistem Ayarları → Bildirimler bölümüne gidin. Orada `osascript` bildirimlerinin göründüğü uygulamanın ayarlarını kontrol edin. Linux'ta `notify-send` (`libnotify`) paketini yükleyin.
3. Bu bildirimleri zaten gönderen kendi hook'unuz varsa onu kaldırın. Aksi hâlde her olay için iki bildirim gelir.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=desk-notify}, tool.call{tool=/"^AskUserQuestion$"/}, tool.call{tool=/"^ExitPlanMode$"/}, session.state, classic.Stop, classic.StopFailure
    ❯ ./register.ts calls: $.clock.after (via notifyLater), $.command.register, $.env.get (via readDesktop), $.process.run (via gitOut, runNotice, unameOut), $.session.root (via readProject), $.session.surfaces (via isOnScreen), $.store.get (via readSettings), $.store.set (via runCommand), $.ui.log (via reportOnce, tellOnce)
    ❯ ./register.ts env reads: OS

Reach L2: mod process çalıştırır.

    1. Okur:         OS değişkenini, soru ve plan çağrılarını, session'ın neyi beklediğini ve nerede göründüğünü, başarısız bir turn'ün hata metnini ve son asistan mesajını
    2. Çalıştırır:   her session'da bir kez, başarısız olursa yeniden, uname -s ve iki git rev-parse çağrısı; her bildirim için bir osascript, notify-send ya da powershell.exe
    3. Gönderir:     sabit bir başlık, proje adı ve başarısız bir turn için hatanın ilk 60 karakterini içeren bir masaüstü bildirimi; modele hiçbir şey göndermez, makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       her olayın açık/kapalı ayarını $.store içinde
    5. Düşman girdi: proje adındaki ve hata metnindeki kontrol karakterleri boşluğa çevrilir; ikisi de AppleScript string literal'i için escape edilir; PowerShell script'ine sadece base64 (UTF-16LE) olarak girer ve script -EncodedCommand ile çalışır; notify-send'e tek bir argv öğesi olarak verilir; bu yüzden hiçbiri bir komut çalıştıramaz

## Sınırlar

- macOS bildiriminin kendine ait bir simgesi yoktur, çünkü `display notification` simge argümanı almaz.
- Tool çağrısı olmayan bekleyişler bildirim göndermez. Açık bir pencere (dialog), bir sandbox isteği ve bir background worker'ın isteği bunlardandır.
- Escape ile durdurduğunuz bir turn bildirim göndermez, çünkü `Stop` olayını tetiklemez.
- Bu moddan önce çalışan başka bir plugin turn'ü sürdürürse mod bunu görmez. Bu durumda `Turn finished` bildirimi erken gelebilir.
- Hiçbir ekranda görünmeyen bir session, örneğin bir `claude -p` çalıştırması, bildirim göndermez, çünkü başında bekleyen biri yoktur. Bir uygulamadaki session, uygulama ona bağlandıktan sonra ekranda sayılır.
- Linux ve Windows komutları ile bir uygulamadaki session canlı olarak ölçülmedi.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
