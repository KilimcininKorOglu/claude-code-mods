# limit-watch

![](.claude-plugin/icon.png)

Bir Claude aboneliğinin 5 saatlik bir limiti, 7 günlük bir limiti ve Fable gibi modellerin haftalık limitleri vardır. Bir Claude gateway'i de bir spend limit ekleyebilir. Claude Code bu limitleri sadece bir limit dolmak üzereyken bir bildirimle gösterir. Bu yüzden limitlerin durumunu ancak iş işten geçtiğinde öğrenirsiniz.

Bu mod limitleri session boyunca ekranda tutar ve her reset'e kalan süreyi gösterir. Ayrıca şu anki hızla bir limitin ne zaman dolacağını hesaplar. Modele limitleri okuyan bir tool verir. Bir limit %80 ile %95'i geçtiğinde bir uyarı yazar. `/limit-watch off` bunların hepsini durdurur. `/limit-watch on` hepsini yeniden başlatır.

## Ne gösterir

**[sidebar](../sidebar) içinde bir section.** Section her turn'den sonra, bir turn'ün ortasında Claude Code bir limitin değiştiğini bildirince ve her 60 saniyede bir güncellenir. Her limit için bir satır, altında da hız satırı gösterir:

    5h 9%, reset in 2h 36m
    7d 15%, reset in 5d 10h
    measuring the pace

Hız satırı şunlardan biridir:

- `5h hits 100% in ~1h 40m`: şu anki hızla bu limit, reset'inden önce dolar. Birden çok limit doluyorsa ilk dolan limit yazılır.
- `no limit fills before its reset`: hızı bilinen her limit, şu anki hızla dolmadan önce reset olur ya da hızı sıfırdır.
- `measuring the pace`: hiçbir limitin örnekleri henüz yeterince uzun bir aralığa yayılmadı.
- `5h limit reached`: bir limit %100'de.

Modele özel haftalık limit, 7 günlük limitten sonra modelin adıyla yazılır: `7d Fable 25%, reset in 6d 9h`. Hızı, 7 günlük limitin hızı gibi hesaplanır.

Sadece yüzde renklidir: %80'in altında yeşil, %80'den itibaren sarı, %95'ten itibaren kırmızı. Bu sınırlar pane'deki bar'ın sınırlarıyla aynıdır. Reset'e kalan süre gri renktedir. Hız satırında `limit reached` kırmızı, `hits 100% in` ifadesinin `~<süre>` kısmı sarı renktedir. Hiçbir limit dolmuyorsa satırın tamamı yeşil, hız hâlâ ölçülüyorsa gri renktedir.

Hesabın açık olan her penceresi, içlerinden birinin okuduğu en yeni yüzdeyi gösterir. Çünkü boşta bekleyen bir pencerede kendi son cevabının değerleri kalır. Reset zamanı geçen ama yeni bir okuması olmayan limit yüzde göstermez. Yerinde gri renkte `5h reset at 22:40, not read since` yazar.

Bir API key ile açılan session hiçbir limit göstermez. Bu durumda section `no usage limits reported yet` gösterir. Yeni bir session da Claude ilk cevabını verene kadar bu metni gösterir.

**Bir transcript satırı.** Sidebar kapalıysa ya da yüklü değilse section'ın yerine transcript'e bir satır yazılır. Bu satır reset'leri ve dolma zamanını geri sayım olarak değil, saat olarak gösterir:

    limit-watch: 5h 9%, resets 22:40 · 7d 15%, resets Tue 09:00 · measuring the pace

Yeni bir satır yalnızca durum değişince yazılır: bir limitin rengi değişince, bir limit reset olunca, hız satırının söylediği değişince (doluyor, dolmuyor, ölçülüyor, doldu), bir limit eklenince ya da çıkınca, `/limit-watch on` çalışınca ve `/clear`, resume ya da fork ile yeni bir konuşma başlayınca. Yalnızca yüzde veya süre değişirse satır yazılmaz. Başka bir güne düşen saat gün adıyla, altı gün ya da daha uzaktaki bir saat ise tarihiyle yazılır, örnek: `14 Oct 12:00`.

**`/limit-watch` ile açılıp kapanan bir pane.** Pane her limit için bir blok gösterir:

    5-hour limit · 9% used
    ██████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
    resets 22:40, in 2h 36m
    pace +4.2%/h over the last 38m

Bar, pane'in genişliğini doldurur. Bar %80'in altında yeşil, %80'den itibaren sarı, %95'ten itibaren kırmızıdır. Hız ölçülürken hız satırı, ne kadar daha örnek gerektiğini gösterir.

**`/limit-watch on` ve `/limit-watch off`.** Bu komutlar modun bütün izleme işini başlatır ve durdurur. Mod kapalıyken hiçbir örnek alınmaz: sidebar section'ı, transcript satırı, pane ve uyarı gösterilmez. Açık bir pane ve sidebar section'ı kaldırılır.

Ayar, bütün pencerelerin ortak kullandığı store'da saklanır. Bu yüzden bir pencerede çalıştırılan `off`, diğer pencereleri de ayarı okuyan bir sonraki hook'ta durdurur. Ayar, Claude Code yeniden başlatıldığında da korunur. Mod kapalıyken argümansız `/limit-watch` komutu pane açmaz ve `off.` cevabını verir.

**Modelin okuduğu bir tool: `mcp__limit-watch__limits`.** Tool, session başından itibaren ToolSearch ile yüklenmesi gerekmeden listelenir. Sadece okuma yaptığı için onay istemeden çalışır. Her çağrı limitleri yeniden okur. Böylece model limitlerin o anki durumunu alır. Cevap her limit için bir satırdır:

    Usage limits at 20:04 local time:
    - 5-hour limit: 41% used, resets 22:40 (in 2h 36m), pace +4.2%/h over the last 38m, resets before it reaches 100% at this pace

Tool'un açıklaması, modelden tool'u uzun ya da maliyetli bir işten önce ya da siz limitleri sorduğunuzda çağırmasını ister. Limitler okunamazsa tool hatayı cevap olarak verir. Mod kapalıyken tool hiçbir şey okumaz ve bunu söyler. Mod kapalıyken başlayan bir session tool'u listelemez. Modu açtığınızda tool bir sonraki turn ile listeye girer.

**Bir uyarı.** Bir limit %80'i geçtiğinde sarı, ardından %95'i geçtiğinde kırmızı bir uyarı yazılır. Uyarı sidebar'ın akışına girer. Sidebar kapalıysa ya da yüklü değilse transcript'e yazılır:

    limit-watch: 5-hour limit passed 80% (now 82%), resets 22:40 (in 1h 5m)

Her uyarı, limitin her döngüsünde sadece bir kez yazılır. Aynı döngüdeki yeni bir session uyarıyı tekrarlamaz. Aynı anda açık olan ikinci bir session da tekrarlamaz, çünkü mod her örnekte, uyarmadan önce uyarılmış seviyeleri store'dan yeniden okur. Ancak tam aynı anda örnek alan iki session'ın ikisi de uyarı yazabilir. Limit reset olduktan ya da reset'inden önce sıfırdan başladıktan sonra uyarılar yeniden yazılır.

**Modele bir not.** Bir limit %80, %90 ve %95'i geçtiğinde modele bir not gider. Böylece model durumu işinin ortasında öğrenir:

    limit-watch: the account's 5-hour limit passed 90% (now 91%), resets 22:40 (in 1h 5m). Tell the user in one line. This is information, not a reason to stop, shorten or defer the current task: keep working unless the user's own instructions say otherwise.

Not, ana loop'un bir sonraki tool sonucuyla gelir. Önce hiçbir tool çalışmazsa not bir sonraki prompt ile gelir. Limit birden fazla seviyeyi birden geçerse sadece en yüksek seviye söylenir. Her seviye, her konuşmada limitin her döngüsünde bir kez söylenir, çünkü her konuşmanın modeli kendi notuna ihtiyaç duyar. `/clear`, resume ya da fork ile başlayan konuşmanın modeline seviye yeniden söylenir. Başka bir session'ın store'a yazdığı uyarı bu notu engellemez. Bir subagent'ın tool sonucu notu almaz. Tool çağrısı reddedilirse ya da prompt düşürülürse not bir sonrakini bekler. Modu kapattığınızda ya da limit artık o seviyede değilse bekleyen not silinir. Not modeli bilgilendirir, hiçbir işi durdurmaz.

## Sayılar nasıl hesaplanır

- `$.session.usage()` her limiti `{ kind, percentUsed, resetsAt }` olarak verir. Bu değerler son API cevabından okunur. limit-watch bu değerleri şu anlarda okur: session başında, her ana loop turn'ünden sonra, Claude Code bir limitin değiştiğini bildirince, interaktif bir session'da her 60 saniyede bir, bir tool çağrısında ve `/limit-watch` pane'i açtığında. Başarısız olan bir okuma, uyarılar gibi sidebar'ın akışına ya da transcript'e bir kez `cannot read the usage limits: <error>` olarak yazılır. Bu hata hiçbir turn'ü ve komutu durdurmaz. 60 saniyelik timer da çalışmaya devam eder.
- Bir pencerenin aldığı son cevap eski olabilir. Pencereler okumalarını paylaşmadan önce ölçüldü: gece boyunca bekleyen bir pencere yedi saat %18 gösterdi, bu sırada diğerleri %25'e çıktı. Bu yüzden kendi değeri değişmeyen bir pencere, herhangi bir pencerenin sakladığı son değeri alır. Pencereler bir limiti sadece reset zamanı ikisinde de aynıysa paylaşır. Böylece başka bir hesabın penceresi kendi değerlerini korur. Saklanan değerden en fazla 5 puan düşük olan bir değer, geç gelmiş bir cevap sayılır ve yüksek olan kalır.
- `$.session.usage()` modele özel haftalık limitleri vermez. limit-watch bu limitleri hesabın usage endpoint'inden okur: `GET https://api.anthropic.com/api/oauth/usage`. Cevaptaki `limits[]` dizisinde türü `weekly_scoped` olan ve bir model adı içeren her kayıt bir limittir.
  - Mod `$.session.authorize()`'dan bir handle alır ve bu handle'ı `$.http.fetch`'e verir. Credential header'ını engine ekler. Bu yüzden mod token'ı hiçbir zaman görmez.
  - Hesap, bütün session'ları birlikte, endpoint'i en fazla 5 dakikada bir okur. Son okumanın zamanı ve sonucu `$.store` içinde tutulur. Bu yüzden bu 5 dakika içindeki ikinci bir session, bir reload ya da bir tool çağrısı saklanan okumayı gösterir ve istek göndermez.
  - Okuma şu anlarda yapılır: session başında, her ana loop turn'ünden sonra, `/limit-watch` pane'i açtığında ya da modu yeniden başlattığında ve bir tool çağrısında. İlk ikisi session'ın yanında çalışır. Bu yüzden geç cevap veren bir endpoint ilk prompt'u ve turn'ün sonunu bekletmez. Diğerleri cevabı en fazla 10 saniye bekler.
  - 60 saniyelik timer endpoint'i hiç okumaz. Bu yüzden boşta duran bir session hiçbir istek göndermez. First-party girişi olmayan bir session (bir API key, bir gateway ya da üçüncü taraf bir provider) hiç istek göndermez ve modele özel limit göstermez.
  - Bir HTTP 429 cevabı son okumayı korur ve endpoint'in `Retry-After` ile istediği bekleme süresini store'a yazar. Endpoint bir süre vermezse bekleme 15 dakikadır. Bekleme en az 1 dakika, en fazla 6 saattir. Bekleme bitmeden hiçbir session yeniden okumaz. Bu durum bir kez yazılır, örnek: `cannot read the per-model limits: HTTP 429; the reading of 21:10 stays, and the next read is at 21:40`. Tool'un cevabı da korunan okumanın zamanını gösterir.
  - Başka bir nedenle başarısız olan okuma bir kez `cannot read the per-model limits: <error>` olarak yazılır ve modele özel limitler kaldırılır. Böylece eski bir okuma güncelmiş gibi gösterilmez. Diğer limitler kalır.
- Her okuma bir örnektir (`{ at, percent }`) ve `$.store` içinde saklanır. Böylece Claude Code yeniden başlatıldığında hız bilgisi korunur. Bütün pencereler aynı örneklere ekleme yapar. Değişmeyen bir yüzde, kaç pencere açık olursa olsun dakikada yaklaşık bir örnek ekler.
- 5 saatlik limit ve spend limit, hızı örneklerinden hesaplar: yakın bir aralıktaki bütün örneklerden en küçük kareler yöntemiyle geçirilen doğrunun eğimi, saat başına yüzde olarak. Her örnek hesaba katılır. Bu yüzden aralığın iki ucundan birindeki tek bir tam sayı adımı hızı tek başına belirlemez. Aralık, 5 saatlik limit için son bir saat, spend limit için son 24 saattir. Böylece hız, şu anki çalışma temponuzu izler. Hız sadece örnekler en az 10 dakikaya (5 saatlik limit) ya da 2 saate (spend limit) yayıldığında gösterilir. Daha kısa bir aralık, yüzdedeki tek bir adımın iki katına çıkarabileceği bir hız verir.
- 7 günlük limit ve modele özel her haftalık limit, hızı döngünün şimdiye kadarki ortalaması olarak hesaplar: yüzde, döngünün başından beri geçen süreye bölünür (`resetsAt` eksi 7 gün). Geceler, boş saatler ve hiçbir session'ın çalışmadığı süre de bu süreye dahildir. Bu yüzden bu hız için örnek gerekmez. Hız, döngünün ikinci gününden itibaren gösterilir. Bu kural eklenmeden önce ölçüldü: 2,4 yoğun saatten sonra %4 kullanım, `7d hits 100% in ~2d 8h` olarak okundu, çünkü o saatlerin hızı iki güne aralıksız yayıldı. Aynı okumanın döngü ortalaması limiti yaklaşık 6 günde doldurur.
- Hız satırı, %100'e kalan süreyi `(100 - percent) / pace` ile hesaplar. Bu süreden önce reset olan bir limit dolan limit sayılmaz.
- `resetsAt` 5 dakikadan fazla kayarsa yeni bir döngü başlar. `resetsAt` değeri olmayan bir limitte yüzde yarım puandan fazla düşerse yeni bir döngü başlar. Yeni bir döngü, o limitin örneklerini ve uyarılarını temizler.
- Bir limit, `resetsAt` değişmeden, reset'inden önce de sıfırdan başlayabilir (7 günlük limitte iki kez ölçüldü: %82'den %0'a ve %98'den %0'a). 5 puandan büyük bir düşüş böyle bir başlangıç sayılır. Bu düşüş de örnekleri ve uyarıları temizler. 7 günlük ortalama bu andan itibaren hesaplanır, bu yüzden hız bir gün sonra yeniden gösterilir.
- Bilinmeyen biçimde saklanmış bir değer tek bir satırla bildirilir ve örnekler baştan başlar.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install limit-watch@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

Modu yerel bir checkout'tan tek bir session için yüklemek için:

    claude --plugin-dir plugins/limit-watch

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Bir Claude aboneliğiyle giriş yapın (`/login`). Bir API key ile açılan session hiçbir limit göstermez ve section `no usage limits reported yet` olarak kalır.
3. Bir prompt gönderin. Limitler son API cevabından alınır. Bu yüzden section ilk cevaptan sonra dolar. Pane'i `/limit-watch` ile açın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, turn.start, turn.complete, session.measure, classic.SessionStart, tool.describe{tool=/"^mcp__limit-watch__limits$"/}, tool.check{tool=/"^mcp__limit-watch__limits$"/}, tool.call{tool=/"^mcp__limit-watch__limits$"/}, tool.call, prompt.submit, command.run{command=limit-watch}, ui.render{component=Pane} (default matcher key: plugin)
    ❯ ./register.tsx calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.http.fetch (via fetchScoped), $.session.authorize (via bearerHandle), $.session.usage (via sample), $.sidebar.clear (via clearDrawings), $.sidebar.set (via toSidebar, toStream), $.store.get, $.store.set (via readEndpoint, runCommand, sample, scopedFailed), $.tool.register (via declareTool), $.ui.close (via clearDrawings, runCommand), $.ui.invalidate (via sample), $.ui.log (via logChange, toPerson), $.ui.open (via runCommand), $.ui.panes (via clearDrawings, runCommand), $.ui.resolve

Reach L3: mod network'e erişir.

    1. Okur:         $.session.usage'ın rate-limit window'larını (tür, kullanılan yüzde, reset zamanı); hesabın usage endpoint'indeki modele özel haftalık limitleri; hook'larının event payload'larını
    2. Çalıştırır:   hiçbir process; interaktif bir session'da 60 saniyelik bir timer, bir turn'den ve yeni bir konuşmadan sonra da kısa timer'lar
    3. Gönderir:     bir session çalışırken hesabın bütün session'ları için en fazla 5 dakikada bir, 429 beklemesi sırasında hiç, https://api.anthropic.com/api/oauth/usage adresine bir GET; session'ın credential'ını engine ekler ve mod onu hiçbir zaman görmez; model mcp__limit-watch__limits çağırdığında okuma modelin context'ine girer; geçilen seviyeyi söyleyen not da ana loop'un bir sonraki tool sonucuyla ya da prompt'uyla context'e girer
    4. Saklar:       her limitin örneklerini ve uyarılmış seviyelerini $.store içinde, her limit için en fazla 1500 örnek; usage endpoint'inin son okumasını, zamanını ve varsa 429 beklemesini; saklanan açık/kapalı ayarını
    5. Düşman girdi: kullanım değerleri ve endpoint'in JSON'u; bilinmeyen biçimde bir cevap ve bilinmeyen biçimde saklanmış bir değer bildirilir, hiçbir zaman güvenilir kabul edilmez; yüzdesi ya da adı okunamayan modele özel limit gösterilmez, model adının en fazla 40 karakteri gösterilir

## Sınırlar

- Yeni bir session, Claude ilk cevabını verene kadar hiçbir okuma göstermez, çünkü değerler son API cevabından alınır.
- 7 günlük limit, döngüsünün ilk 24 saatinde hız göstermez.
- 7 günlük hız hesabı, döngünün `resetsAt` değerinden tam 7 gün önce başladığını kabul eder.
- Usage endpoint'i belgelenmiş bir API değildir. Cevabının biçimi değişirse modele özel limitler tek bir satırla kaldırılır. Diğer limitler kalır.
- Bütün pencereler boşta beklerken yüzdeler son okumada kalır. Başka bir cihazdaki ya da claude.ai'daki kullanım bir sonraki cevapla görünür.
- Reset zamanı olmayan bir limit (bir spend limit böyle olabilir) pencereler arasında paylaşılmaz, çünkü iki hesabı ayıracak bir bilgi yoktur.
- Modun yeniden yüklenmesi, geçilmiş bir seviyeyi modele yeniden söyler.
- Bir spend limit %100'ü geçebilir. Bar dolu konumda durur, ancak yüzde artmaya devam eder.
- `/limit-watch` tek bir pane'i açar ve kapatır. İkinci çalıştırma pane'i kapatır. Mod kapalıyken argümansız komut hiçbir şey açmaz. `/limit-watch on` örneklemeyi yeniden başlatır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
