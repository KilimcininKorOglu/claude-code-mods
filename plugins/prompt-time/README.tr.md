# prompt-time

![](.claude-plugin/icon.png)

Transcript saat göstermez. Uzun bir session'da geriye kaydırdığınızda bir mesajın ne zaman gönderildiğini ya da modelin onun üzerinde ne kadar çalıştığını göremezsiniz. Bu mod, transcript'te her mesajınızın ve modelin cevaplarındaki her metin bloğunun altına gri bir satırla saati yazar. Resume edilen bir session'da eski mesajların saatleri de gösterilir.

## Ne gösterir

Bugün yazılmış bir mesajda ya da cevap bloğunda sadece saat gösterilir. Daha eski olanlarda yerel saat dilimine göre tarih de gösterilir. Açık bir session'da gün değişirse, önceki günün satırlarına tarih bir sonraki mesaj ya da cevapla birlikte eklenir:

    ❯ Say one word, then run date, then say one more word.
    22:24
    ⏺ Start.
    22:24
    ⏺ Bash(date)
      ⎿  Fri Sep 18 22:24:28 +03 2026
    ⏺ Done.
    22:24

    ❯ Summarize the log.
    17.09.2026 21:58

Satır sadece ekranda gösterilir. Saklanan mesaj değişmez ve modele hiçbir şey gönderilmez. Bu yüzden mod token harcamaz ve prompt cache'i etkilemez.

## Saati nereden alır

- **Sizin mesajınız.** `prompt.submit` saati ve prompt'un metnini kaydeder. Aynı metni taşıyan `UserMessage` satırı bu saati alır: önce gönderilmekte olan satır ve kuyruktaki önizleme, ardından saklanan mesaj. Bu yüzden bir turn çalışırken kuyruğa eklediğiniz mesaj, modele ulaştığı saati değil, sizin gönderdiğiniz saati gösterir. Başka bir hook'un iptal ettiği bir prompt hiçbir zaman çizilmez, bu yüzden saati hiçbir satıra verilmez.
- **Bir cevap bloğu.** `session.append`, engine konuşmanın bir satırını saklarken o satırı bildirir. Bu olay satır çizilmeden önce gelir ve satırın çizileceği `uuid` değerini taşır. Blok bu olayın saatini gösterir. Canlı bir testte bu saat ile transcript'in blok için sakladığı timestamp arasındaki fark 0,1 saniyeden azdı. Metni hiçbir prompt'la eşleşmeyen satırlar da (örneğin biten bir background task'ın bildirimi) saatini aynı şekilde alır.
- **Resume edilen bir session.** Mod başlangıçta, resume'da, `/branch` sonrasında ve hook'lar yeniden yüklendiğinde session'ın transcript'ini okur. Her mesaj satırının `uuid` değerini kendi `timestamp` değeriyle eşleştirir. Okuma bitmeden çizilmiş satırlar `$.ui.invalidate` ile yeniden çizilir. `--fork-session` ile başlatılan bir session'ın transcript'i ilk mesajla birlikte yazılır. Bu yüzden önceki mesajların saatleri ilk cevapla birlikte gösterilir.

Transcript sondan başa doğru, 4 MiB'lık parçalarla okunur, çünkü tek bir `$.fs.read` daha fazlasını vermez. Compaction'dan sonra resume, sadece compaction'ın koruduğu mesajları ve daha yenilerini gösterir. Bu yüzden okuma, korunan en eski mesajda biter. Okuma hiçbir zaman son 64 MiB'ın gerisine gitmez. En büyüğü 1,7 GiB olan 651 transcript'in 597'sine tek parça yetti, hiçbiri 20 MiB'tan fazlasını gerektirmedi. 20 MiB'ı okumak 0,2 saniye sürdü. Okuma bir timer'da çalışır ve başlangıcı bekletmez.

`/clear` bilinen saatleri siler, çünkü temizlenen mesajlar ekrandan kalkar.

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install prompt-time@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

Modu yerel bir checkout'tan tek bir session için yüklemek için:

    claude --plugin-dir plugins/prompt-time

## Kurulumdan sonra

Claude Code'u yeniden başlatın ya da açık bir session'da `/reload-plugins` çalıştırın. Mod transcript'i o anda okur. Bu yüzden önceki mesajların saatleri de gösterilir.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.tsx hooks: session.start, classic.SessionStart, prompt.submit, session.append{door=prompt|delivery|response}, ui.render{component=UserMessage}, ui.render{component=AssistantMessage}
    ❯ ./register.tsx calls: $.clock.after, $.clock.now (via look, stamped), $.fs.exists (via loadTranscript), $.fs.read (via readTranscript), $.fs.stat (via readTranscript), $.session.info (via loadTranscript), $.ui.invalidate (via loadTranscript, look), $.ui.log (via loadTranscript), $.ui.resolve (via stamped)

Reach L1: mod transcript'i okur.

    1. Okur:         session'ın kendi transcript dosyasının boyutunu; ardından başlangıçta (dosya yeniyse ilk cevapta), resume'da, /branch sonrasında ve hook'lar yeniden yüklendiğinde dosyanın en fazla son 64 MiB'ını; her satırın sadece type, uuid ve timestamp değerlerini, compaction satırında ayrıca korunan en eski mesajın id'sini; ikisini eşleştirmek için gönderilen her prompt'un ve çizilen her user satırının metnini; saklanan her mesaj satırının id'sini; saati
    2. Çalıştırır:   hiçbir şey; process ya da fork yoktur; transcript bir timer'da okunur
    3. Gönderir:     hiçbir şey; network çağrısı yapmaz ve modele hiçbir şey göndermez
    4. Saklar:       hiçbir şey; saatler ve prompt metinleri bellekte tutulur ve session ile birlikte silinir
    5. Düşman girdi: JSON olmayan bir transcript satırı sayılır ve atlanır; string bir uuid'si ya da parse edilebilir bir timestamp'i olmayan satır atlanır; satır sonu içermeyen bir transcript'in de en fazla son 64 MiB'ı okunur; ekrana yazılan etiket sadece sayılardan oluşturulur

## Sınırlar

- Önceki turn bitene kadar kuyrukta bekleyen bir mesaj, resume'dan sonra kendi turn'ünün başladığı saati gösterir. Transcript bu mesaj için o saati saklar. Açık session ise sizin gönderdiğiniz saati gösterir. Modele bir turn'ün ortasında ulaşan mesaj, iki durumda da gönderildiği saati gösterir.
- Bir prompt'un saati metin eşleştirmesiyle bulunur. Aynı metni kuyruğa iki kez eklerseniz iki satır da ikincisinin saatini gösterir.
- Transcript okunamazsa önceki mesajlar saatsiz kalır ve nedeni transcript'te bir satırla yazılır. Yeni mesajlar saatlerini normal şekilde alır.
- Thinking bloklarında saat gösterilmez. Claude Code'da thinking için bir `ui.render` noktası yoktur. Bu nokta sadece bir cevabın metin blokları (`AssistantMessage`) için vardır.
- Saat, Claude Code'u çalıştıran bilgisayarın yerel saatidir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
