# diagram-render

![](.claude-plugin/icon.png)

Model bir akışı ya da bir mimariyi anlatırken çoğu zaman bir mermaid diyagramı yazar. Ancak terminalde sadece diyagramın kaynak kodu görünür. Bu mod her mermaid bloğunu bilgisayarınızda yüklü `mmdc` ile resme çevirir. Resmi cevabın altına yerleştirir. Blok cevapta metin olarak kalır, resim bloğun altında görünür.

## Ne yapar

1. Bir cevap ekrana çizilirken içindeki her kapanmış ` ```mermaid ` bloğu sıraya alınır. Her turn'ün son metni de turn sonunda sıraya alınır. Hâlâ akmakta olan bir bloğun kapanış işareti henüz yoktur. Bu yüzden blok sırasını bekler.
2. Turn bitince sıradaki bloklar arka planda tek tek çizilir: `mmdc -i <hash>.mmd -o <hash>.png -b transparent -t dark -q -p <mod>/hooks/puppeteer.json`. Komut argv ile çalışır ve her blok için en fazla 60 saniye sürer. Dosyalar `$TMPDIR/diagram-render` altında durur ve bloğun hash'iyle adlandırılır. Bu sayede bir blok her session'da sadece bir kez çizilir.
3. Resim hazır olunca cevap, altında resimle birlikte yeniden çizilir. Resim en fazla 100 sütun genişliğinde ve 30 satır yüksekliğindedir. Resmin en-boy oranı korunur. Bir blok çizilirken `/diagram-render off` yazarsanız sıradaki bloklar çizilmez ve hiçbir satır yazılmaz.
4. `mmdc`'nin reddettiği bir blok için (örneğin syntax hatası olan bir blok) bir kez `a diagram was not rendered: Error: Parse error ...` log'u yazılır. Blok metin olarak kalır.
5. PATH'te `mmdc` yoksa mod bir kez `mmdc is not installed, so mermaid blocks stay text: npm i -g @mermaid-js/mermaid-cli` yazar. Başka hiçbir şey çalıştırmaz. `/diagram-render on` komutu `mmdc`'yi yeniden arar. Bu sayede kurulumdan sonra Claude Code'u yeniden başlatmanız gerekmez.
6. `mmdc` bir browser bulamazsa mod bir kez `PUPPETEER_EXECUTABLE_PATH` değişkeninin yüklü bir Chrome'u göstermesi gerektiğini yazar. Başka hiçbir şey çalıştırmaz.
7. `mmdc` zamanında cevap vermezse mod bunu bir kez yazar ve bir sonraki turn'ün sonunda yeniden sorar.

Daha uzun bir fence'in içinde gösterilen blok (` ````markdown ` bloğundaki bir mermaid örneği) metindir ve çizilmez.

Resim, kitty grafik protokolünü destekleyen terminallerde (kitty, Ghostty) ssh üzerinden de görünür. iTerm2 3.5 ve sonrasında Claude Code'un fullscreen görünümüyle görünür. tmux'ta sadece `allow-passthrough` ve `focus-events` açıksa ve tmux'ın çalıştığı terminal resim gösterebiliyorsa görünür. Diğer terminallerde resmin yerinde `mermaid diagram 1` yazısı görünür. Resmi sadece terminal arayüzü çizer.

`mmdc` headless bir browser'da çalışır. Bu yüzden mod iki şeyi ondan uzak tutar. Browser'a kimsenin dinlemediği bir proxy verilir ve isim çözümlemesi kapatılır. Bu sayede web'deki bir resmi gösteren blok hiçbir istek göndermez. `mmdc` modun kendi dizininde çalışır, çünkü puppeteer çalışma dizininde bulduğu `.puppeteerrc.cjs` dosyasını çalıştırır ve clone'ladığınız bir repo böyle bir dosya içerebilir.

macOS'ta yapılan canlı testte iki düğümlü bir flowchart 1,4 saniyede çizildi. Resmin byte'ları, kendini Ghostty olarak tanıtan bir terminale, aynı terminale ssh üzerinden ve kendini iTerm2 olarak tanıtan bir terminale ulaştı. Modun browser ayarları olmadan yerel bir test sunucusuna ulaşan dört blok, bu ayarlarla sunucuya hiçbir istek göndermedi.

## Komut

    /diagram-render            açık mı kapalı mı, mmdc bulundu mu ve bu session'daki sayılar
    /diagram-render on | off   varsayılan açık

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install diagram-render@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Mermaid CLI'ı yükleyin: `npm i -g @mermaid-js/mermaid-cli`. CLI çizimi puppeteer ile yapar. npm, puppeteer'ın browser indirmesini atlarsa `PUPPETEER_EXECUTABLE_PATH` değişkenini yüklü bir Chrome'a ayarlayın. Örnek: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
2. Resimleri görmek için resim gösterebilen bir terminal (kitty, Ghostty, fullscreen görünümle iTerm2) kullanın.
3. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, command.run{command=diagram-render}, turn.complete, ui.render{component=AssistantMessage}
    ❯ ./register.tsx calls: $.clock.after, $.command.register, $.env.get (via workDir), $.fs.read (via renderOne), $.fs.write (via renderOne), $.process.run (via runMmdc), $.store.get (via readSettings), $.store.set (via runCommand), $.ui.invalidate (via drain, readSettings, runCommand), $.ui.log (via mmdcReady, refused, stop), $.ui.resolve
    ❯ ./register.tsx env writes: nothing
    ❯ ./register.tsx env reads: TMPDIR

Reach L2: mod process çalıştırır ve dosya yazar.

    1. Okur:         modelin cevaplarının metnini ve çizilen her PNG'yi
    2. Çalıştırır:   cevap verene kadar mmdc --version; her yeni blok için argv ile, modun kendi dizininde mmdc
    3. Gönderir:     modele hiçbir şey; mmdc'nin açtığı browser ağa çıkamaz
    4. Saklar:       bloğun kaynağını ve PNG'sini $TMPDIR/diagram-render altında; açık/kapalı ayarını $.store içinde
    5. Düşman girdi: blok kaynağı modelden gelir ve mmdc'ye sadece mmdc'nin parse ettiği bir dosya olarak ulaşır; mermaid bloğu headless bir browser'da çalıştırır, bu yüzden düşmanca bir blok ağa çıkamayan o browser'ın içinde çalışır

## Sınırlar

- Resimler bellekte tutulur. Resume edilen bir session'ın eski cevapları, bir sonraki turn bitene kadar resimsiz çizilir.
- Bir bloğun web'den gösterdiği resim yüklenmez. Böyle bir resmi düğüm şekli olarak kullanan blok reddedilir.
- Bir cevabın resimleri terminale toplam 2 MiB'a kadar byte olarak gönderilir. Bu sınırı aşan resim dosya adıyla gönderilir. O dosyayı sadece aynı makinedeki kitty ve Ghostty açabilir.
- Tema şeffaf zemin üzerinde koyu renktir. Açık renkli bir terminalde çizgiler zor görünür.
- Mod `$TMPDIR/diagram-render` altındaki dosyaları silmez. Geçici dizini işletim sistemi temizler.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
