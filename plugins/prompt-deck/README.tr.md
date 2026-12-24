# prompt-deck

![](.claude-plugin/icon.png)

"devam et", "commitle", "testleri çalıştır" gibi kısa prompt'ları her gün tekrar tekrar yazarsınız. Bu mod, bu projede sık gönderdiğiniz kısa prompt'ları öğrenir. Bu prompt'lar, elle sabitlediğiniz prompt'larla birlikte prompt kutusunun üstündeki bantta gösterilir. Bir rakam tuşu ilgili prompt'u gönderir.

## Ne yapar

1. Yazdığınız ya da Remote Control ile gönderdiğiniz her prompt sayılır. Sayılan prompt'un baştaki ve sondaki boşlukları atılır. Prompt tek satır olmalı, 1 ile 80 karakter arasında olmalı ve slash komutu olmamalıdır. İçine resim ya da dosya yapıştırılmış bir prompt sayılmaz. Notification, peer mesajı, schedule ve başka plugin'lerin prompt'ları sayılmaz.
2. `/prompt-deck add <metin>` bir prompt'u elle sabitler. Sabitlenen prompt'lar bantta ilk sırada ve eklendikleri sırayla gösterilir. Sayılan prompt'lar sabitlenen bir prompt'u banttan çıkaramaz.

   Sabitlenen prompt'lar için uzunluk sınırı yoktur ve sayımlar gibi her proje için ayrı tutulur. Bant 5 prompt alır, bu yüzden en fazla 5 prompt sabitlenebilir. `/prompt-deck remove <n>` bir prompt'un sabitlemesini kaldırır.
3. Bir prompt 3 kullanımdan sonra bantta görünür. Bant en çok kullanılan 5 prompt'u gösterir. Kullanım sayısı eşit olan prompt'lardan en son kullanılan önce gelir. Bant `1: commitle  2: devam et ...` biçimindedir ve her prompt'un metni bant genişliğindeki payına göre kesilir. Dar bir ekranda bant alt satırda devam eder. Bu yüzden tuşu olan her prompt ekranda görünür.
4. Prompt kutusu boşken bir rakam tuşu ilgili prompt'u gönderir. Gönderim, tuştan yaklaşık 0,4 saniye sonra ve başka bir tuşa basmadıysanız olur. Bir tıklama ya da ctrl+x tab ve Enter da prompt'u gönderir. Bant ile her gönderim bir kullanım daha sayılır.
5. Bant alanında bir anket gösterilirken, bir turn çalışırken ya da bir agent'ın transcript'i ekrandayken bant çizilmez.
6. Sayımlar ve sabitlenen prompt'lar plugin store'da tutulur. Her proje için bir deck vardır ve projenin bütün session'ları bu deck'i ortak kullanır.

   Proje, session'ın başladığı dizinin git top level dizinidir. Git repository'si yoksa proje bu dizinin kendisidir. Bu yüzden Bash'te çalışan bir `cd` komutu deck'i değiştirmez. Deck'in store'daki key'i bu tam path'tir. Bu yüzden `app` adlı iki ayrı checkout iki ayrı deck tutar. Durum çıktısı projeyi path'inin son parçasıyla adlandırır.

   Her proje için en fazla 200 prompt tutulur. Sınır aşıldığında en az kullanılan ve en eski prompt önce silinir.

Bir tuşa basıldığında prompt, `$.prompt.submit({ text, asUser: true, consent })` ile gönderilir. Model prompt'u sizin yazdığınız bir mesaj gibi okur. Düğmeye siz bastığınız için başlayan turn da sizin turn'ünüz sayılır. Bir plugin prompt'unun taşıdığı `The prompt-deck plugin sent a message:` çerçevesi yoktur. Ekran prompt'u `Prompt from the prompt-deck plugin` etiketiyle gösterir. Prompt, session boşa çıkana kadar bekler.

`&& /<ad>` içeren bir prompt yazıldığı gibi gönderilir, çünkü gönderilen bir prompt bir komutun argümanı değildir. Engine prompt'u düşürürse ya da reddederse bunu tek bir satır söyler.

Canlı testte sabitlenen `Yalnız tamam kelimesini yaz.` prompt'u bantta `1: Yalnız tamam kelimesini yaz.` olarak göründü. `1` tuşu prompt'u gönderdi. Transcript prompt'u düz bir kullanıcı satırı olarak tuttu. Model `tamam` cevabını verdi.

## Komut

    /prompt-deck                açık mı kapalı mı, proje ve kullanım sayılarıyla prompt'lar
    /prompt-deck list           aynısı
    /prompt-deck add <metin>    kendi prompt'unuzu sabitler; sayılan prompt'lardan önce gösterilir
    /prompt-deck remove <n>     listenin n. sırasındaki prompt'u siler, sabitlenmiş ya da sayılmış; cevap silinen prompt'u yazar
    /prompt-deck clear          bütün prompt'ları siler
    /prompt-deck on | off       varsayılan açık; kapalıyken sayımlar korunur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install prompt-deck@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, command.run{command=prompt-deck}, prompt.submit, ui.render{component=AbovePrompt} (default matcher key: plugin)
    ❯ ./register.tsx calls: $.clock.now (via countUse), $.command.register, $.process.run (via resolveRoot), $.prompt.submit (via sendPrompt), $.session.root (via resolveRoot), $.store.get (via countUse, loadDeck), $.store.set (via saveCounts, savePins, setEnabled), $.ui.invalidate, $.ui.log, $.ui.resolve

Reach L2: mod git çalıştırır ve bir tuşa basıldığında Claude'a prompt gönderir.

    1. Okur:         gönderilen her prompt'un metnini ve kaynağını; session'ın başladığı dizini
    2. Çalıştırır:   projenin kökünü bulmak için session başlarken ve hook'lar yeniden yüklenirken git rev-parse --show-toplevel
    3. Gönderir:     saklanan bir prompt'u sizin mesajınız gibi, kullanıcı turn'ü olarak, sadece siz bastığınızda; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       $.store içinde, her proje için kullanım sayıları ve son kullanım zamanlarıyla en fazla 200 kısa prompt, en fazla 5 sabitlenmiş prompt; açık/kapalı ayarı
    5. Düşman girdi: sadece composer'dan ya da Remote Control'den gelen prompt'lar sayılır ve her /prompt-deck komutu sadece composer'dan ya da Remote Control'den çalışır; bu yüzden bir notification, bir peer, bir schedule ya da başka bir plugin deck'i sabitleyemez, açıp kapatamaz, silemez ya da okuyamaz; bozuk bir deck'in her kötü girdisi atılır, bu yüzden bozuk bir değer ya da bir slash komutu banda ulaşamaz

## Sınırlar

- 80 karakterden uzun ya da birden çok satırlı bir prompt hiçbir zaman sayılmaz. `/prompt-deck add` ise tek satırda her uzunluktaki prompt'u kabul eder. Tab dışında bir kontrol karakteri içeren prompt (örneğin terminalden yapıştırılan bir renk kodu) sayılmaz ve sabitlenmez, çünkü Claude Code o durumda bandı hiç çizmez.
- Rakam tuşları terminalde çalışır. Session'a bağlı başka bir ekranda düğmenin kendisine basın.
- Bantta olan bir rakamla başlayan bir prompt yazarken rakamdan sonra yaklaşık 0,4 saniyeden uzun beklerseniz deck'in prompt'u gönderilir. Cevap olarak yazdığınız tek bir rakam da aynı sonucu verir. Bunu önlemek için önce bir boşluk yazın. Prompt kutusu o zaman boş olmaz ve rakam metin olarak kalır.
- Bir tuşa basınca sadece metin gönderilir. Claude Code, metindeki bir `@dosya` için dosyayı eklemez. Model path'i okur ve dosyayı kendisi açar.
- Sadece büyük-küçük harf ya da noktalama farkı olan iki prompt ayrı ayrı sayılır.
- Açık/kapalı ayarı bütün projeler için ortak tek bir ayardır.
- Her `/prompt-deck` komutu sadece siz yazdığınızda (composer ya da Remote Control) çalışır; slash-chain ya da self-command ile gelen bir komut reddedilir.
- Git hiç çalışmazsa deck'in key'i session'ın dizini olur ve mod bunu bir kez söyler; git repository'si olmayan bir dizin ise session'ın dizinini sessizce kullanır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
