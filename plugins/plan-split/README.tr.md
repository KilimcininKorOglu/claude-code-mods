# plan-split

![](.claude-plugin/icon.png)

Ana loop'u plan modunda bir modelle, diğer bütün modlarda başka bir modelle çalıştırır. Geçiş otomatik yapılır. Ayarlar `/plan-split` ile değiştirilir. Mod, `/plan-split on` çalıştırılana kadar kapalıdır.

Planı daha derin düşünen bir modelle, kodu başka bir modelle yazabilirsiniz. Varsayılan olarak plan modu Fable ile, diğer bütün modlar Opus ile çalışır. Plan moduna girerken ya da plan modundan çıkarken modeli elle seçmeniz gerekmez. Mod, ana loop'un her isteğinin modelini o anki permission mode'a göre değiştirir.

## Ne yapar

- **Plan modu** (`plan`): ana loop'un her isteği plan modeline gider.
- **Diğer bütün modlar** (`default`, `acceptEdits`, `auto`, `dontAsk`, `bypassPermissions`): ana loop'un her isteği kod modeline gider.
- **Permission mode bilinmiyorsa**: istek session'ın modelinde kalır. Bu durum sadece Claude Code'un permission mode bildirmediği yerlerde oluşur.
- **Subagent'lar** kendi modellerinde kalır. Mod sadece ana loop'un isteklerini değiştirir.

Mod, her istek gönderilmeden hemen önce permission mode'u Claude Code'a sorar. Bu yüzden nasıl değiştiği fark etmez. Turn sırasında Shift+Tab'a basarsanız değişiklik o turn'ün bir sonraki isteğinde geçerli olur. O sırada çalışan komut hata verse de sonuç aynıdır. Bir planı onayladığınızda aynı turn'ün sonraki isteği kod modelinde çalışır. Planı reddederseniz plan modu sürer.

Her model değişikliği [sidebar](../sidebar) içindeki `plan-split` section'ında görünür (`plan · claude-fable-5-1[1m]` ve altında iki ayar). Sidebar kapalıysa ya da yüklü değilse her değişiklik transcript'e bir satır yazar:

    plan-split: plan mode: the main loop runs on claude-fable-5-1[1m]

Sidebar'ı sonradan açarsanız section bir sonraki prompt'unuzda görünür.

## planla tetikleyicisi

Mod açıkken, `planla` kelimesiyle başlayan bir prompt, model onu okumadan plan moduna girer. Bu yüzden modelin `EnterPlanMode` çağırmasına güvenmeniz gerekmez. Plan modu her zamanki gibi biter: plan, `ExitPlanMode` aşamasında onayınıza sunulur ve orada kabul eder, reddeder ya da değiştirirsiniz. Mod bu aşamaya dokunmaz.

- **Eşleşir**: `planla`, `Planla: ...`, `PLANLA ...`. Baştaki boşluk atlanır. Daha uzun bir kelime (`planlama`, `planlaş`) ya da metnin ilerisinde geçen bir `planla` eşleşmez.
- **Hangi prompt'lar**: kim gönderirse göndersin, bir turn başlatan her prompt. Bunu siz yazabilirsiniz, bir `prompt-deck` tuşu gönderebilir ya da zamanlanmış bir görevden gelebilir. Argümanında ne yazarsa yazsın hiçbir slash komutu plan modunu başlatmaz.
- **`claude -p`**: böyle bir session'da `EnterPlanMode` tool'u yoktur. Bu yüzden `planla` ile başlayan bir prompt orada gönderilmez. Onun yerine `--permission-mode plan` ile başlatın.
- **Yalnızca yeni turn**: bir turn sürerken gelen mesaj plan modunu başlatmaz.
- **Plan modundaysa**: hiçbir şey olmaz. Mod ikinci kez girmez.
- **Not**: prompt, modele plan modunun açık olduğunu ve hiçbir şeyi değiştirmemesi gerektiğini söyleyen bir satır taşır. Motorun kendi plan modu notu düz bir prompt'ta modele bir istek geç ulaşır. Bu satır olmasa ilk istek korumasız çalışırdı.
- **Başarısız giriş prompt'u durdurur**: `EnterPlanMode` reddedilirse, hata verirse ya da 10 saniye içinde cevap vermezse prompt gönderilmez. Claude Code nedenini yazar (`Prompt dropped by a hook: plan mode could not be entered: <neden>`) ve metninizi giriş alanına geri koyar. Model bir planlama isteğini plan modunun dışında cevaplamaz.

Turn'ün ilk isteği zaten plan modelinde çalışır.

## Modeller

Bir ayar, Claude Code'un bir alias'ı (`fable`, `opus`, `sonnet`, `haiku`) ya da bir model id'sidir (`claude-fable-5-2`). Alias, Claude Code'un okuduğu şekilde okunur:

- `ANTHROPIC_DEFAULT_FABLE_MODEL` (ve `OPUS`, `SONNET`, `HAIKU` değişkenleri) tanımlıysa alias bu değişkendeki id'ye karşılık gelir, `[1m]` son eki de dahil.
- Değişken tanımlı değilse alias engine'e yazıldığı gibi gönderilir ve o ailenin en yeni modeli cevap verir. Ölçüldü: `sonnet`, `claude-sonnet-5-5` olarak cevap verdi.
- Boş, 200 karakterden uzun ya da içinde boşluk veya kontrol karakteri taşıyan bir değişken tanımsız sayılır, bu yüzden çıplak alias kullanılır. `:`, `@` ya da `/` içeren sabitlenmiş bir id (Bedrock, Vertex ya da inference-profile id'si) yine geçer.

Bu yüzden alias yeni model sürümlerini takip eder, model id'si ise sabit kalır.

## Bir geçişin maliyeti

Her model sadece kendi prompt cache'ini okur. Ölçüldü:

- Bir geçişten sonraki ilk istek bütün konuşmayı yeni modelin cache'ine yazdı (yaklaşık 94.000 token, cache'ten okuma yok).
- Sonraki istek cache'i normal şekilde okudu.
- Session'da daha önce kullanılmış bir modele geri dönüldüğünde, cache hâlâ geçerliyse o modelin eski cache'i okundu.

Bu yüzden plandan koda her geçiş, kod modelinde bir tam cache yazımına mal olur. Plan konuşması uzadıkça bu yazım da büyür.

## Session'ın modelinde kalan istekler

`/compact` ve başka modların konuşma üzerinden gönderdiği yan istekler bu moddan geçmez. Bu yüzden session'ın modelinde çalışırlar (`/model` ekranında görünen model). Ana loop başka bir modelde çalışırken bu istekler onun cache'ini okuyamaz. Ölçüldü: bir yan istek sadece ortak system prompt'u okudu (yaklaşık 88.000 token) ve konuşmayı session modelinin cache'ine yazdı.

- [cache-warm](../cache-warm) bu durumda session modelinin cache'ini sıcak tutar, ana loop'un kullandığı cache ise soğur. Böyle her ping para harcatır ve bir şey kazandırmaz.
- [memory-save](../memory-save) konuşmayı session'ın modeliyle okur.

Bunu önlemek için `/model` ile en çok çalıştığınız tarafın modelini seçin. Bu genellikle kod modelidir. O tarafın istekleri böylece tek bir cache'i paylaşır.

## Komut

    /plan-split               durum: açık ya da kapalı, iki model ve ana loop'un o anki permission mode'u
    /plan-split on            sonraki istekten itibaren istekleri moda göre ilgili modele gönderir
    /plan-split off           her istek yeniden session'ın modelinde kalır
    /plan-split plan <model>  plan modunun modeli, varsayılan fable
    /plan-split code <model>  diğer bütün modların modeli, varsayılan opus

Ayarlar bütün pencerelerin ortak kullandığı store'da tutulur ve her prompt'ta okunur. Bir pencerede yapılan değişiklik, diğer pencerelerde bir sonraki prompt'ta geçerli olur.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install plan-split@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. `/plan-split on` komutunu çalıştırın. Mod yüklendikten sonra kapalıdır ve açılana kadar hiçbir şeyi değiştirmez.
3. Başka modeller kullanmak için `/plan-split plan <model>` ve `/plan-split code <model>` komutlarını çalıştırın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=plan-split}, prompt.submit, turn.step
    ❯ ./register.ts calls: $.clock.sleep (via enterPlanMode), $.command.register, $.env.get (via aliasEnv), $.sidebar.clear (via dropSection), $.sidebar.set (via toPerson), $.state.get (via modeNow), $.store.get (via readSettings), $.store.set (via setModel, switchTo), $.tool.call (via enterPlanMode), $.ui.log (via toPerson)

Reach L2: mod Claude'un kendi isteklerinin modelini değiştirir ve plan moduna girer.

    1. Okur:         her prompt'un metnini ve komutunu, engine'in permission mode'unu, kendi EnterPlanMode çağrısının sonucunu, ana loop'un her isteğinin modelini ve dört ANTHROPIC_DEFAULT_*_MODEL değişkenini
    2. Çalıştırır:   bir prompt planla ile başladığında tek bir EnterPlanMode çağrısı; process çalıştırmaz
    3. Gönderir:     kendisi hiçbir şey göndermez; ana loop'un her isteğinin hangi modele gideceğini Claude Code'un kendi API bağlantısı üzerinden belirler ve planla ile başlayan bir prompt'a sabit tek bir bağlam satırı ekler
    4. Saklar:       açık/kapalı ayarını ve iki model ayarını $.store içinde
    5. Düşman girdi: bir model ayarı bir alias ya da model id'si olmalıdır (harf, rakam, `.`, `-`, `[`, `]`); başka her metin reddedilir. Boş, 200 karakterden uzun ya da içinde boşluk veya kontrol karakteri taşıyan bir alias env değişkeni tanımsız sayılır. Bir prompt plan modunu yalnızca ilk kelimesi `planla` ise ve bir turn başlatıyorsa başlatır; hiçbir slash komutunun metni ve ilk kelimeden sonraki hiçbir prompt metni plan modunu başlatmaz

## Sınırlar

- Her geçiş bütün konuşmayı yeni modelin cache'ine bir kez yazar ("Bir geçişin maliyeti" bölümüne bakın).
- Bir taraf için seçilen model, hesabınızın kullanabildiği bir model olmalıdır. API'nin reddettiği bir model, o isteğin başarısız olmasına neden olur.
- Context window'u konuşmadan küçük olan bir plan modeli isteğin başarısız olmasına neden olur. Session 1M window ile çalışıyorsa iki tarafta da `[1m]` son ekini koruyun.
- Gönderilmiş bir istek kendi modelinde tamamlanır. Shift+Tab bir sonraki istekten itibaren geçerli olur.
- `/compact` ve başka modların yan istekleri session'ın modelinde çalışır ("Session'ın modelinde kalan istekler" bölümüne bakın).
- planla tetikleyicisi yalnızca mod açıkken ve yalnızca bir turn başlatan prompt'un başında çalışır.
- Tetikleyici `EnterPlanMode` için en fazla 10 saniye bekler; daha yavaş bir cevap başarısız giriş sayılır.
- [effort-auto](../effort-auto) aynı isteklerin effort değerini değiştirir. İki mod birlikte çalışır. Effort, plan-split hangi modeli seçtiyse o modele uygulanır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
