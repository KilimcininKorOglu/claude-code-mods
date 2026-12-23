# slash-chain

![](.claude-plugin/icon.png)

`/init && /initialize` yazdığınızda ikinci komutun da çalışmasını beklersiniz. Ancak engine sadece ilk komutu çalıştırır ve geri kalanını hiçbir uyarı vermeden atar. Bu mod, `&&` ile birleştirilmiş slash komutlarını bir shell gibi sırayla çalıştırır: `/tiny && /context` yazdığınızda `/tiny` başarıyla bittikten sonra `/context` çalışır.

## Ne yapar

1. Engine, ilk komutun adından sonraki her şeyi o komuta argüman olarak verir. Mod bu argümanları her `&& /<ad>` noktasında böler.
   - İlk komut sadece kendi argümanlarıyla çalışır.
   - Bir `&&` işaretinden sonra gelen her `/<ad>`, kendi argümanlarıyla ayrı bir adım olur.
   - Arkasından `/<ad>` gelmeyen bir `&&` argümanlarda kalır. Bu yüzden `/commit build && test` metni değişmeden kalır.
2. Her adım, bir sonraki adım çalışmadan önce başlattığı işin bitmesini bekler:
   - Modele bir prompt veren bir komut (bir skill ya da bir prompt komutu) kendi turn'ünün bitmesini bekler. `answer` ile biten bir turn sonraki adımı çalıştırır. `error`, `refusal` ya da `aborted` (Esc) ile biten bir turn zinciri durdurur. Modelin AskUserQuestion ile sorduğu bir soru o turn'ün içinde kalır. Bu yüzden zincir sorunun cevabını da bekler.
   - Bir turn biterken başlattığı arka plan işi (bir subagent, fork olarak çalışan bir skill, bir shell, bir monitor, bir workflow) hâlâ çalışıyorsa adım bitmiş sayılmaz. Sonraki adım, o iş bittikten ve model sonucunu cevapladıktan sonra çalışır. Mod bu işi tool sonucundaki id'den tanır. Bu yüzden adımdan önce başlamış işler beklenmez.
   - Focus alan bir pane açan bir komut (`/bg-tasks`) o pane kapanana kadar bekler.
   - Yerleşik bir dialog (`/cost`, `/model`) kapanana kadar komutunu bekletir.
   - Diğer bütün komutlar döndüğünde biter.
3. Hata fırlatan (throw eden) bir komut zinciri durdurur. Prompt'unu bir hook'un engellediği bir adım da zinciri durdurur.
4. Her adım için transcript'e tek bir satır yazılır. Zincirin sonunda da bir satır yazılır:

       1/2: /tiny
       2/2: /context
       all 2 command(s) ran
       stopped after /tiny: its turn ended with aborted; not run: /context
       1/2: /tiny left background work, the next step waits for it: run the tests (/slash-chain stop ends the chain)

5. Bir zincir beklerken yazdığınız bir prompt ya da yeni bir zincir, bekleyen zinciri iptal eder: `cancelled after /tiny; not run: /context`.
   - `after` sözcüğünden sonra adı yazan adım sonuna kadar çalışır, çünkü engine verilen bir komutu geri almaz.
   - Bir turn çalışırken yazdıklarınız sonraki adımdan önce işlenir. Mod her adımdan sonra 300 ms bekler. Bu yüzden yazdığınız metin öne geçer ve zinciri hâlâ iptal edebilir.
   - Son adım çalışırken yazdığınız bir prompt hiçbir şeyi iptal etmez.
6. Tek başına yazdığınız bir komut (`/cost`) bekleyen zincirle birlikte çalışır ve zinciri iptal etmez, çünkü mod sadece argümanlarında `&& /<ad>` olan komutları izler.
   - Engine yine de her plugin komutunun çıktısının önüne bu modun adını yazar (`task-poke+slash-chain: ...`). Bunun nedeni, engine'in yazacağı adları sadece bir hook'un `command` matcher'ına bakarak seçmesidir. Bir zincir herhangi bir komutla başlayabilir, bu yüzden bu hook tek bir komut adı veremez.
   - İki probe plugin ile ölçüldü: sadece `args` matcher'ı olan ve hiç çalışmayan bir hook'un adı yazıldı, `command` matcher'ı olan bir hook'un adı yazılmadı.
7. `/clear`, `/resume` ya da `/branch` ile konuşmadan ayrıldığınızda o konuşmanın zinciri biter. Böyle bir komutu kendi içinde taşıyan bir zincir (`/clear && /tiny`) yeni konuşmada devam eder. Bir compaction hiçbir zinciri bitirmez.
8. Bir zincir çalışırken başka bir plugin'in başlattığı zincir reddedilir. Bu yüzden model sizin zincirinizin yerine başka bir zincir koyamaz.

## Bir adım sözle başarısız olduğunda

Engine bir turn için exit kodu vermez. Bir adımı yapamayan, bunu söyleyen ve turn'ünü normal şekilde bitiren bir modelin turn'ü `answer` ile biter. Bu durumda sonraki adım yine çalışırdı. Bu yüzden zincirde arkasından başka adımlar gelen bir skill ya da prompt adımının metninden sonra bir satır eklenir:

    [slash-chain] This is step 1/2 of a chain; after it: /exit. The next step runs by itself once this one is done and the background work it left has ended. Only if you could not do what this step asks, call the mcp__slash-chain__fail tool with the reason before you end your turn, and the steps after it do not run; never call it for a step that succeeded.

Mod, `mcp__slash-chain__fail` (`reason`) tool'unu tanımlar. Tool, ToolSearch arkasında değil, doğrudan modelin tool listesinde durur. Bu yüzden model tool'u hemen çağırabilir. Mod tool'u session başında tanımlar. Modu daha sonra açarsanız bir sonraki turn'ün başında tanımlar. Bir çağrı zinciri durdurur:

    stopped after /fail: the model reported it failed: Writing /nonexistent-dir/CLAUDE.md failed: EROFS read-only file system, could not create /nonexistent-dir.; not run: /exit

Ölçüm sonucu: olmayan bir dizine dosya yazmayı isteyen bir adım, 10 denemenin 10'unda zincirini durdurdu (altısı Haiku 5.5, dördü Sonnet 5.6 ile).

Şu çağrılar reddedilir: turn'ü bekleyen zincirli bir adım yokken gelen, bir subagent'tan gelen ya da neden vermeyen bir çağrı. Mod kapalıyken gelen bir çağrı, modun kapalı olduğu cevabını alır. Zincirin son adımına ve zincir dışındaki bir komuta satır eklenmez.

## Komut

    /slash-chain          ayar ve çalışan zincir, neyi beklediğiyle birlikte
    /slash-chain stop     çalışan zinciri iptal eder
    /slash-chain on | off varsayılan açık; kapalıyken komut engine'in verdiği gibi bırakılır, kapatmak çalışan zinciri de bitirir

## Headless session'lar

Bir zincir `claude -p` içinde de çalışır: `claude -p "/tiny a && /peek && /tiny b"` üç çıktıyı sırayla yazdı.

- `claude -p` sadece komutların kendi çıktısını yazar. Bu yüzden modun satırları orada görünmez. Durmuş bir zincirin nedeni de görünmez ve exit kodu ilk komutunki olarak kalır.
- Yerel bir ilk komuttan sonra (`/peek && /tiny b && /peek`) engine sonraki adımı sadece birkaç milisaniye boyunca kabul eder. 5 ms geç verilen bir adım 25 denemenin 20'sinde reddedildi. Mod adımı hemen verir ve ölçülen 59 denemenin 58'inde zincirin tamamı çalıştı. Bir denemede ilk adımdan sonraki adımlar çalışmadı.
- Burada adımlar arasında 300 ms bekleme yoktur.
- Bir `stream-json` session'ı bu satırları `ui_log` event'leri olarak alır.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install slash-chain@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, turn.start, classic.SessionStart, tool.describe{tool=mcp__slash-chain__fail}, tool.call{tool=mcp__slash-chain__fail}, command.run{command=slash-chain}, command.run{args=/"(?:^|\\s)&&\\s*\\/[A-Za-z0-9_:.-]+(?=\\s|$)"/}, skill.prompt, ui.open, ui.close, tool.call{tool=/"^(?:Bash|PowerShell|Agent|SendMessage|Skill|Monitor|Workflow)$"/}, classic.Stop, turn.complete, prompt.submit
    ❯ ./register.ts calls: $.clock.after, $.clock.sleep, $.command.register, $.command.run (via runSteps), $.store.get (via readSettings), $.store.set (via setEnabled), $.tool.register (via declareTool), $.ui.log

Reach L2: mod zincirlediğiniz slash komutlarını çalıştırır.

    1. Okur:         her slash komutunun argümanlarını, gönderilen her slash komutunun ve her skill prompt'unun adını, her pane'in id'sini ve focus durumunu, her ana loop turn'ünün bitiş nedenini, o andaki arka plan işlerinin id'lerini ve açıklamalarını, Bash, PowerShell, Agent, SendMessage, Skill, Monitor ve Workflow tool'larının sonuçlarındaki arka plan işi id'lerini; hiçbir dosyayı, prompt metnini ya da cevabı okumaz; bir `fail` çağrısının nedenini okur
    2. Çalıştırır:   bir zincirde ilk komuttan sonraki her komutu, sizin yazdığınız argümanlarla bir kez; mod açıkken bir tool tanımlar: `mcp__slash-chain__fail`
    3. Gönderir:     modele, tool listesindeki `fail` tool'unu ve zincirde arkasından adım gelen bir skill ya da prompt adımının metninden sonra bir satır; network'e hiçbir şey
    4. Saklar:       açık/kapalı ayarını $.store içinde
    5. Düşman girdi: zincir sizin yazdığınız metinden gelir; bir adım sadece engine'in bildiği bir komutu kendi argümanlarıyla çalıştırır; bir komutun argümanlarında `&& /<ad>` içeren yapıştırılmış bir metin o komutu da çalıştırır; bir satır dışarıdan gelen bir metnin en fazla 300 karakterini tek satırda gösterir

## Sınırlar

- `fail` tool'u, zincir olmadığında da modun açık olduğu her session'ın tool listesinde durur, çünkü tanımlanmış bir tool geri alınamaz.
- İlk adımdan sonraki adımlar plugin olarak çalışır (`origin.kind: 'plugin'`). Bu yüzden sadece kullanıcıya cevap veren bir komut bu adımlarda reddeder.
- Yerel bir komut hata fırlatmadığında başarılı sayılır. Engine başka bir hata işareti vermez. Bu yüzden bir hata yazıp normal şekilde dönen bir komut da bitmiş sayılır.
- Bir skill ya da prompt komutu, turn'ü `answer` ile bittiğinde ve model `fail` çağırmadığında başarılı sayılır. Tool'u çağırmadan başarısız olduğunu söyleyen bir modelin adımı da bitmiş sayılır. Esc ile durdurduğunuz bir turn ise zinciri durdurur: `/slow && /exit` zinciri `stopped after /slow: its turn ended with aborted; not run: /exit` ile durdu ve session açık kaldı.
- Arka planda bir sunucu başlatan bir adım, sunucu kapanana kadar zinciri bekletir. Bekleme satırı bu işin adını yazar ve `/slash-chain stop` zinciri bitirir. Bir arka plan işini siz durdurduğunuzda (`/tasks`) engine yeni bir turn başlatmaz. Bu durumda zincir `/slash-chain stop` komutuna kadar beklemeye devam eder.
- Bir MCP sunucusunun arka plan işi (bir task, bir event aboneliği) beklenmez. Mod sadece "Nelere erişir" bölümünde adı geçen yerleşik tool'ların sonuçlarını okur.
- Fork olarak çalışan bir skill (`context: fork`), model sonucunu cevaplayana kadar beklenir. Bu skill'in agent'ı bir subagent'tır, bu yüzden `fail` ile başarısızlık bildiremez.
- Engine'in bu moddan önce sorduğu bir plugin'in engellediği prompt görülmez ve adımı bitmiş sayılır.
- `/exit` sonraki bir adım olarak çalışır: engine bu komutu bir plugin'den kabul eder ve session kapanır.
- Bilinmeyen bir ilk komut moda hiç ulaşmaz: engine `Unknown skill` cevabını verir ve arkasındaki hiçbir komut çalışmaz. Bilinmeyen bir sonraki komut, zinciri engine'in hatasıyla durdurur: `stopped after /x: it failed: $.command.run: no command named /x in this session`.
- Sadece `&&` okunur. `||`, `;` ve `|` argümanlarda kalır.
- Focus alan bir pane, kendi adımı sırasında açıldığında tanınır. Bir komutun daha sonra bir timer'dan açtığı pane beklenmez.
- Modun kendi modülünün yeniden yüklenmesi (bir güncellemeden sonra `/reload-plugins`), bekleyen bir zinciri satır yazmadan bitirir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
