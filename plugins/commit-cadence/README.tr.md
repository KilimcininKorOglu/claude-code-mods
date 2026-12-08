# commit-cadence

![](.claude-plugin/icon.png)

Uzun bir session çoğu zaman yirmi değişmiş dosya ve tek bir büyük commit ile biter. Bu commit'te düzeltme, refactor ve deneme kodu birbirine karışır. Bu mod her turn'ün sonunda working tree'yi kontrol eder. Hâlâ commit edilmemiş dosyaları size ve modele gösterir. Böylece biten iş sona bırakılmaz, bittiği anda commit edilir.

## Ne yapar

1. Her main loop turn'ünün sonunda session'ın başladığı dizinde `git status --porcelain=v1 -z` çalıştırılır. Komutun listelediği bütün path'ler okunur, stage edilmiş olsun ya da olmasın. Ignore edilen dosyalar hesaba katılmaz. Üretilen `.claude/` dizinindeki untracked dosyalar da katılmaz.
2. Kirli bir tree, aynı path listesi için sadece bir kez gösterilir. Hiçbir şeyi değiştirmeyen sonraki turn'lerde yeni bir satır gelmez. Listeye yeni bir path eklenirse ya da listeden bir path çıkarsa satır yenilenir. Böylece uzun bir düzenleme sırasında aynı satır tekrarlanmaz.
3. Sorun [sidebar](../sidebar) stream'inde kırmızı tek bir satır olarak görünür. Sidebar kapalıysa satır transcript'e yazılır:

       commit-cadence: 2 uncommitted file(s): src/app.ts, src/new.ts

4. Bir sonraki prompt'unuzla birlikte modele bir not gönderilir. Bu notu sadece model okur. Not commit edilmemiş dosyaları listeler. Bitmiş ve doğrulanmış her parçanın hemen kendi commit'ine alınmasını ister. Not her sorun için bir kez gönderilir. Bir prompt notu taşır, sonraki prompt taşımaz.
5. Tree yeniden temizlenince yeşil bir satır sorunu kapatır: `the working tree is clean again`. Önce tree'nin son temiz olduğu andan bu yana yazılan kırmızı kayıtlar silinir. Böylece pane stream'ini geri yüklediğinde bu kayıtlar yeniden görünmez.
6. Sorun açık kaldığı sürece her repository için `$.store` içinde tutulur. Tutulan bilgiler path'ler ve kırmızı kayıtların key'leridir. Modül yeniden yüklenince sorun session başında geri okunur. Modül bir `/reload-plugins`, bir güncelleme ya da yeniden başlatma ile yüklenmiş olabilir. Ardından mod, önceki modülün yazdığı kırmızı kayıtları silebilir. Aynı path'leri yeniden göstermez ve notu tekrar göndermez.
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
    ❯ ./register.ts calls: $.command.register, $.process.run (via readTree), $.session.cwd, $.sidebar.clear (via dropEntries), $.sidebar.set (via toPerson), $.store.delete (via saveOpen), $.store.get (via loadOpen, readSettings), $.store.set (via saveOpen, setEnabled), $.ui.log (via toPerson)

Reach L2: mod bir process çalıştırır.

    1. Okur:         session'ın kendi dizininde git status'un listelediği path'leri; dosya içeriği, prompt ya da cevap okumaz
    2. Çalıştırır:   git status --porcelain=v1 -z; biten her turn'de ve her /commit-cadence komutunda bir kez
    3. Gönderir:     modele commit edilmemiş dosyaların sayısını ve ilk altı path'ini, bunları commit etmeyle ilgili tek bir cümleyle
    4. Saklar:       açık/kapalı ayarını $.store içinde; tree temizlenene kadar her repository için açık sorunu (commit edilmemiş path'ler ve kırmızı kayıtların key'leri)
    5. Düşman girdi: ekrana yazılan ve modele gönderilen tek metin git'in kendi yazdığı path'lerdir; altı ad ve bir sayıyla sınırlıdır

## Sınırlar

- Mod tree'yi ölçer, değişikliği kimin yaptığını ölçmez. Elle düzenlediğiniz bir dosya da modelin düzenlediği bir dosya gibi sayılır.
- Mod sadece session'ın kendi dizinini ölçer. Aynı session'da çalıştığınız başka bir repository okunmaz.
- Sadece main loop'un turn sonu ölçülür. Subagent'ların turn sonu ölçülmez.
- Ignore edilen path'ler hesaba katılmaz. `.claude/` altındaki untracked dosyalar da katılmaz, çünkü bu dizin otomatik üretilir.
- Mod dosyaları adlandırır, hunk'ları adlandırmaz. İki ilgisiz değişiklik içeren bir dosya tek bir path olarak görünür.
- Mod hiçbir şeyi commit etmez ve hiçbir işlemi durdurmaz.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
