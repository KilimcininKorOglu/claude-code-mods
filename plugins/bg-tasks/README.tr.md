# bg-tasks

![](.claude-plugin/icon.png)

Model arka planda bir dev server ya da dosya izleyici başlatır. Sonra işine devam eder ve bu process'i unutur. Bir saat sonra process hâlâ çalışır ve onu neyin başlattığını bilmezsiniz. Bu mod, session'daki her arka plan shell task'ını bitene kadar görünür tutar. İstediğiniz task'ı tek tuşla durdurabilirsiniz.

## Ne yapar

1. Mod Bash tool'unu izler. `backgroundTaskId` döndüren her çağrı listeye eklenir. Bunlar modelin `run_in_background` ile başlattığı task'lar, sizin Ctrl+B ile arka plana gönderdiğiniz task'lar ve engine'in kendisinin arka plana aldığı task'lardır. Engine bir komutu süresi dolduğunda, bir turn durdurulduğunda, sıradaki bir mesajı modele ulaştırmak için ya da komutun beklediği arka plan işi bittiğinde arka plana alır. `who` sütunu hangisi olduğunu gösterir: `model`, `you` ya da `auto`.
2. Bir task şu durumlarda listeden çıkar:
   - Task'ın bildirimi geldiğinde. Bu bildirim, `<task-id>` içeren ve status'u `running` olmayan bir `<task-notification>`'dır. Main loop bu bildirimi bir prompt olarak okur. Hâlâ çalışan bir subagent bildirimi kendi loop'unda sıraya alınmış bir mesaj olarak okur. Cevabını vermiş bir subagent bu bildirimle yeniden başlatılır. Mod bu durumda o agent'ın mesajlarını turn'ünün sonunda okur. Bu iki subagent yolunda blok, task'ı başlatan Bash çağrısının `<tool-use-id>` değerini de taşımalıdır. Bunun nedeni, oraya bir kişinin ya da başka bir session'ın da mesaj koyabilmesidir.
   - Foreground'da çalışan bir subagent cevap verdiğinde. Engine, o agent'ın arka plan task'larını cevapla birlikte sonlandırır ve bildirim göndermez. Mod da bu task'ları `killed` olarak kapatır.
   - Model task'ı TaskStop tool'uyla durdurduğunda.
   - Siz task'ı pane'den ya da sidebar butonuyla durdurduğunuzda. Tuşa bastığınızda artık çalışmayan bir task da listeden çıkar ve cevapta `already ended: npm run dev` yazar. Claude Code'un kendi task ekranından durdurduğunuz bir task'ı listeden böyle çıkarırsınız, çünkü engine onun bildirimini ancak sonraki turn'le gönderir.
3. Sidebar yoksa liste her değiştiğinde transcript'e bir satır yazılır. Liste şu durumlarda değişir: bir task başlar ya da biter, en eski task başka bir task olur ya da en eski task bir saati geçer. Satır çalışan task sayısını, en eski task'ın başladığı saati ve komutunu gösterir. Satır transcript'te kaldığı için yaş değil, saat yazar:

       bg-tasks: 2 running · oldest started 14:05 (npm run dev)
       bg-tasks: 2 running · oldest started 14:05, running over an hour (npm run dev)

   Son task bitince satırda `no background shell task is running` yazar. Yalnızca artan bir yaş satır yazmaz. `/clear`'dan ya da aynı pencerede yapılan bir resume veya fork'tan sonra listede çalışan bir task varsa satır bir saniye sonra yeni transcript'e de yazılır. Açık pane ve sidebar section'ı 30 saniyede bir yeni yaşlarla yeniden çizilir.
4. `/bg-tasks` bir pane açar. Pane'de her task için bir satır vardır. En eski task en üsttedir:

          age  who    command
       [ stop ]    12m  model  npm run dev
       [ stop ]     3m  you    tail -f logs/app.log

   Bir satırda Enter'a bastığınızda o task engine'in TaskStop tool'uyla durdurulur. Tuşa basmanız onay yerine geçer. Ardından pane'de `stopped: npm run dev` yazar. Task durmadıysa pane'de nedeniyle birlikte `not stopped: ...` yazar. Task da listede kalır. Bağlı ekranlardan hiçbiri pane çizemiyorsa (örneğin bir `-p` çalıştırmasında) engine pane açmaz. Bu durumda `/bg-tasks` bunu engine'in verdiği nedenle birlikte yazar. `/bg-tasks list` ve `/bg-tasks stop <id>` aynı işi pane olmadan yapar.
5. [sidebar](../sidebar) açıkken liste sidebar'da gösterilir ve transcript'e satır yazılmaz. Liste tek bir section'dır. Section'ın başlığında task sayısı yazar (`2 running`). Section aynı satırları içerir ve her satırın önünde o task'a ait bir `[ stop ]` butonu bulunur. Satırda yaş ve task'ı başlatan gri renktedir. Komut varsayılan renktedir. Yaş bir saate ulaşınca sarıya döner. Böylece kontrolden çıkmış bir task kolayca fark edilir. Buton `/bg-tasks stop <id>` komutunu çalıştırır ve task'ı aynı yolla durdurur. Satır butonundan önceki bir sidebar satırları butonsuz çizer. Orada pane ve `/bg-tasks stop <id>` çalışmaya devam eder. Sidebar yoksa her şey yukarıdaki gibi çalışır.
6. Kimse durdurmadan biten bir task sidebar'ın stream'ine de bir kayıt yazar. Böylece pane biten task'ların kaydını tutar. Yukarıdaki section ise sadece çalışan task'ları gösterir. Kayıt task'ın nasıl bittiğini gösterir. Sadece bu kelime renklidir: `completed` için yeşil `finished`, `killed` için sarı, `failed` ve engine'in gönderdiği diğer bütün status'lar için kırmızı:

       bg-tasks: task finished
       sleep 600 · finished after 12m

       bg-tasks: task failed
       npm test · failed after 3m

   Sizin ya da modelin durdurduğu bir task böyle bir kayıt yazmaz, çünkü pane zaten `stopped: <task>` gösterir. Sidebar kapalıyken aynı metin transcript'e tek satır olarak yazılır (`npm test · failed after 3m`). 3. adımdaki satır bunun ardından gelir.

Canlı testte üç subagent yolunun üçünde de task kapandı. Birincisi, foreground bir subagent'ın bitmesini beklediği `sleep 5` task'ıydı. İkincisi, başka bir foreground subagent'ın cevap verirken çalışır bıraktığı `sleep 120` task'ıydı. Üçüncüsü, background bir subagent'ın başlattığı ve agent bittikten sonra biten `sleep 15` task'ıydı.

Daha eski bir canlı testte model arka planda `sleep 900` başlattı. Mod bu task'ı yaşıyla birlikte listeledi. Pane'de task'ın satırına basıldığında process durdu. Ardından hem liste hem de engine'in `1 shell` alt satırı kayboldu.

## Komut

    /bg-tasks            pane'i açar ya da kapatır
    /bg-tasks list       task'ları id'leriyle birlikte metin olarak yazar
    /bg-tasks stop <id>  o task'ı durdurur; sidebar butonu bu komutu çalıştırır
    /bg-tasks on | off   varsayılan açık; kapatıldığında liste temizlenir

Komutun adı `/bg` değildir, çünkü engine `/bg` adını yerleşik `/background` komutu için ayırır.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install bg-tasks@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, command.run{command=bg-tasks}, classic.SessionStart, tool.call{tool=Bash}, tool.call{tool=TaskStop}, prompt.submit{origin has {kind=task-notification}}, prompt.attachment{type=queued_command}, turn.complete, ui.render{component=Pane} (default matcher key: plugin)
    ❯ ./register.tsx answers its own command: command.run{command=bg-tasks}
    ❯ ./register.tsx gating hook without .catch: classic.SessionStart
    ❯ ./register.tsx gating hook with .catch: tool.call{tool=Bash}
    ❯ ./register.tsx gating hook with .catch: tool.call{tool=TaskStop}
    ❯ ./register.tsx gating hook with .catch: prompt.submit{origin has {kind=task-notification}}
    ❯ ./register.tsx calls: $.clock.after, $.clock.every, $.clock.now, $.command.register, $.session.messages (via afterAgentTurn), $.sidebar.clear (via offSidebar), $.sidebar.set (via toSidebar, toStream), $.state.get (via restore), $.state.set (via changed), $.store.get (via readSettings), $.store.set (via setEnabled), $.tool.call (via stopTask), $.ui.close (via togglePane), $.ui.invalidate (via draw), $.ui.log (via logChange, toStream), $.ui.open (via togglePane), $.ui.panes (via togglePane), $.ui.resolve
    ❯ ./register.tsx state writes: bg-tasks.tasks
    ❯ ./register.tsx state reads: bg-tasks.tasks

Reach L2: mod bir tool çağırır.

    1. Okur:         her Bash çağrısının komutunu ve sonucunu; task bildirimlerinin metnini; her TaskStop çağrısının task id'sini; bir subagent'ın turn'ü bittiğinde, listedeki bir task'ı başlatan subagent'ın mesajlarını
    2. Çalıştırır:   engine'in TaskStop tool'unu; sadece siz pane'de tuşa bastığınızda ya da sidebar butonuna tıkladığınızda
    3. Gönderir:     modele hiçbir şey; transcript satırı, sidebar section'ı ve pane sadece sizin içindir
    4. Saklar:       açık/kapalı ayarını $.store içinde; task listesini bellekte ve $.state içinde; $.state'i Claude Code kapanana kadar tutar; diğer plugin'ler bu listeyi okuyabilir ama yazamaz
    5. Düşman girdi: TaskStop'a gönderilen task id sadece engine'in kendi Bash sonuçlarından oluşan listeden gelir; sıradaki bir mesaj ya da bir subagent mesajı, bir task'ı yalnız <task-notification> bloğu o task'ı başlatan Bash çağrısının id'sini taşıyorsa kapatır; engine'in kendi bildirimi bu id'yi taşır (ölçülen 2111 bildirimin 2111'i), elle yazılmış metin ise bilmez; bu id oturumun transcript dosyasında durur, bu yüzden o dosyayı okuyabilen biri bir task'ı hâlâ listeden düşürebilir, process ise çalışmaya devam eder

## Sınırlar

- Sadece mod yüklü ve açıkken başlatılan task'lar listelenir. Kurulumdan önce ya da mod kapalıyken başlatılan bir task'ı mod bilmez. Açık bir session'da `/reload-plugins` ya da mod güncellemesi listeyi silmez.
- Sadece arka plan shell'leri listelenir. Subagent'lar, workflow'lar ve monitor'ler listelenmez.
- Session meşgulken biten bir task'ın bildirimi sırada bekler. Bu task, bildirim gelene kadar listede kalır.
- Mod'un kendi adımlarından biri başarısız olursa (örneğin saat okunamazsa) session'ın başlaması, Bash çağrısı, TaskStop çağrısı ve task bildirimi mod yokmuş gibi devam eder. Biten bir task yine listeden çıkar. Adım başarısız olurken başlatılan bir task listelenmez. Başarısız adımın adını veren tek bir satır yazılır. Bu satır sidebar açıksa oraya sarı bir kayıt olarak, değilse transcript'e yazılır. Her adım kendi satırını bir kez yazar. Aynı adım farklı bir hata vermedikçe satır tekrar yazılmaz. Böylece sırayla başarısız olan iki adım, her biri için tek satır yazar. 30 saniyelik yeniden çizim başarısız olursa da aynı türden bir satır yazılır. Sonraki yeniden çizim tekrar dener. Pane'den durdurmadan sonraki yeniden çizim başarısız olursa pane eski hâliyle kalır. Bu yüzden her basış, durdurmanın sonucunu veren bir satır yazar. Çağrının ya da bildirimin kendisi başarısız olursa hatası size olduğu gibi ulaşır ve mod satır yazmaz.
- Pane çizilirken saat okunamazsa pane satırları yaş yerine `?` ile gösterir. Bir satıra basmak o task'ı yine durdurur. Pane adımının başarısız olduğunu tek bir satır söyler.
- `/bg-tasks stop <id>` (sidebar butonu), `on` ya da `off` işini yaptıktan sonra yeniden çizim başarısız olursa yapılan iş geri alınmaz. Komut, sonucunu ve başarısız adımı birlikte yazar. Örnek: `stopped: sleep 600; the redraw step failed, ...`. Store bir `on` ya da `off` yazımını reddederse komut başarısız olur ve ayar eski hâliyle kalır.
- Bir subagent'ın mesajları turn'ünün sonunda okunamazsa bildirimi bu mesajlarda olan task listede kalır. Subagent'ın son cevabıyla biten task yine listeden çıkar. Bunu her subagent için tek bir satır, engine'in verdiği nedenle söyler.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
