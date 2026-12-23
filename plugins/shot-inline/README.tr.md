# shot-inline

![](.claude-plugin/icon.png)

Model bir screenshot alır ya da bir resmi okur ve bundan bir sonuç çıkarır. Siz ise sadece bir dosya path'i görürsünüz. Modelin neye baktığını kontrol etmek için dosyayı kendiniz açmanız gerekir. Bu mod, modelin kaydettiği ya da okuduğu her PNG ve JPG dosyasını tool satırının altına çizer. Böylece modelin baktığı screenshot'u dosyayı açmadan görürsünüz.

## Ne yapar

1. Mod üç tür tool çağrısını izler ve her birinden resmin path'ini alır:
   - Playwright `browser_take_screenshot` çağrısı: sonucun link verdiği dosya. Göreli bir link, session'ın başladığı dizine göre okunur, çünkü Playwright server'ı dosyayı oraya yazar. Bu kural bir Bash `cd` komutundan sonra da geçerlidir.
   - Bir `.png`, `.jpg` ya da `.jpeg` dosyasını okuyan `Read` çağrısı.
   - Böyle bir dosyayı adlandıran ve onu yazan bir Bash komutu. Komutta birden çok dosya varsa en son adlandırılan dosya önce gelir. Bir resmin sadece adını kullanan komut (`ls`, `git add`) resim çizdirmez. Göreli bir path, komutun başındaki `cd` dizinine göre okunur. Komut `cd` ile başlamıyorsa shell'in bulunduğu dizin kullanılır.
2. Her tool satırı resmin kendine ait bir PNG kopyasını tutar: `$TMPDIR/shot-inline/<tool çağrısının id'si>.png`. Satır, modelin o anda baktığı resmi gösterir. Sonraki screenshot aynı dosyanın üzerine yazılsa ya da dosya silinse bile bu resim değişmez. İçeriği PNG olan bir dosya olduğu gibi kopyalanır. Diğer dosyalar `sips` ile PNG'ye çevrilir, çünkü terminal sadece PNG çizer.
3. Tool satırı resmi, resmin kendi oranını koruyarak altına çizer. Resim en fazla 80 sütun genişliğinde ve 24 satır yüksekliğindedir. Terminal daha darsa genişlik de azalır. Küçük bir resimde her 8 pixel için bir sütun kullanılır, böylece resim gerilmez.
4. Resmin nasıl çizildiği terminale göre değişir:
   - kitty ve Ghostty (`TERM` değeri `xterm-kitty` ya da `xterm-ghostty`) pixel'lerin kendisini çizer. Kopyayı terminal kendisi okur. ssh üzerinden okuyamaz, bu yüzden orada resmin byte'larını alır.
   - iTerm2 3.5 ve sonrası, fullscreen rendering açıkken (`/tui fullscreen`) pixel'lerin kendisini çizer. iTerm2 resmin byte'larını alır ve bunun sınırı 2 MiB'dır. Daha büyük bir kopya önce `sips` ile küçültülür.
   - Diğer bütün terminaller aynı kutuyu blok hücrelerle çizer. Fullscreen rendering kapalıyken iTerm2 de böyledir. Bunun için `sips`, hücrelerin taşıdığı pixel'lerden oluşan bir BMP yazar. Mod bu BMP'nin satırlarını okur.
5. Varsayılan olarak her blok hücre, ikiye iki pixel'lik bir quadrant karakteridir (`▘`, `▞`, `▐`, `▙` ve diğerleri). Hücrenin pixel'leri, en geniş dağılımı olan renk kanalının ortasından ikiye ayrılır. Parlak taraf kendi ortalama rengiyle çizilir, koyu taraf background olur. Bu yöntem yatayda half-block'un iki katı pixel verir. Bunun bedeli, dört pixel için sadece iki renk kullanılmasıdır. `/shot-inline glyphs half` half-block'a (`▀`) geri döner: her hücre iki pixel taşır ve her pixel kendi rengindedir. Saydam bir pixel, terminalin background rengini gösterir.
6. Her resmin hücreleri, resmin çizildiği en yeni kutu için tutulur. Bu yüzden bir resize hücreleri yeniler. Resim en yeni 200 resmin dışında kaldığında hücreleri de silinir. Başarısız olan bir çizim bir kez bildirilir ve aynı boyutta yeniden denenmez.
7. Resume edilen ya da branch ile ayrılan bir konuşma, eski satırlarını kopyalarından çizer. Mod'u yeniden yüklenen bir session da böyledir. `/clear` sonrasında resim yoktur.

Daha ince sextant (2'ye 3) ve octant (2'ye 4) karakterleri kullanılamaz. Bu karakterler Basic Multilingual Plane dışındadır ve `Raster` onları reddeder. Ölçüm: `cell 42 holds code point 118089, beyond the Basic Multilingual Plane; the engine drew its own`.

tmux'taki canlı testte aynı anda yapılan iki `Read`, üçüncü bir `Read` ve bir Playwright screenshot'u kendi satırlarının altına çizildi. Ardından ilk dosyanın üzerine yazıldı ve üçüncü dosya silindi. Her satır, iki farklı pencere boyutunda da ilk resmini çizmeyi sürdürdü. `claude --continue` eski satırları yeniden çizdi.

## Komut

    /shot-inline                      açık mı kapalı mı, bu konuşmanın resimleri ve bu terminalin resmi nasıl çizdiği
    /shot-inline on | off             varsayılan açık
    /shot-inline glyphs half | quadrant   terminal resmi kendisi çizmediğinde kullanılan hücre türü; varsayılan quadrant

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install shot-inline@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Resmin kendisini görmek için kitty, Ghostty ya da `/tui fullscreen` açıkken iTerm2 kullanın. VS Code terminali, Terminal.app, Windows Terminal, conhost ve tmux içindeki bir session blok hücreleri gösterir.
2. `sips` macOS ile birlikte gelir. Bir JPG'nin kopyası, iTerm2 için küçültülen kopya ve blok hücreler için gereklidir. Diğer işletim sistemlerinde bir PNG, kitty ve Ghostty'de yine çizilir. Diğer bütün yollar log'a bir kez `a picture was not drawn: ...` yazar.
3. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, classic.SessionStart, command.run{command=shot-inline}, tool.call{tool=Read}, tool.call{tool=Bash}, tool.call{tool=?}, ui.render{component=ToolUse}
    ❯ ./register.tsx calls: $.clock.after (via pixelsFor), $.clock.now, $.command.register, $.env.get (via copyPath, readPixels), $.fs.copy (via keepCopy), $.fs.exists (via dropBmp, keepCopy, prepare, recall), $.fs.read (via headSize, imageOf, pixelsFor), $.fs.remove (via dropBmp), $.fs.stat (via keepCopy, prepare, recall), $.fs.write, $.process.run (via makeDir, sips), $.session.cwd, $.session.root, $.store.get (via readSettings), $.store.set (via runCommand, setGlyphs), $.ui.invalidate (via readSettings, remember, runCommand, setGlyphs), $.ui.log (via report), $.ui.resolve
    ❯ ./register.tsx env writes: nothing
    ❯ ./register.tsx env reads: SSH_CONNECTION, TERM, TERM_PROGRAM, TERM_PROGRAM_VERSION, TMPDIR

`tool.call{tool=?}`, Playwright screenshot tool'udur: `/^mcp__(plugin_playwright_)?playwright__browser_take_screenshot$/`. Bu değer bir sabit olduğu için validator onu yazmaz. `$.fs.write` satırı, validator'ın `$.fs.copy` çağrısını listeleme biçimidir. Mod'un kendisi böyle bir çağrı yapmaz.

Reach L2: mod process çalıştırır ve dosya yazar.

    1. Okur:         Read ve Bash çağrılarının input'unu, Playwright screenshot sonucunu, adı geçen her resim dosyasını, kendi kopyalarını ve BMP'lerini; TERM, TERM_PROGRAM, TERM_PROGRAM_VERSION, SSH_CONNECTION ve TMPDIR değişkenlerini
    2. Çalıştırır:   argv ile sips (bir JPG'nin PNG'si, küçültülmüş PNG, hücrelerin BMP'si) ve mkdir -p
    3. Gönderir:     modele hiçbir şey; makineden dışarı hiçbir şey çıkmaz, sadece ssh üzerinden bağlı bir terminal resmin byte'larını alır
    4. Saklar:       çizilen her resmin PNG kopyasını, sadece sizin okuyabileceğiniz biçimde $TMPDIR/shot-inline altında; bir BMP'yi çizim sürdüğü kadar (bir yeniden çizim onu keserse yarım dakika); açık/kapalı ve glyphs ayarlarını $.store içinde
    5. Düşman girdi: bir path modelin komut metninden gelir; sips'e tek bir mutlak argv öğesi olarak verilir, hiçbir zaman bir shell'den geçmez ve sadece dosyanın var olduğu doğrulandıktan sonra kullanılır

## Sınırlar

- Resim dosyasının adını çalışma anında oluşturan (bir değişken ya da glob kullanan) bir Bash komutu fark edilmez. Komutun sadece taşıdığı ya da eski zamanını koruyarak kopyaladığı bir resim, yazılmış sayılmaz.
- `~` ile başlayan bir path genişletilmez.
- `$TMPDIR/shot-inline` altındaki kopyaları mod silmez. Temp dizinini işletim sistemi temizler. Kopyası kalmayan eski bir satır resimsiz çizilir. Session, kesilen bir çizimden sonraki yarım dakika içinde kapanırsa bir BMP de orada kalır.
- Bir JPG, EXIF yönüne göre döndürülmez.
- kitty ve Ghostty'de fullscreen rendering açıkken Claude Code, bir resmi okuyan `Read` için kendi önizlemesini de çizer (640'a 400 pixel'lik bir resimde 27'ye 8 hücre). Mod'un daha büyük resmi bunun yerine geçmez, onunla birlikte görünür.
- Bir quadrant hücresi iki renkte dört pixel taşır. Bu yüzden 80'e 24 hücrelik bir kutu 160'a 48 pixel'dir. Bir half-block hücresi kendi renklerinde iki pixel taşır, yani aynı kutu 80'e 48 pixel'dir. Resim tanınabilir, ancak keskin değildir.
- Terminalin renk derinliğini engine seçer. tmux'ta engine 24 bit değil, 256 renk kodları yazdı.
- Resmi sadece terminal arayüzü çizer. Masaüstü uygulaması satırlarını olduğu gibi gösterir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
