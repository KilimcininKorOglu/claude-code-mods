# error-poke

![](.claude-plugin/icon.png)

Modeli çalışır hâlde bırakırsınız. Döndüğünüzde session `API Error: Connection lost mid-response` hatasıyla boşta bekler ve iş yarıda kalmıştır. Engine yeniden denemelerini bitirip vazgeçmiştir ve modele devam etmesini söyleyen bir şey yoktur. Bu mod bu işi yapar. Bir API hatası bir turn'ü sonlandırınca modelin devam etmesi için tek bir devam prompt'u gönderilir. Bu işlem art arda en fazla 99 kez ya da `/error-poke limit <n>` ile belirlediğiniz sayı kadar tekrarlanır.

## Ne yapar

1. Mod ana loop'un `turn.complete` olayını izler. Subagent'ların turn'lerine dokunmaz.
2. Mod sadece tek bir bitiş türüne tepki verir: `reason: "error"`. Engine bu değeri, bir API hatası yüzünden sonlanan turn için verir. Bu durumda engine'in kendi yeniden denemeleri bitmiştir. Sizin yarıda kestiğiniz bir turn `aborted`, modelin reddettiği bir turn `refusal` değerini alır. Bu iki durumda prompt gönderilmez. Yeniden denemenin düzeltmediği bir hatada da prompt gönderilmez, tek bir satır yazılır. API'nin reddettiği bir istek (örneğin context sınırı), kullanamadığınız bir model, ödeme ve hesap sorunları böyledir.

       error-poke: the turn died on an API error another try does not fix (invalid request), so no continue prompt goes out. Send a prompt once it is fixed.

   Kaybolan bir oturum açma bilgisi ise yeniden denenir. Bu hata çoğu zaman kendiliğinden düzelir. `/login` komutundan sonra da iş kaldığı yerden sürer.
3. Mod, session boşa çıkınca çalışacak şu prompt'u gönderir:

       The previous turn was cut off by an API error, not by me. Continue where you stopped; do not start over. If you cannot tell how far you got, say so and stop.

   Yarıda kalan turn'ün işi transcript'te durur. Bu yüzden prompt, modelden işi tekrarlamasını değil, kaldığı yerden devam etmesini ister.
4. Prompt gönderilmeden önce bir süre beklenir. Art arda gelen her hatadan sonra bu süre uzar: 5 saniye, 15 saniye, 45 saniye, 135 saniye, ardından her seferinde 5 dakika. Aşırı yüklenmiş bir API genellikle saniyeler içinde düzelir. Saatlerce kapalı kalan bir API de bu sayede sınırın tamamını arka arkaya harcamaz. Bekleyen prompt şu durumlarda iptal edilir:

   - Bir prompt gönderirsiniz. Sonlanan turn henüz çalışırken kuyruğa yazdığınız prompt da sayılır.
   - Bir turn'ü yarıda kesersiniz.
   - `/error-poke off` komutunu verirsiniz.
   - Başka bir konuşmaya geçersiniz (`/clear`, `/resume`, `/branch`).

   Bir kullanım limiti yüzünden duran turn ise o limitin sıfırlanmasını bekler. Bunun nedeni, daha önce gönderilen her prompt'un aynı şekilde başarısız olmasıdır. Tek devam prompt'u, Claude Code'un kendi `You've hit your ... limit` metninde adı geçen session limiti ya da haftalık limit sıfırlandıktan beş dakika sonra gönderilir. Metinde bu iki limitin adı geçmiyorsa %100 ya da üstündeki limit beklenir. Birden çok limit doluysa en son sıfırlanacak limit beklenir:

       error-poke: the turn hit the 5h usage limit, continuing at 14:05 (in 2 h 5 min) (1/99)

   Claude Code, bir günden yakın bir sıfırlanmadan sonra kendisi de devam edebilir (`autoContinueAtUsageLimit` ayarı). Bunu sıfırlanmadan sonraki yaklaşık iki dakika içinde yapar. Bu devam, modun bekleyen prompt'unu iptal eder. Böylece iş bir kez sürdürülür. Mod geri kalan durumları karşılar. Sıfırlanma bir günden uzaksa ya da ayar kapalıysa Claude Code size bir soru sorar ve modun prompt'u siz soruyu cevapladıktan sonra çalışır ([Sınırlar](#sınırlar) bölümüne bakın). Claude Code'un beklemesini siz bitirirseniz işi yine mod sürdürür. Claude Code'un beklemesinde Esc'e basmak modun beklemesini iptal etmez. Bunu `/error-poke off` yapar.

   Kullanım limiti yalnızca turn'ü durduran hata o olduğunda beklenir. Limit doluyken, örneğin kullanım kredisiyle çalışırken bağlantı koparsa olağan bekleme süresi geçerlidir.

   Bir gateway'in arkasındaki başka bir sağlayıcının limitini session bilmez. Hata metninde `Usage limit reached for 5 hour` geçiyorsa (saat sayısı farklı olabilir) mod 30 dakikada bir yeniden dener. Böylece iş, limit açıldıktan en geç yarım saat sonra sürer.

   Her prompt ayrıca transcript'e tek bir satır yazar. Böylece session'ın neden otomatik olarak devam ettiğini bilirsiniz:

       error-poke: the turn died on an API error, continuing in 5 s (1/99)

5. Bir hata dizisi için en fazla 99 prompt ya da `/error-poke limit <n>` ile belirlenen sayı kadar prompt gönderilir. API'nin cevap verdiği bir turn bu diziyi bitirir. Bir sonraki hata yeniden 1'den başlar ve 5 saniye bekler. Sınıra ulaşılınca mod bunu bir kez söyler ve durur:

       error-poke: stopped after 99 continue prompts; the API keeps failing. Send a prompt to reset the count.

6. Kendi prompt'unuz da sayacı sıfırlar. Bu prompt composer'dan, bridge'den, SDK'dan ya da Slack'ten gelebilir. Claude Code'un arayüzde yaptığınız bir işlemden sonra gönderdiği devam prompt'u ve prompt-deck bandında bastığınız bir tuş da sayılır. Başka bir plugin'in gönderdiği prompt sayacı sıfırlamaz. [cache-warm](../cache-warm), resume'dan sonra cache'i sıcak tutmak için bir turn başlatır. Bu turn'de iş yapılmaz. Bu yüzden turn hatayla biterse devam prompt'u gönderilmez.
7. [sidebar](../sidebar) açıksa bu satırlar transcript yerine sidebar'ın stream'ine yazılır ve transcript temiz kalır. Sidebar'da `API error` ve kullanım limitinin adı kırmızı, sayı gri renktedir. Sayı sınırın %10 yakınına gelince sarıya döner. Durma satırı da kırmızıdır. Sidebar yoksa satırlar yukarıdaki gibi transcript'e yazılır.
8. Prompt, `$.prompt.submit({ text, asUser: true })` ile gönderilir. Model prompt'u sizin yazdığınız bir mesaj gibi okur. Bir plugin prompt'unun taşıdığı `The error-poke plugin sent a message:` çerçevesi yoktur. Ekran prompt'u yine modun prompt'u olarak etiketler. Hook'lar da onu modun prompt'u olarak görür.
9. Engine prompt'u düşürürse ya da reddederse (session meşgulse ya da bekleyen bir durdurma varsa) bu durum tek bir satırla gösterilir. Bir sonraki hataya kadar yeniden prompt gönderilmez.

Mod engine'in kendi `reason` değerini okur. `/error-poke` da son turn'ün nasıl bittiğini yazar. Gördüğünüz bir hata için prompt gönderilmediyse bu satır, engine'in hangi değeri verdiğini gösterir.

## Komut

    /error-poke            açık mı kapalı mı, sayı ve son turn'ün nasıl bittiği
    /error-poke on | off   varsayılan açık
    /error-poke limit <n>  art arda en fazla n devam prompt'u; 1 ile 999 arası, varsayılan 99, session'lar arasında korunur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install error-poke@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=error-poke}, prompt.submit, turn.start, classic.SessionStart, classic.StopFailure, turn.complete
    ❯ ./register.ts calls: $.clock.after (via armPoke), $.clock.now (via armPoke), $.command.register, $.prompt.submit (via pokeIfOn), $.session.usage (via readLimitWait), $.sidebar.set (via toPerson), $.store.get (via readLimit, readSettings), $.store.set, $.ui.log (via toPerson)

Reach L2: mod Claude'a prompt gönderir.

    1. Okur:         her ana loop turn'ünün nasıl bittiğini, her prompt'un kaynağını ve bir turn çalışırken gönderdiğiniz prompt'un metnini (onun turn'ünü tanımak için); bir API hatasının türünü ve metnini, rate limit hatasından sonra session'ın kullanım limitlerini; hiçbir dosyayı ve komutu okumaz
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     kendi session'ına, sizin mesajınız gibi, sabit tek bir devam prompt'u; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve sınırı $.store içinde; sayaç bir hata dizisi boyunca bellekte tutulur
    5. Düşman girdi: prompt metni modun içinde sabittir; prompt'a hiçbir transcript ya da API metni kopyalanmaz

## Sınırlar

- Mod engine'in `reason` değerine bakar. Engine bir hataya `error` dışında bir değer verirse prompt gönderilmez. `/error-poke` bu değeri yazar, böylece durumu görebilirsiniz.
- Hiç çıktı üretmeden başarısız olan bir turn de aynı şekilde devam ettirilir. Model ne kadar ilerlediğini bilmediğini söyleyebilir. Prompt da zaten bunu ister.
- Sayaç ve bekleyen prompt bellekte tutulur. Bu yüzden sayaç yeniden başlatmadan sonra 0'dan başlar ve limit beklemesi session ile birlikte biter.
- Sıfırlanmasına bir günden fazla olan bir limitten sonra ve `autoContinueAtUsageLimit` kapalıyken her limitten sonra Claude Code `What do you want to do?` sorusunu sorar. Soru açıkken hiçbir turn başlamaz ve devam prompt'u onun arkasında bekler. Bu yüzden bilgisayarın başından ayrılmadan önce soruyu cevaplayın (`Stop and wait for limit to reset`).
- Gateway'in hata metnine yazdığı sıfırlanma saati beklenmez, çünkü metinde saat dilimi yazmaz. Limiti başka sözlerle bildiren bir gateway için olağan bekleme süreleri geçerlidir. Bu süreler en fazla 5 dakikadır.
- API seviyesinde hiçbir şey yeniden denenmez. Mod yeni bir turn başlatır. Başarısız turn'ün harcadığı token'lar geri gelmez.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
