# task-poke

![](.claude-plugin/icon.png)

Model sekiz adımlık bir task listesi yazar, üç adımı bitirir ve turn'ünü bir özetle kapatır. Ardından session, siz "devam et" yazana kadar boşta bekler. Bu mod bu işi sizin yerinize yapar. Bir ana loop turn'ü bittiğinde task listesinde hâlâ pending ya da in-progress task varsa bir devam prompt'u gönderilir.

- Mod, engine'in kendi task listesini her turn'ün sonunda okur. Bu yüzden bugün resume ettiğiniz bir session'da haftalar önce açılmış bir liste, task'lar oluşturulurken mod yüklü olsun ya da olmasın, ilk turn'den itibaren sayılır.
- Siz bir konuşmaya ilk prompt'unuzu göndermeden poke gönderilmez.
- Mod şu durumlarda durur: art arda 99 poke'tan sonra, `/task-poke limit <n>` ile ayarladığınız sınırdan sonra ya da poke'lar hiçbir şeyi ilerletmediğinde.
- Sizin gönderdiğiniz bir prompt sayacı sıfırlar. Bu prompt composer'dan, bridge'den, SDK'dan ya da Slack'ten gelebilir. Claude Code'un arayüzde yaptığınız bir işlemden sonra gönderdiği devam prompt'u ve prompt-deck bandında bastığınız bir tuş da sayılır. Başka bir plugin'in gönderdiği prompt sayacı sıfırlamaz.

Mod iki task formatını da okur:

- `TodoWrite`: her çağrı listenin tamamının yerine geçer.
- `TaskCreate`, `TaskUpdate` ve `TaskList` (Claude Code'da varsayılan format): engine, modun kendi `TaskList` çağrısına listenin tamamını döndürür. Bu çağrı liste döndürmezse mod listeyi transcript'ten oluşturur:
  - `TaskCreate` bir task ekler ve id tool sonucundan alınır (`{ task: { id } }`).
  - `TaskUpdate` bir task'ı `taskId` ile günceller (`id` ve `task_id` key'leri de okunur). `status: "deleted"` bir task'ı kaldırır.
  - Bir `TaskList` sonucu listenin tamamını içerir. Bu yüzden replay'in tuttuğu listenin yerine geçer ve ondan sonraki satırlar bu listenin üstüne uygulanır.

Sonraki bir `TodoWrite` çağrısı, Task tool'larından oluşturulan her durumun yerine geçer.

## Poke nasıl gönderilir

Poke, `$.prompt.submit({ text, asUser: true })` ile gönderilir.

- Model poke'u sizin yazdığınız bir mesaj gibi okur. Bir plugin prompt'unun taşıdığı `The task-poke plugin sent a message:` çerçevesi yoktur.
- Ekran poke'u yine `Prompt from the task-poke plugin` etiketiyle gösterir. Hook'lar da onu modun prompt'u olarak görür.
- Poke, turn bittikten sonra bir timer'dan gönderilir. O ana kadar siz bir prompt gönderirseniz, başka bir turn başlarsa, konuşma değişirse ya da mod kapatılırsa poke geri alınır.
- Engine poke'u düşürürse ya da reddederse bunu kırmızı bir kayıt gösterir. Bir sonraki turn bitene kadar yeniden poke gönderilmez.

Canlı testte iki task'tan birini pending bırakan bir turn bir poke aldı. Transcript poke'u düz bir kullanıcı satırı olarak tutar. Model ikinci task'ı bitirdi. Sizin onayınızı bekleyen bir task da bir poke aldı. Model beklediğini söyledi ve mod durdu.

## Sayım nereden gelir

Mod her ana loop turn'ünün sonunda engine'den listesini `$.tool.call({ tool: 'TaskList' })` ile ister. Çağrı konuşmaya hiçbir mesaj eklemez: bir tool satırı bırakmaz ve model onu hiçbir zaman görmez (ölçüldü). Sadece transcript okunsaydı sayım üç durumda yanlış olurdu:

- `$.session.messages()`, uzun bir transcript'in sadece en yeni mesajlarını döndürür. Bu yüzden bu pencerenin replay'i, pencereden önce oluşturulmuş hiçbir task'ı görmez.
- Bir subagent'ın bitirdiği task engine'in listesinde vardır, ana loop'un transcript'inde yoktur.
- Branch ile açılan bir konuşma, kendi listesinde olmayan task'ların transcript'ini de beraberinde getirir.

`TodoWrite` kullanan bir session'da `TaskList` yoktur. Engine çağrıyı reddedebilir de. Bu durumlarda sayım transcript'e göre yapılır: her pencere, son okumadaki listenin üstüne replay edilir. Bu yüzden 8000 mesaj önce oluşturulmuş ve o zamandan beri değiştirilmemiş bir task da sayılmaya devam eder. Reddedilen bir çağrı bir kez kırmızı bir satırla gösterilir. `TodoWrite` kullanan bir session'da tool'un olmaması bir hata değildir ve satır yazılmaz.

`/clear`, `/resume` ya da `/branch`, çalışan process'e başka bir konuşma getirir. Mod bu anda eski konuşmanın listesini ve sayacını bırakır ve sayımı sidebar'dan kaldırır. Yeni liste ilk turn'ün sonunda okunur, çünkü resume ve branch sırasında engine hâlâ ayrıldığınız konuşmanın listesini döndürür (ölçüldü). Konuşma değişirken hâlâ okunmakta olan bir liste kullanılmaz. Compact işlemi ve `/reload-plugins` konuşmayı, listesini ve sayacını korur.

## Her modelde task tool'ları

Claude Code task takip tool'larını sadece Claude 3.x, Opus 4.0 ile 4.7, Sonnet 4.0 ile 4.6 ve Haiku 4.5 modellerinde sunar. Diğer modellerde modun sayacağı bir şey olmaz. Bu yüzden mod `session.start` sırasında Claude Code process'i için `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` ayarlar. Bu sayede Claude Code task tool'larını her modelde sunar.

- Mod, sizin kendi ayarladığınız bir değeri değiştirmez. `CLAUDE_CODE_ENABLE_TODO_TOOLS=0` task tool'larını kapalı tutar.
- `/task-poke off` saklı olduğu sürece mod değişkeni ayarlamaz. `/task-poke off`, task tool'ları üzerinde bir sonraki session'dan itibaren geçerli olur.
- Değişken, session'ın başlattığı her Bash komutuna ve MCP server'a da ulaşır.
- `CLAUDE_CODE_ENABLE_TASKS=false`, Task tool'larının yerine `TodoWrite` kullanılmasını sağlar. Mod iki formatı da okur.

## Ne gösterir

[sidebar](../sidebar) açıkken sayım, session boyunca kalan bir `task list` section'ında gösterilir. Section her turn'de yeniden yazılır:

    task-poke: task list
    3 unfinished tasks, poke 2/99

Sadece `poke N/M` kısmı renklidir: son poke'tan önce yeşil, son poke'ta sarı, poke'lar durduktan sonra kırmızı. Poke'lar durduğunda satırın sonuna `, stopped` da eklenir. Bitmemiş task'lar varsayılan renkte kalır. Bitmemiş hiçbir task kalmadığında section kaldırılır.

Uyarılar ise stream'e yazılır. Baştaki ifade kırmızı, `: ` işaretinden sonraki ayrıntı varsayılan renktedir. Böylece sonraki sayım uyarıları pane'den kaldırmaz. Uyarılar şunlardır: her durma, engine'in düşürdüğü ya da reddettiği bir poke ve modun okuyamadığı bir task listesi.

Sidebar kapalıysa ya da yüklü değilse sayım, sadece rengi değiştiğinde transcript'e yazılır. Böylece uzun bir çalışma transcript'i doldurmaz. Uyarıların her biri bu durumda bir transcript satırıdır.

## Bir poke hiçbir şeyi ilerletmediğinde

Her poke modele bir turn daha verir. Mod iki durumda durur:

1. **Sadece sözle cevaplanan tek bir poke.** Hiçbir task'ın status'u değişmemiş ve hiçbir tool çalışmamıştır. Bu yüzden sonraki poke da aynı cevabı alır. Poke metni, bir task engelliyse ya da sizin kararınızı bekliyorsa modelden bunu söyleyip durmasını ister. Sadece sözden oluşan bir turn bu isteğin cevabıdır. `TaskList`, `TaskGet` ve `ToolSearch` sadece okuma yapar. Bu yüzden başka hiçbir tool çalıştırmayan bir turn de sadece sözden oluşmuş sayılır.
2. **Tool çalıştıran ama hiçbir şeyi ilerletmeyen art arda üç poke.** Hiçbir task'ın status'u değişmemiş ve hiçbir dosya `Edit`, `Write` ya da `NotebookEdit` ile değiştirilmemiştir. Başarısız bir düzenleme sayılmaz. Bu kontrol eklenmeden önce ölçüldü: iki task'ın da engelli olduğunu söylemiş bir model, her poke'ta aynı dosyaları yeniden kontrol etti ve üç poke daha gönderildi.

Uzun bir task'ta dosyaları düzenleyen bir model bu kural yüzünden durdurulmaz. Hangi durma olduğunu kırmızı bir kayıt gösterir:

    task-poke: stopped after a poke that moved nothing: no task changed status and no tool ran. Send a prompt to start again.
    task-poke: stopped after 3 pokes that moved nothing: no task changed status and no file was edited. Send a prompt to start again.

## Ne zaman poke gönderilmez

- Bu konuşmaya henüz bir prompt göndermediyseniz: açılıştan, `/clear`, `/resume` ya da `/branch` işleminden sonra. Başka bir modun turn'ü açık task'larınızı başlatmaz. `cache-warm`'ın resume sonrasında cache'i sıcak tutmak için çalıştırdığı turn buna örnektir. Sayım yine gösterilir.
- Turn kesildiyse, reddedildiyse ya da bir API hatasıyla bittiyse (`reason` değeri `answer` değilse).
- Turn bir subagent'ta çalıştıysa.
- Son asistan mesajı `AskUserQuestion` çağırdıysa.
- Son prompt'unuzdan beri poke sınırı kadar poke gönderildiyse. Durma, kırmızı bir kayıtla gösterilir.
- Poke'lar, yukarıda anlatıldığı gibi hiçbir şeyi ilerletmediyse.
- Turn'ün `Stop` input'u background'da hâlâ çalışan bir iş listeliyorsa. Bu iş bitince session uyanır. Daha önce gönderilen bir poke sadece sözden oluşan bir turn üretirdi. Böyle bir turn, hiçbir şeyi ilerletmeyen bir poke sayılmaz.
  - Bir background agent ya da workflow sınırsız beklenir.
  - Shell gibi diğer background işler en fazla 10 dakika beklenir. Süre, işi listeleyen ilk turn'ün sonundan başlar. Ardından poke gönderilir ve o iş bir daha beklenmez. Böylece bir dev server poke'ları bir kez geciktirir, session boyunca durdurmaz.
- `/task-poke off` ayarlıysa.

## Komutlar

    /task-poke          durum
    /task-poke on       açar (varsayılan), session'lar arasında saklanır
    /task-poke off      kapatır, session'lar arasında saklanır
    /task-poke limit 20 art arda en fazla 20 poke; 1 ile 999 arası, varsayılan 99, session'lar arasında saklanır

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install task-poke@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

Modu yerel bir checkout'tan tek bir session için yüklemek için:

    claude --plugin-dir plugins/task-poke

## Kurulumdan sonra

Claude Code'u yeniden başlatın. Mod task tool'larını session başında açar. Bu yüzden yukarıdaki listenin dışındaki bir modelde task tool'ları bir sonraki session'dan itibaren kullanılabilir.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=task-poke}, prompt.submit, turn.start, classic.SessionStart, classic.Stop, turn.complete
    ❯ ./register.ts calls: $.clock.after (via later), $.clock.now (via afterTurn), $.command.register, $.env.get, $.env.set, $.prompt.submit (via sendPoke), $.session.messages (via afterTurn), $.sidebar.clear (via clearCount), $.sidebar.set (via toCount, toStream), $.store.get (via readLimit, readSettings), $.store.set, $.tool.call (via engineList), $.ui.log (via toCount, toStream)
    ❯ ./register.ts env writes: CLAUDE_CODE_ENABLE_TODO_TOOLS
    ❯ ./register.ts env reads: CLAUDE_CODE_ENABLE_TODO_TOOLS

Reach L2: mod Claude'a devam prompt'u gönderir, transcript'i okur ve bir environment variable yazar.

    1. Okur:         transcript'i $.session.messages ile (TodoWrite, TaskCreate, TaskUpdate ve TaskList tool adlarını, input'larını ve sonuçlarını; turn'ün çalıştırdığı diğer tool'ların adlarını ve hatalarını); her ana loop turn'ünün sonunda $.tool.call ile engine'in task listesini; her prompt'un kaynak türünü, hiçbir zaman metnini değil; turn'ün Stop input'undaki her background task'ın id'sini ve type'ını; CLAUDE_CODE_ENABLE_TODO_TOOLS
    2. Çalıştırır:   her ana loop turn'ünde salt okunur bir TaskList çağrısı; bitmemiş task'larla biten her ana loop turn'ü için bir poke, art arda en fazla 99 ya da ayarladığınız sınır kadar, hiçbir şeyi ilerletmiyorlarsa daha az; tanımlı değilse her session'da bir kez CLAUDE_CODE_ENABLE_TODO_TOOLS=1 ayarlar
    3. Gönderir:     sadece sabit poke prompt'unu, sizin mesajınız gibi, normal bir turn olarak
    4. Saklar:       $.store içinde bir boolean (enabled) ve poke sınırını; environment variable sadece process süresince geçerlidir
    5. Düşman girdi: transcript'ten hiçbir metin poke prompt'una girmez; bilinmeyen bir task status'u, task.id içermeyen bir TaskCreate sonucu ya da id içermeyen bir TaskList satırı poke'ları durdurur ve bir satır, hata değişene kadar hatayı gösterir (status 80 karakterde kesilir)

## Sınırlar

- Bir Bash komutunun ya da bir subagent'ın değiştirdiği dosya düzenleme olarak görülmez. Üç poke'tan uzun süre sadece böyle bir işle ya da sadece okumayla devam eden bir task sizin prompt'unuzu bekler.
- Zamanlanmış bir görevin başlattığı konuşma poke almaz, çünkü içinde sizin bir prompt'unuz yoktur.
- `$.session.messages()` en yeni 4096 mesajı döndürür. Engine'in listesi okunamadığında, modun turn'ler arasında tuttuğu liste bu pencerenin dışında kalanları kapsar.
- Bir `TaskGet` sonucu parse edilmez.
- Yeni bir session boş bir engine listesiyle başlar: Claude Code task'ları resume edilen bir session'a taşır, yeni bir session'a taşımaz (ölçüldü).

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
