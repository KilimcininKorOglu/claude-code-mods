# cache-warm

![](.claude-plugin/icon.png)

Claude Code konuşmanızı bir saat boyunca prompt cache'te tutar. Daha uzun ara verirseniz sonraki mesaj bütün context'i cache write fiyatıyla yeniden yazar. Claude Fable 5.2'de bu, 200k token için $3,20'dir. Aynı token'ları sıcak bir cache'ten okumak ise $0,04'tür. Bu mod, cache'i seçtiğiniz süre boyunca sıcak tutar. Soğuk bir cache'in maliyetini de gösterir.

Mod, Karan Bansal'ın cache-tax modunun (karanb192/claude-code-mods) davranışını izler. Ancak onun mesaj gönderme kontrolünü içermez. Kod yeni yazıldı.

## Ne yapar

**Cache'i sıcak tutar.** `/cache-warm` altı saatlik bir süre başlatır. Bu süre içinde mod, ana loop'un son model isteğinden 50 dakika sonra tool'suz bir `$.model.fork` gönderir. Fork session'ın kendi transcript'ini kullanır. Server bu çağrıyı cache'ten cevaplar. Bu da cache'in bir saatlik süresini yeniler. Her yeni istek ping'i ileri bir zamana taşır. Bu yüzden aktif kullandığınız bir session hiç ping göndermez. Bir session'ın ilk isteği de ping'i zamanlar. `/clear` ya da bir compaction'dan sonraki ilk istek de aynı şeyi yapar. Böylece ilk turn içinde bir saati aşan bir tool çağrısı da ping'ini turn'ün ortasında alır. Bu ölçüldü: ping `sleep 110` çalışırken gönderildi ve turn normal şekilde bitti.

**`always` ile süresiz çalışır.** `/cache-warm always` bir süre başlatmaz. Ping, session açık olduğu sürece her 50 dakikada bir gönderilir. Bu ayar, modun kendi `$.store` dosyasında tek bir global key'dir. Bu yüzden her projenin sonraki her session'ı aynı döngüyü başlatır. Döngü session başında ve `/clear` sonrasında başlar. `/cache-warm stop` döngüyü yalnızca bu konuşmada, `/clear`'a kadar durdurur. Bu durdurma `$.store` içinde session'ın id'si altında saklanır. Bu yüzden modül yeniden yüklense de durdurma kalır. Diğer session'larda döngü devam eder. `/cache-warm off` ise `always`'i bütün session'lar için kapatır.

- Her turn'ün sonunda son isteğin zamanı `$.store` içine yazılır. Kayıt session'ın id'si altında tutulur. Her ping de kendi okumasını oraya yazar. Bu yüzden çalışan bir konuşmaya sonradan yüklenen bir modül zamanında ping gönderir. Bu modül bir `/reload-plugins` ya da bir güncelleme ile yüklenmiş olabilir. Modül bu iki zamandan daha geç olanını kullanır. Sadece ping'lerle sıcak tutulan bir session'da son turn, cache'ten daha eskidir. İki zaman da bir saatten eskiyse cache silinmiştir. Bu durumda döngü bir sonraki turn'ü bekler. Böylece soğuk bir ping'in maliyeti ödenmez.
- Bunun için session'ın transcript'i kullanılmaz. Nedeni şudur: `/reload-plugins` transcript'e kendi satırını yazar ve dosyanın son yazılma zamanı bir istek gibi görünürdü. Bu ölçüldü: son turn'den 90 saniye sonra yapılan bir reload, ping'i 90 saniye geç zamanlardı. Transcript'i sadece henüz zaman kaydı olmayan bir session okur. Bu, eski bir sürümle çalışmış bir session'dır. Bu session transcript'inin son yazılma zamanını bir kez okur. Dosyanın yolunu Claude Code verir (`$.session.info()`). Bu yüzden bir shell `cd` komutu ya da kendi config dizininiz yolu değiştirmez. Bulunamayan bir transcript tek bir satırda gösterilir. Bu makinede transcript tutmayan bir session da aynı şekilde gösterilir. Bu satır sidebar açıksa oraya sarı bir kayıt olarak, değilse transcript'e yazılır. Saatten ileri tarihli bir zaman kaydı ya da transcript yazımı hiçbir istek sayılmaz. Bu durum örneğin bilgisayarın saati geri alındıktan sonra olur. Session başı böyle bir zaman kaydını siler.
- Cache'in silindiğini gören bir ping bu döngüyü bir sonraki turn'e kadar durdurur. Bu ping'in ödediği cache write bir sonraki ping'e kadar kalmaz. Bu ölçüldü: böyle bir ping'den bir periyot sonra gönderilen 25 ping'in 25'i cache'i yine silinmiş buldu. Sıcak bir ping'den sonra gönderilen 354 ping'in 353'ü ise cache'i okudu. Döngü devam etseydi bütün context'in maliyeti her 50 dakikada bir yeniden ödenirdi. Bir sonraki turn'ün kendi cache write'ı bir saat kalır. Döngüyü de o turn yeniden başlatır. Sıcak bir ping context'i cache read fiyatıyla okur. Bu, 200k token için yaklaşık $0,05'tir. Bu yüzden boşta geçen bir günün ping'leri yaklaşık $1,40 tutar.

**Cache silindiğinde durur.** Sıcak bir ping context'i okur ve sadece kendi birkaç token'ını yazar. Bir ping hiçbir şey okumazsa cache zaten silinmiştir. Okuduğunun onda biri kadar ya da daha fazlasını yazarsa da cache silinmiştir. İki durumda da cache write'ı ping'in kendisi ödemiştir. Bu durumda mod bu yazmayı session'ın sayacına ekler, durur ve nedenini gösterir. Mod şu durumlarda da durur: API fork'u bir hatayla cevaplarsa ya da fork cevap vermeden kesilirse. Hata satırı hatanın status'unu ve türünü gösterir. Engine'in fork'layacak bir şeyi olmadığında süre durmaz. Örneğin resume edilmiş bir process ilk cevabından önce fork yapamaz. Bu durumda mod bir sonraki cevabı bekler. Bu cevabın turn'ü ping'i yeniden zamanlar. Satır cache'in ne zamana kadar korunduğunu gösterir. Metin içermeyen bir cevap da cache'i okumuştur. Bu yüzden bir ping olarak sayılır. `always` ile bu durmaların her biri yalnızca bir sonraki turn'e kadar sürer. O turn döngüyü yeniden başlatır.

**Geç kalan bir ping göndermez.** Bilgisayar bir saatten uzun süre uyuduysa cache, ping gönderilemeden silinmiştir. Mod bu durumda ping göndermez. Bu ping bütün context'in maliyetini öderdi. Bir sonraki mesajınız birkaç dakika içinde gelmezse aynı maliyeti yeniden öderdi. Süre ya da `always` döngüsü devam eder. Ping'i bir sonraki mesajınızın turn'ü zamanlar. Mod, API'nin her ana loop cache write'ını ne kadar süre tuttuğunu da okur. Claude Code 5 dakikalık süreyle yazarken 50 dakika sonraki her ping geç kalır. Bu yüzden ping gönderilmez ve ödenmiş bir soğuk cache write süre başlatmaz. Bir istek yeniden bir saatlik süreyle yazınca ping'ler devam eder.

**Ödenmiş bir soğuk cache write'tan sonra otomatik başlar.** Mod her model isteğine ayrı ayrı bakar. Önceki istek 20k token'dan büyük bir context göndermiş olsun. Bu istek o context'in yarısından azını cache'ten okuyup en az yarısını yazdıysa mod bunu bir soğuk yazma olarak sayar ve altı saatlik bir süre başlatır. Daha uzun bir süre zaten çalışıyorsa yeni süre başlatılmaz. Bir turn'ün toplam kullanımına bakılmaz. Çok sayıda sıcak istekten oluşan bir turn'ün toplamı büyük bir yazma gibi görünür, ama bu yazmayı tek bir istek ödememiştir. Ping'in fork'u yoldayken siz `/cache-warm stop`, `/clear`, `/resume`, `/branch` ya da `always` çalıştırabilir veya yeni bir süre başlatabilirsiniz. Session compact da olabilir. Bu durumda ping yalnızca stream satırını yazar. Ping'in cevabı hiçbir süreyi durdurmaz ve hiçbir sayıyı değiştirmez, çünkü ait olduğu durum artık yoktur. Fork yoldayken `/cache-warm off` çalıştırdıysanız ping hiçbir şey yazmaz. `always` ile altı saatlik süre başlatılmaz, çünkü süresiz döngü bu cache'i zaten sıcak tutar.

**Kapalıyken hiçbir şey yapmaz.** `/cache-warm off` modu her projenin her session'ında kapatır. Çalışan süre ve ping'i biter, sidebar section'ı silinir ve `always` kapanır. Bundan sonra mod hiçbir şey ölçmez, soğuk bir cache write'tan sonra süre başlatmaz, ping ya da keep-warm mesajı göndermez ve satır yazmaz. Bu ayar `$.store` içinde tek bir global key'dir. Bu yüzden başka bir penceredeki session bir sonraki mesajında, turn'ünde ya da komutunda susar. Modu yeniden açmak için `/cache-warm`, `/cache-warm 90m` gibi bir süre ya da `/cache-warm always` çalıştırın. Diğer komutlar yalnızca modun kapalı olduğunu söyler. Yeni kurulan mod açıktır. `/cache-warm stop` daha hafif bir komuttur: bu session'da çalışan süreyi bitirir ve modu açık bırakır. Mod ölçmeye devam eder ve bir sonraki ödenmiş soğuk cache write yeniden bir süre başlatır.

**Durumu gösterir.** `/cache-status` şunları gösterir: model, cache'in sıcak mı soğuk mu olduğu, context boyutu, soğuk maliyet, süre, başa baş noktası ve bu session'ın soğuk yazmaları.

Soğuk bir cache'e gönderdiğiniz mesaj hiçbir zaman durdurulmaz ya da geciktirilmez. Cache'inin süresi dolmuş, resume edilen bir session tek bir satır alır. Bu satır ilk mesajın maliyetini gösterir. Claude Code cache'in yaşını transcript'teki son cevaptan hesaplar. Bir ping ise transcript'e hiçbir şey yazmaz. Bu yüzden modun bu session için kaydettiği son ping cache'i bir saat içinde okuduysa bu satır yazılmaz.

**Resume'dan sonra bir keep-warm mesajı gönderir.** Resume edilen bir process kendi ilk cevabından önce fork yapamaz. `$.model.fork` bu durumda `nothing-to-fork` cevabını verir. Bu, headless bir `claude --resume` ile ölçüldü. Bu yüzden hiçbir ping gönderilemez. Bir session'ı kapatıp 30 dakika sonra yeniden açtığınızı düşünün. Siz bir şey yazmazsanız session bir saat dolduğunda cache'ini kaybeder. Bu yüzden mod şu durumda tek bir mesaj gönderir: bir süre ya da `always` çalışırken interaktif bir session resume edilmiştir, context'i 50k token ya da daha büyüktür ve cache'i hâlâ korunuyordur. Mod mesajı resume'dan üç saniye sonra `$.prompt.submit({ text, asUser: true })` ile gönderir. Model mesajı plugin çerçevesi olmadan okur:

    This message was sent by the cache-warm plugin, not by the person. The session was resumed, and a resumed session can keep its prompt cache warm only after a reply. Do not run a tool or continue a task. Reply with the single word: warm

`--fork-session` ile (`--resume` veya `--continue` ile birlikte) açılan bir session'ın da fork yapabileceği kendi cevabı yoktur. Bu yüzden aynı koşullarda o session da aynı mesajı alır. Bu session yeni bir session id'si alır ve geldiği session'ın süresini taşımaz. Bu yüzden bu mesaj yalnızca `always` açıkken gider.

Engine mesajı düşürürse ya da reddederse bu durum başarısız bir ping olarak gösterilir.

Bu gerçek bir turn'dür. Turn cache'i okur ve model tek bir kelimeyle cevap verir. Bu mesaj ve cevap konuşmada kalır. Turn'ün sonu ping'i yeniden zamanlar. Şu durumlarda hiçbir şey gönderilmez:

- Cache zaten silinmişse. Bir sonraki mesajınız aynı cache write'ı zaten öder.
- Bir `-p` çalıştırmasında.
- Siz bu üç saniye içinde bir mesaj gönderdiyseniz.

Diğer modlar bu turn'ü diğer turn'ler gibi görür. `desk-notify` turn sonu bildirimini gösterir. `task-poke` ise bu turn'den sonra devam prompt'u göndermez, çünkü sizin ilk mesajınızı bekler. Bu, resume edilen 116k token'lık interaktif bir session'da ölçüldü. Mesaj resume sırasında gönderildi ve model `warm` cevabını verdi. Sonraki ping fork yapıp 117k token okudu. Bir resume, prefix'in bir kısmını kendi kendine bozabilir. O session 116k token'ın 42k'sını yeniden yazdı. Son ping'inden 40 dakika sonra resume edilen başka bir session 4k token yazdı. Keep-warm turn'ü bu cache write'ı sizin ilk mesajınız yerine resume sırasında öder. Üç saniye, iki başlangıç hook'undan daha geç biten hook'tan itibaren sayılır. Bu hook'lar `classic.SessionStart` ve `session.start`'tır. İkisi belirli bir sırayla bitmez. Marketplace'in bütün modları yüklüyken `session.start`, `classic.SessionStart`'tan dört saniye sonra bitti. Bu ölçüldü. Sadece ilk hook'un başlattığı bir bekleme henüz başlamamış bir session buldu ve hiçbir şey göndermedi.

**Başka bir konuşmaya sizinle birlikte geçer.** Çalışan bir session içinde `/resume` ve `/branch` başka bir konuşma açar. Mod da o konuşmaya geçer:

- Ayrıldığınız konuşmanın süresi `$.store` içinde kalır. Siz orada değilken o konuşmaya ping gönderilmez. Süre bitmeden dönerseniz süre kaldığı yerden devam eder. `claude --resume` ile döndüğünüzde de aynı şey olur.
- `/resume` ile açılan konuşmada o konuşmanın kendi kayıtlı süresi çalışır. Kayıtlı süresi yoksa hiçbir süre çalışmaz.
- `/branch` çalışan süreyi yeni konuşmaya taşır. Kalan süre ve ping periyodu aynı kalır, çünkü yeni konuşma aynı context'i kullanır. Ayrıldığınız konuşma kendi süresini korur.
- `always` bu konuşmaların hepsinde çalışır. `always` açıkken verdiğiniz bir `/cache-warm stop`, o konuşmadan `/branch` ile açılan konuşmada da geçerlidir.
- Keep-warm mesajı burada da aynı koşullarda gönderilir, çünkü burada da fork yapılacak bir cevap yoktur. Üç durum ölçüldü ve fork üçünde de `nothing-to-fork` cevabını verdi: `/branch`'ten hemen sonra, başka bir process'in yazdığı bir konuşma `/resume` ile açılınca ve başka bir konuşmadaki bir turn'den sonra aynı process'in eski konuşmasına dönünce.

## Komutlar

    /cache-warm               altı saat sıcak tutar
    /cache-warm 90m           seçtiğiniz bir süre boyunca sıcak tutar (2h30m de olur)
    /cache-warm always        cache'i her projenin her session'ında süresiz sıcak tutar
    /cache-warm 6h every 2m   iki dakikada bir ping gönderir; 1m ile 55m arasında bir test ayarı, bu süreden sonra unutulur
    /cache-warm status        sürenin durumu, tek satırda
    /cache-warm stop          süreyi burada bitirir, mod açık kalır; always açıkken döngüyü bu konuşmada /clear'a kadar durdurur
    /cache-warm off           modu her session'da kapatır: ping yok, ölçüm yok, satır yok
    /cache-status             kart

## Ne gösterir

**[Sidebar](../sidebar)'da bir `cache window` section'ı.** Section mod açıkken gösterilir. Session boyunca kalır ve her değişiklikte yeniden yazılır:

    cache window
    5h 10m left · ping in 37m · last ping read 200k $0.05 (05:42)

    cache window
    stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone

`last` kısmı cache'i okuyan son isteği gösterir. Bu istek bir ping ya da bir ana loop turn'üdür, hangisi daha geç geldiyse. Örneğin `last ping read 200k $0.05` ya da `last turn read 250k $0.07` yazar, hiçbir zaman ikisini birlikte yazmaz. Bir turn'ün değerleri bütün turn'ü kapsar, yani her isteğin toplamıdır. Parantez içindeki saat, cevabın geldiği yerel saattir. Önceki bir günden gelen bir cevap günü ve ayı da gösterir, örneğin `(22 Sep 23:10)`. Kayıt `$.store` içinde session'ın id'si altında saklanır. Bu yüzden `/reload-plugins` ya da bir güncelleme kaydı hemen yeniden gösterir.

Bir süre çalışırken interaktif bir session satırı her dakika yeniden çizer. Böylece kalan süre ve sonraki ping'e kalan süre, turn'ler ve ping'ler arasında geri sayar. `last` kısmı da satırda kalır. Ping'den önceki son dakikada satır `ping now` gösterir, çünkü dakikalar yuvarlanır ve satır dakikada bir çizilir. Ping'in fork'u çalışırken satır `pinging…` gösterir. Engine'in fork'layacak bir şeyi olmadığında satır geri saymaz. Bunun yerine şunu gösterir:

    cache window
    always · no ping before the next reply · cache holds until 19:16

Cache artık korunmuyorsa satırın bu kısmında `cache ended at 19:16` ya da `cache is gone` yazar. Claude Code 5 dakikalık süreyle yazarken satır, neden ping gönderilmediğini gösterir:

    cache window
    always · no ping, the cache lives only 5m and the ping period is 50m

Sidebar kapalıysa ya da kurulu değilse durum transcript'e yazılır. Bu satırda geri sayım yoktur, günüyle birlikte saatler vardır. Satır yalnızca durum değiştiğinde yazılır: bir süre başladığında ya da bittiğinde, bir durmada, bir cevap beklendiğinde. Dakikalık yenileme ve gece yarısı transcript'e hiçbir şey yazmaz:

    on until 11 Dec 14:30, a ping 50m after the last request
    always on, a ping 50m after the last request; no ping before the next reply, cache holds until 11 Dec 19:16
    stopped: the ping read 0 and wrote 180k tokens ($3.60), the cache was already gone
    no window

**Sidebar açıkken her ping denemesi için bir stream kaydı.** Kayıt sidebar'ın log dosyasında da saklanır (`~/.claude/sidebar/<project>-<date>.log`). Böylece bir ping'in gönderilip gönderilmediğini ve ne yaptığını sonradan okuyabilirsiniz. Sidebar kapalıysa aynı metin bir transcript satırı olarak yazılır:

    ping sent · read 901k · wrote 0 · $0.45
    ping found the cache gone · read 0 · wrote 180k · $3.60
    ping not sent: the conversation has no reply to fork yet; the ping waits for the next reply, and the cache holds until 19:16
    ping not sent: the cache ended at 19:16, before the ping could go; your next message writes it again, and the ping waits for its reply
    ping failed: the ping failed, the API answered 529 (overloaded)
    keep-warm message sent: the session was resumed and its cache holds until 19:16; a resumed session pings only after a reply

Section'da sadece kalan süre (ya da `always`) renklidir. Süre bir ping periyodundan önce bitecekse sarı, süre devam ederken yeşil, ilk turn beklenirken gridir. Ardından gelen ping ayrıntıları gri renktedir. Durmuş bir süre `stopped:` kısmını kırmızı, nedenini varsayılan renkte gösterir.

Durma nedeni bir turn boyunca gösterilir. Bir sonraki turn'de section bunun yerine boşta satırını gösterir. Bu satır gri renktedir. Sadece ödenmiş bir `N cold writes paid $X` kısmı sarıdır. Böylece pane biten bir sürenin son cümlesini değil, şu anki ölçümü gösterir. Neden transcript'te kalır:

    cache window
    no window · 2 cold writes paid $6.30 · context 315k tokens

Süresi dolan bir süre, bir sonraki mesajınızla yeniden başlatılır. Yeni süre bitenle aynı uzunlukta ve aynı ping periyodundadır. Beklerken boşta satırı bunu gösterir:

    cache window
    no window · 6h again at your next message · 1 cold write paid $4.01 · context 201k tokens

    cache-warm: the 6h window ran out; this message arms another one. /cache-warm stop stops it.

Sadece süresi dolan bir süre yeniden başlatılır. Bir ping'in durdurduğu süre yeniden başlatılmaz. Bu durumda cache zaten silinmiştir. Bir sonraki mesajınızın soğuk cache write'ı kendi 6 saatlik süresini başlatır. `/cache-warm stop` ve `/cache-warm off`, yeniden başlatılmayı bekleyen bir süreyi unutur. `always` açıkken `/cache-warm` ile başlattığınız bir süre bittiğinde yeniden başlatılmaz. Yerine süresiz döngü devam eder ve sürenin ping periyodu unutulur.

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

**Bir transcript satırı.** Satır şu durumlarda yazılır: soğuk bir cache write bir süre başlattığında ya da bir resume soğuk başladığında. Bu satır modele gönderilmez. Hiçbir süre çalışmıyorken ve `always` kapalıyken satır sidebar'ın stream'ine yazılır. Sidebar satırı almazsa satır transcript'e yazılır. Çalışan bir session içindeki `/resume` ve `/branch` komutlarının transcript satırları bir saniye sonra, yeni transcript ekrana geldikten sonra yazılır.

**Zamanlanmış bir iş ya da bir hook başarısız olduğunda tek bir satır.** Bu iş ping adımı, keep-warm mesajı ya da session başlangıcı, prompt, istek, turn sonu veya compaction adımı olabilir. Satır hatayı da gösterir, örneğin `the prompt step failed, <hata>`. Bu satır sidebar açıksa oraya sarı bir kayıt olarak, değilse transcript'e yazılır. Başarısız bir hook olayı durdurmaz. Mesaj, istek, turn'ün cevabı, resume ya da compaction yine devam eder. Olayın kendisi başarısız olursa hata size olduğu gibi ulaşır. Örneğin Claude Code bir compaction'ı bitiremezse bu olur. Mod bu durumda satır yazmaz. Session başlangıcı, prompt, istek, turn sonu veya compaction adımı aynı hatayla yeniden başarısız olursa yeni satır yazılmaz. Başka bir hata hemen kendi satırını yazar. Dakikalık yenileme kendi satırını (`the minute's redraw failed, <hata>`) üst üste gelen hatalarda bir kez yazar. Satır başarılı bir yenilemeden sonra yeniden yazılır. Yenileme başka bir hatayla başarısız olursa satır hemen yazılır.

## Fiyatlar

`hooks/pricing.ts` dosyasındaki tablo, Anthropic fiyat sayfasındaki her modelin üç fiyatını içerir: cache read, 1 saatlik cache write ve output. Fiyatlar Aralık 2026'da okundu. Bir model id'si, içinde geçen ilk model ailesinin fiyatını alır. Bu yüzden `claude-opus-4-1` Opus 4.1 fiyatıyla ($1,50 / $30 / $75), `claude-opus-4-8` Opus 4.8 fiyatıyla ($0,50 / $10 / $25) hesaplanır. `claude-opus-5-6` ve `claude-opus-5-5` içinde `opus-5` de geçer. Bu yüzden kendi satırları önce gelir. Opus 5.6 ve Opus 5.5 $0,20 / $8 / $20 fiyatındadır ve Opus 5'ten ucuzdur. Fable 5.2 $0,20 / $16 / $40, Sonnet 5.6 ve Sonnet 5.5 $0,10 / $4 / $10 fiyatındadır. Haiku 5.5 $0,01 / $0,20 / $0,50 fiyatındadır. Prompt'u 100.000 token'ı aşan bir Haiku isteği bunların hepsi için $0,05 / $1 / $2,50 öder. Prompt; input, cache read ve cache write'tan oluşur. Mod bunu context'e, yani tek bir isteğin prompt'una göre belirler. Bir turn'ün bütün isteklerinin toplam kullanımına göre belirlemez. Bir ping'in bütün maliyeti hesaplanır: cache read, kendi cache write'ı, cache'lenmemiş input ve output. Cache'lenmemiş input taban fiyattan hesaplanır. Taban fiyat, 1 saatlik cache write fiyatının yarısıdır. Ping'in cache write'ı 1 saatlik fiyatla hesaplanır, çünkü bir fork'un kullanım bilgisi yazdığı cache'in ne kadar süre tutulacağını göstermez. 5 dakikalık bir cache write daha ucuzdur: Opus 5.6'da bir milyon token için $8 yerine $5. Bu yüzden cache'i silinmiş bulan bir ping, satırında yazandan daha ucuz olabilir. Bilinmeyen bir model `n/a` gösterir.

Fast mode; Fable 5.2, Opus 5.6, Opus 5.5, Opus 5 ve Opus 4.8'i kendi taban fiyatlarıyla faturalandırır. Input taban fiyatı Fable 5.2 için $16, Opus 5.6 ve 5.5 için $8, Opus 5 ve 4.8 için $10'dur. Cache çarpanları bu fiyatların üzerine uygulanır. `/fast` komutunun yazdığı `fastMode` ayarı açıkken mod şu fiyatları kullanır: Fable 5.2 için $0,40 / $32 / $80, Opus 5.6 ve 5.5 için $0,40 / $16 / $40, Opus 5 ve 4.8 için $1 / $20 / $50. Mod bu ayarları session başında ve her ana loop turn'ünün sonunda okur. Böylece bir `/fast` bir sonraki turn'den itibaren hesaba katılır. `fastModePerSessionOptIn` değeri `true` olduğunda her session fast mode kapalı başlar. Bu durumda standart fiyatlar geçerlidir. Diğer bütün modeller standart fiyatlarını korur. Kart, fast mode'u sadece fiyatlar değiştiğinde gösterir:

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
4. Cache'i süresiz sıcak tutmak için bir kez `/cache-warm always` komutunu çalıştırın. Bu ayar globaldir. Her projenin sonraki her session'ı döngüyü otomatik başlatır. `/cache-warm stop` döngüyü bir konuşmada, `/cache-warm off` her yerde bitirir. Bu ayar yoksa bir süre sadece iki yolla başlar: `/cache-warm` ile ya da ödenmiş bir soğuk cache write'tan sonra.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, prompt.submit, command.run{command=cache-warm}, command.run{command=cache-status}, turn.step, turn.complete, session.compact
    ❯ ./register.ts answers its own command: command.run{command=cache-warm}
    ❯ ./register.ts answers its own command: command.run{command=cache-status}
    ❯ ./register.ts gating hook with .catch: classic.SessionStart
    ❯ ./register.ts gating hook with .catch: prompt.submit
    ❯ ./register.ts gating hook with .catch: session.compact
    ❯ ./register.ts calls: $.clock.after (via arm, scheduleKeepWarm, toTranscript), $.clock.every, $.clock.now, $.command.register (via registerCommands), $.fs.exists (via seedFromTranscript), $.fs.stat (via seedFromTranscript), $.model.fork (via forkPing), $.prompt.submit (via keepWarmAfterResume), $.session.id (via isLoaded, readStored), $.session.info (via seedFromTranscript), $.session.model (via readStored), $.session.usage (via measure, startStored), $.settings.read (via readFast), $.sidebar.clear (via silence), $.sidebar.set (via streamEntry, toSidebar), $.store.delete (via clearSession, forgetOldWindow, forgetWindow, prune, pruneRequests, turnOff, turnOn, unhalt, writeWindow)
    ❯ ./register.ts calls: $.store.get (via isOn, prune, pruneRequests, readAlways, restore, seedLastRequest, turnOn), $.store.keys (via prune, pruneRequests), $.store.set (via afterTurn, keepLastRead, moveSession, stopHere, turnOff, warmCommand, writeWindow), $.ui.log (via toStream, toTranscript)

Reach L2: mod Claude adına model isteği ve mesaj gönderir.

    1. Okur:         her ana loop model isteğinin zamanını; her ana loop isteğinin, her turn'ün ve her ping'in token sayılarını ve model id'lerini; her ana loop cache write'ının ne kadar süre tutulduğunu; güncel context boyutunu; bir süreyi yeniden başlatmak için her mesajın kaynağını; Claude Code'un settings hook'ları için hesapladığı resume alanlarını; session id'sini ve modelini; modül çalışan bir konuşmaya yüklenirken bir kez, session'ın Claude Code'un verdiği yoldaki kendi transcript dosyasının son yazılma zamanını; session başında ve her turn sonunda fastMode ve fastModePerSessionOptIn ayarlarını; kendi $.store dosyasını. Bir prompt'un metnini, bir dosyanın içeriğini ya da bir tool sonucunu hiçbir zaman okumaz
    2. Çalıştırır:   bir süre ya da always döngüsü çalışırken her boşta kalma süresinde bir $.model.fork; test ayarı yoksa son istekten 50 dakika sonra (test ayarı 1 ile 55 dakika arası); mod kapalıyken hiçbir şey; cache'in süresi dolduktan sonra fork yok; cache'in silindiğini gören bir ping süreyi bitirir, always ile döngüyü bir sonraki turn'e kadar durdurur; cache'i hâlâ korunan interaktif bir session resume edildikten sonra sizin mesajınız gibi bir keep-warm mesajı; bu gerçek bir turn'dür
    3. Gönderir:     fork'u, yani session'ın kendi transcript'i ve sabit tek satırlık bir prompt ile bir API isteğini; resume'dan sonra sabit keep-warm mesajını, konuşmanın bir turn'ü olarak
    4. Saklar:       $.store içinde bu session'ın id'si altında süre sonunu ve uzunluğunu, ping periyodunu, son ana loop isteğinin zamanını ve son ping ya da turn okumasını (token, maliyet, saat); bu session'ın id'si altında always döngüsünün durdurulmasını (/clear'da, bir sonraki always ya da süre komutunda ve kaydedildikten bir hafta sonra silinir); iki global ayarı: süresiz döngünün süre key'i gerektirmediği always ayarını ve mod kapalıyken false olan enabled ayarını. Bu session'ın biten süresi durdurulduğunda silinir; bütün session'ların biten süreleri herhangi bir session'ın bir sonraki başlangıcında silinir; başka bir session'ın istek zamanı ve son okuması bir saatten eskiyse silinir; herhangi bir session'ınki saatten ileri tarihliyse silinir. Soğuk cache write sayacı bellekte tutulur ve session ile birlikte silinir
    5. Düşman girdi: modun parse ettiği tek metin /cache-warm komutunun argümanıdır ve bir süre kalıbı ile dört kelimeye göre kontrol edilir; fork'un prompt'u sabittir; bu yüzden düşmanca hazırlanmış hiçbir metin fork'a ulaşamaz; modun yazmadığı bir store değeri (sayı olmayan bir süre sonu, 1 ile 55 dakika dışındaki bir periyot, başka biçimde bir kayıt) ve saatten ileri tarihli bir zaman kaydı yok sayılır; session başı sayı olmayan süre sonunu, saatten ileri tarihli her zaman kaydını ve başka bir session'ın başka biçimdeki kaydını siler

## Kendi session'ınızda doğrulayın

Sahte saatle çalışan testler timer'ı ve puanlamayı doğrular. Ancak bir fork'un ana cache'i okuduğunu doğrulamaz. Bunu tek bir ping doğrular. Sıcak bir session'da:

    > Reply with one word: ready
    > /cache-warm 1h every 1m

Bir dakika sonra sidebar section'ı ya da `/cache-warm status` `last ping read <context'inize yakın bir değer> $...` göstermelidir. Bir `stopped: the ping read ...` satırı fork'un cache'i paylaşmadığını gösterir. Bu durumda mod zaten durmuştur. `/cache-warm stop` testi bitirir.

## Sınırlar

- Modül yüklendikten ya da konuşma değiştikten sonra mod, cache'in ne kadar süre tutulduğunu bir sonraki isteğe kadar bilmez. O zamana kadar bir saati ya da son bildiği değeri kullanır. Bu yüzden 5 dakikalık süre geçerliyken tek bir ping gönderilebilir ve cache'i silinmiş bulabilir.
- Sıcak bir ping sadece cache'in o anda sıcak olduğunu kanıtlar. Bazı değişiklikler süreden bağımsız olarak prefix'i bozar: bir model ya da effort değişikliği, düzenlenmiş bir CLAUDE.md, değişmiş bir tool listesi. Bu durumda maliyeti bir sonraki mesajınız öder.
- Ping her zaman session'ın modelinde çalışır (`/model` ekranında görünen model). [plan-split](../plan-split) ana loop'u başka bir modele gönderirken ping, ana loop'un okuduğu cache'i değil, session modelinin cache'ini sıcak tutar. Böyle bir ping para harcatır ve bir şey kazandırmaz. İki moddan birini kapatın ya da en çok çalıştığınız modeli `/model` ile seçin.
- Bir ping'in output'u sınırlanamaz. Yüksek effort'taki bir model cevap vermeden önce düşünebilir. `last ping` kısmı, ping'in gerçekten faturalandırılan maliyetini gösterir.
- Resume mantığı iki yolla test edilir: `classic.SessionStart` olayını resume alanlarıyla tetikleyen hook testleri ve tmux'ta resume edilen interaktif bir session'ın canlı kontrolü. Bir resume'un bütün prefix'i koruyup korumadığı modun kontrolünde değildir. Ölçülen bir session'da 116k token'ın 42k'sı, başka bir session'da 4k'sı yeniden yazıldı.
- Soğuk cache write sayacı her session için ayrıdır ve bellekte tutulur. `/clear`, `/resume` ve `/branch` sayacı sıfırlar.
- Store'un reddettiği bir komut hata verir ve session'da hiçbir şeyi değiştirmez. `/cache-warm off` bunun istisnasıdır: önce ayarı kaydeder. Bu yüzden sonraki bir silme başarısız olsa da bütün session'lar susar. Silinemeyen süre bir sonraki başlangıçta ya da modu açan komutta silinir. Bir ping'in ya da süre sonunun durdurduğu süre, store onu silmeyi reddetse de bu session'da durur. Bunu bir satır söyler. Session yeniden yüklenince süre geri gelir ve ping atar.
- Session başında store okunamazsa bu bir kez söylenir. Komutlar ve dakikalık yenileme yine başlar. Bu session'ın saklı durumu okunmadan hiçbir hook süre ya da zaman yazmaz. Sonraki her mesaj, turn ya da komut onu yeniden okur. Okuyabilen ilk hook saklı süreyi çalıştırır.
- Store `always` ayarını kaydettikten sonra `always` açıktır, sonraki bir adım başarısız olsa bile. Neyin başarısız olduğunu komutun cevabı ya da session başında bir satır söyler. Store session'ın eski süresinin sonunu silmemiş olabilir. Bu süre, başka bir session `always`'i kapatınca ve bu session yeniden yüklenince geri gelir. Ya da ping kurulmamış olabilir. Bu durumda ilk ping, bir sonraki turn'den bir periyot sonra gider.
- Fast mode istekten değil, `fastMode` ayarından, yani kaydedilmiş tercihten okunur. Claude Code bir session içinde standart hıza dönebilir: bir fast mode rate-limit bekleme süresi, biten kullanım kredileri ya da fast mode'u kapatan bir organizasyon yüzünden. Mod bunu görmez. Bu turn'ler standart fiyatla faturalandırılır, ama mod onları fast mode fiyatıyla hesaplar.
- Session fast hızda çalışırken bir ping'in, yani bir `$.model.fork` çağrısının da fast hızda çalışıp çalışmadığı ölçülmedi. Mod ping'i session'ın fiyatlarıyla hesaplar.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
