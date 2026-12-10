# cache-warm

![](.claude-plugin/icon.png)

Claude Code konuşmanızı bir saat boyunca prompt cache'te tutar. Daha uzun ara verirseniz sonraki mesaj bütün context'i cache write fiyatıyla yeniden yazar. Claude Fable 5.2'de bu, 200k token için $3,20'dir. Aynı token'ları sıcak bir cache'ten okumak ise $0,04'tür. Bu mod, cache'i seçtiğiniz süre boyunca sıcak tutar. Soğuk bir cache'in maliyetini de gösterir.

Mod, Karan Bansal'ın cache-tax modunun (karanb192/claude-code-mods) davranışını izler. Ancak onun mesaj gönderme kontrolünü içermez. Kod yeni yazıldı.

## Ne yapar

**Cache'i sıcak tutar.** `/cache-warm` altı saatlik bir süre başlatır. Bu süre içinde mod, ana loop'un son model isteğinden 50 dakika sonra tool'suz bir `$.model.fork` gönderir. Fork session'ın kendi transcript'ini kullanır. Server bu çağrıyı cache'ten cevaplar. Bu da cache'in bir saatlik süresini yeniler. Her yeni istek ping'i ileri bir zamana taşır. Bu yüzden aktif kullandığınız bir session hiç ping göndermez. Bir session'ın ilk isteği de ping'i zamanlar. `/clear` ya da bir compaction'dan sonraki ilk istek de aynı şeyi yapar. Böylece ilk turn içinde bir saati aşan bir tool çağrısı da ping'ini turn'ün ortasında alır. Bu ölçüldü: ping `sleep 110` çalışırken gönderildi ve turn normal şekilde bitti.

**`always` ile süresiz çalışır.** `/cache-warm always` bir süre başlatmaz. Ping, session açık olduğu sürece her 50 dakikada bir gönderilir. Bunu sadece `/cache-warm off` bitirir. Bu ayar, modun kendi `$.store` dosyasında tek bir global key'dir. Bu yüzden her projenin sonraki her session'ı aynı döngüyü başlatır. Döngü session başında ve `/clear` sonrasında başlar.

- Her turn'ün sonunda son isteğin zamanı `$.store` içine yazılır. Kayıt session'ın id'si altında tutulur. Her ping de kendi okumasını oraya yazar. Bu yüzden çalışan bir konuşmaya sonradan yüklenen bir modül zamanında ping gönderir. Bu modül bir `/reload-plugins` ya da bir güncelleme ile yüklenmiş olabilir. Modül bu iki zamandan daha geç olanını kullanır. Sadece ping'lerle sıcak tutulan bir session'da son turn, cache'ten daha eskidir. İki zaman da bir saatten eskiyse cache silinmiştir. Bu durumda döngü bir sonraki turn'ü bekler. Böylece soğuk bir ping'in maliyeti ödenmez.
- Bunun için session'ın transcript'i kullanılmaz. Nedeni şudur: `/reload-plugins` transcript'e kendi satırını yazar ve dosyanın son yazılma zamanı bir istek gibi görünürdü. Bu ölçüldü: son turn'den 90 saniye sonra yapılan bir reload, ping'i 90 saniye geç zamanlardı. Transcript'i sadece henüz zaman kaydı olmayan bir session okur. Bu, eski bir sürümle çalışmış bir session'dır. Bu session transcript'inin son yazılma zamanını bir kez okur. Dosyanın yolunu Claude Code verir (`$.session.info()`). Bu yüzden bir shell `cd` komutu ya da kendi config dizininiz yolu değiştirmez. Bulunamayan bir transcript bir transcript satırında gösterilir. Bu makinede transcript tutmayan bir session da aynı şekilde gösterilir. Saatten ileri tarihli bir zaman kaydı ya da transcript yazımı hiçbir istek sayılmaz. Bu durum örneğin bilgisayarın saati geri alındıktan sonra olur. Session başı böyle bir zaman kaydını siler.
- Cache'in silindiğini gören bir ping bu döngüyü bitirmez. Bu ping'in ödediği cache write yeni cache'tir. Mod bunu bir transcript satırında gösterir, bu yazmayı session'ın sayacına ekler ve devam eder. Sıcak bir ping context'i cache read fiyatıyla okur. Bu, 200k token için yaklaşık $0,05'tir. Bu yüzden boşta geçen bir günün ping'leri yaklaşık $1,40 tutar.

**Cache silindiğinde durur.** Bu kural sonu olan bir süre için geçerlidir. `always` için geçerli değildir. Sıcak bir ping context'i okur ve sadece kendi birkaç token'ını yazar. Bir ping hiçbir şey okumazsa cache zaten silinmiştir. Okuduğunun onda biri kadar ya da daha fazlasını yazarsa da cache silinmiştir. İki durumda da cache write'ı ping'in kendisi ödemiştir. Bu durumda mod bu yazmayı session'ın sayacına ekler, durur ve nedenini gösterir. Mod şu durumlarda da durur: API fork'u bir hatayla cevaplarsa ya da fork cevap vermeden kesilirse. Hata satırı hatanın status'unu ve türünü gösterir. Engine'in fork'layacak bir şeyi olmadığında süre durmaz. Örneğin resume edilmiş bir process ilk cevabından önce fork yapamaz. Bu durumda mod bir sonraki cevabı bekler. Bu cevabın turn'ü ping'i yeniden zamanlar. Satır cache'in ne zamana kadar korunduğunu gösterir. Metin içermeyen bir cevap da cache'i okumuştur. Bu yüzden bir ping olarak sayılır. `always` ile böyle bir hata döngüyü sadece o turn için durdurur. Bir sonraki turn döngüyü yeniden başlatır. Böylece hiçbir şey çalışmazken session açık bir ayar tutmaz.

**Ödenmiş bir soğuk cache write'tan sonra otomatik başlar.** Bir turn, 20k token'ı aşan bir context'in en az yarısını yeniden yazabilir. Bu durumda mod bu soğuk yazmayı sayar ve altı saatlik bir süre başlatır. Daha uzun bir süre zaten çalışıyorsa yeni süre başlatılmaz. `always` ile altı saatlik süre başlatılmaz, çünkü süresiz döngü bu cache'i zaten sıcak tutar.

**Durumu gösterir.** `/cache-status` şunları gösterir: model, cache'in sıcak mı soğuk mu olduğu, context boyutu, soğuk maliyet, süre, başa baş noktası ve bu session'ın soğuk yazmaları.

Soğuk bir cache'e gönderdiğiniz mesaj hiçbir zaman durdurulmaz ya da geciktirilmez. Cache'inin süresi dolmuş, resume edilen bir session tek bir satır alır. Bu satır ilk mesajın maliyetini gösterir. Claude Code cache'in yaşını transcript'teki son cevaptan hesaplar. Bir ping ise transcript'e hiçbir şey yazmaz. Bu yüzden modun bu session için kaydettiği son ping cache'i bir saat içinde okuduysa bu satır yazılmaz.

**Resume'dan sonra bir keep-warm mesajı gönderir.** Resume edilen bir process kendi ilk cevabından önce fork yapamaz. `$.model.fork` bu durumda `nothing-to-fork` cevabını verir. Bu, headless bir `claude --resume` ile ölçüldü. Bu yüzden hiçbir ping gönderilemez. Bir session'ı kapatıp 30 dakika sonra yeniden açtığınızı düşünün. Siz bir şey yazmazsanız session bir saat dolduğunda cache'ini kaybeder. Bu yüzden mod şu durumda tek bir mesaj gönderir: bir süre ya da `always` çalışırken interaktif bir session resume edilmiştir, context'i 50k token ya da daha büyüktür ve cache'i hâlâ korunuyordur. Mod mesajı resume'dan üç saniye sonra `$.prompt.submit({ text, asUser: true })` ile gönderir. Model mesajı plugin çerçevesi olmadan okur:

    This message was sent by the cache-warm plugin, not by the person. The session was resumed, and a resumed session can keep its prompt cache warm only after a reply. Do not run a tool or continue a task. Reply with the single word: warm

Engine mesajı düşürürse ya da reddederse bu durum başarısız bir ping olarak gösterilir.

Bu gerçek bir turn'dür. Turn cache'i okur ve model tek bir kelimeyle cevap verir. Bu mesaj ve cevap konuşmada kalır. Turn'ün sonu ping'i yeniden zamanlar. Şu durumlarda hiçbir şey gönderilmez:

- Cache zaten silinmişse. Bir sonraki mesajınız aynı cache write'ı zaten öder.
- Bir `-p` çalıştırmasında.
- Siz bu üç saniye içinde bir mesaj gönderdiyseniz.

Diğer modlar bu turn'ü diğer turn'ler gibi görür. Task'lar açıksa `task-poke` bu turn'den sonra devam prompt'unu gönderebilir. `desk-notify` turn sonu bildirimini gösterir. Bu, resume edilen 116k token'lık interaktif bir session'da ölçüldü. Mesaj resume sırasında gönderildi ve model `warm` cevabını verdi. Sonraki ping fork yapıp 117k token okudu. Bir resume, prefix'in bir kısmını kendi kendine bozabilir. O session 116k token'ın 42k'sını yeniden yazdı. Son ping'inden 40 dakika sonra resume edilen başka bir session 4k token yazdı. Keep-warm turn'ü bu cache write'ı sizin ilk mesajınız yerine resume sırasında öder. Üç saniye, iki başlangıç hook'undan daha geç biten hook'tan itibaren sayılır. Bu hook'lar `classic.SessionStart` ve `session.start`'tır. İkisi belirli bir sırayla bitmez. Marketplace'in bütün modları yüklüyken `session.start`, `classic.SessionStart`'tan dört saniye sonra bitti. Bu ölçüldü. Sadece ilk hook'un başlattığı bir bekleme henüz başlamamış bir session buldu ve hiçbir şey göndermedi.

## Komutlar

    /cache-warm               altı saat sıcak tutar
    /cache-warm 90m           seçtiğiniz bir süre boyunca sıcak tutar (2h30m de olur)
    /cache-warm always        cache'i her projenin her session'ında süresiz sıcak tutar
    /cache-warm 6h every 2m   iki dakikada bir ping gönderir; bir test ayarı, en az 1m, bu süreden sonra unutulur
    /cache-warm status        status line metni
    /cache-warm off           durdurur, süreyi unutur ve always'i kapatır
    /cache-status             kart

## Ne gösterir

**Prompt'un altında bir status line.** Satır bir süre çalışırken ya da bir durmadan sonra gösterilir:

    cache-warm: 5h 10m left · ping in 37m · last ping read 200k $0.05 (05:42)
    cache-warm: stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone

`last` kısmı cache'i okuyan son isteği gösterir. Bu istek bir ping ya da bir ana loop turn'üdür, hangisi daha geç geldiyse. Örneğin `last ping read 200k $0.05` ya da `last turn read 250k $0.07` yazar, hiçbir zaman ikisini birlikte yazmaz. Bir turn'ün değerleri bütün turn'ü kapsar, yani her isteğin toplamıdır. Parantez içindeki saat, cevabın geldiği yerel saattir. Önceki bir günden gelen bir cevap günü ve ayı da gösterir, örneğin `(22 Sep 23:10)`. Kayıt `$.store` içinde session'ın id'si altında saklanır. Bu yüzden `/reload-plugins` ya da bir güncelleme kaydı hemen yeniden gösterir.

Bir süre çalışırken interaktif bir session satırı her dakika yeniden çizer. Böylece kalan süre ve sonraki ping'e kalan süre, turn'ler ve ping'ler arasında geri sayar. `last` kısmı da satırda kalır. Ping'den önceki son dakikada satır `ping now` gösterir, çünkü dakikalar yuvarlanır ve satır dakikada bir çizilir. Ping'in fork'u çalışırken satır `pinging…` gösterir. Engine'in fork'layacak bir şeyi olmadığında satır geri saymaz. Bunun yerine şunu gösterir:

    cache-warm: always · no ping before the next reply · cache holds until 19:16

**Sidebar açıkken her ping denemesi için bir stream kaydı.** Kayıt sidebar'ın log dosyasında da saklanır (`~/.claude/sidebar/<project>-<date>.log`). Böylece bir ping'in gönderilip gönderilmediğini ve ne yaptığını sonradan okuyabilirsiniz. Sidebar kapalıysa aynı metin bir transcript satırı olarak yazılır:

    ping sent · read 901k · wrote 0 · $0.45
    ping found the cache gone · read 0 · wrote 180k · $3.60
    ping not sent: the conversation has no reply to fork yet; the ping waits for the next reply, and the cache holds until 19:16
    ping failed: the ping failed, the API answered 529 (overloaded)
    keep-warm message sent: the session was resumed and its cache holds until 19:16; a resumed session pings only after a reply

[sidebar](../sidebar) açıkken status line sidebar'a taşınır. Sidebar'da `cache window` adlı bir section olur. Bu section session boyunca kalır ve her değişiklikte yeniden yazılır. Bu sırada status line boş kalır. Sadece kalan süre (ya da `always`) renklidir. Süre bir ping periyodundan önce bitecekse sarı, süre devam ederken yeşil, ilk turn beklenirken gridir. Ardından gelen ping ayrıntıları gri renktedir. Durmuş bir süre `stopped:` kısmını kırmızı, nedenini varsayılan renkte gösterir. Sidebar yoksa status line yukarıdaki gibi çizilir.

Durma nedeni bir turn boyunca gösterilir. Bir sonraki turn'de section bunun yerine boşta satırını gösterir. Bu satır gri renktedir. Sadece ödenmiş bir `N cold writes paid $X` kısmı sarıdır. Böylece pane biten bir sürenin son cümlesini değil, şu anki ölçümü gösterir. Neden transcript'te kalır. Hiçbir süre çalışmıyorken status line boştur:

    cache window
    off · 2 cold writes paid $6.30 · context 315k tokens

Süresi dolan bir süre, bir sonraki mesajınızla yeniden başlatılır. Yeni süre bitenle aynı uzunlukta ve aynı ping periyodundadır. Beklerken boşta satırı bunu gösterir:

    cache window
    off · 6h again at your next message · 1 cold write paid $4.01 · context 201k tokens

    cache-warm: the 6h window ran out; this message arms another one. /cache-warm off stops it.

Sadece süresi dolan bir süre yeniden başlatılır. Bir ping'in durdurduğu süre yeniden başlatılmaz. Bu durumda cache zaten silinmiştir. Bir sonraki mesajınızın soğuk cache write'ı kendi 6 saatlik süresini başlatır. `/cache-warm off`, yeniden başlatılmayı bekleyen bir süreyi unutur. `always` açıkken `/cache-warm` ile başlattığınız bir süre bittiğinde yeniden başlatılmaz. Yerine süresiz döngü devam eder ve sürenin ping periyodu unutulur.

Section'da süre satırının altında gri renkte ikinci bir satır vardır. Bu satır son transcript satırının kısaltılmış hâlidir. Soğuk bir cache write'ın maliyeti sarı renktedir. Süre satırı cache'in ne kadar süre tutulacağını gösterir. İkinci satır modun son olarak ne yaptığını gösterir:

    cache window
    6h left · ping in 50m
    cold write 201k tokens paid ($4.01)

**`/cache-status` kartı:**

    claude-fable-5-1
    state       warm, 42m left
    context     200,502 tokens
    cold cost   $4.01 to re-write it (warm turn $0.05)
    keep warm   on, 5h 10m left · ping in 37m · last ping read 200k $0.05 (05:42)
    break-even  up to 80 pings at the read rate cost one cold write, about 2d 18h of idle at one ping per 50m
    session     1 cold write paid, $4.01

**Bir transcript satırı.** Satır şu durumlarda yazılır: soğuk bir cache write bir süre başlattığında ya da bir resume soğuk başladığında. Bu satır modele gönderilmez. Mod çalışmıyorken (süre yok, `always` kapalı) satır sidebar'ın stream'ine yazılır. Transcript'e hiçbir şey yazılmaz. Sidebar kapalıysa bu satır gösterilmez. Mod çalışırken yazılan satır değişmez.

**Zamanlanmış bir iş ya da bir hook başarısız olduğunda bir transcript satırı.** Bu iş ping adımı, keep-warm mesajı ya da session başlangıcı, prompt, istek, turn sonu veya compaction adımı olabilir. Satır hatayı da gösterir, örneğin `the prompt step failed, <hata>`. Başarısız bir hook olayı durdurmaz. Mesaj, istek, turn'ün cevabı, resume ya da compaction yine devam eder. Olayın kendisi başarısız olursa hata size olduğu gibi ulaşır. Örneğin Claude Code bir compaction'ı bitiremezse bu olur. Mod bu durumda satır yazmaz. Session başlangıcı, prompt, istek, turn sonu veya compaction adımı aynı hatayla yeniden başarısız olursa yeni satır yazılmaz. Başka bir hata hemen kendi satırını yazar. Dakikalık yenileme kendi satırını (`the minute's redraw failed, <hata>`) üst üste gelen hatalarda bir kez yazar. Satır başarılı bir yenilemeden sonra yeniden yazılır. Yenileme başka bir hatayla başarısız olursa satır hemen yazılır.

## Fiyatlar

`hooks/pricing.ts` dosyasındaki tablo, Anthropic fiyat sayfasındaki her modelin üç fiyatını içerir: cache read, 1 saatlik cache write ve output. Fiyatlar Kasım 2026'da okundu. Bir model id'si, içinde geçen ilk model ailesinin fiyatını alır. Bu yüzden `claude-opus-4-1` Opus 4.1 fiyatıyla ($1,50 / $30 / $75), `claude-opus-4-8` Opus 4.8 fiyatıyla ($0,50 / $10 / $25) hesaplanır. `claude-opus-5-5` içinde `opus-5` de geçer. Bu yüzden kendi satırı önce gelir. Opus 5.5 $0,20 / $8 / $20 fiyatındadır ve Opus 5'ten ucuzdur. Fable 5.2 $0,20 / $16 / $40, Sonnet 5.5 $0,10 / $4 / $10 fiyatındadır. Haiku 5.5 $0,01 / $0,20 / $0,50 fiyatındadır. Prompt'u 100.000 token'ı aşan bir Haiku isteği bunların hepsi için $0,05 / $1 / $2,50 öder. Prompt; input, cache read ve cache write'tan oluşur. Mod bunu context'e, yani tek bir isteğin prompt'una göre belirler. Bir turn'ün bütün isteklerinin toplam kullanımına göre belirlemez. Bir ping'in bütün maliyeti hesaplanır: cache read, kendi cache write'ı, cache'lenmemiş input ve output. Cache'lenmemiş input taban fiyattan hesaplanır. Taban fiyat, 1 saatlik cache write fiyatının yarısıdır. Bilinmeyen bir model `n/a` gösterir.

Fast mode; Fable 5.2, Opus 5.5, Opus 5 ve Opus 4.8'i kendi taban fiyatlarıyla faturalandırır ($16, $8 ve $10 input). Cache çarpanları bu fiyatların üzerine uygulanır. `/fast` komutunun yazdığı `fastMode` ayarı açıkken mod şu fiyatları kullanır: Fable 5.2 için $0,40 / $32 / $80, Opus 5.5 için $0,40 / $16 / $40, Opus 5 ve 4.8 için $1 / $20 / $50. Mod bu ayarları session başında ve her ana loop turn'ünün sonunda okur. Böylece bir `/fast` bir sonraki turn'den itibaren hesaba katılır. `fastModePerSessionOptIn` değeri `true` olduğunda her session fast mode kapalı başlar. Bu durumda standart fiyatlar geçerlidir. Diğer bütün modeller standart fiyatlarını korur. Kart, fast mode'u sadece fiyatlar değiştiğinde gösterir:

    claude-opus-5-5 · fast mode rates (the fastMode setting)

Bir abonelikte dolar değerleri bir ölçüdür, faturanız değildir. Bir cache read'in 5 saatlik ve haftalık limitlerden nasıl düştüğü belgelenmemiştir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install cache-warm@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

Modu yerel bir checkout'tan tek bir session için yüklemek için:

    claude --plugin-dir plugins/cache-warm

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Diğer bütün keep-warm modlarını kapatın, örneğin `claude plugin disable cache-tax@claude-code-mods`. Aynı session'da iki keep-warm modu varsa her boşta kalma süresinde iki ping gönderilir.
3. Bir ping'in cache'inizi okuduğunu bir kez kontrol edin. Bunun yolu aşağıdaki "Kendi session'ınızda doğrulayın" bölümündedir.
4. Cache'i süresiz sıcak tutmak için bir kez `/cache-warm always` komutunu çalıştırın. Bu ayar globaldir. Her projenin sonraki her session'ı döngüyü otomatik başlatır. `/cache-warm off` döngüyü kalıcı olarak bitirir. Bu ayar yoksa bir süre sadece iki yolla başlar: `/cache-warm` ile ya da ödenmiş bir soğuk cache write'tan sonra.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, prompt.submit, command.run{command=cache-warm}, command.run{command=cache-status}, turn.step, turn.complete, session.compact
    ❯ ./register.ts answers its own command: command.run{command=cache-warm}
    ❯ ./register.ts answers its own command: command.run{command=cache-status}
    ❯ ./register.ts gating hook with .catch: classic.SessionStart
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts gating hook with .catch: session.compact
    ❯ ./register.ts calls: $.clock.after (via arm, scheduleKeepWarm), $.clock.every, $.clock.now, $.command.register (via registerCommands), $.fs.exists (via seedFromTranscript), $.fs.stat (via seedFromTranscript), $.model.fork (via forkPing), $.prompt.submit (via keepWarmAfterResume), $.session.id (via clearSession, readStored), $.session.info (via seedFromTranscript), $.session.model (via readStored), $.session.usage (via measure, startStored), $.settings.read (via readFast), $.sidebar.set (via logEvent, toSidebar, toStream), $.store.delete (via forgetOldWindow, forgetWindow, prune, pruneRequests, storeWindow, turnOff), $.store.get (via prune, pruneRequests, readAlways, restore, seedLastRequest)
    ❯ ./register.ts calls: $.store.keys (via prune, pruneRequests), $.store.set (via afterTurn, keepLastRead, storeWindow, warmCommand), $.ui.log (via guarded, logEvent, logOnce, seedFromTranscript, toStream), $.ui.status (via showStatusAt)

Reach L2: mod Claude adına model isteği ve mesaj gönderir.

    1. Okur:         her ana loop model isteğinin zamanını; her turn'ün ve her ping'in token sayılarını ve model id'sini; güncel context boyutunu; bir süreyi yeniden başlatmak için her mesajın kaynağını; Claude Code'un settings hook'ları için hesapladığı resume alanlarını; session id'sini ve modelini; modül çalışan bir konuşmaya yüklenirken bir kez, session'ın Claude Code'un verdiği yoldaki kendi transcript dosyasının son yazılma zamanını; session başında ve her turn sonunda fastMode ve fastModePerSessionOptIn ayarlarını; kendi $.store dosyasını. Bir prompt'un metnini, bir dosyanın içeriğini ya da bir tool sonucunu hiçbir zaman okumaz
    2. Çalıştırır:   bir süre ya da always döngüsü çalışırken her boşta kalma süresinde bir $.model.fork; test ayarı yoksa son istekten 50 dakika sonra (en az 1 dakika); mod kapalıyken hiçbir zaman; cache'in silindiğini gören bir ping sonu olan bir süreyi bitirir, always ile döngü devam eder; cache'i hâlâ korunan interaktif bir session resume edildikten sonra sizin mesajınız gibi bir keep-warm mesajı; bu gerçek bir turn'dür
    3. Gönderir:     fork'u, yani session'ın kendi transcript'i ve sabit tek satırlık bir prompt ile bir API isteğini; resume'dan sonra sabit keep-warm mesajını, konuşmanın bir turn'ü olarak
    4. Saklar:       $.store içinde bu session'ın id'si altında süre sonunu ve uzunluğunu, ping periyodunu, son ana loop isteğinin zamanını ve son ping ya da turn okumasını (token, maliyet, saat); ayrıca süre key'i gerektirmeyen global always ayarını. Bu session'ın biten süresi durdurulduğunda silinir; bütün session'ların biten süreleri herhangi bir session'ın bir sonraki başlangıcında silinir; başka bir session'ın istek zamanı ve son okuması bir saatten eskiyse silinir; herhangi bir session'ınki saatten ileri tarihliyse silinir. Soğuk cache write sayacı bellekte tutulur ve session ile birlikte silinir
    5. Düşman girdi: modun parse ettiği tek metin /cache-warm komutunun argümanıdır ve bir süre kalıbı ile üç kelimeye göre kontrol edilir; fork'un prompt'u sabittir; bu yüzden düşmanca hazırlanmış hiçbir metin fork'a ulaşamaz; modun yazmadığı bir store değeri (sayı olmayan bir süre sonu, en az değerin altındaki bir periyot, başka biçimde bir kayıt) ve saatten ileri tarihli bir zaman kaydı yok sayılır; session başı sayı olmayan süre sonunu, saatten ileri tarihli her zaman kaydını ve başka bir session'ın başka biçimdeki kaydını siler

## Kendi session'ınızda doğrulayın

Sahte saatle çalışan testler timer'ı ve puanlamayı doğrular. Ancak bir fork'un ana cache'i okuduğunu doğrulamaz. Bunu tek bir ping doğrular. Sıcak bir session'da:

    > Reply with one word: ready
    > /cache-warm 1h every 1m

Bir dakika sonra status line `last ping read <context'inize yakın bir değer> $...` göstermelidir. Bir `stopped: the ping read ...` satırı fork'un cache'i paylaşmadığını gösterir. Bu durumda mod zaten durmuştur. `/cache-warm off` testi bitirir.

## Sınırlar

- 50 dakikalık ping, ana konuşmanın kullandığı 1 saatlik cache seviyesine göre ayarlanmıştır.
- Sıcak bir ping sadece cache'in o anda sıcak olduğunu kanıtlar. Bazı değişiklikler süreden bağımsız olarak prefix'i bozar: bir model ya da effort değişikliği, düzenlenmiş bir CLAUDE.md, değişmiş bir tool listesi. Bu durumda maliyeti bir sonraki mesajınız öder.
- Bir ping'in output'u sınırlanamaz. Yüksek effort'taki bir model cevap vermeden önce düşünebilir. Status line, ping'in gerçekten faturalandırılan maliyetini gösterir.
- Resume mantığı iki yolla test edilir: `classic.SessionStart` olayını resume alanlarıyla tetikleyen hook testleri ve tmux'ta resume edilen interaktif bir session'ın canlı kontrolü. Bir resume'un bütün prefix'i koruyup korumadığı modun kontrolünde değildir. Ölçülen bir session'da 116k token'ın 42k'sı, başka bir session'da 4k'sı yeniden yazıldı.
- Soğuk cache write sayacı her session için ayrıdır ve bellekte tutulur. `/clear` sayacı sıfırlar.
- Store'un reddettiği bir komut hata verir ve session'da hiçbir şeyi değiştirmez. Bir ping'in ya da süre sonunun durdurduğu süre, store onu silmeyi reddetse de bu session'da durur. Bunu bir satır söyler. Session yeniden yüklenince süre geri gelir ve ping atar.
- Session başında store okunamazsa bu bir kez söylenir. Komutlar ve dakikalık yenileme yine başlar. Bu session'ın saklı durumu okunmadan hiçbir hook süre ya da zaman yazmaz. Sonraki her mesaj, turn ya da komut onu yeniden okur. Okuyabilen ilk hook saklı süreyi çalıştırır.
- Store `always` ayarını kaydettikten sonra `always` açıktır, sonraki bir adım başarısız olsa bile. Neyin başarısız olduğunu komutun cevabı ya da session başında bir satır söyler. Store session'ın eski süresinin sonunu silmemiş olabilir. Bu süre, başka bir session `always`'i kapatınca ve bu session yeniden yüklenince geri gelir. Ya da ping kurulmamış olabilir. Bu durumda ilk ping, bir sonraki turn'den bir periyot sonra gider.
- Fast mode istekten değil, `fastMode` ayarından, yani kaydedilmiş tercihten okunur. Claude Code bir session içinde standart hıza dönebilir: bir fast mode rate-limit bekleme süresi, biten kullanım kredileri ya da fast mode'u kapatan bir organizasyon yüzünden. Mod bunu görmez. Bu turn'ler standart fiyatla faturalandırılır, ama mod onları fast mode fiyatıyla hesaplar.
- Session fast hızda çalışırken bir ping'in, yani bir `$.model.fork` çağrısının da fast hızda çalışıp çalışmadığı ölçülmedi. Mod ping'i session'ın fiyatlarıyla hesaplar.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
