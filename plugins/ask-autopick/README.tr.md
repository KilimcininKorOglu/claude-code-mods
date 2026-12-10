# ask-autopick

![](.claude-plugin/icon.png)

Uzun bir işi başlatıp bilgisayarın başından ayrıldığınızı düşünün. Bir saat sonra döndüğünüzde session'ın, modelin ilk dakikada sorduğu bir soruda beklediğini görürsünüz. Bu mod bu durumu önler. Bir soru belirlediğiniz süre boyunca cevapsız kalırsa mod, modelin kendi önerdiği seçeneği seçer ve iş devam eder. Mod, siz açana kadar kapalıdır.

## Ne yapar

1. Mod açıkken modelin `AskUserQuestion` ile sorduğu her soruyu izler. Soru her zamanki gibi ekrana gelir ve cevabınızı bekler. Başka bir mod'un `$.ui.ask` ile sorduğu soruya mod dokunmaz. Bu soru sizi bekler, çünkü önerilen seçeneğin işaretini model yazmamıştır.
2. Bekleme süresi bitmeden cevap verirseniz cevabınız olduğu gibi işlenir. Varsayılan süre 10 dakikadır. Bu durumda mod hiçbir şey yapmaz.
3. Süre içinde cevap gelmezse mod her soruyu, o sorunun önerilen seçeneğiyle sizin yerinize cevaplar. Engine soruyu kapatır. Transcript bu cevabı sizin verdiğiniz bir cevap gibi gösterir.

   Tool, modelden önerdiği seçeneği en başa koymasını ister. Bu seçeneğin adı (`label`) `(Recommended)` ile biter. Soru başka bir dilde yazıldıysa model bu kelimeyi o dilde yazar. Mod ilk seçeneği sadece şu durumda seçer: seçeneğin adı parantez içinde bu kelimeyle biter ve başka hiçbir seçenek bu işareti taşımaz. Mod bu kelimeyi İngilizce, Türkçe, Almanca, İspanyolca, Portekizce, Fransızca, İtalyanca, Felemenkçe, Lehçe, Rusça, Çince, Japonca ve Korece olarak tanır. Çince ve Japoncada kullanılan tam genişlikli parantezler de kabul edilir.
4. Cevapla birlikte modele tek bir not gönderilir. Not, modele üç şey söyler: süre içinde cevap vermediniz, bu yüzden seçim sizin kararınız değil, varsayılan bir seçimdir. Model bunu bir sonraki cevabında size söylemelidir. Canlı testte model, seçimi sizin yapmadığınızı gerçekten söyledi.
5. Hangi seçeneğin seçildiğini gösteren tek bir kayıt yazılır. [sidebar](../sidebar) açıksa kayıt sidebar'ın stream'ine yazılır. Kapalıysa transcript'e bir satır olarak yazılır. Sidebar'da seçilen cevap sarı, soru ve diğer kısımlar gri renktedir:

       ask-autopick: no answer in 10 min, picked the recommended option: Renk? → Mavi (Önerilen)

6. Üç tür soruda hiçbir seçenek seçilmez: ilk seçeneği işaretsiz olan sorular, ikinci bir seçeneği de işaretli olan sorular ve birden çok cevap alan (`multiSelect`) sorular. Bu sorular sizi beklemeye devam eder. Bekleme süresi dolduğunda soru hâlâ açıksa durumu gösteren sarı bir kayıt yazılır. Süre dolmadan cevapladığınız veya kapattığınız soru için kayıt yazılmaz.
7. Mod'un kendi adımı başarısız olursa soru sizi bekler. Örneğin mod ayarlarını okuyamazsa bu olur. Transcript'e nedeni gösteren bir satır yazılır: `the question step failed, <hata>`. Cevap vermeden kapattığınız bir soru, soruyu sorana kapatılmış olarak ulaşır. Mod bu durumda satır yazmaz.

Canlı testte açık bırakılan bir soru hem 1. hem de 5. dakikada `Mavi (Önerilen)` cevabını aldı. Model işe bu cevapla devam etti.

## Komut

    /ask-autopick             açık mı kapalı mı ve bekleme süresi
    /ask-autopick on | off    varsayılan kapalı; session'lar arasında korunur
    /ask-autopick 20          20 dakika bekler; 1 ile 120 arası, varsayılan 10, session'lar arasında korunur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install ask-autopick@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Modu `/ask-autopick on` ile açın. Mod açılana kadar hiçbir soruyu cevaplamaz.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=ask-autopick}, tool.call{tool=/"^AskUserQuestion$"/}
    ❯ ./register.ts gating hook with .catch: tool.call{tool=/"^AskUserQuestion$"/}
    ❯ ./register.ts calls: $.clock.after (via answerOrPick), $.command.register, $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand), $.ui.log

Reach L2: mod bir soruyu sizin yerinize cevaplayabilir.

    1. Okur:         modelin yaptığı her AskUserQuestion çağrısının sorularını ve seçeneklerin adlarını
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     önerilen seçeneklerin adlarını çağrının cevabı olarak ve modele tek bir not; sadece süre dolduktan sonra ve sadece mod açıkken
    4. Saklar:       açık/kapalı ayarını ve bekleme süresini $.store içinde
    5. Düşman girdi: bir seçenek sadece modelin yazdığı öneri işaretini taşıyorsa seçilir; soru listesi olmayan bir çağrı için seçim yapılmaz ve kayıt yazılmaz; seçenekleri liste olmayan bir soru için seçim yapılmaz ve kayıt yazılmaz, çünkü engine bu soruyu tool'un şemasına uymadığı için hemen reddeder; metni olmayan bir soru için ve adı olmayan bir seçeneği bulunan bir soru için seçim yapılmaz; mod cevaba kendisi hiçbir metin eklemez

## Sınırlar

- Mod, modelin işaretine güvenir. Önerilen seçenek ne yaparsa yapsın seçilir.
- Öneri kelimesi listede olmayan bir dilde sorulan soru sizi beklemeye devam eder.
- 10 dakika ve daha uzun bekleme süreleri canlı olarak ölçülmedi. 1 ve 5 dakikalık süreler ölçüldü.
- Bekleme sırasında modu başka bir pencereden kapatırsanız soru sizi beklemeye devam eder.
- Claude Code'un kendi `CLAUDE_AFK_TIMEOUT_MS` ayarı soruyu hiç cevap vermeden kapatır. Bu ayar mod'un bekleme süresinden kısaysa soruyu önce o kapatır ve mod hiçbir seçenek seçmez.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
