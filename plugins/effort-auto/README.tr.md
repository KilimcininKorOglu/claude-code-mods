# effort-auto

![](.claude-plugin/icon.png)

Tek bir effort ayarı bir session'ın tamamına uymaz. `max` bir "teşekkürler" için dakikalar ve token'lar harcar. `low` ise bir mimari sorusunu aceleye getirir. Bu mod, her prompt'unuzun ne kadar zor olduğunu küçük bir modele puanlatır. Ardından o turn'ü ve turn'ün başlattığı subagent'ları uygun effort ile çalıştırır. Puanlanan bir turn'ün kullanabileceği seviyeleri sınırlayabilirsiniz. Sonraki turn yine session'ın kendi effort'u ile başlar. Bu yüzden hiçbir ayarı geri almanız gerekmez.

## Ne yapar

1. Session boştayken yazdığınız her prompt önce en düşük effort'taki haiku'ya gönderilir. Haiku'ya tek bir soru sorulur: bu istek ne kadar düşünme gerektirir? Haiku tek kelimeyle cevap verir: `low`, `medium`, `high`, `xhigh` ya da `max`. Haiku, 4.000 karakterden uzun bir prompt'un ilk 2.000 ve son 2.000 karakterini okur. Bunun nedeni, isteğin çoğu zaman yapıştırılan bir log'dan sonra gelmesidir. Ölçülen cevap süresi yaklaşık 0,7 saniyedir.
2. Bir seviyeyi o seviyenin kendi kelimesiyle isteyen bir prompt, puan yerine o seviyeyi alır. Cümlenin geri kalanının dili fark etmez: "bunu max ile çöz", "use high effort", "effort: low". Bir seviyeyi sadece beş seviye kelimesi adlandırır. Şu prompt'lar puanlanır: işi zor ya da kolay olarak tanımlayan, dikkatli düşünmeyi isteyen ya da "yüksek effort" veya "maximum effort" diyen prompt'lar. Haiku `named` ve seviyeyi döndürür. Mod bu cevabı sadece prompt o seviyenin kelimesini içeriyorsa kabul eder. Bunun nedeni şudur: haiku sadece işi zor olarak tanımlayan prompt'lara da `named` cevabını verdi. Her prompt üç kez gönderilerek ölçüldü. Bir seviye adlandıran dokuz prompt, 27 gönderimin 27'sinde o seviyeyi aldı. İşi zor ya da kolay olarak tanımlayan ya da bir seviye kelimesini başka bir anlamda kullanan sekiz prompt ("a medium sized image", "the max value of the counter") 24 gönderimin 24'ünde puanlandı. Haiku "yüksek effort" için 3 gönderimin 3'ünde `named high` cevabını verdi. Kelime kontrolü bu cevapları puan olarak okudu. Haiku bazı prompt'larda seviyeden önce gerekçesini yazar. "minimum effort yeter: README düzelt" bunlardan biridir. Bu yüzden mod seviyeyi önce cevabın son satırında, sonra ilk satırında arar.
3. `/effort-auto levels low medium max`, puanlanan bir turn'ün kullanabileceği seviyeleri sınırlar. Bu seviyelerin dışındaki bir puan en yakın izinli seviyeye taşınır. Eşit uzaklıkta iki seviye varsa üstteki seçilir. Örneğin `low medium max` ile `high` puanı `medium`, `xhigh` puanı `max` ile çalışır. Prompt'un adlandırdığı bir seviye, izinli olmasa da kullanılır. Haiku yine bütün skalayı puanlar ve izinli seviyeleri bilmez. Haiku'ya sadece `low` ve `medium` söylendiğinde, "the max value of the counter overflows at high load; find why" için 3 gönderimin 3'ünde `named max` cevabını verdi. Bütün skala ile aynı prompt'u 6 gönderimin 6'sında puanladı. `/effort-auto levels all` sınırı kaldırır. Varsayılan ayar budur.
4. "devam et", "evet yap" ya da "go on" gibi sadece işi sürdüren bir prompt, aynı konuşmada son puanlanan turn'ün seviyesiyle çalışır. Bunun nedeni, haiku'nun sürdürülen işi görmemesidir. Artık izinli olmayan bir seviye en yakın izinli seviyeye taşınır. Bir prompt'un adlandırdığı seviye ise korunur. Konuşmada henüz hiçbir turn puanlanmadıysa turn session'ın effort'u ile çalışır. Haiku böyle bir prompt için `same` cevabını verir. Her prompt üç kez gönderilerek ölçüldü. Bu türden 16 kısa prompt, 48 gönderimin 48'inde `same` aldı. "devam et, max effort ile" ise 3 gönderimin 3'ünde `max` aldı.
5. O turn'deki her ana loop model isteği o seviyeyle gönderilir. Seviyenin session'ın kendi effort'unun altında ya da üstünde olması fark etmez. Claude Code turn'ün sonraki bir isteğini başka bir effort ile gönderirse o istek kendi effort'unu korur. Ölçülen davranış şudur: model, tanımında effort olan bir skill çalıştırdıktan sonraki istek o skill'in effort'unu taşıdı.
6. Puanlanan bir turn'ün başlattığı subagent, bütün çalışması boyunca turn'ün seviyesiyle çalışır. Turn bittikten sonra arka planda devam etse de bu geçerlidir. Bu subagent'ın başlattığı subagent da aynı seviyeyle çalışır. Ölçülen davranış şudur: sadece ana loop'un istekleri değiştirildiğinde bir subagent'ın istekleri hâlâ session'ın effort'unu taşıdı. İlk isteği session'ınkinden farklı bir effort taşıyan bir subagent'ın tanımında kendi effort'u vardır. Bu subagent kendi effort'unu korur.
7. Session'ın ayarlarına hiçbir şey yazılmaz. Turn bitince bir sonraki turn yine session'ın effort'u ile başlar. Bunun tek istisnası, o turn'ün kendi prompt'unun puanlanmasıdır.
8. Şu prompt'lar puanlanmaz: bir task bildirimi, bir plugin'in prompt'u ya da çalışan bir turn sırasında yazdığınız bir prompt. Bu prompt'un turn'ü ve subagent'ları session'ın effort'u ile çalışır. Bir slash command ve içinde `ultrathink` geçen bir prompt da puanlanmaz. Bunlar Claude Code'un verdiği effort'u korur: bir skill kendi effort'unu belirtebilir, `ultrathink` ise turn'ü `xhigh` seviyesine çıkarır.
9. Haiku 8 saniye içinde cevap vermezse ya da seviye veya `same` olmayan bir cevap verirse turn session'ın effort'u ile çalışır. Bunu tek bir satır söyler. Bu satır sidebar açıksa oraya sarı bir kayıt olarak, değilse transcript'e yazılır.
10. Puanlanan her turn'ün seviyesini ve izinli seviyeleri görürsünüz. [sidebar](../sidebar) açıksa bu bilgi, session boyunca kalan iki satırlık bir section'da gösterilir. Seviye `low` için gri, `medium` için yeşil, `high` için sarı, `xhigh` ve `max` için kırmızı renktedir. Bu renkler session-watch'ın effort için kullandığı renklerle aynıdır. Bir turn çalışırken ilk satır, o turn'ün effort'unu session'ın effort'unun yanında gösterir. Turn'ler arasında ise son biten turn'ün effort'unu gösterir. İkinci satır izinli seviyeleri gösterir:

       this turn high · session low
       allowed low · medium · high · xhigh · max

       last turn max (named) · session low
       allowed low · medium

   Prompt'un adlandırdığı seviyenin arkasında gri bir `(named)` yazar. Son puanlanan turn'den süren seviyenin arkasında gri bir `(same)` yazar. Puanlanmayan bir turn, Claude Code'un verdiği effort'u arkasında gri bir `(session)` ile gösterir. Kendi effort'u olan bir slash command'dan ya da bir `ultrathink` prompt'undan sonra bu, turn'ün effort'udur. Satır, sonraki turn'e kadar bunu session'ın effort'u olarak da gösterir. Bir `/clear`, resume ya da fork, son turn'ün effort'unu ilk satırdan kaldırır ve sürdürülecek bir seviye bırakmaz. `/effort-auto off` section'ı kaldırır. Sidebar kapalıysa puanlanan bir turn, başlangıcında transcript'e tek bir satır yazar:

       effort-auto: this turn max (named) · session low

Sonnet 5.5 üzerindeki canlı testte `levels low medium` ayarlıydı ve session `low` effort'taydı. İşi zor olarak tanımlayan ve bir Explore subagent'ı isteyen bir prompt `medium` ile çalıştı. Subagent'ın istekleri de `medium` ile gönderildi. Bir general-purpose subagent'ı isteyen "bunu max ile çöz" prompt'u `max` ile çalıştı. Subagent'ın istekleri de `max` ile gönderildi.

## Sadece prompt cache'in korunduğu modellerde

Bir effort değişikliği bütün prompt cache'in yeniden yazılmasına neden olabilir. Uzun bir konuşmayı yeniden yazmanın maliyeti, turn'ün kazandırdığından fazladır. Bu yüzden mod effort'u sadece effort değişikliğinde cache'i koruyan modellerde değiştirir: Opus 5.5, Opus 5.6, Sonnet 5.5, Sonnet 5.6, Fable 5.1, Fable 5.2 ve Haiku 5.5. Diğer modellerde hiçbir şeyi değiştirmez. Session böyle bir modelle çalışırken hiçbir prompt puanlanmaz. Mod, session'ın modelini her prompt'ta yeniden sorar. Bu yüzden bir `/model` değişikliği sonraki prompt'tan itibaren geçerli olur. Bir subagent'ın isteği de kendi modeline göre aynı şekilde kontrol edilir. Sonnet 5 üzerindeki bir canlı testte her istek session'ın effort'u ile gönderildi. Subagent'ın istekleri de buna dahildir.

Aynı konuşmada bir turn'den sonrakine effort değiştirilerek ölçüldü:

    Opus 5.5   high → low, low → max    cache read 58,408 each time, as at the same effort
    Sonnet 5   high → low, low → max    cache read 0, the whole conversation of about 73,700 tokens written again

Aynı yöntemle, kontrol olarak önce aynı effort'ta bir turn çalıştırılarak ölçüldü:

    Sonnet 5.5  medium → high, high → low   cache read 58,417 each time and about 5,500 written, as at the same effort
    Sonnet 5    medium → high               cache read 0, about 73,700 tokens written again

Aynı konuşmanın headless turn'leriyle, kontrol olarak önce iki low turn çalıştırılarak ölçüldü:

    Fable 5.2   low → high, high → low   cache read 35,127 to 35,155 and 14 written each time, as at the same effort
    Haiku 5.5   low → high, high → low   cache read 34,522 to 34,598 and 63 written each time, as at the same effort

Her modelde tek bir etkileşimli konuşmayla, kontrol olarak önce iki low turn çalıştırılarak ölçüldü:

    Opus 5.6    low → high, high → max, max → low   cache read 99,971 to 100,033 and 31 written each time, as at the same effort
    Sonnet 5.6  low → high, high → max, max → low   cache read 100,350 to 100,421 and 31 to 40 written, as at the same effort
    Sonnet 5    low → high, high → max              cache read 0, about 108,900 tokens written again each time

Canlı testte bir selamlaşma `low`, bir tasarım sorusu `max` puanı aldı. `max` turn'ü, `low` turn'ünün yazdığı cache'i okudu (74.079 token). Yeniden `low` effort'a dönen sonraki turn de 91.755 token okudu.

## Komut

    /effort-auto                      açık mı kapalı mı ve izinli seviyeler
    /effort-auto on | off             varsayılan açık
    /effort-auto levels               izinli seviyeler
    /effort-auto levels <level ...>   sadece bunlara izin verir, sıra fark etmez: levels low medium max
    /effort-auto levels all           her seviyeye izin verir; varsayılan

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install effort-auto@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=effort-auto}, prompt.submit, turn.step, agent.spawn, turn.complete
    ❯ ./register.ts calls: $.command.register, $.model.complete (via rate), $.session.model, $.sidebar.clear (via dropLine), $.sidebar.set (via sayFailed, toPerson), $.store.get (via readSettings), $.store.set (via setLevels, switchTo), $.ui.log (via sayFailed, toPerson)

Reach L3: mod puanladığı her prompt için bir model isteği gönderir.

    1. Okur:         yazdığınız her prompt'un metnini; session'ın modelini; subagent'larınkiler de dahil her model isteğinin modelini ve effort'unu
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     puanladığı her prompt'u, 4.000 karakterden uzunsa ilk 2.000 ve son 2.000 karakterini, Claude Code'un kendi API bağlantısı üzerinden haiku'ya
    4. Saklar:       açık/kapalı ayarını ve izinli seviyeleri $.store içinde; turn'ün ve her subagent'ın seviyesi, turn ya da subagent bitene kadar, son puanlanan seviye ise konuşma bitene kadar bellekte tutulur
    5. Düşman girdi: prompt haiku'ya bir <request> bloğunun içinde gönderilir; cevaptan sadece beş seviye kelimesinden biri ya da "same" alınır; bir "named" cevabı sadece prompt o kelimeyi içeriyorsa kabul edilir; bu yüzden başka bir şey söyleyen bir cevap hiçbir şeyi değiştirmez

## Sınırlar

- Puanlama, puanlanan her prompt için bir haiku isteği gerektirir ve turn'ü yaklaşık 0,7 saniye geciktirir. Modun kendi isteğiyle, Haiku 5.5 üzerinde 155 çağrıda ölçüldü: 0,50 ile 1,36 saniye. Çağrıların yarısı 0,69 saniye içinde, 152'si bir saniyenin altında bitti. Kısa bir prompt 548 input token ve 3 output token kullandı. Tek harfli kelimelerden oluşan ve 4.000 karaktere kesilen 6.000 karakterlik bir prompt 2.549 input token kullandı. Hiç cache okunmadı ya da yazılmadı. Haiku 5.5'in fiyatı milyon input token başına $0,10, milyon output token başına $0,50'dir. Bu fiyatla kısa bir prompt yaklaşık $0,00006, yani 1.000 kısa prompt yaklaşık $0,06 eder. Kesilen prompt için maliyet yaklaşık $0,00026'dır. Haiku'nun gerekçesini de içeren bir cevap 76 ile 114 output token kullandı. Bu, yaklaşık $0,00005 daha fazladır. Bir Claude aboneliğinde bu istek bunun yerine kullanım limitlerinizden düşer.
- Haiku sadece prompt'a göre karar verir, konuşmaya göre değil. "tamam" ve "lgtm" bir planı onaylayabilir ya da sadece konuyu kapatabilir. Haiku bunlara 6 gönderimin 6'sında `low` puanı verdi. "sonraki adıma geç" ya da "aynı hatayı diğer dosyada da düzelt" gibi sıradaki işin ne olduğunu söylemeyen kısa bir prompt ise 6 gönderimin 6'sında `same` aldı. Bu yüzden böyle bir prompt da son puanlanan seviyeyle çalışır.
- Son puanlanan turn, ne olursa olsun geçerlidir: `low` puanı alan bir "teşekkürler" sonrasında gelen "devam et" de `low` ile çalışır.
- Modun session sırasında yeniden yüklenmesi son puanlanan seviyeyi unutturur. Hemen ardından gelen bir "devam et" session'ın effort'u ile çalışır.
- Haiku, 4.000 karakterden uzun bir prompt'un ortasını görmez. Bu yüzden sadece orada duran bir istek hesaba katılmaz. İsteğin en sonda geldiği, yaklaşık 7.300 karakterlik üç prompt'la, her biri üç kez gönderilerek ölçüldü. Bir log'dan sonra gelen "bunu max ile çöz" 3 gönderimin 3'ünde `max` aldı. Haiku bunun yerine ilk 4.000 karakteri okuduğunda hiç `max` almadı.
- Kendi effort'u session'ınkine eşit olan bir skill, kendi effort'u olmayan bir skill'den ayırt edilemez. Bu yüzden turn kendi seviyesini korur.
- Başka bir kelimeyle adlandırılan bir seviye ("yüksek", "maximum", "extra high") diğer prompt'lar gibi puanlanır. İzinli seviyelerin dışındaki bir puan da bu seviyelerin içine taşınır.
- Kelime kontrolü, başka bir anlamda kullanılan bir seviye kelimesini adlandırılmış bir seviyeden ayıramaz. Bu kararı haiku verir. Bütün skala ile haiku böyle iki prompt'u 6 gönderimin 6'sında puanladı.
- Kendi effort'u session'ınkine eşit olan bir subagent, kendi effort'u olmayan bir subagent'tan ayırt edilemez. Bu yüzden bu subagent turn'ün seviyesiyle çalışır.
- Bir `max` turn'ü çok daha uzun düşünür ve maliyeti daha yüksektir. Canlı testte beş maddelik bir tasarım özeti 7 dakika ve 42.683 output token sürdü.
- Cache kontrolü sadece model adına bakar. Claude Code belgelerine göre şu durumlarda bir effort değişikliği her modelde cache'in yeniden yazılmasına neden olur: Amazon Bedrock'ta, Google Cloud'da, bir Claude apps gateway'inde ya da `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` ile.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
