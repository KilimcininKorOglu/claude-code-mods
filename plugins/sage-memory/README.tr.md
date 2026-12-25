# sage-memory

![](.claude-plugin/icon.png)

Her session başında tamamıyla yüklenen bir memory dosyası, context'i dolduracak kadar büyür. Düzenlediğiniz dosyayla ilgili tek not da bu dosyanın ortasında bir yerde kalır. Bu mod, proje ve global kayıtları ortak bir yerel daemon üzerinden SQLite'ta tutar. Modele, dosya tool çağrılarına, Bash komutlarına, prompt'lara ve subagent görevlerine uyan kayıtları verir. Her ana loop turn'ünden sonra yeni kayıtları bir haiku consolidator ile kaydeder.

Mod, [memory-save](../memory-save) ile birlikte çalışır. memory-save, session başında `MEMORY.md` dosyasının tamamını modele verir. sage-memory ise bir kaydı, ilgili olduğu anda verir. Context'in zaten gösterdiği bir kayıt (`MEMORY.md`, `CLAUDE.md`, bir tool sonucu) yeniden verilmez.

## Ne yapar

1. **Bütün session'lar için tek bir daemon.** Session başında mod Node'u kontrol eder (22.18 ya da sonrası, yerleşik TypeScript ve `node:sqlite` ile). Ardından `node daemon/launch.ts` çalıştırılır. Launcher, `daemon/main.ts` dosyasını ayrı bir process olarak başlatır ya da çalışan daemon'u bulur. Daemon bir Unix socket'i dinler. Sadece kendi rastgele token'ını taşıyan bir isteğe cevap verir ve son isteğinden beş dakika sonra kapanır.
2. **İki store.** `~/.claude/sage-memory/global.db`, `global` kayıtlarını tutar. `~/.claude/sage-memory/<proje>/sage.db`, bir repository'nin `project` ve `session` kayıtlarını tutar. Tek bir dosya veya fonksiyon hakkındaki bir kayıt, o dosyayı veya fonksiyonu bir anchor ile adlandırır.

   Store'un adı ve sahibi şöyle belirlenir:

   - Linked worktree'ler aynı store'u paylaşır. Store'un adı `<repository>-<git common dir'in 8 hex karakteri>` biçimindedir. Klasör git deposu değilse hash klasörün kendisinden alınır.
   - Bir klasör sonradan git deposu olunca adı değişir. Bu yüzden bir oturumun açtığı store, aynı kökün diğer store'larını içine alır: tutmadığı her kayıt id'si, tarihleri ve bağlarıyla kopyalanır, tutmadığı her inceleme de taşınır, diğer store'un dizini silinir. Yazma işlemi ya da işi süren bir store, sonraki bir istekte içeri alınır. Bir proje klasörünün tek bir store'u olur.
   - Bir oturum, üstündeki bir store'un sahip olduğu bir klasörde açılırsa (örnek: `app/client-ios` içindeki bir git deposu) bu store'ların en dıştakini kullanır. O store, klasörün kendi store'unu da aynı şekilde içine alır. Dosya anchor'ları sahibin köküne göre yeniden yazılır.
   - Git deposu olmayan bir klasör, altındaki store'ların sahibi ancak en çok 10 tane varsa olur. Daha fazlası varsa yalnızca kendi kökünün store'larını içine alır. Orada açılan bir oturum diğerlerini alttaki store'lar olarak okur.
   - Birleştirme bir store'un dizinini silmeden önce dizinin tamamını `~/.claude/sage-memory/.merged/<store>-<zaman>` altına kopyalar. Bu kopyaları hiçbir iş silmez. Kopya alınamazsa birleştirme hiçbir kaydı almadan durur.
   - Home dizini ve onun üstündeki klasörler hiçbir projenin sahibi olmaz.
   - Git, "burada repository yok" dışında bir hata verirse mod hiçbir store açmaz, git'in mesajını gösterir ve sonraki bir prompt'ta yeniden dener.
3. **Memory reminder'ları.** Bir reminder, modelin kayıtlı proje hafızası olarak okuduğu `<memory>` girdilerinden oluşan bir bloktur. System prompt'taki bir not bu bloğu tanıtır.

   Her girdi kaydın id'sini, kind'ını, scope'unu ve status'unu içerir. Varsa önceliğini (importance 0.9'da `critical`, 0.75'te `high`), her anchor'ını (`about`) ve ilk üç tag'ini de içerir. Girdi, kayda ne kadar güvenileceğini de söyler:

   - `source`: bilginin kaynağı. `user`, bilgiyi kişinin söylediği anlamına gelir. Bu yüzden metin kimin karar verdiğini yazmaz.
   - `confidence`: 0.5 çıkarım, 1 doğrulandı.
   - bir durum için `persistence` ve `expires`.
   - `stale`: kaynağının neden değiştiği.
   - kaydın çeliştiği (`contradicts`) ya da birlikte okunduğu (`related`) kayıtların id'leri.

   Ham importance, freshness, audience, context policy, revision ve sahip oturum girdiye yazılmaz, çünkü model bunlarla farklı bir şey yapmaz. Kaydın tuttuğu her tarih ve sayaç da girdidedir: `created`, `updated` (kayıttaki herhangi bir değişiklik), `verified` (anchor'ların son kontrolü; yoksa hiç kontrol edilmemiştir), `reminded`, `used`, `reminders` ve `uses`. Böylece model eski ya da hiç kontrol edilmemiş bir kaydı görür ve ona dayanmadan önce kontrol eder. Bu alanlar 250 karakterlik metne dahil değildir. Reminder'lar şu anlarda gelir:

   - **Dosya tool'ları.** Her dosya tool'unun sonucunda (Read, Grep, Glob, LSP, Edit, Write, NotebookEdit ve bir dosya adı içeren MCP tool'ları) şu kayıtlar gönderilir: o çağrının kullandığı path'lere ya da bu path'lerin üstündeki bir dizine bağlı olan ve devam eden görevlerle ilgili kayıtlar. Model bu kayıtları o sonucun hemen ardından okur.

     Context doldukça daha az kayıt gönderilir: %65'in altında 8, %82'ye kadar 3, %95'e kadar 1, üstünde hiç. Bir blok sadece kayıt sayısıyla sınırlıdır ve her kaydı tamamıyla alır. Hiçbir kayıt uzunluğu yüzünden atlanmaz. Bölünmüş bir kaydın sonraki parçaları, diğer bütün kayıtların ilk parçalarından sonra gelir. Böylece bölünmüş tek bir kayıt bloğu doldurmaz.

     Önce dosyaya, içindeki bir symbol'e ya da kapsam içindeki bir dizine bağlı kayıtlar gelir. Ardından sadece sorgunun bulduğu kayıtlar gelir. Her grup kendi içinde ilgi derecesine göre sıralanır. Importance sadece eşitlik durumunda sırayı belirler. Bir dosyanın iki kaydı (örneğin her fonksiyon için bir kayıt) varsa ikisi de gönderilir. Paralel çağrıların ikisinin de bulduğu tek bir kayıt, bu çağrılardan sadece biriyle gönderilir. Bu yolla bulunan bir kayda `related` bağıyla bağlı bir kayıt da, ortak bir anchor'ı olmasa bile gönderilir.

     Bir dizin, proje kökünün ne kadar altındaysa, altındaki path'lere o kadar derine kadar hatırlatılır: `src`, `src/app.ts` için hatırlatılır, ancak `src/lib/db.ts` için hatırlatılmaz. `packages/api` ise iki seviye altına kadar hatırlatılır. Köke yakın bir dizin projenin büyük kısmını kapsar. Bu yüzden onun kayıtları daha derindeki bir dosyaya sadece sorgu ya da embedding'ler onları bulursa gönderilir. Bu repository'de `plugins` dizinine bağlı 21 kayıt, her modun her dosyasıyla birlikte gönderiliyordu. Önemi 0.9 veya üstünde olan bir dizin kaydı dizinin tamamı için bir kuraldır. Bu yüzden altındaki her dosyaya 0.86 ile ulaşır ve dosyanın kendi kayıtlarından ve daha yakın her dizinden sonra gelir.

     Bir gate'in veya budget'ın dışarıda bıraktığı anchor'lı bir kayıt, nedeniyle birlikte loglanır (`memory.held`, bir context'te her kayıt ve neden için bir kez). `for_file` ve `/sage-memory file` son nedeni kaydın altında gösterir. Böylece gelmeyen bir not neden gelmediğini söyler. Path sorguya proje köküne göre eklenir. Bu yüzden kök dizinin kendi kelimeleri (ev dizini, repository adı) hiçbir kayıtla eşleşmez.
   - **Bash komutları.** Her Bash komutunun sonucunda, komut başarısız olsa bile, şu kayıtlar gönderilir: komutun adını verdiği bir dosyaya, o dosyadaki bir symbol'e ya da komutun kendisine bağlı kayıtlar. Her kayıt bir context'te bir kez gelir. Kayıt sayısı dosya tool'larındaki sınırlara uyar. Deny edilen bir komutla kayıt gelmez. Hiçbir komut bu kayıtlar için durdurulmaz.

     Path, shell'in bulunduğu dizine ve ondan önceki `cd` komutuna göre okunur. Shell'in genişlettiği bir kelime (`$DIR`, `*.ts`) dosya adı sayılmaz. Symbolic link üzerinden yazılan bir path de (`link/app.ts`) sayılmaz. Bir `command` anchor'ı (`harbor test`), kelimeleri satırdaki bir komutun başındaysa ya da başka bir komutu çalıştıran bir programdan (`sudo`, `env`, `timeout`, `xargs`, `npx` ve benzerleri) sonra geliyorsa eşleşir. Bu yüzden `echo harbor test` hiçbir kayıt getirmez.

     Bir dizine bağlı kayıtlar, `related` kayıtlar ve sadece bir aramanın bulacağı kayıtlar burada gelmez. 488 komutla yapılan denemede bu kayıtların çoğu komutla ilgisizdi. `/sage-memory remind tools off`, bu reminder'ı dosya tool'larının reminder'larıyla birlikte kapatır.
   - **Glob kuralları.** Bir `glob` anchor'ının uyduğu bir dosya okunduğunda veya düzenlendiğinde (Read, Edit, Write, MultiEdit, NotebookEdit) o kayıt, böyle bir dosyaya her dokunuşta gönderilir. Budget'a ve context başına bir kez kuralına takılmaz ve kendi başlığıyla gelir. Glob anchor proje köküne göre bir desen tutar (`**/*_test.go`; `/` içermeyen bir desen her dizinde dosya adına uyar). Böylece bir dosya türünün hepsi için yazılmış bir kural, örneğin her `_test.go` dosyasının test kuralları, her birinde gelir. Bir `global` kaydında desen her projede geçerlidir. Bir context'te sadece ilk gönderim reminder sayılır. Bir aramanın listesi (Grep, Glob) glob kuralı getirmez.

     Context kuralları henüz tutmuyorsa (hiç okunmadan yazılan yeni bir dosya), uyan bir dosyanın düzenlemesi bir kez deny edilir. Deny metni kuralları taşır ve aynı çağrının tekrarlanmasını ister. Tekrarlanan çağrı çalışır. Model bir deny'ı ancak batch bitince okur. Bu yüzden o batch'teki uyan her düzenleme deny edilir. Kuralları getiren aynı batch'teki bir Read de yanındaki düzenlemenin çalışmasına izin vermez. Kurallar beklerken bir yol en fazla bir kez deny edilir. Bu yüzden aynı çağrı tekrar geldiğinde her zaman çalışır. Başarısız bir daemon çağrısı veya `/sage-memory remind guard off` düzenlemenin çalışmasına izin verir.
   - **Trigger kuralları.** Bir `trigger` anchor'ının adlandırdığı her olayda o kayıt gönderilir. Kayıt budget'a ve context başına bir kez kuralına takılmaz, kendi başlığıyla ve kendi context girdisinde gelir. `on` olayı belirler:
     - `prompt`: slash komutu olmayan her prompt.
     - `tool`: her tool sonucu. Bash, Skill, Task ve MCP tool'ları dahildir, bu modun kendi tool'ları hariçtir.
     - `tool_error`: sadece başarısız bir tool sonucu ve başka bir mod'un hook'unun reddettiği bir çağrı, çünkü model bu reddi başarısız bir çağrı olarak okur.
     - `subagent`: her spawn prompt'u.
     - `session`: her context'in başı ve compaction sonrası.

     Bir `tool` veya `tool_error` tetikleyicisi kendini daraltabilir:
     - `tools`: tool adının tamamının uyduğu bir regex, örneğin `Write|Edit`. Bu regex hiçbir grubu tekrarlamaz ve en fazla 4 tekrar içerir, çünkü onu bütün session'ların paylaştığı daemon çalıştırır.
     - `pattern`: yukarıdaki gibi bir yol glob'u.
     - `symbol`: bir Edit veya Write'ın tam kelime olarak içermesi gereken bir fonksiyon adı. Uyan bir dosyanın Read'i yeterlidir.
     - `match`: çağrının girdisine uygulanan, flag'siz bir regex. Sadece `tool` tetikleyicisinde kullanılır. En fazla 200 karakterdir, hiçbir grubu tekrarlamaz ve en fazla 12 tekrar içerir. Bir Bash çağrısında komuta, bir düzenlemede yazılan ya da değiştirilen her metne ayrı ayrı uygulanır. Bu yüzden `$` tek bir alanın sonudur. Claude Code, bir Edit çağrısının `new_string` değerinin sonundaki boşluğu hook okumadan önce siler. Bu yüzden hiçbir desen o boşluğu bulamaz.

     `match` taşıyan bir tetikleyici hiçbir tool sonucuyla gelmez. Uyduğu çağrı çalışmadan önce bir kez deny edilir. Deny metni kuralı taşır ve çağrının değiştirilmesini ister. Aynı çağrı tekrar gelirse çalışır, çünkü kural o çağrı için geçerli olmayabilir. Uyan başka bir çağrı yeniden deny edilir. 4.000 karakterden uzun bir girdinin ilk 2.000 ve son 2.000 karakteri okunur. Bir çağrının en fazla 64 girdisi okunur. 50 ms'den uzun süren bir desen beş dakika boyunca hiçbir çağrıyı durdurmaz. Başarısız bir daemon çağrısı veya `/sage-memory remind guard off` çağrının çalışmasına izin verir.

     Bir anchor'ın bütün şartları birlikte sağlanmalıdır. Bir kaydın herhangi bir anchor'ı kaydı tetikler. Örneğin `{on: 'prompt'}` ve `{on: 'tool'}` birlikte, bir kuralı her prompt'ta ve her tool'dan sonra getirir. İki anchor'ı aynı tool sonucuna uyan bir kayıt (örneğin `command` ile `tool_error` tetikleyicisi ya da `glob` ile `tool` tetikleyicisi) o sonuçta bir kez gelir. Bir `pattern` veya `symbol` tetikleyicisinin adlandırdığı düzenleme, glob kuralındaki gibi bir kez deny edilir.

     Bir yazma, kayıtlı bir kaydın zaten söylediğini söyleyebilir veya kayıtlı bir kayda katılabilir. İki durumda da yazma, o kayda eksik olan bütün anchor'ları ekler ve `supersedes` içinde adlandırdığı her kaydı superseded yapar. Böylece bilinen bir kurala eklenen tetikleyici korunur ve bir birleştirmenin yerini aldığı kayıtlar aktif kalmaz. Bir context'te kuralın sadece ilk gönderimi reminder sayılır.
   - **Prompt'lar.** Yazdığınız, bir script'in gönderdiği ya da prompt-deck'te seçtiğiniz bir prompt ile birlikte ona uyan en fazla 10 kayıt gönderilir. Anlamı en yakın olan önce gelir. Importance sadece 0.5'in altındaki bir kaydı durdurur.

     Embedding kuruluysa kararı anlam verir:

     - Cosine değeri 0.45'in üstündeki bir kayıt sadece anlamıyla gönderilir.
     - 0.40 ile 0.45 arasındaki bir kayıt sadece ortak kelimeleri onu ayırt ediyorsa gönderilir.
     - 0.40 ve altındaki bir kaydı sadece prompt'un adını verdiği bir dosya, symbol ya da komut getirir. 0.40, alakasız bir sorunun İngilizce, Türkçe, Almanca, Rusça, Japonca ve Çincede ulaştığı en yüksek değerdir.

     Prompt'taki bir isim (`TOKEN_TTL_SECONDS` gibi bir tanımlayıcı, `reindex.ts` gibi bir dosya adı, bir sürüm ya da tireli bir kelime) şu kayıtları getirir: metninde bu ismi tam bir kelime olarak içeren, file ya da directory anchor'ının adı bu olan ya da symbol anchor'ı bu olan her kayıt. Bu kayıtlar bloğun başına eklenir. Bunun için isim en fazla 10 kayıtta geçmelidir. Daha fazla kayıtta geçen bir isim hiçbir kaydı getirmez. Tek başına bir sayı, ondalık sayı ya da aralık (`128`, `0.60`, `3-5`) isim sayılmaz, çünkü aynı sayı iki kayıtta tesadüfen geçebilir.

     Ortak kelimeler bir kaydı şu durumda ayırt eder: kaydın içerdiği prompt kelimeleri, store'da tesadüfen bir araya gelemeyecek kadar seyrektir. N kayıtlı bir store'da şu değer 1'in altında kalmalıdır: N, her kelimeyi içeren kayıtların payının çarpımı ve prompt'un store'da bilinen kelimelerinden bu kadarını seçme yollarının sayısı çarpılır. Tek bir ortak kelime hiçbir zaman yeterli değildir. Store'da geçmeyen bir kelime, store'da geçen en uzun ön ekine (en az üç harf) kısaltılır (`logların`, `log` kelimesini bulur). Embedding kurulu değilse ya da kaydın vector'ü henüz hesaplanmadıysa kanıt bu kelimelerdir.

     Prompt'un tamamı okunur. Model bir metnin sadece ilk 512 token'ını okur. Bu yüzden prompt ayrıca satır satır ve cümle cümle embed edilir. Sadece rakamlarıyla farklı olan satırlar bir kez sayılır. En fazla 200 parça alınır (ilk 100 ve son 100). Bir kaydın cosine değeri, bütün parçalardaki en yüksek değerdir. Eşleşen kelimeler, en az kayıtta geçen 64 kelimedir. Böylece yapıştırılmış bir log'dan sonra gelen bir soru kendi kelimelerini kaybetmez. 3.000 kayıtta ölçüldü: 5.000 farklı satırlık bir prompt 4,9 saniye, 20.000 satırlık bir prompt 11,2 saniye sürdü. Hook'un beklediği 5 saniyeyi aşan böyle bir prompt hiçbir kayıt almaz ve sidebar'da kırmızı bir satır görünür.
   - **Subagent'lar.** Bir subagent'a, görevinin önünde şu kayıtlar gönderilir: subagent'ın tipi ya da permission mode'u için yazılmış kayıtlar, ardından göreviyle ilgili kayıtlar. Daemon, subagent'ın başlatıldığı tipi ve mode'u saklar. Bu yüzden subagent'ın context'i compact edildikten sonra bu kayıtlar sonraki tool sonucuyla bir kez daha gönderilir. Tipi için yazılmış ama spawn prompt'unda yer bulamamış ya da sonradan yazılmış bir kayıt da aynı yolla gelir.

   **Global kurallar.** Bir `global` kaydı global bir kuraldır. Bu yüzden ilgili olmasını beklemez: bütün aktif `global` kayıtları, bir context'in ilk prompt'uyla, prompt ne sorarsa sorsun, sayı ve boyut sınırı olmadan gönderilir. Ayrıca her subagent'ın görevinin önüne de eklenir.

   - `trigger` anchor'ı olan bir `global` kaydı ana döngüde bu bloğa girmez, kendi olaylarında gelir. Böylece iki kez gönderilmez. Bütün trigger'ları `match` taşıyan bir kural hiçbir olayda gelmez, bu yüzden bu blokta kalır.
   - Bir subagent `subagent`, `tool` ve `tool_error` olaylarını üretir. Bu yüzden bu trigger'lardan birini taşıyan bir kural, scope'u ne olursa olsun, subagent'ın bloğuna da girmez. Sadece `prompt` veya `session` trigger'ı olan bir kural bloğa girer, çünkü subagent bu iki olayı üretmez. `match` taşıyan bir trigger burada sayılmaz, çünkü kuralını sadece uyan çağrıya, çağrıdan önceki kontrol getirir.
   - Kurallar 90.000 karakteri geçerse birkaç context girdisine bölünür ve her parça kendi girdisinde gider. Bunun nedeni şudur: Claude Code 100.000 karakteri geçen bir girdinin modele sadece ilk 2.000 karakterini gösterir. Prompt'un kendi hatırlatması da ayrı bir girdide gider.
   - Compaction context'i yeniden başlatır. Bu yüzden kayıtlar bir sonraki prompt ile yeniden gönderilir. Compaction bir turn'ün ortasında olduysa kayıtlar ilk tool ile yeniden gönderilir. Bu tool'un türü önemli değildir. Ancak sage-memory'nin kendi `mcp__sage-memory__*` tool'ları bu kayıtları getirmez. `session` trigger kuralları da bu tool ile gider.
   - Context'i açan sonuçta `session` bloğunda giden bir kural, aynı sonucun `prompt` veya `tool` bloğunda tekrar gönderilmez. `session` bloğu gönderilemediyse kural diğer blokta gider. Sonraki prompt'lar ve tool'lar kuralı her zamanki gibi getirir.
   - Bir context açıkken bu pencerede ya da başka bir pencerede yazılan veya yeniden yazılan bir kural, o context'in bir sonraki prompt'uyla tek başına gönderilir. Daemon cevabı, o context için kaydettiği bilgilere göre verir. Bu yüzden modun yeniden yüklenmesi, context'in zaten aldığı kuralları yeniden göndermez.
   - Tek bir audience için yazılmış ya da `never` policy'si verilmiş bir `global` kaydı kendi kuralına göre gönderilir.

   Bir `project` kaydı sadece ilgili olduğunda gönderilir. Her kayıt bir context'te sadece bir kez gönderilir. Glob kuralı bunun dışındadır, uyan her dosyayla gelir. Compaction yeni bir context başlatır ve kayıt o zaman yeniden gönderilebilir.

   Hatırlatılan bir kaydı kullanan bir cevap, bir kullanım olarak sayılır. Global kurallar hiçbir kaydın hatırlatma sayısına eklenmez, çünkü context ne sorarsa sorsun gönderilir. Kullanımı sayılmamış bir hatırlatma hiçbir kaydın sırasını düşürmez ve inceleme açmaz, çünkü kullanım sayısı bir alt sınırdır (Sidebar bölümüne bakın).
4. **Öğrenme.** Prompt'unuzu ya da bir tool çağrısını içeren her ana loop turn'ünden sonra bir consolidator (varsayılan haiku) şunları okur: son consolidation'dan beri yazdıklarınızı (son 3 prompt'unuz), cevabı, turn'ün okuduğu ve yazdığı dosyaları, son 10 Bash komutunu ve tamamlanan görevleri. Ardından saklamaya değer olanı İngilizce olarak ekler: bir karar ve gerekçesi, bir hatanın nedeni, bir sınır, açık kalan bir eksik, kalıcı bir tercih ya da hâlâ yapılması gereken bir adım. Consolidator sadece proje kaydı yazar: her projede geçerli bir kuralı siz söylersiniz, model de onu söylediğinizde `global` olarak kaydeder.

   - **Etiketleme.** Consolidator önce her adayı etiketler ve sadece keep olarak işaretlediklerini yazar. Bu yüzden turn'ün yaptığı işin raporu, bir plan, bir durum satırı ya da kodun zaten gösterdiği bir bilgi kaydedilmez.
   - **Karşılaştırma.** Consolidator turn'ü en fazla 30 mevcut kayıtla karşılaştırır: turn'ün kullandığı dosyalarla ilgili kayıtlar, turn'deki kelimelerin bulduğu kayıtlar, ardından her store'dan en önemli beş kayıt. Kelimeler 500 karakterlik parçalar hâlinde aranır. Önce cevap aranır ve en fazla 4000 karaktere kadar gidilir. Sadece ilk 500 karakteri arayan tek bir arama, 2196 karakterlik bir turn'ün sonunda yeniden söylenen kayıtlı bir kaydı bulamamıştı ve consolidator onun yanına ikinci bir kayıt yazmıştı.
   - **Yerine geçme.** Bu kayıtlardan birini değiştiren bir bilgi, o kaydın yerine geçer (`supersedes`). Böylece bir konu, eski kaydın yanına yeni bir kayıt eklenmeden tek bir kayıt olarak kalır.
   - **Durumlar.** Bugün geçerli olan ancak değişecek bir bilgi (bir sunucunun çalıştırdığı sürüm, çalışmayan bir servis, bir düzeltme gelene kadarki geçici çözüm) bir durum olarak kaydedilir: `short_lived` olur ve bitmesi beklenen tarihi içerir. Turn bir tarih vermediyse bu tarih bugünden 30 gün sonrasıdır.
   - **Kaynak.** Her kayıt bilginin kaynağını da yazar (`source`): siz, bir dosya, bir test, bir komut ya da bir tool sonucu.
   - **Talimat dosyaları.** Consolidator, bir talimat dosyasının (AGENTS.md, CLAUDE.md) söylediği kuralı kaydetmez, çünkü her oturum bu dosyayı zaten okur. Cevap kuralı tekrar etse ya da dosyayı kaynak olarak gösterse de bu böyledir. Haiku ile ölçüldü: böyle iki vakada kural önce 20 çalıştırmanın 20'sinde kaydedildi, değişiklikten sonra 1'inde. Kişinin söylediği bir gerekçe 10 çalıştırmanın 10'unda kaydedilmeye devam etti.
   - **Anchor'lar.** Projenin dışına çıkan bir anchor atılır. Job model'in kısalttığı bir dosya path'i, turn'ün kullandığı dosyalardan tamamlanır.
   - **Uzun turn'ler.** Kanıtları 20 path'e ulaşan bir turn, sonunu beklemeden ortasında bir kez consolidate edilir. Turn sonundaki işlem yine bütün turn'ü kapsar.
   - **Yeni projeler.** Proje store'unda 20'den az kayıt olduğu sürece consolidator, ilk taramanın öğrettiklerini de (stack, dizin yapısı, araçlar, kurallar) saklar. Temel prompt bu bilgileri, kodun zaten gösterdiği bilgi olarak atar. System notu modelden bu tür bilgileri turn'ün ortasında kendisinin kaydetmesini ister.
   - **Bağlar.** Yeni bir kayıt, kendi scope'undaki en fazla üç mevcut kaydı `related` olarak gösterebilir: aynı kararın, aynı hatanın ya da aynı kuralın başka bir yönü. Sadece aynı dosya yeterli değildir.
   - **Özet yok.** SAGE'den farklı olarak consolidator her cevabın session özetini yazmaz: triage'ın gereksiz olarak bulduğu kayıtların büyük kısmı bu özetlerdi.
   - **Uyulan notlar.** Consolidator ayrıca son consolidation'dan beri ana loop'a ilgiye göre hatırlatılan kayıtları da okur (en fazla 20, global kurallar hariç) ve turn'ün bunlardan hangilerine göre davrandığını yazar. Kaydın ya da cevabın dili fark etmez. Şimdilik bu karar sadece audit log'a yazılır (`memory.judged`). Job model'in uyulan her not için verdiği kanıt da en fazla 300 karakter olarak kayda girer. Karar kullanım olarak sayılmaz. Önce gerçek turn'lerde ölçülmesi gerekir.
   - **Curator.** Dosya yazan bir turn'den sonra bir curator, bu dosyaların kayıtlarını turn'ün değiştirdiklerine göre kontrol eder. Değeri değişen bir kaydı yeniden yazar (örneğin 15'ten 20'ye çıkan bir sınır). Turn'ün yanlış hâle getirdiği ya da gösterilen başka bir kayıtla çelişen bir kaydı siler. Kayıtları birleştirir ya da böler, puanları yeniden ayarlar ve gösterilen kayıtlardan ikisini birbirine bağlar ya da bağlarını kaldırır. Bir bağ tek bir store'un içinde kalır. Kayıtlardan biri silindiğinde bağ da kaldırılır. Permanent bir kayıt ya da importance değeri 0.9 veya daha yüksek bir kayıt hiçbir zaman yeniden yazılmaz ya da silinmez.
5. **Düzeltme.** Yanlış bir kayıt tutulmaz, silinir: artık doğru olmayan bir kayıt sonraki her session'ı yanıltmaya devam eder. System prompt notu modelden, yanlış bulduğu bir kaydı hemen düzeltmesini ister: güncel bilgiyi biliyorsa `update` ile, bilmiyorsa `delete` ile. Her düzeltme stream'de bir satır olarak görünür. Silinen bir kayıt 90 gün boyunca `recover` ile geri alınabilir. Bu süreden sonra otomatik hygiene kaydı kalıcı olarak siler. `permanent` bir kayıt silinmez.
6. **Doğrulama.** Bir düzenleme, değişen dosyaya bağlı kayıtları yeniden kontrol eder (path, content hash, symbol, komut, agent, git blob, branch, tag ya da commit). Bir kayıt, anchor'larının hiçbiri artık geçerli değilse stale olur. Adını verdiği bir dosya, symbol ya da komut hâlâ yerindeyse kayıt aktif kalır. Stale olmuş bir kayıt da bir anchor'ı yeniden geçerli olunca geri döner. Kontrol edilemeyen bir anchor hiçbir kaydı stale yapmaz: proje kökü yerinde değilken bütün path'ler, git'in arayamadığı bir git adı, bir plugin'in getirdiği subagent tipi. Bir `mv`, `git mv` ya da `Move-Item`, taşıma diskte tamamlandığında anchor'ları dosyayla birlikte taşır.

   Session sonunda daemon, hygiene işlemini arka planda, her store için saatte en fazla bir kez çalıştırır. Hygiene şunları yapar: doğrulama, metni birebir aynı kopyaların birleştirilmesi, vector'ü olmayan kayıtların embed edilmesi, çelişkiler (Kopyalar ve çelişkiler bölümüne bakın), inceleme önerileri, kaydı silinmiş ya da yerine yenisi yazılmış incelemelerin kapatılması, transcript'i silinmiş session'ların session kayıtlarının silinmesi ve 90 günden önce silinmiş kayıtların bağlantıları ve vector'leriyle birlikte kalıcı olarak silinmesi. `permanent` bir kayıt bu yolla silinmez. Sizin ya da modelin istediği bir hygiene, silinmiş kayıtları yalnızca `purgeDeletedAfterDays` verilirse siler.
7. **Arama.** Tam metin arama (FTS5) her zaman kullanılır.

   - İki harfli bir kelime sadece kendisiyle eşleşir. Daha uzun bir kelime, onunla başlayan kelimelerle de eşleşir.
   - Index, Çince, Japonca ve Korece harf dizilerini üst üste binen ikili parçalar olarak tutar. Böylece `ログ`, `アプリケーションのログは90日間保存` yazan bir kaydı bulur.
   - Index ayrıca her camelCase tanımlayıcıyı kelimeleriyle de tutar. Böylece `retry limit`, `retryLimit` içeren bir kaydı bulur.
   - Hiçbir kayıtta geçmeyen bir sorgu kelimesi, bir kayıtta geçen en uzun ön ekine (en az üç harf) kısaltılır. Böylece `logların`, `logları` içeren bir kaydı bulur.

   `/sage-memory setup` sonrasında ayrıca çok dilli bir embedding modeli (`Xenova/paraphrase-multilingual-mpnet-base-v2`) offline olarak kullanılır. Böylece bir soru başka bir dildeki bir kaydı bulabilir. Sadece bu kanaldan gelen bir sonuç, 0.45'in üstünde bir cosine değeri gerektirir. Cosine değeri 0.45 ve altında olan bir yeniden ifade, tam metin aramasına ve anchor'lara bırakılır. Cosine değeri 0.45 ve altında olan bir metin eşleşmesi, bu değerden sıra kazanmaz. Böylece soruyla ortak bir konusu olmayan kelime eşleşmeleri, anlamca yakın bir kaydı sonuçların dışına itmez. Bu modelde ölçüldü: `deploy.sh betiği nerede` sorusu `Deploys go through the deploy.sh script...` kaydını 0.68 ile buldu, `gemini key'ini nereye yazayım?` kendi kaydına karşı 0.41'de kaldı.

## Uzunluk

Bir kayıt, boşluk ve noktalama dahil en fazla 250 karakterdir. Böylece bir reminder bloğu seçtiği her kaydı tamamıyla alır ve hiçbir kayıt, embedding modelinin okuduğu 512 token'ı aşmaz. Daha uzun bir `remember` ya da `update` reddedilir. Cevap sınırı ve metnin uzunluğunu söyler. Yazan taraf metni kısaltır ya da birden çok kayda böler. Consolidator ve import, daha uzun bir metni yazmadan önce job modele verir. Model metni sınır içindeki kayıtlara böler. Daha uzun bir parça içeren bir curator birleştirmesi ya da bölmesi hiçbir şey yazmaz.

Sınır eklenmeden önce yazılmış bir kayıt, interaktif bir pencere açıldığında yeniden yazılır: job model kaydı en fazla 250 karakterlik kayıtlara böler. Bu işin kuralları şunlardır:

- Aynı anda dört kayıt işlenir. Parçalar, tek bir transaction içinde eski kaydın yerine geçer ve eski kaydın kind, scope, tag, anchor, puan, bağ ve status değerlerini alır.
- Daemon parçaları sadece eski metnin her ismi (bir path, bir tanımlayıcı, bir sürüm, bir tarih) parçalardan birinde geçiyorsa yazar. Reddedilen bir cevap, eksik kısım söylenerek bir kez daha sorulur.
- Eski kayıt superseded olur ve store'da kalır. Yeniden yazılması üç kez başarısız olan bir kayıt, sonraki sürüm yeniden deneyene kadar metnini korur.
- Tek bir daemon her kaydı aynı anda sadece bir pencereye verir. Sidebar yeniden yazılan kayıtları sayar.
- Her parça, bölündüğü kaydın oluşturulma zamanını korur. Eski bir sürümün bölme gününe tarihlediği parçalar, daemon store'u açınca audit log'dan geriye tarihlenir.

Haiku ile 269 ile 2.514 karakter arasındaki 30 gerçek kayıtta ölçüldü: 30 kaydın 30'u başarılı oldu, 29'u ilk cevapta. Kayıt başına 8,5 parça çıktı ve kayıt başına süre 8,7 saniyeydi (medyan).

### Tarihler ve kişiler

Kayıt, bir kaydın yazıldığı günü tutar. Bu yüzden metin o günü tekrar yazmaz. Remember tool'u, consolidator, `/sage-memory compact` ve system notu, yazan tarafa iki kural verir: bir bilginin öğrenildiği ya da kararın verildiği gün metne yazılmaz, bilginin parçası olan bir tarih (son tarih, geçerlilik sonu, yayın günü) ise korunur.

- Remember açıklaması sonnet ile ölçüldü: karar günü kuraldan önce 10 metnin 10'una girdi, kuraldan sonra 0'ına. Bir geçerlilik sonu tarihi 5 metnin 5'inde kaldı.
- Compact haiku ile ölçüldü: birleştirme ya da yeniden yazım gerektiren 14 kayıt üzerinde 10 çalıştırma yapıldı. Kuraldan önce yazılan 70 metnin 12'sinde öğrenme günü, 1'inde bir kişinin adı kaldı. Kuraldan sonra ikisi de 0'a indi. Her son tarih ve commit yazarı korundu.

Kuraldan önce yazılmış bir kayıt, interaktif bir pencere açıldığında uzunluk düzeltmesinden sonra yeniden yazılır:

- Kaydın kendi alanında tuttuğu bir tarihe (created, updated, verified, reminded, used) bir gün yakın olan tarih, kayıt günüdür. Reminder bu tarihi zaten gösterir. Bu yüzden job model bu tarihleri metinden çıkarır.
- Daemon yeni metni yerinde yazar (aynı id, anchor'lar, oluşturulma zamanı ve bağlar). Bunun için yeni metin eski metnin diğer her ismini ve tarihini korumalı, yeni isim eklememeli ve yazım günü içermemelidir.
- Uzunluk düzeltmesinin başarısızlık ve lease kuralları burada da geçerlidir.

Aynı iş, bir bilgiye kimin karar verdiğini ya da kimin söylediğini de metinden çıkarır, çünkü etiketteki `source` bunu tutar:

- Hedeflenen kalıplar şunlardır: karar ya da istek fiilinden önce gelen bir isim ya da "the user" ("the user chose"), bir iyelik kuralı ("…'s rule") ve "Decision:" etiketi.
- Job model, kuralın ya da bilginin kendisini yazar ve kişiye hiçbir yerde atıf yapmaz.
- Daemon şu metinleri reddeder: kalıbı hâlâ içeren, ismi tırnak dışında içeren ya da he/him/his/she/her kullanan metinler.
- Bir programı adlandıran bir eşleşme ("Go refuses") bilginin parçasıdır. Job model böyle bir metni değiştirmeden döndürür ve kayıt bir daha sorulmaz.

Haiku ile bu türden 30 global kayıtta ölçüldü: 29'u yeniden yazıldı. 1'i ilk seferde reddedildi, çünkü isim tırnak içindeki bir selamlamada geçiyordu. Tırnak kuralı artık bu durumu koruyor.

## İç içe projeler

Bir session, kökü kendi kökünün üstündeki ya da altındaki bir klasörde olan proje store'larını da okur. Böylece kendi git repository'si olan `app/client-ios` içindeki bir session `app` store'unun kayıtlarını görür. `app` içindeki bir session da `app/client-ios` store'unun kayıtlarını görür.

- Reminder'lar, search tool'u, kullanım sayaçları ve id ile çalışan route'lar (get, update, delete, recover) bu store'ları okur. Yazma işlemi yine session'ın kendi store'una yapılır. Bu store'ları okumak hiçbir kaydı taşımaz. Kayıt yalnızca "Ne yapar" bölümünün 2. maddesindeki birleştirmede taşınır.
- Yan klasördeki bir store okunmaz.
- Ev dizini ve onun üstündeki klasörler proje sayılmaz: kökü orada olan bir store her projeye ulaşırdı ve orada açılan bir session bütün store'ları okurdu.
- Her store bir path'i kendi köküne göre okur. Bir kaydın anchor'ı session'ın köküne göre gösterilir: `app/client-ios` store'undaki `Sources/App.swift`, `app` içindeki bir session'da `client-ios/Sources/App.swift` olarak görünür.
- Bir ismi içeren kayıtlar, bu store'ların hepsinde birlikte sayılır.

Altında 110 proje store'u bulunan bir klasördeki session, bir prompt'u 0,57 ile 0,74 saniye arasında, bir dosya tool'unu 0,55 saniyede sıraladı.

## Kopyalar ve çelişkiler

Kayıtlı bir kural, başka cümlelerle ikinci kez yazılmaz. Metni birebir aynı olan bir kayıt hemen birleştirilir. Bu birleştirme, bir doğrulama sonucu stale olmuş kaydı yeniden aktif yapar. Ancak bir kişinin veya bir review'un stale olarak işaretlediği kayıt stale kalır ve model bu durumdan haberdar edilir.

Diğer her yazma işlemi, aynı scope, audience ve sahipteki, aynı konudaki aktif kayıtlarla karşılaştırılır. Aynı konu kelimelerle (terimlerin çoğu ortak) ya da `/sage-memory setup` sonrasında anlamla (bir kaydın tüm metniyle ya da cümlelerinden biriyle 0.45 veya üstü cosine) belirlenir. En fazla beş kayıt karşılaştırılır. Ardından job model yeni metni bu kayıtların hepsiyle birlikte okur ve dört cevaptan birini verir:

- **Zaten var.** Kayıtlı kayıtlar bu bilgiyi başka cümlelerle, başka bir dilde ya da kurallarından birinin kapsadığı bir durum olarak zaten söyler ("secret'ları repository'ye koyma" kuralı API key'lerini de kapsar). Hiçbir şey yazılmaz. Yazan tarafa, bilgiyi hangi kaydın söylediği söylenir.
- **Kurala eklendi.** Yeni bilgi kayıtlı bir kayda aittir ve ikisi birlikte en fazla 250 karakterlik tek bir kayda sığar. Kayıtlı kayıt, ikisini birlikte söyleyecek şekilde yeniden yazılır. Eski metin superseded olur ve geri alınabilir. Birleşik metin sadece, containment sorusu hem eski metni hem de yeni bilgiyi onun içinde bulursa kullanılır. Bulamazsa yeni bilgi ayrı bir kayıt olarak yazılır.
- **Yeni kısım.** Yeni bilgi ait olduğu kayda sığmaz. Bu yüzden ayrı bir kayıt olarak yazılır. Bir yazarın yazdığı metin (`remember` tool'u, `/sage-memory remember`, `import`) bütün olarak yazılır, çünkü sadece yeni kısım metnin koyduğu bir koşulu düşürebilir. Bir işin ürettiği metinden (consolidator, komut sonucu kaydı) ise sadece hiçbir kaydın kapsamadığı kısım yazılır.
- **Yeni konu.** Metin olduğu gibi yazılır.

Bu adım `remember` tool'u, consolidator, `import`, komut sonucu kaydı ve `/sage-memory remember` için çalışır. Bu adımı sadece siz, komutta `--distinct` kullanarak atlayabilirsiniz. Job model bir karar vermezse hiçbir şey yazılmaz: tool bir hata döndürür ve consolidator kırmızı bir satır yazar.

Bu kararı bir cosine değeri veremez: kayıtlı bir kuralın kapsadığı bir durum o kurala 0.60 ile 0.70 arasında, birbirinin tersi olan iki tercih ("Prefer tabs over spaces" ve "Prefer spaces over tabs") ise 0.96 benzerlikte ölçüldü. Haiku ile, ilgili bütün kayıtlar tek bir prompt'ta verilerek ölçüldü:

- Kayıtlı bir kuralın kapsadığı yeni bir kural, 3 çalıştırmanın 3'ünde ve 7 çalıştırmanın 5'inde "zaten var" olarak bulundu. Diğer ikisinde sadece hiçbir kaydın kapsamadığı kısım yazıldı.
- Aynı kuralın başka cümlelerle yazılmış hâli, 3 çalıştırmanın 3'ünde "zaten var" olarak bulundu.
- Ayrıntı ekleyen metinlerin hiçbiri "zaten var" olarak bulunmadı (9'da 9).
- Başka konudaki metinler 6 çalıştırmanın 6'sında yazıldı.

İki ya da daha fazla cümleden oluşan bir kayıt, tüm metninin vector'ünün yanında her cümlesi için ayrı bir vector tutar. Bunun nedeni şu ölçümdür: tek bir bilgi, onu söyleyen uzun kaydın tamamına karşı sadece 0.26 ile 0.70 arasında kaldı, o kaydın en yakın cümlesine karşı ise 0.49 ile 0.86 arasına çıktı (mpnet, 194 gerçek kayıt). Arama ve reminder'lar da tüm metnin ve cümlelerin en yüksek değerini kullanır.

Triage, embedding'lerin yakın bulduğu çiftleri (tüm metinler ve cümleler üzerinden 0.72 eşiği, aynı scope, audience ve sahip içinde), bir anchor'ı ya da üç tag'i ortak olan çiftlerle birlikte karşılaştırır. Yakın bir çiftte, iki yönde de, bir kaydın diğerini tamamıyla söyleyip söylemediğini sorar. Tamamıyla söylenen kayıt diğerine karşı kaybeder. İkisi de diğerini tamamıyla söylemiyorsa, ikisinin birlikte doğru olup olamayacağını sorar. Cevap hayırsa, daha yeni kayıt için kararı size bırakan bir inceleme açılır.

Hygiene sadece birebir aynı kopyaları birleştirir. Kelime kuralıyla (terimlerinin çoğu ortak olan iki metinde farklı sayılar ya da bir olumsuzluk) çelişki işaretlemesini sadece embedding kurulu değilken yapar, çünkü gerçek bir store'da bu kural 59 yakın cümle çiftinin 40'ını işaretledi ve bunların hiçbiri çelişki değildi.

## Kind'lar, ömürler ve kaynaklar

`remember` tool'u, consolidator ve `--kind` aynı 16 kind'ı, anlamlarıyla birlikte sunar:

| Kind               | Anlamı                                                                                      |
|--------------------|---------------------------------------------------------------------------------------------|
| `fact`             | proje ya da ortamı hakkında kalıcı ve doğrulanmış bir bilgi                                 |
| `decision`         | verilmiş bir karar ve gerekçesi                                                             |
| `convention`       | bu projedeki her değişikliğin uyduğu bir standart                                           |
| `preference`       | kullanıcının bir işin nasıl yapılmasını istediği                                            |
| `warning`          | yanlış yapıldığında zarara ya da hataya neden olan bir şey                                  |
| `anti_pattern`     | başarısız olmuş ve tekrarlanmaması gereken bir yaklaşım, nedeniyle                          |
| `workflow`         | tekrarlanan bir işin sıralı adımları                                                        |
| `bug_root_cause`   | bir hatanın doğrulanmış nedeni ve belirtisi                                                 |
| `file_note`        | bir dosyanın ya da dizinin görevi veya sözleşmesi; file ya da directory anchor'ı gerektirir |
| `symbol_note`      | bir fonksiyonun, class'ın ya da başka bir symbol'ün sözleşmesi; symbol anchor'ı gerektirir  |
| `command_note`     | bir komutun ne yaptığı ya da neyi doğruladığı; command anchor'ı gerektirir                  |
| `tool_outcome`     | bir komutun başarılı çıktısının gösterdiği                                                  |
| `error_pattern`    | bir hata mesajı ve bu projede ne anlama geldiği                                             |
| `role_operational` | sadece bir subagent tipinin bilmesi gereken bilgi; `audience.roles` gerektirir              |
| `security_signal`  | bir güvenlik sorunu: açığa çıkmış bir secret, güvensiz bir kalıp ya da açık bir risk        |
| `fleet_convention` | çok agent'lı bir ekipteki her agent'ın uyduğu bir kural                                     |

`session_digest`, `summary` ve `task_outcome` kind'ları kaldırıldı, çünkü bunları hiçbir şey yazmıyordu. Hâlâ böyle bir kayıt içeren bir store'u daemon açarken bu kaydı `fact` olarak değiştirir.

Bir kayıt `permanent` (hiçbir otomatik işlemin silmediği değişmez bir kural), `long_lived` (varsayılan) ya da `short_lived` olur. `short_lived` bir kayıt, bitiş tarihi (`expiresAt`) olan bir durumdur:

- Triage bir durumu bu tarihe kadar tutar. Tarih geçtikten sonra hygiene durumu siler ve silinen kayıt geri getirilebilir.
- Önem değeri 0.9 veya üstü olan bir durum silinmez, onun için bir review açılır.
- Süresi dolmuş bir durum geri getirilirse yeni bitiş tarihi, geri getirildiği andan 30 gün sonrasıdır.

Daemon, alanları birbirine uymayan bir kaydı reddeder ve ret mesajında neyin değişmesi gerektiğini söyler. Reddedilen durumlar şunlardır: bitiş tarihi olmayan bir `short_lived` kayıt, kalıcı bir kayıtta bir bitiş tarihi, kendi anchor'ı olmayan bir `file_note`, `symbol_note` ya da `command_note` ve `audience.roles` içermeyen bir `role_operational` kaydı.

`source`, bir bilginin nereden geldiğini yazar: `user` (siz söylediniz), `file`, `test`, `command`, `tool_result` ya da `project_instruction` (`CLAUDE.md` ya da başka bir talimat dosyası). Modelin kendi çıkardığı bir bilginin kaynağı kendi `session`'ıdır. `importance` 0.3'ten (nadiren gerekir) 0.6'ya (varsayılan) ve 0.9 ve üstüne (ihlal edilirse zarar verir) kadar değişir. `confidence` 0.5'ten (çıkarım) 0.8'e (varsayılan) ve 1'e (kodda ya da çıktıda doğrulandı) kadar değişir.

## Sidebar

[sidebar](../sidebar) açıkken mod orada tek bir `memory` section'ı tutar. Section'daki `manage` button'u browser memory yöneticisini açar:

    sage-memory: memory
    daemon ready · my-app
    embeddings off · /sage-memory setup
    this project: 2031 rules · global: 12 rules
    this session: reminded 4 · added 2 · used 1 · global rules 40
    [ review ] 2 reviews wait for your decision
    [ manage ]

Satırlar şunları gösterir:

- **İlk satır** daemon'un cevap verdiğini gösterir ve projenin adını yazar.
- **İkinci satır** embedding modelinin adını yazar. Model başarısız olduysa satır sarı renktedir. Model yüklü ancak henüz belleğe alınmadıysa satır `embeddings available` gösterir: daemon modeli ilk aramada ya da ilk yazmada belleğe alır ve sonraki çizim modelin adını gösterir.
- **Üçüncü satır** bu projenin store'undaki ve global store'daki aktif kayıtları sayar. Global store `global` kayıtlarını tutar ve bu kayıtlar her projede hatırlatılır. Proje sayısı yeşil, global sayı mavi renktedir.
- **Dördüncü satır** bu session'ın yaptıklarını sayar: ilgiye göre hatırlatılan kayıtlar, modelin ya da consolidator'ın eklediği kayıtlar, kullanılan kayıtlar ve context'lere gönderilen global kurallar. Bir `/clear` ve bir resume sayıları yeniden başlatır. Kurallar ayrı sayılır, çünkü context ne sorarsa sorsun gönderilir. Her sayı kendi renginde çizilir: reminded mavi, added yeşil, used sarı, rules gri.

Sayılar, section her çizildiğinde daemon'dan okunur. İnteraktif bir session, embedding durumunu ve sayıları 60 saniyede bir yeniden okur ve section'ı yeniden çizer. Böylece başka bir pencerenin yüklediği model ve başka bir session'ın ya da projenin kaydettiği bir kayıt, bu session boştayken de görünür. Bu okuma bir istektir. Bu yüzden interaktif bir session açık kaldığı sürece daemon kapanmaz.

Hatırlatılan bir kayıt şu durumlarda bir kez kullanılmış sayılır: cevap kaydın id'sini yazarsa ya da sonraki başarılı bir tool çağrısı kaydın anchor'ını kullanırsa. Anchor'ın kullanılması şunlardır: kaydın dosyasının ya da dizinindeki bir dosyanın düzenlenmesi veya kaydın anchor'ındaki komutu (4 karakter ya da daha uzun) içeren bir Bash komutu.

- Cevabın bir kayıtla paylaştığı kelimeler sayılmaz: bu kelimeler ikisinin yazıldığı dile bağlıdır ve bir kaydın yanlış olduğunu söyleyen bir cevap da bu kelimeleri içerir.
- Bir okuma sayılmaz, çünkü kayıtları getiren zaten dosyanın okunmasıdır.
- Sayı bir alt sınırdır: modelin id'sini yazmadan ya da anchor'ını kullanmadan uyduğu bir kayıt sayılmaz.

Kararınızı bekleyen incelemeler varsa sarı bir satır bunların sayısını gösterir. Satırdaki `review` button'u incelemeleri size tek tek sorar (Komut bölümüne bakın). Bekleyen inceleme yoksa bu satır çizilmez.

Bir ana loop turn'ünden sonraki işler çalışırken mavi renkteki son satır o anki işi gösterir: consolidator'ın modeli cevap verirken `consolidating…`, saklanan kayıtlar yazılırken `saving 2 memories…`, curator turn'ün yazdığı dosyaların kayıtlarını kontrol ederken `curating 3 memories…`. İşler bittiğinde satır kaldırılır.

Bu satırların altındaki stream, her reminder'ı gri renkte gösterir. Sadece `reminded` kelimesi mavi renktedir. Bir kayıttaki her değişiklik de bir satır olarak gösterilir. Değişikliği model, consolidator, curator ya da bir kontrol yapmış olabilir. Satırda sadece ne olduğunu söyleyen kelime renklidir: eklenen yeşil, değişen sarı (güncellenen, birleştirilen, arşivlenen, stale olan, taşınan), silinen kırmızı. Geri alınan bir kayıt yeşildir. Bir hata kırmızı bir satırdır. Boş bir model cevabı, bu satır yazılmadan önce, token bütçesi iki katına çıkarılarak bir kez daha denenir, çünkü thinking yapan bir job model bütün bütçeyi düşünmeye harcayıp hiç metin bırakmayabilir. Sidebar kapalıysa stream satırları transcript'e yazılır. Daemon satırı da saatiyle birlikte transcript'e yazılır (`daemon ready · my app · embeddings off · /sage-memory setup · 14:05`). Bu satır daemon'un durumu değiştiğinde bir kez yazılır (başlıyor, hazır, hata, embedding'ler veya setup işi), ayrıca bir `/clear`, resume veya fork'tan sonra tekrar yazılır. Bekleyen incelemeler varsa bu satır sayılarını ve `/sage-memory review` komutunu da gösterir. İlk inceleme açıldığında ve son inceleme kapandığında satır yeniden yazılır. Yeniden çizim ve ilerleyen bir setup adımı satır yazmaz. Mod kapalıyken section kaldırılır ve hiçbir satır yazılmaz.

## Memory yöneticisi

`/sage-memory webui` ya da `manage` button'u browser memory yöneticisini açar. Komut, daemon'dan `127.0.0.1` üzerinde ve OS'un seçtiği bir port'ta bir listener açmasını ister, sonra sayfayı çalışan ilk launcher ile tarayıcınızda açar. Listener daemon ile birlikte kapanır. Sayfa, bu makinedeki her proje store'unu listeler: birini seçip kayıtlarını okuyabilir (100'er 100'er, sonrakiler için bir button ile), arayabilir, bir kayıt ekleyebilir, bir kaydın metnini düzenleyebilir ya da kaydı silebilirsiniz. `Deleted` kutusu silinen kayıtları listeler ve her birinin yanında onu geri alan bir button gösterir. Ekleme formu anchor gerektiren kind'ları (`file_note`, `symbol_note`, `command_note`) sunmaz, çünkü form anchor almaz. Buradan eklenen bir kayıt `distinct: true` ile yazılır, yani daemon kaydı verildiği gibi yazar ve kopya kontrolünü sonraki triage'a bırakır (Kopyalar ve çelişkiler bölümüne bakın).

Listener yalnızca `127.0.0.1`'e bağlanır ve hiçbir token ya da session taşımaz. Sayfayı ve okuma ile tek kayıtlık route'lardan oluşan kısa bir allowlist'i sunar. Her veri isteği, `Host` ve `Origin`'i listener'ın kendisi olan bir POST olmak zorundadır, bu yüzden başka bir site ya da port'taki bir web sayfası listener'ı süremez ve socket diğer bütün route'ları kendine saklar. Token gerekmez, çünkü yerel bir process not store'larını zaten diskten doğrudan okuyabilir.

## Komut

    /sage-memory                          durum
    /sage-memory on | off                 modu her pencerede açar ya da kapatır
    /sage-memory setup                    embedding runtime'ını ve modelini yükler, her kaydı embed eder
    /sage-memory webui                    browser memory yöneticisi
    /sage-memory show <id> | search <sorgu> | file <path> | graph <id|sorgu> | audit [n|id] | stats
    /sage-memory history <id>             bir kaydın yerini aldığı ve onun yerini alan sürümler, tarihleriyle
    /sage-memory unreachable              hiçbir hatırlatmanın getiremediği kayıtlar, nedenleriyle
    /sage-memory remember [flag'ler] [--] <metin>  bir kayıt yazar; `--scope session` bu session'a aittir; `--kelime` içeren bir metin tek başına yazılan `--` işaretinden sonra gelir
    /sage-memory update <id> [flag'ler] [metin]  `--scope project|global` kaydı o store'a taşır
    /sage-memory delete <id> | forget <sorgu> | recover <id>
    /sage-memory audience remember --role <tip> <metin> | clear <id> | transfer <eski> <yeni>
    /sage-memory hygiene | verify [id] | candidates [list|accept|reject|resolve]
    /sage-memory review                   bekleyen her incelemeyi size tek tek sorar
    /sage-memory triage [apply]           her değişikliği listeleyen, bütün kayıtların incelemesi; `apply` olmadan hiçbir şey yazmaz
    /sage-memory compact [apply]          kısaltma ve birleştirme önerisi; `apply` yazar
    /sage-memory import <path> [--section <başlık>] [--kind <kind>] [--scope project|global] [--policy auto|never] [--tag <tag'ler>] [--importance <n>] [--confidence <n>]
    /sage-memory model [ad]               consolidator, curator, triage, compact ve review'un modeli (haiku)
    /sage-memory remind tools|prompt|subagent|guard [on|off]   guard: düzenlemeden ya da komuttan önceki kural kontrolleri (açık)
    /sage-memory consolidate|curate [on|off]
    /sage-memory daily [on|off]           her proje için günde bir hygiene ve uygulanan bir triage, session başladıktan bir saat sonra (açık)
    /sage-memory capture outcomes|errors [on|off]   Bash sonuçlarını kaydeder (kapalı)

Flag'ler: `--kind --scope --status --persistence --expires <ISO tarih> --policy --tag --anchor --directory --symbol path#Name --command --agent --role --mode --importance --confidence --freshness --supersedes --contradicts`. Ayrıca yakın kayıtların yazılmasını engellediği bir kaydı yazmak için `--distinct` (değer almaz).

`off`, `model <ad>` ve `remind`, `consolidate`, `curate`, `daily` ile `capture` komutlarının her `on` ya da `off` değeri sadece siz çalıştırdığınızda işler: terminalde ya da Remote Control üzerinden. Başka bir plugin'den ya da otomatik bir kaynaktan gelen çağrı reddedilir. Çünkü böyle bir çağrıyı model de başlatabilir ve düzenlemeden önceki kontrol modeli denetler. Durum, `on`, aramalar ve kayıt komutları her çağrıya yanıt verir.

`forget` bir kaydı metninden, tag'lerinden ve anchor'larının adını verdiği her şeyden (bir path, symbol, komut, desen ya da tool) bulur. Sildiği her kaydın id'sini yazar.

`audit`, audit log'un en yeni satırlarını gösterir (30 satır ya da verdiğiniz sayı kadar). `audit <id>`, tek bir kayıtla ilgili bütün satırları ayrıntılarıyla gösterir, örneğin kaydın silinme nedenini. Log, hatırlatma ve kullanım satırlarının son 1000'ini tutar. Diğer her satır 90 gün kalır. Silinen bir kayıt da bu süre içinde geri alınabilir. Bir kaydın başarısız olan ya da reddedilen yeniden yazma denemeleri, kayıt var olduğu sürece kalır. Böylece hiçbir iş aynı cevap için yeniden ödeme yapmaz.

`history <id>`, bir kaydın sürümlerini en eskiden en yeniye sıralar. Her sürümün tarihini, durumunu ve metnini gösterir, sorduğunuz sürümü işaretler. Komut, kayıtların birbirinin yerini almasını (`supersedes`) izler ve her yönde en çok 64 sürüm listeler. `update` ile yerinde değiştirilen bir metnin eski hali saklanmaz. Bu yüzden böyle bir değişiklik listede yer almaz.

`unreachable`, bu projenin store'unda ve global store'da hiçbir hatırlatmanın getiremediği kayıtları listeler. Bunlar şunlardır: importance değeri 0.5'in altında olan bir proje kaydı, hiçbir düzenlemenin bulamadığı ya da puanı çok düşük kalan stale bir kayıt ve policy değeri `never` olan bir kayıt. Konusu henüz açılmamış bir kayıt listelenmez, çünkü o kayıt hâlâ gelebilir. Arama, listedeki kayıtları da bulur.

`review`, bekleyen her incelemeyi size bir soru penceresinde sorar:

- Birbiriyle çelişiyor olabilecek iki kayıt için iki metni de gösterir. Birincisini, ikincisini ya da ikisini de tutabilir veya ikisini de silebilirsiniz. Tutmadığınız kayıt silinir ve 90 gün boyunca `recover` ile geri alınabilir.
- Tek bir şüpheli kayıt için nedeni gösterir. Kaydı tutabilir ya da silebilirsiniz.
- Her sorudan önce, arka plan işlerinin modeli kayıtların metnini, tarihini ve kaynağını okur. Projenin dosyalarına bakmaz. Önerdiği seçeneğin yanında `(Recommended)` yazar, soru da önerinin nedenini gösterir.
- Model emin değilse ya da 20 saniye içinde cevap vermezse soru önerisiz açılır. Kalıcı bir kaydı, bir trigger kuralını ya da importance değeri 0.9 ve üstü olan bir kaydı silecek seçenek hiçbir zaman önerilmez.
- Tuttuğunuz kaydı bir inceleme stale yapmışsa kayıt yeniden aktif olur.
- Elle yazdığınız bir metin incelemeyi açık bırakır. Tek kayıtlı soruda `Ask later` seçeneği de aynı işi yapar. Soru penceresi en fazla dört seçenek aldığı için iki kayıtlı soruda bu seçenek yoktur. Pencereyi kapatırsanız sorular biter.
- Kaydı silinmiş ya da yerine yenisi yazılmış bir inceleme sorulmaz. Sonraki hygiene onu kapatır.

### triage

`triage` arka planda çalışır: komut hemen cevap verir, modele aynı anda dört soru gönderilir ve rapor, işlem bittiğinde transcript'e yazılır. Rapor, modelin cevapsız bıraktığı soruların sayısını ve her birinin nedenini de içerir.

Triage her kaydı kurallara, bir değer puanına ve modelin verdiği bir puana göre sınıflandırır. Ardından `apply` komutunun yazacağı her şeyi listeler: gerekçesiyle her silme, her birleştirme, her puan değişikliği ve importance değeri 0.9 ya da üstü olan bir kayıt için bir inceleme. Triage böyle bir kaydı hiçbir zaman silmez. Sınıflandırmanın sonuçları şunlardır:

- Modelin 1 ya da 2 puan verdiği bir kayıt ve kuralların ya da puanın bulduğu gereksiz kayıtlar (bir `wip:` notu, süresi dolmuş bir kayıt) silinir.
- Modelin 3 puan verdiği ve değer puanı 50'nin altında olan bir kayıt aktif kalır ve confidence değeri 0.4'e düşer. Değer puanı 50 veya üstündeyse kayıt olduğu gibi kalır. Bunun nedeni, stale işaretinin anchor'lı kaynağı değişen bir kayıt için kullanılmasıdır. Ayrıca stale bir global kayıt hiçbir session'a gönderilmez.
- SAGE bir cevabın kullandığı her kaydı da tutuyordu. Bu kural kaldırıldı, çünkü bir kaydın yanlış olduğunu söylemek için onu yazan bir cevap da bir kullanım olarak sayılıyor.
- Bir durum bitiş tarihine kadar tutulur, çünkü model geçici bir durumu gereksiz olarak puanlar.

Triage önce embedding'lerin yakın bulduğu çiftleri containment ve çelişki sorularıyla karşılaştırır (Kopyalar ve çelişkiler bölümüne bakın). Ardından bir anchor'ı ya da üç tag'i ortak olan kayıtları birleştirme sorusuyla karşılaştırır. Beşten fazla kayıt içeren böyle bir grupta sadece metinleri en az yarı yarıya örtüşen çiftler sorulur.

Günlük çalışma sınırlı sayıda kaydı puanlar ve hangilerini puanladığını kaydeder. Ertesi gün önce hiç puanlanmamış kayıtlarla, ardından en uzun süredir puanlanmamış kayıtlarla başlar. Böylece her kayda sırayla ulaşılır.

### import

`import` tek bir dosya path'i alır. Path boşluk içeriyorsa tırnak içine yazılır. Komut, markdown dosyasının ya da bir başlığın altındaki bölümün her maddesini, kaynağı o dosya olan normal bir kayıt olarak yazar. Başka bir dosyada tutulan notlar bu komutla bir kez store'a taşınır. İçe aktarılan kayıtlar daha sonra diğer kayıtlar gibi ilgiye göre hatırlatılır. Başlığında "retired" geçen bir bölüm, alt bölümleriyle birlikte atlanır.

İçe aktarılan bir kayıt importance 0.8 ve confidence 0.9 ile başlar, çünkü elle tutulmuş bir kuraldır: `remember` komutunun varsayılan değerleriyle (0.6 ve 0.75), bir sorunun adını verdiği içe aktarılmış bir not prompt reminder eşiğinin hemen altında kaldı. Rapor, her maddenin sonucunu sayar: eklendi, bir kayda eklendi, zaten vardı, başka bir kayıt aynı bilgiyi zaten söylüyor, job model karar vermedi, reddedildi. Ayrıca yazılmayan her maddeyi nedeniyle birlikte gösterir.

## memory-save'den import

`import` tek bir dosya alır ve session'ın başlatıldığı projenin store'una yazar. Bir memory-save dizininin tamamını taşımak için projenin kök dizininde `claude` uygulamasını açın ve aşağıdaki prompt'u yapıştırın. Prompt, modelin bir slash komutu çalıştırmasını sağlayan `self-command` modunu gerektirir. Model her turn'de bir import çalıştırır. Her import'un çıktısı bir sonraki prompt olarak döner. Böylece zincir, siz hiçbir şey yapmadan son dosyaya kadar devam eder. Aynı prompt her projede değiştirilmeden çalışır.

    sage-memory'ye bu projenin eski memory-save dosyalarını import et. Dizin: ~/.cli-tweaks/memory/<git root dizininin adı>/. Önce MEMORY.md, sonra dizindeki diğer bütün .md dosyaları, alfabetik sırayla. MEMORY.pre-migration.md, " 2.md" ile biten dosyaları ve .txt dosyalarını atla. Her dosya için mcp__self-command__run ile `sage-memory` komutunu `import "<tam path>"` argümanıyla çalıştır. Bir turn'de sadece bir komut çalıştır ve turn'ü bitir. Çıktı sonraki prompt olarak geldiğinde bir sonraki dosyaya geç. Dizin yoksa ya da boşsa bunu söyle ve dur. Sonunda her dosyanın raporundaki sayıları bir tablo olarak ver.

Her dosya bir turn sürer. Bu yüzden 20 topic dosyası olan bir proje 20 turn sürer. Dizin adı, `claude` uygulamasını açtığınız dizinden değil, git root dizininden alınır. Bir memory-save dizininin adı repository'sinin adından farklıysa model dizinin olmadığını söyler ve durur. Bu durumda path'i prompt'a kendiniz yazın.

## Modelin çağırabildiği tool'lar

On altı tool vardır, `mcp__sage-memory__<ad>`: `remember`, `search`, `search_explain`, `for_file`, `for_path`, `graph`, `close_pairs`, `gather`, `update`, `delete`, `forget`, `recover`, `backfill_recoverable`, `verify`, `hygiene`, `candidates`. `remember`, `search`, `for_file`, `update` ve `delete` hemen listelenir. Diğerleri ToolSearch ile yüklenene kadar bekler.

System prompt'taki plugin notu modelden şunları ister:

- görev daha fazla bilgi gerektirdiğinde `search` ve `for_file` kullanması,
- bir kuralı ya da kararı yazan bir nota uyması,
- bir bilgiyi yazan bir notu sadece o adımda ona dayanıyorsa ve sadece bir kez kontrol etmesi,
- yanlış bir notu `update` ya da `delete` ile düzeltmesi, ama başka yanlış notlar aramaması,
- kalıcı bir kuralı, kararı, uyarıyı ya da kök nedeni turn'ün bitmesini beklemeden hemen `remember` ile kaydetmesi.

Repository ile ilgili bir bilgi `project` scope'u ve bir anchor ile kaydedilir. Sadece sizin her proje için söylediğiniz bir kural `global` scope'u ile ve anchor olmadan kaydedilir. Modelin öğrendiği ya da çıkardığı bir bilgi `global` olarak kaydedilmez. Not ayrıca modelden scope'u, sizin ne kadar kesin söylediğinize göre değil, kuralın gerekçesine göre seçmesini ister.

Tool'ların kuralları şunlardır:

- Aktif bir kayda yakın bir `remember` yazma işlemi yapmaz ve cevap olarak o kaydı verir (Kopyalar ve çelişkiler bölümüne bakın).
- `scope` değeri verilen bir `update`, bir project kaydını aynı id ile global store'a taşır ya da geri taşır. Kaydın ayrıldığı store'da kopya kalmaz. `global` store'a taşıma path anchor'larını kaldırır. Anchor'sız kalan bir `file_note` ya da `symbol_note` aynı çağrıda başka bir kind gerektirir. Bir session kaydı taşınmaz.
- Şemasında olmayan bir alan içeren bir tool çağrısı, tool'un alanlarının listesiyle birlikte reddedilir. Böylece yanlış bir çağrı başarılı gibi görünmez.
- Bu tool'ların hiçbiri onay istemez: her biri sadece modun kendi store'larına yazar. Bir session kaydı, onu yazan session'a aittir: başka bir session onu değiştiremez ve silemez.
- `for_file`, glob deseni dosyaya uyan kuralları da listeler.

## memory-optimize skill'i

Mod, `sage-memory:memory-optimize` skill'ini taşır (`skills/memory-optimize/SKILL.md`). Skill'i yalnızca siz başlatırsınız: `/sage-memory:memory-optimize [global | project | all]`. Model onu kendiliğinden açmaz. Argüman verilmezse skill project scope'unda çalışır. `all` önce global, sonra project scope'unda çalışır.

Skill, scope'taki bütün aktif kayıtları okur. Ardından şunları yapar:

- Her session'ın zaten okuduğu bir talimat dosyasını tekrarlayan kaydı siler. Bu dosyalar şunlardır: `~/.claude/CLAUDE.md` ve onun import ettiği dosyalar, `~/.claude/rules/*.md`, projenin `CLAUDE.md` ve `AGENTS.md` dosyaları ve onların import ettiği dosyalar.
- Bu dosyalardan biriyle çelişen bir kayıt için size soru sorar. Her çelişki için bir soru sorulur.
- global scope'ta, tek bir projeye ait olan ya da her proje için bir kural değil de öğrenilmiş bir bilgi olan bir kaydı işaretler ve size sorar: silmek, projeye taşımak ya da bırakmak.
- Bir path, tool ya da ayar adı geçen kaydı diskte kontrol eder. Kayıt artık doğru değilse düzeltilir ya da silinir.
- Import kalıntılarını, tek seferlik örnekleri ve ilerleme notlarını siler.
- Aynı konudaki kayıtları, ayrı bilgileri taşıyan en az sayıda 250 karakterlik kayda indirger ve okumanın kaçırdığı örtüşmeleri yakalamak için `close_pairs` kullanır. Yeni kayıtlar eskilerin yerini alır.
- Tutulan her kurala, görülmesi gereken anın trigger ya da glob anchor'ını verir.
- Ayar dosyalarında, artık trigger'lı bir kaydın yerini tuttuğu reminder hook'larını adıyla yazar. Ayar dosyaları değiştirilmez.

Skill değişiklikleri önce bir plan göstermeden uygular, çünkü silinen her kayıt 90 gün boyunca, yeri alınan her kayıt ise süresiz olarak `mcp__sage-memory__recover` ile geri getirilebilir. Sonunda önceki ve sonraki kayıt sayılarını içeren bir rapor verir.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install sage-memory@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. `PATH` üzerinde `node` olarak Node.js 22.18 ya da sonrası bulunmalıdır. Daha eski bir Node `daemon failed: needs Node.js 22.18 or later ...` gösterir ve mod başka hiçbir şey yapmaz.
3. İsteğe bağlı: embedding araması için bir kez `/sage-memory setup` komutunu çalıştırın. Komut `@huggingface/transformers` paketini `npm install` ile `~/.claude/sage-memory/runtime` altına yükler ve modeli indirir: diskte toplam 760 MB, bunun 289 MB'ı model (ölçüldü). Modeli belleğe alan bir process 1,2 GB resident bellek kullandı (bir kez ölçüldü). Kurulum hiçbir paketin install script'ini çalıştırmaz. Mod daha yeni bir paket sürümü isteyen bir güncelleme alırsa önceki setup'ın kurduğu paket yüklenmeye devam eder ve embedding açık kalır. Setup'ı yeniden çalıştırdığınızda istenen sürüm kurulur. Setup yapılmazsa arama sadece tam metin aramasıdır. Önceki bir setup'ın modeli `~/.claude/sage-memory/runtime/models/Xenova/` altında kalır. Bir arama cevap verdikten sonra bu model silinebilir.
4. İsteğe bağlı: bir markdown dosyasındaki notları `/sage-memory import` ile içe aktarın (Komut bölümüne bakın).
5. Bütün kayıtları silmek için hiçbir session çalışmıyorken `~/.claude/sage-memory` dizinini silin.
6. Kendi `memory-optimize` skill'iniz varsa (`~/.claude/skills/memory-optimize`), onu kaldırın. Aksi halde model aynı işi yapan iki skill okur.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, tool.describe{tool=/"^mcp__sage-memory__"/}, tool.check{tool=/"^mcp__sage-memory__"/}, tool.call{tool=/"^mcp__sage-memory__"/}, prompt.section{name=env_info_simple}, classic.SessionStart, session.compact, prompt.context, prompt.attachment, classic.PostToolBatch, tool.call{tool=/"^(Bash|Edit|Write|NotebookEdit|MultiEdit)$"/}, tool.call{tool=/"^(Edit|Write|NotebookEdit|MultiEdit)$"/}, tool.call{tool=/"^(Read|Grep|Glob|LSP|Edit|Write|NotebookEdit|MultiEdit|mcp__(?!sage-memory__).+)$"/}, tool.call{tool=/"^(?!mcp__sage-memory__).+$"/}, prompt.submit, agent.spawn, turn.complete, tool.call{tool=/"^(Edit|Write|NotebookEdit|MultiEdit)$"/}, tool.call{tool=Bash}, session.end
    ❯ ./register.tsx hooks: command.run{command=sage-memory}, turn.start
    ❯ ./register.tsx calls: $.clock.after, $.clock.every, $.clock.now (via adviceFor, captureOutcome, consolidate, dailyCleanup, fileProposals, markFailed, retryLink, scheduleDaily, toPerson, triageReport), $.command.register, $.env.get (via layoutFor), $.fs.exists (via groundedInput), $.fs.read (via importCommand, launch), $.http.fetch (via send), $.model.complete (via completeOnce), $.model.fork, $.process.run (via checkNode, git, launch, openWebUi), $.session.cwd
    ❯ ./register.tsx calls: $.session.id (via afterCall, afterCommand, captureOutcome, consolidate, countUse, curate, editRules, globalRules, importCommand, logHeld, newContext, promptRelated, record, remapMoved, rememberCommand, send, sendRole, serveTool, subagentRanking, subagentRules, triggered, verifyChanged), $.session.root (via resolveProject), $.session.usage (via budgetOf), $.sidebar.clear (via clearSection), $.sidebar.set (via toSidebar, toStream), $.store.get (via captureOutcome, consolidate, curate, dailyCleanup, follow, guardText, isDailyOn, jobModel, matchText, onByDefault, openBudget, promptRelated, readEnabled, scheduleDaily, subagentRanking, subagentRules, toggle, triageRun)
    ❯ ./register.tsx calls: $.store.set (via dailyCleanup, modelCommand, onByDefault, setEnabled, toggle, triageRun), $.tool.call (via taskList), $.tool.register (via declareTools), $.ui.ask (via askReview), $.ui.log (via toPerson, toTranscript)
    ❯ ./register.tsx env writes: nothing
    ❯ ./register.tsx env reads: CLAUDE_CONFIG_DIR, HOME

Reach L3: mod uzun süre çalışan yerel bir process başlatır, turn'leri bir modele gönderir ve `/sage-memory setup` sırasında paketleri ve bir modeli indirir.

    1. Okur:         session'ın cevaplarını, prompt'larını, subagent görevlerini, dosya tool çağrılarını ve Bash komutlarını; bir kaydın bağlı olduğu dosyaları; düzenlemelerin hangi fonksiyonlarda yapıldığını bulmak için bir turn'ün düzenlediği dosyaları; içe aktardığınız markdown dosyasını; biten session'ları bulmak için transcript dizinini; memory-optimize skill'ini çalıştırdığınızda talimat dosyalarını ve ayar dosyalarındaki hook'ları
    2. Çalıştırır:   node (sürüm kontrolü, launcher, daemon), git rev-parse, git hash-object ve git cat-file, setup sırasında npm install, tarayıcıdaki memory yöneticisini açmak için open, xdg-open ya da cmd; hepsi argv ile, shell kullanılmadan
    3. Gönderir:     consolidate edilen her turn'ü, curate edilen her dosya grubunu, triage ve compact isteklerini, her inceleme sorusunun kayıtlarını seçtiğiniz modele (varsayılan haiku); setup sırasında npm registry'ye ve Hugging Face'e istekler; daemon ~/.claude/sage-memory içindeki bir Unix socket'i dinler ve browser memory yöneticisi açıkken OS'un seçtiği bir 127.0.0.1 port'unu dinler
    4. Saklar:       kayıtları, kayıtların grafiğini, audit log'u ve reminder kaydını ~/.claude/sage-memory altında SQLite'ta; ayarları modun $.store dosyasında
    5. Düşman girdi: bir kayıt, bir modelin ya da bir tool'un yazdığı bir metindir ve escape edilmiş bir <memory> bloğu içinde geri verilir; secret'a benzeyen bir metin (bir sağlayıcının anahtarı; bir atamadaki, option'daki, header'daki ya da adresteki parola veya token), içine görünmeyen bir karakter girmiş olsa da yazılırken reddedilir; bir kayıt sadece daemon üzerinden değişir; daemon her socket isteğinin token'ını, tarayıcıdaki memory yöneticisinin her isteğinde ise `Host` ve `Origin`'in listener'ın kendisi olduğunu kontrol eder (o listener token taşımaz)

## Ölçümler

**Tool reminder'ının yeri.** Sonnet 5 ile, kayıt bir `/clear`'dan önce yazılmış ve prompt reminder kapalıyken, her biçim için 10 çalıştırma yapıldı:

- Reminder bütün tool batch'inden sonra eklendiğinde model kaydı 4 kez şüpheli bir talimat ya da prompt injection olarak değerlendirdi.
- Reminder dosya tool'unun kendi sonucuna eklendiğinde bu 1 kez oldu.
- Model kaydın bilgisini iki biçimde de aynı sıklıkta kullandı (kaydın doğru olduğu senaryoda 5'te 4).

Bu yüzden mod reminder'ı tool sonucuna ekler.

**Daemon hızı.** macOS üzerinde socket üzerinden bir daemon isteği 3 ile 9 ms sürdü (`/status` 7,0 ms, `/memory/remember` 9,3 ms, `/remind/prompt` 2,9 ile 3,7 ms, `/remind/tools` 3,5 ms). Setup, yüklemeden sonra 24 kaydı 19 saniyede embed etti. Art arda çalışan bütün probe session'larına tek bir daemon hizmet verdi.

**Consolidator neyi saklar.** Gerçek session'lardan etiketlenmiş 17 turn, her biri haiku'ya 10 kez gönderildi:

- SAGE'in prompt'uyla, kalıcı bilgi içermeyen 7 turn'ün (turn'ün yaptığı işin raporu, bir plan, bir durum satırı) her çalıştırması en az bir kayıt yazdı (70 çalıştırmanın 0'ı temiz). Kalıcı bir bilgi içeren 10 turn'ün 100 çalıştırmasının 99'u bu bilgiyi sakladı.
- Aday etiketleriyle 70 çalıştırmanın 62'si temiz kaldı ve 100 çalıştırmanın 97'si bilgiyi sakladı.
- Bir consolidation ortalama 2.482 input ve 438 output token'ı kullandı. Bu, haiku fiyatıyla yaklaşık $0,005'tir.
- Bu turn'lerden ikisinde, bir iş raporunda ve bir planda, Opus 5.5 SAGE'in prompt'uyla 10 çalıştırmanın 10'unda hiçbir şey yazmadı. Bir çağrının maliyeti $0,005 ile $0,012 arasındaydı.

**Yerine geçme ve tarihleme.** Elle yazılmış 9 turn, her biri haiku'ya 10 kez gönderildi. Consolidator'ın bir kaydın yerine geçebilmesinden ve bir durumu tarihleyebilmesinden önceki ve sonraki sonuçlar şunlardır:

- Mevcut bir kaydı değiştiren bir turn, bu kaydı 10 çalıştırmanın 10'unda `supersedes` ile adlandırdı (önce 0).
- Bir durumu anlatan bir turn, bu durumu 10 çalıştırmanın 10'unda bitiş tarihli bir `short_lived` kayıt olarak sakladı (önce 0).
- Rapor, plan ve durum turn'leri 30 çalıştırmanın 30'unda temiz kaldı. Bir kısıt, hata nedeni, tercih ya da karar içeren turn'ler bu bilgiyi 40 çalıştırmanın 40'ında sakladı. İkisi de önceki sonuçlarla aynıdır.

**Model değişikliğinde yeniden ölçülen vector eşiği.** 2.174 gerçek kayıt, 15 hedefli ve 15 alakasız Türkçe soru üzerinde, 0.46 eşiğinde mpnet modeli 15 hedefli sorunun 11'ini kendi kaydıyla buldu. Bu eşikte 1 alakasız soru bir kayıt buldu. mpnet'in yerini aldığı MiniLM modeli, aynı eşikte alakasız soruların 4'ünü geçiriyordu. multilingual-e5 ailesi bu mutlak ölçekte hiçbir şeyi ayırt etmez: alakasız soruların en yüksek değerleri 0.72 ile 0.81 arasındaydı, hedefli soruların kendi kayıtlarına karşı değerleri ise 0.76 ile 0.86 arasındaydı. Bu yüzden model e5 değil, mpnet'tir.

**Cümle ile arama ve hatırlatma.** Arama ve reminder'lar bir kaydı, tüm metninin ve her cümlesinin en yüksek cosine değeriyle puanlar. 333 gerçek kayıtta şu sorularla ölçüldü: bir kaydın sonraki bir cümlesini soran 30, bir kaydın konusunu soran 20 ve alakasız 30 Türkçe soru.

- Sadece tüm metnin vector'ü, eski 0.46 eşiğinde soruların 30'da 11'ini ve 20'de 11'ini kendi kaydıyla buldu. Alakasız 30 sorunun 5'i bir kayıt buldu.
- Tüm metin ve cümlelerin en yüksek değeri, yeni 0.55 eşiğinde 30'da 20'sini ve 20'de 15'ini buldu. Alakasız sorulardan sadece 1'i bir kayıt buldu. Kendi kaydı, 30 sorunun 20'sinde ve 20 sorunun 13'ünde ilk sırada geldi. Tüm metnin vector'üyle bu sayılar 30'da 4 ve 20'de 6'ydı.

Eşik artık 0.45'tir. 300 kayıtlık sentetik bir bench'te, İngilizce, Türkçe ve Almanca 48 soru İngilizce, Türkçe ve Japonca kayıtlara karşı soruldu:

- 0.45 eşiği soruların 32, 29 ve 31'ini kendi kaydına götürdü. 0.55 eşiğinde bu sayılar 21, 21 ve 23'tü. Soru başına başka konudan 0.56 ile 0.75 kayıt geldi ve konusu olmayan 40 mesajın 4'ü bir kayıt aldı.
- 0.40 eşiği soruların 36, 31 ve 32'sini kendi kaydına götürdü, ancak soru başına başka konudan 1.54 ile 1.97 kayıt getirdi ve konusu olmayan 40 mesajın 5'ine kayıt verdi.
- Eşiğin altındaki kelime eşleşmeleri sıra kazanmayınca 0.45 eşiği soruların 33, 35 ve 40'ını kendi kaydına götürdü. Soru başına başka konudan 0.63 ile 0.90 kayıt geldi.
- Daha uzun bir metin olan bir subagent görevine ise başka konudan 2.25 ile 3.25 kayıt gönderildi. Bu kayıtların cosine değeri 0.45 ile 0.56 arasındaydı, görevin kendi kayıtlarınınki ise 0.56 ile 0.69 arasındaydı.

**Kopya ve çelişki soruları.** Haiku ile, metinlerin tamamı üzerinde ölçüldü.

- Birleştirme sorusu, uzun bir kaydın tek bir cümlesinde geçen bir bilgiye 12 çiftin 11'inde OVERLAP cevabını verdi. Bu yüzden consolidator bunun yerine containment sorusunu sorar.
- Containment sorusu şu cevapları verdi (her çift 3 kez): yeni metnin bir bilgi eklediği, bir sayıyı değiştirdiği ya da tersini söylediği 36 çiftin 36'sında NO; yeni metnin uzun kayıt olduğu 18 çiftin 18'inde NO; uzun kaydın söylediği 36 bilginin 24'ünde YES. Bulunamayan 12 durumun 9'unda bilgi, kayıtta olmayan bir ayrıntı ekliyordu. Bulunamayan bir bilgi ayrı bir kayıt olarak yazılır.
- Çelişki sorusu, değiştirilmiş ya da tersine çevrilmiş 20 bilginin 20'sinde YES, birlikte doğru olabilen 122 yakın çiftin 109'unda NO cevabını verdi (her çift 2 kez).

**İnceleme önerileri.** Haiku ile, uydurma 21 çift (her biri iki sırayla) ve 8 tek kayıt üzerinde ölçüldü. Her soru 3 kez soruldu, toplam 150 çalıştırma yapıldı.

- Doğru bir kaydın silinmesi hiçbir çalıştırmada önerilmedi.
- Sadece biri doğru olan çiftlerde 48 çalıştırmanın 48'inde doğru kayıt önerildi.
- İkisi de doğru olabilen çiftlerde 48 çalıştırmanın 48'inde ikisini de tutmak önerildi.
- Tek kayıtta 24 çalıştırmanın 24'ünde doğru cevap önerildi.
- İkisi de değersiz olan çiftlerde 24 çalıştırmanın 13'ünde ikisini de silmek önerildi. Diğer 11'inde ya öneri çıkmadı ya da ikisini de tutmak önerildi.
- Hangisinin doğru olduğu metinden anlaşılmayan çiftte 6 çalıştırmanın 6'sında öneri çıkmadı.

## Sınırlar

- Sadece macOS ve Linux desteklenir: daemon bir Unix socket kullanır ve yaklaşık 100 byte'ı aşan bir socket path'i modu durdurur.
- Anchor'sız ve varsayılan puanlı bir kayıt nadiren hatırlatılır: reminder eşiği 0.65 puan gerektirir.
- Embedding olmadan, bir dildeki bir soru başka bir dildeki bir kaydı sadece ortak terimlerle bulur.
- Model bir metnin ilk 512 token'ını okur. Bu yüzden bundan uzun tek bir cümle sadece başlangıcıyla ve kelimeleriyle bulunur.
- Claude Code'un LSP tool'unda rename yoktur. Bu yüzden adı değiştirilen bir symbol, anchor'ını taşımaz.
- `project.json` dosyası okunamayan ya da başka bir store'u anlatan bir proje store'u, dosya düzelene kadar dışarıda kalır. Kayıtları hatırlatılmaz, hiçbir birleştirme onu almaz. Nedeni her oturumda bir kez kırmızı bir satırla yazılır.
- Başka bir pencerenin başlattığı daemon, bir penceredeki mod'dan daha yeni bir protokol kullanıyorsa o pencere daemon'u kullanamaz. Durum satırı `daemon failed: the daemon of pid ... is newer ...` gösterir ve daemon'a ihtiyaç duyan her komut bu nedeni yazar. `/reload-plugins` çalışana kadar o pencerede hiçbir kayıt hatırlatılmaz veya kaydedilmez. Aynı protokoldeki daha yeni bir daemon kullanılır.
- Bir tool çağrısını Escape ile durdurmak o andaki bütün daemon isteklerini keser. Bu yüzden o çağrı için `tool_error` kuralları gösterilmez. Kesinti bir hata değildir: kırmızı satır yazmaz, daemon başlatmaz ve daemon bağlantısını olduğu gibi bırakır. Durdurmanın kestiği bir yeniden başlatmayı bekleyen istek daemon'u kendisi başlatır. Oturum başında kesilen bir bağlantı bir sonraki prompt'ta yeniden kurulur.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript, @types/node
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make typecheck   # daemon (Node tipleri)
    make validate
    make test        # claude plugin test, ardından daemon için node --test
