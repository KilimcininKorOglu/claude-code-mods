# commit-cadence

![](.claude-plugin/icon.png)

Uzun bir session çoğu zaman yirmi değişmiş dosya ve tek bir büyük commit ile biter. Bu commit'te düzeltme, refactor ve deneme kodu birbirine karışır. Bu mod her turn'ün sonunda working tree'yi kontrol eder. Hâlâ commit edilmemiş dosyaları size ve modele gösterir. Böylece biten iş sona bırakılmaz, bittiği anda commit edilir.

## Ne yapar

1. Her main loop turn'ünün sonunda session'ın başladığı dizinde `git status --porcelain=v1 -z` çalıştırılır. Komutun listelediği bütün path'ler okunur, stage edilmiş olsun ya da olmasın. Ignore edilen dosyalar hesaba katılmaz. Üretilen `.claude/` dizinindeki untracked dosyalar da katılmaz.
2. Kirli bir tree, aynı path listesi için sadece bir kez gösterilir. Hiçbir şeyi değiştirmeyen sonraki turn'lerde yeni bir satır gelmez. Listeye yeni bir path eklenirse ya da listeden bir path çıkarsa satır yenilenir. Böylece uzun bir düzenleme sırasında aynı satır tekrarlanmaz.
3. Sorun [sidebar](../sidebar) stream'inde kırmızı tek bir satır olarak görünür. Sidebar kapalıysa satır transcript'e yazılır:

       commit-cadence: 2 uncommitted file(s): src/app.ts, src/new.ts

   Bazı karakterleri içeren bir path, `git status` nasıl gösteriyorsa öyle gösterilir: çift tırnak içinde ve C escape'leriyle (`"a\033[2Jb\nc.txt"`, `"a\342\200\250b.txt"`). Bu karakterler kontrol karakterleri, çift tırnak, ters bölü, satır ve paragraf ayırıcı (U+2028, U+2029) ve yazı yönünü değiştiren karakterlerdir (U+202A ile U+202E arası, U+2066 ile U+2069 arası). Bu yüzden özel hazırlanmış bir dosya adı notta yeni bir satır başlatamaz. Satırda bir terminal dizisi başlatamaz ve metnin yönünü ters çeviremez.
4. Bir sonraki prompt'unuzla birlikte modele bir not gönderilir. Bu notu sadece model okur. Not commit edilmemiş dosyaları listeler. Bitmiş ve doğrulanmış her parçanın hemen kendi commit'ine alınmasını ister. Not her sorun için bir kez gönderilir. Bir prompt notu taşır, sonraki prompt taşımaz. Prompt modele ulaşmadan başarısız olursa not bir sonraki prompt'a kalır.
5. Tree yeniden temizlenince yeşil bir satır sorunu kapatır: `the working tree is clean again`. Önce tree'nin son temiz olduğu andan bu yana yazılan kırmızı kayıtlar silinir. Böylece pane stream'ini geri yüklediğinde bu kayıtlar yeniden görünmez. `/commit-cadence off` path'leri unutur, ama kırmızı kayıtların key'lerini saklar. Böylece `on` sonrasındaki ilk temiz tree bu kayıtları yine siler ve yeşil satırı yazar.
6. Sorun açık kaldığı sürece her repository için `$.store` içinde tutulur. Tutulan bilgiler path'ler ve kırmızı kayıtların key'leridir. Modül yeniden yüklenince sorun session başında geri okunur. Modül bir `/reload-plugins`, bir güncelleme ya da yeniden başlatma ile yüklenmiş olabilir. Ardından mod, önceki modülün yazdığı kırmızı kayıtları silebilir. Aynı path'leri yeniden göstermez ve notu tekrar göndermez. Bu pencerede ya da başka bir pencerede yapılan `off` sonrasında yalnız key'ler saklanır. Bu yüzden mod yeniden açılınca tree yeniden gösterilir. Her yazımda store'un o anda tuttuğu key'ler de eklenir. Böylece aynı repository'deki başka bir pencerenin sakladığı key'ler kaybolmaz ve temiz bir tree onun kırmızı kayıtlarını da kapatır.
7. `/commit-cadence` tree'yi o anda ölçer. Ayarı ve tree'deki değişiklikleri yazar.

Mod hiçbir işlemi durdurmaz. Hangi değişikliğin commit edileceğine siz karar verirsiniz. Model de notu bir engel olarak değil, hatırlatma olarak okur.

## Komut

    /commit-cadence            ayar ve tree'de şu an ne olduğu (/commit-cadence status da olur)
    /commit-cadence on | off   varsayılan açık

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install commit-cadence@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Sorunları sidebar'da görmek için [sidebar](../sidebar) modunu yükleyin. Sidebar yüklü değilse satırlar transcript'e yazılır.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=commit-cadence}, turn.complete, prompt.submit
    ❯ ./register.ts answers its own command: command.run{command=commit-cadence}
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts calls: $.command.register, $.process.run (via readTree), $.session.root (via readStored), $.sidebar.clear (via dropEntries), $.sidebar.set (via toPerson), $.store.delete (via saveOpen), $.store.get (via mergeStoredKeys, readSettings, readStored), $.store.set (via saveOpen, setEnabled), $.ui.log (via logOnce, toPerson)

Reach L2: mod bir process çalıştırır.

    1. Okur:         session'ın kendi dizininde git status'un listelediği path'leri; dosya içeriği, prompt ya da cevap okumaz
    2. Çalıştırır:   git status --porcelain=v1 -z; mod açıkken biten her main loop turn'ünde ve her /commit-cadence status komutunda bir kez
    3. Gönderir:     modele commit edilmemiş dosyaların sayısını ve ilk altı path'ini, bunları commit etmeyle ilgili tek bir cümleyle
    4. Saklar:       açık/kapalı ayarını $.store içinde; tree temizlenene kadar her repository için açık sorunu (commit edilmemiş path'ler ve kırmızı kayıtların key'leri); off sonrasında yalnız key'leri
    5. Düşman girdi: ekrana yazılan ve modele gönderilen tek metin git'in kendi yazdığı path'lerdir; altı ad ve bir sayıyla sınırlıdır; kontrol karakteri, çift tırnak, ters bölü, satır ya da paragraf ayırıcı veya yön karakteri içeren bir path git'teki gibi C-quote edilir; store'da modun hiç yazmadığı biçimde bir sorun kaydı yok sayılır

## Sınırlar

- Mod tree'yi ölçer, değişikliği kimin yaptığını ölçmez. Elle düzenlediğiniz bir dosya da modelin düzenlediği bir dosya gibi sayılır.
- Mod sadece session'ın kendi dizinini ölçer. Aynı session'da çalıştığınız başka bir repository okunmaz.
- Sadece main loop'un turn sonu ölçülür. Subagent'ların turn sonu ölçülmez.
- Ignore edilen path'ler hesaba katılmaz. `.claude/` altındaki untracked dosyalar da katılmaz, çünkü bu dizin otomatik üretilir.
- Mod dosyaları adlandırır, hunk'ları adlandırmaz. İki ilgisiz değişiklik içeren bir dosya tek bir path olarak görünür.
- Mod hiçbir şeyi commit etmez ve hiçbir işlemi durdurmaz.
- Mod'un kendi adımlarından biri başarısız olursa (örneğin store okunamazsa) session başlangıcı, turn sonu ve prompt mod yokmuş gibi devam eder. `/commit-cadence` komutu kayıtlı kalır. Başarısız adımın adını veren tek bir satır yazılır, örneğin `commit-cadence: the prompt step failed, <neden>`. Bu satır her adım için, o adımın hatası değişene kadar bir kez yazılır. Session başlangıcının, turn sonunun ya da prompt'un kendisi başarısız olursa hatası size olduğu gibi ulaşır ve mod satır yazmaz.
- Başlangıç dizini ya da onun saklı sorunu okunamazsa `/commit-cadence` kayıtlı kalır. İkisi de okunana kadar hiçbir hook ölçüm yapmaz ve hiçbir şey yazmaz. Böylece bir store key'i okunmamış bir dizinin adıyla oluşmaz ve okunmamış bir sorunun üzerine yazılmaz. Bunu tek bir satır söyler: `the start directory or its stored finding was not read, <neden>; the next turn or command reads them again`. Sonraki turn ya da komut ikisini yeniden okur. O zamana kadar komut başarısız olur.
- Store kirli bir tree'yi saklamayı reddederse kırmızı kayıt yazılmaz ve modele not gitmez, çünkü sorun yeniden yüklemeden sonra kalmazdı. Turn sonu satırı hatayı bir kez söyler. Sonraki turn aynı tree'yi yeniden gösterir. Store temiz bir tree'de sorunu silmeyi reddederse sorun saklı kalır ve sonraki turn onu kapatır.
- `off` önce sorunu unutur, sonra ayarı saklar. Store iki yazımdan birini reddederse komut başarısız olur ve mod açık kalır. Unutma reddedilirse hiçbir şey değişmez: sorun açık kalır ve aynı tree yeniden gösterilmez. Ayar reddedilirse sorun unutulmuş olur, bu yüzden sonraki turn tree'yi yeniden gösterir. Mod başka bir pencerede kapatıldıysa ve store bu penceredeki path'leri silmeyi reddederse, başarısız adımın satırı bir kez yazılır ve sonraki hook yeniden dener. O zamana kadar bu pencere ölçüm yapmaz ve not göndermez.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
