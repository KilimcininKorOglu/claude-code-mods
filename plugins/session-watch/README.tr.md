# session-watch

![](.claude-plugin/icon.png)

Context'in ne kadar dolu olduğu, session'ın maliyeti, son isteğin hangi effort ile gönderildiği ve branch'in durumu farklı yerlerde görünür: `/context`, `/cost`, `/model` ve bir git komutu. Bunların hiçbiri ekranda kalmaz. Bu mod, bu session'ın durumunu [sidebar](../sidebar)'da tutar:

- context doluluğu,
- token toplamları ve maliyet,
- model ve effort,
- Claude Code sürümü,
- bu bilgisayardaki diğer session'lar,
- git branch'i ve durumu.

## Ne gösterir

**Sidebar'ın en üstünde bir section** (`order: 5`). Canlı bir session'da ölçüldü:

    session-watch: session
    ctx 8% · 81k / 1.0M · CR 74k · CW 7k · CH 91%
    tokens T 81k · I 2 · O 8 · TH 5 · CR 74k · CW 7k · CH 91%
    cost $0.07
    model opus-5-5[1m] · effort medium
    Claude Code 2.1.282
    sessions: 2 others · 1 busy · 1 idle
      cors-fix
    main · 1 untracked · no upstream

- `ctx`:
  - Son cevabın input token sayısı, modelin context window'u ve ikisinin oranı. Oran %50'nin altında yeşil, %50 ile %80 arasında sarı, %80'in üstünde kırmızıdır. Üç değeri de engine verir (`$.session.usage().context`). Mod bunların hiçbirini hesaplamaz.
  - Ardından ana loop'un son model isteğinin cache read ve cache write token'ları gelir. Bu istek, context window'u şu anda dolduran istektir. Sonra bu isteğin cache hit oranı gelir (`CH`, tokens satırındakiyle aynı ölçü).
  - İsteğin cache'lenmemiş input'u ve output'u tokens satırında kalır. Cache kullanan bir session'da cache'lenmemiş input birkaç token'dır, çoğu zaman 1 ya da 2.
  - Bir subagent'ın isteğinin kendi context window'u vardır ve bu satırı değiştirmez.
  - Sadece yüzdeler renklidir. İlk cevaptan önce ve bir compaction'dan sonraki cevaba kadar satır `ctx: no reply yet` gösterir.
- `tokens`: session'ın toplamları.
  - `T` toplam, `I` input, `O` output, `TH` thinking token'ları (`O`'nun bir parçası), `CR` cache read, `CW` cache write ve `CH` cache hit oranıdır.
  - Cache hit oranı, input token'larının cache'ten okunan payıdır: `CR / (I + CR + CW)`. Oran aşağı yuvarlanır. Böylece tek bir soğuk cache write'ı olan bir session hiçbir zaman %100 göstermez.
  - Sadece yüzde renklidir: %90 ve üstü yeşil, %70 ile %90 arası sarı, %70'in altı kırmızı. İlk input'tan önce satır yazılmaz.
  - Toplamları saklanmamış bir session, toplamlarını bir kez kendi transcript'lerinden okur: ana loop'un ve her subagent'ın transcript'inden (bir workflow'un subagent'ları da dahil). Her model cevabı bir kez sayılır. Ardından her istek, bittiğinde kendi token'larını ekler. Bir subagent'ın istekleri de eklenir.
  - Bir istek, bittiği anda açık olan konuşmada sayılır. `/cost` da böyle sayar: `/clear` sırasında çalışmaya devam eden bir subagent, yeni konuşmaya sadece `/clear`'dan sonra biten isteklerini ekler.
  - `/branch` ile ya da `--fork-session` ile başlayan bir konuşma sıfırdan sayar. Önceki konuşmadan kopyalanan cevaplar sayılmaz.
  - Hiçbir transcript'in kaydetmediği bir istek, döndüğü anda sayılır. Bunlar bir plugin'in kendi model çağrısı (`$.model.fork`, `$.model.complete`, örneğin memory-save'in her turn sonunda çalıştırdığı fork) ve bir compaction özetidir. Ölçüm: 16 input token'lık bir fork ve 14 input token'lık bir completion, `I` değerini 2'den 32'ye çıkardı. Bir fork `turn.step` tetiklemez. Bu yüzden bir kez sayılır.
  - Toplamlar her session için `$.store` içinde saklanır. Böylece yeniden yüklenen bir modül kaldığı yerden devam eder.
  - Transcript'ler okunurken satır `tokens: reading the transcripts` gösterir. Resume edilen bir session'da ölçüldü: toplamlar, `/cost`'un session modeline ait satırına eşitti: `6 input, 19 output, 222.3k cache read, 21.5k cache write`. `/branch` sonrasında (`2 input, 36 output`) ve bir subagent çalışırken verilen `/clear` sonrasında da (`4 input, 405 output`) eşitti.
  - Hiçbir hook'un usage değeri thinking token'larını içermez. Ölçüm: bir isteğin hook usage'ı input, output ve cache sayılarını içeriyordu. Transcript satırı ise bunlara ek olarak `output_tokens_details.thinking_tokens: 8` değerini içeriyordu. Bu yüzden `TH` transcript'lerden okunur: önce bir kez baştan sona, ardından sadece her transcript'in son okumadan sonra eklenen kısmı.
  - Claude Code bir cevabın satırını, cevap bittikten kısa süre sonra yazar (ölçüm: bir saniye içinde). Bu yüzden `TH` diğer sayıları turn sonunda yaklaşık bir saniye, turn sırasında en fazla 10 saniye geriden izler.
  - `TH` eklenmeden önce saklanan toplamlar kendi sayılarını korur, çünkü bu sayılar hiçbir transcript'in kaydetmediği plugin model çağrılarını içerir. Bu toplamlar için transcript'lerden sadece thinking token'ları bir kez okunur.
- `cost`: session'ın maliyeti, `/cost`'un toplamı olarak ABD doları cinsinden.
- `model`:
  - Ana loop'un modeli ve ana loop'un son model isteğinin effort'u. Effort şunlardan biridir: `low` ile `max` arası bir seviye, bir budget, effort ayarı olmayan bir model için `no effort setting` ya da hiçbir kaynak effort vermiyorsa `effort: not read yet`.
  - İlk istekten önce satır, transcript'teki son cevabın kaydettiği effort'u gösterir (resume edilen bir session). Bu yoksa `CLAUDE_CODE_EFFORT_LEVEL` değerini, o da yoksa settings'teki `effortLevel` değerini gösterir.
  - session-watch'ın altındaki bir hook (örneğin effort-auto) isteği session ayarından farklı bir effort ile gönderdiyse satır ikisini de gösterir. Ayar gri renktedir: `effort low (session medium)`.
  - Modelin adı ailesine göre renklidir. En pahalı model en sıcak renktedir: opus kırmızı, fable sarı, sonnet yeşil, haiku gri.
  - Effort seviyesi, ne kadar düşünme istediğine göre renklidir: `low` gri, `medium` yeşil, `high` sarı, `xhigh` ve `max` kırmızı.
  - Tek bir kelimeyi renklendirmek için güncel bir sidebar gerekir. Daha eski bir sidebar satırı tek renkte gösterir.
- `Claude Code`: engine'in sürümü.
- `sessions`:
  - Bu bilgisayarda çalışan ve aynı hesabın kullanım limitlerini kullanan diğer Claude Code session'ları.
  - Satır session sayısını, meşgul olanların sayısını sarı renkte ve boşta olanların sayısını gösterir. Cevabınızı bekleyen bir session da boşta sayılır, çünkü limit harcamaz. Ardından her meşgul session, adıyla kendi girintili satırında yazılır (en fazla üçü, geri kalanı `+N more`). 60 karakterden uzun bir ad kısaltılır.
  - Bu bilgi Claude Code'un kayıtlarından okunur: `<config dizini>/sessions/<pid>.json`. Çöken bir session bu dosyayı geride bırakır. Pid'i artık çalışmayan bir dosya tek bir `kill -0` ile bulunur ve dışarıda bırakılır. `kill -0` hiçbir sinyal göndermez.
  - Başka bir session yoksa satır yazılmaz.
- Git satırı:
  - Branch (ya da `detached at <sha>`); staged, modified, untracked ve conflicted dosyalar; upstream'in önünde ve arkasında olan commit'ler (`↑1 ↓0` ya da `no upstream`).
  - Sadece durum renklidir: `clean` yeşil, değişen dosyaların her sayısı sarı, bir conflict kırmızıdır. Bir commit sayısı sıfırdan büyükse sarı, sıfırsa gridir. `no upstream` gri renktedir.
  - Bir repository dışında satır `git: this folder is not a git repository` gösterir.
  - Git başka bir dilde çalışsa da satır değişmez, çünkü git C locale'i ile çalıştırılır.

**Bir transcript satırı.** Sidebar kapalıysa ya da yüklü değilse section'ın yerine transcript'e bir satır yazılır:

    session-watch: ctx 56% · 557k / 1.0M · $0.11 · CR 557k · CW 502 · CH 99% · main*

Satır şunları gösterir: context doluluğu, maliyet, ana loop'un son isteğinin cache dağılımı (section'daki ctx satırındaki gibi) ve branch. Session'ın bir sonraki isteğine kadar dağılım, transcript'in kaydettiği son cevabın dağılımıdır. Bir git repository'si dışında branch yazılmaz. Branch'ten sonraki `*`, değişiklik içeren bir working tree'yi gösterir. Yeni bir satır yalnızca context'in rengi (%50'nin altında yeşil, %80'e kadar sarı, üstünde kırmızı) ya da git durumu (branch veya working tree'nin temiz ya da değişmiş olması) son satırdan farklıysa yazılır. Aynı renk içinde değişen doluluk veya maliyet yeni satır yazmaz. Cache hit'in rengi tek başına satır yazmaz, çünkü saatte birçok kez değişir. Sidebar section'ı gösterdiği sürece transcript'e bir şey yazılmaz.

## Ne zaman okur

- Session başında.
- Her ana loop turn'ünün sonunda ve bir saniye sonra bir kez daha. O sırada turn'ün son cevabı transcript'e yazılmış olur.
- `git` içeren her Bash komutundan sonra. Böylece bir commit, checkout ya da pull hemen görünür.
- İnteraktif bir session'da her 10 saniyede bir. Böylece session dışında yapılan bir değişiklik (örneğin başka bir terminaldeki bir checkout) da görünür. Önceki 30 saniyelik timer ile ölçüldü: dışarıdan stage'lenen bir dosya, bir tick içinde `1 untracked` satırını `1 staged` olarak değiştirdi.
- Bir plugin'in kendi model çağrısından (`$.model.fork`, `$.model.complete`) ya da bir compaction'dan sonra. Böylece memory-save'in turn sonundaki fork'u hemen görünür.
- `/session-watch` çağrısında. Bu komut section'ın satırlarını da yazar.

Her okuma, session'ın başladığı dizinde bir kez `git status --porcelain=v2 --branch` çalıştırır. Komut `GIT_OPTIONAL_LOCKS=0` ile çalışır. Böylece bir `git add` ya da commit için gereken index kilidini hiçbir zaman tutmaz. Section bir timer'dan yeniden çizilir ve aynı anda tek bir okuma çalışır. Bu yüzden hiçbir komut, turn sonu ya da session başlangıcı, takılan bir `git` komutunu beklemez. Bir okuma çalışırken gelen istekler, ondan sonraki tek bir okumayı paylaşır.

`kill -0` hata verirse ya da 10 saniye içinde cevap vermezse diğer session'ların son listesi yerinde kalır. Sonraki okuma onları yeniden kontrol eder. Başarısız olan bir adım, bir konuşmada bir kez yazılır: sidebar'ın akışına, sidebar kapalıysa ya da yüklü değilse transcript'e. Düzelip aynı şekilde yeniden başarısız olan bir adım ikinci bir satır yazmaz. Resume edilen ya da dallanan bir konuşmanın ekrana gelmesi bir saniye sürer. Bu sırada oluşan bir hata, konuşma ekrana geldikten sonra yazılır.

## Komut

    /session-watch    section'ın satırları, şimdi okunmuş hâliyle

Mod her zaman açıktır. Bir enabled ayarı ve bir off komutu yoktur, çünkü yalnızca bu session'ın durumunu gösterir ve sakladığı token toplamları dışında hiçbir şey yazmaz.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install session-watch@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. [sidebar](../sidebar) modunu yükleyin ve `/sidebar` ile açın. Sidebar yoksa mod durumunu, değiştiğinde transcript'e yazar.
3. `git` yükleyin. Git yoksa git satırı hatayı gösterir.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, turn.step, turn.complete, model.fork, model.complete, session.compact, tool.call{tool=Bash}, command.run{command=session-watch}
    ❯ ./register.ts calls: $.clock.after, $.clock.every, $.clock.now (via beginConversation), $.command.register, $.env.get (via configDirOf, readTail), $.fs.exists (via readTail, registered, registryText, transcriptsOf), $.fs.list (via registered, transcriptsUnder), $.fs.read (via followOne, readTotals, registryText, tailWithResponse), $.fs.stat (via tailWithResponse, transcriptsOf), $.process.run (via livePids, readGit), $.session.id, $.session.info, $.session.model (via readNow), $.session.root, $.session.usage (via readNow), $.session.version, $.settings.read (via readTail), $.sidebar.set (via show, toPerson), $.store.get (via keepTotals, startTotals), $.store.set (via keepTotals), $.ui.log
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: CLAUDE_CODE_EFFORT_LEVEL, CLAUDE_CONFIG_DIR, HOME

Reach L2: mod git ve kill (sadece `kill -0` olarak) çalıştırır.

    1. Okur:         session'ın usage değerlerini (context, maliyet), modelini, id'sini, başlangıç dizinini, transcript yolunu ve engine sürümünü; diğer session'ların <config dizini>/sessions/*.json altındaki kayıt dosyalarını (pid, session id, durum, ad, başlangıç dizini; yanlarındaki .key dosyalarını hiçbir zaman); her isteğin token sayılarını, her plugin model çağrısının ve compaction'ın usage değerini ve her isteğin effort ayarını; session başında ve bir cevap bulunana kadar her okumada, ana transcript'in son 256 KiB'ındaki (orada cevap yoksa 1 MB, ardından 4 MB) son cevabın kaydettiği effort'u ve token dağılımını, bunlar yoksa CLAUDE_CODE_EFFORT_LEVEL'ı ya da settings'teki effortLevel'ı; git içerip içermediğini görmek için her Bash komutunun metnini; session'ın transcript'lerini, sadece model cevaplarının usage alanını: toplamları saklanmamış bir session'da bir kez baştan sona, ardından her okumada, hiçbir hook'un vermediği thinking token'ları için sadece yeni eklenen kısmı
    2. Çalıştırır:   her okumada session'ın başlangıç dizininde git status --porcelain=v2 --branch; her okumada diğer session'ların pid'leri için kill -0 <pid'ler>, bu komut onların çalıştığını kontrol eder ve sinyal göndermez; interaktif bir session'da 10 saniyelik bir timer
    3. Gönderir:     makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       son 20 session'ın token toplamlarını $.store içinde
    5. Düşman girdi: git'in çıktısı satır biçimine göre parse edilir ve sadece sayılır; bir transcript satırı JSON olarak parse edilir ve sadece beş token sayısı eklenir, başka tipte bir sayı hiçbir şey eklemez; bir kayıt dosyası JSON olarak parse edilir ve pid'i pozitif, 32 bitlik bir tam sayı değilse ya da session id'si string değilse atlanır, içindeki ad kontrol karakterleri olmadan gösterilir; başka biçimde saklanmış bir değer yok sayılır

## Sınırlar

- Engine'in kendi yan çağrıları (`/cost`'taki `haiku` satırının bir kısmı) hiçbir hook'a ulaşmaz ve sayılmaz. Bir probe session'ında ölçüldü: 902 haiku input token'ının 888'i bu çağrılardan geldi. `$.model.classify` usage vermez ve o da sayılmaz. `cost` her isteği sayar.
- Modül yüklenmeden önce yapılan bir plugin model çağrısı ya da compaction hiçbir kayıt bırakmaz. Bu yüzden mod yüklenmeden önce açılmış bir session bunları hiçbir zaman saymaz.
- Transcript'lerin boyutlarının okunduğu anda çalışan bir istek iki kez sayılabilir. Bu, cevabının bir kısmı transcript'e önceden yazılmışsa olur.
- Esc ile durdurduğunuz bir cevap, gerçekte ürettiğinden az output token'ı ile sayılır, çünkü ne bir hook ne de transcript daha fazlasını verir. Ölçüm: 2245 karakterlik durdurulmuş bir cevap 2 output token'ı olarak sayıldı. `/cost` ise geri kalanı tahmin eder.
- `--fork-session` ile başlayan bir session'da `/cost` ve `cost` satırı önceki konuşmanın maliyetinden devam eder. Tokens satırı ise sıfırdan sayar, çünkü hiçbir hook önceki konuşmanın hangisi olduğunu vermez. Bu session'ın toplamları saklanan son 20 session arasından çıktıysa, resume edildiğinde önceki konuşmadan kopyalanan cevaplar da sayılır, çünkü transcript'te onları ayıran bir işaret yoktur. `/branch` onları işaretler, bu yüzden orada sayılmazlar.
- Bir cevabın satırı Claude Code'un son okumasından sonra yazılabilir (örneğin bir `-p` çalıştırmasının sonunda). Session resume edildiğinde bu cevabın thinking token'ları `TH` değerine girmez.
- Effort satırı:
  - Session'ın ayarı her ana loop isteğinden önce okunur. İsteğin gerçekten gönderildiği effort ise istekten sonra zincirin trace'inden okunur (`next.trace`, en alttaki halkanın input'u).
  - Sidebar açıkken ölçüldü: `medium` ayarlı bir session'da effort-auto'nun `low` ile gönderdiği turn `effort low (session medium)` olarak okundu. Puanlanmayan sonraki turn `effort medium` olarak okundu.
  - Ana loop'un turn'ü bitince satır yeniden sadece ayarı gösterir, çünkü değiştirilen bir effort en fazla bir turn sürer.
  - Bir turn'ün ilk isteği çalışırken satır sadece ayarı gösterir, çünkü o isteğin effort'u ancak istek bitince bilinir.
  - Bir subagent'ın kendi ayarı gösterilmez.
- `git status` session'ın başladığı dizini okur. Bash'te başka bir repository'ye yapılan bir `cd` bu dizini değiştirmez.
- Git'i adını yazmadan bir script ile çalıştıran bir Bash komutu, git satırını sadece turn sonunda ya da timer'da yeniler.
- Diğer session'lar `kill` programı ile kontrol edilir. Küçük bir Linux image'ında bu program bulunmayabilir (`debian:stable-slim` içinde yoktur). Mod orada diğer session'ların okunamadığını bir kez yazar ve `sessions` satırını göstermez. Çöken bir session'ın pid'ini başka bir program aldıysa o session çalışıyor sayılır.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
