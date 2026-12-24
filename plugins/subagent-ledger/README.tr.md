# subagent-ledger

![](.claude-plugin/icon.png)

Bir işi beş subagent'a dağıttığınızda `/cost` sonunda tek bir toplam gösterir. Hangi agent'ın bütün repository'yi okuduğu ya da hangisinin dört dakika çalıştığı görünmez. Bu mod, session'daki her subagent'ın harcadığını gösterir: turn sayısı, geçen gerçek süre ve token'lar. Her agent için bir satır vardır ve en pahalı agent en üsttedir.

## Ne yapar

1. Mod `agent.spawn` olayını izler. Bu olay subagent'ın türünü verir: agent type'ı (`Explore`, `general-purpose`, bir plugin'in agent'ı, `fork`) ve görevinin tek satırlık açıklaması. Mod bu bilgileri, spawn'ın seçtiği modelle birlikte, spawn'ın döndürdüğü agent id'si altında tutar. Satır hemen "çalışıyor" durumuyla çizilir. SendMessage, bitmiş bir subagent için aynı olayı tetikler. Bu durumda satır yeniden çalışır ve önceki harcamasını korur.
2. Mod bir model isteği olan `turn.step` olayını izler ve subagent'ın her isteğinin harcadığını ekler: input, output, cache okumaları ve cache yazmaları.
   - Bu yüzden çalışan bir subagent'ın satırı, son isteğine kadarki token'larını ve süresini gösterir. Sınıra ulaşan toplam, subagent hâlâ çalışırken kırmızı olur.
   - İstek ayrıca cevabı veren modeli de verir. Bu model spawn'ın modelinin yerine geçer. Model adı vendor ön eki ve tam id'deki tarih olmadan gösterilir: `claude-haiku-4-5-20251001`, `haiku-4-5` olarak görünür.
   - Ana loop'un istekleri sayılmaz.
3. Mod her subagent loop'unun `turn.complete` olayını izler. Bir subagent turn'ü, cevaba kadarki bütün isteklerini kapsar ve çalışmayı bitirir.
   - Turn bir cevapla bittiyse durum `done` olur. Turn kesildiyse, durdurulduysa, reddedildiyse ya da bir API hatasıyla bittiyse durum `stopped` olur.
   - Bu turn'lerin her biri deftere bir turn ve kendi `durationMs` değerini ekler. Turn'ün kendi token sayıları, isteklerinin eklediği sayıların yerine geçer.
   - Ana loop'un turn'leri sayılmaz.
4. [sidebar](../sidebar) açıkken defter, session boyunca kalan tek bir `subagents` section'ında gösterilir. Section her spawn'da, subagent'ın her model isteğinde ve turn'ünün sonunda yeniden yazılır:

       subagents
       port the config loader to the new schem… · opus-5 · 0 turn · 4m 10s · T 260k · I 5k · O 9k · CR 210k · CW 36k · running
       find the parser · haiku-4-5 · 3 turn · 42s · T 81k · I 2k · O 1k · CR 70k · CW 8k · done
       read the tests · haiku-4-5 · 1 turn · 9s · T 30k · I 1k · O 500 · CR 24k · CW 5k · stopped
       2 more · 150k

   - Bir satırın adı görevinin açıklamasıdır ve 40 karakterde kesilir. Açıklama vermeyen bir spawn'ın satırında bunun yerine agent type'ı yazar.
   - Token kısaltmaları şunlardır: `T` toplam, `I` cache'ten karşılanmayan input, `O` output, `CR` cache okumaları, `CW` cache yazmaları. Son dördünün toplamı `T`'ye eşittir.
   - Satır bir durum kelimesiyle biter: subagent çalışırken sarı `running`, cevap verdiğinde yeşil `done`, çalışması cevapsız bittiğinde gri `stopped`.
   - Model adı aileye göre renklidir: opus kırmızı, fable sarı, sonnet yeşil, haiku gri.
   - `T` toplamı, durum ne olursa olsun, sınırın (varsayılan 200k token) %80'inden itibaren sarı, sınıra ulaşıldığında kırmızı renktedir. Ad, turn sayısı, süre ve türe göre token'lar varsayılan renkte kalır.
   - Üçüncü satırdan sonraki agent'lar, token'ları toplanmış gri tek bir satırda gösterilir. Bu yüzden yirmi agent'lık bir dağıtım da en fazla dört satır kaplar.
5. Sidebar kapalıysa ya da yüklü değilse transcript'e bir satır yazılır. Satır yalnızca bir subagent başladığında, cevap verdiğinde, durduğunda, yeniden çalıştığında veya sınırı geçtiğinde yazılır. Satırda toplamlar, kaç subagent'ın çalıştığı, durduğu veya sınırı geçtiği ve saat bulunur. Yalnızca artan turn ve token sayıları satır yazmaz:

       subagent-ledger: 3 subagent · 2 turn · 41s · 310k · 1 running · 1 over 200k · 14:05

6. `/subagent-ledger`, sidebar'da ne gösterildiğinden bağımsız olarak, toplamları ve session'daki her subagent'ı en pahalısı başta olacak şekilde yazar.

## Komut

    /subagent-ledger             açık mı kapalı mı, sınır, toplamlar ve her subagent
    /subagent-ledger on | off    varsayılan açık
    /subagent-ledger limit 500   500k token'ı aşan bir subagent kırmızı çizilir; 1 ile 10000 arası, varsayılan 200, session'lar arasında saklanır

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install subagent-ledger@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Agent başına satırlar için [sidebar](../sidebar) modunu yükleyin. Sidebar yüklü değilse mod toplamları, bir subagent'ın durumu değiştiğinde transcript'e yazar.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, command.run{command=subagent-ledger}, agent.spawn, turn.step, turn.complete
    ❯ ./register.ts calls: $.clock.now, $.command.register, $.session.id, $.sidebar.clear (via clearShown), $.sidebar.set (via show), $.store.get (via readLimit, readSettings), $.store.set (via setEnabled, setLimit), $.ui.log (via show)

Reach L0: mod sadece ekrana çizer ve bellekte tutar.

    1. Okur:         her spawn'ın agent type'ını, açıklamasını, seçilen modelini, üst agent'ının id'sini ve Workflow çağrısının id'sini; her subagent turn'ünün id'sini, süresini, bitiş nedenini, modelini ve token sayılarını; her model isteğinin agent id'sini, modelini ve token sayılarını; prompt, cevap, dosya ya da tool sonucu okumaz
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     modele hiçbir şey; satırlar ve transcript satırları sadece sizin içindir
    4. Saklar:       açık/kapalı ayarını ve sınırı $.store içinde; defterin kendisi bellekte tutulur ve konuşma bitince silinir
    5. Düşman girdi: ekrana yazılan metinler sadece agent type'ı, spawn'ın kendi açıklaması (40 karaktere kesilmiş) ve engine'in verdiği model id'sidir; bunların herhangi birindeki bir kontrol karakteri boşluğa indirilir, böylece bir newline komut cevabında sahte satır üretemez

## Sınırlar

- Bir istek, cevabı bitince sayılır. Bu yüzden uzun bir tool çağrısı ya da uzun bir cevap sürerken satır değişmez. `/subagent-ledger` ise şu ana kadarki süreyi verir.
- Bir çalışma defterde sadece subagent'ın `turn.complete` olayıyla biter. Cevap, Esc, `TaskStop` ve agent listesindeki durdurma tuşu bu olayı tetikler (ölçüldü). Bir workflow'un uzak makinede çalışan agent'ı burada yalnızca spawn olayını tetikler. Bu yüzden satırı sarı ve boş kalır.
- Bu modun spawn'ını görmediği bir subagent (mod yüklenmeden önce başlamış bir subagent) `agent` etiketiyle sayılır, çünkü agent type'ını sadece spawn verir. İsteklerinden biri bir model verene kadar modeli boştur. Modeli olmayan bir satır bu alan olmadan çizilir.
- Mod, açık bir session'da güncellenirse (`/reload-plugins`) defter boş başlar.
- Token'lar engine'in kendi sayımlarıdır. Cevap almamış bir istek token taşımaz ve toplama sıfır ekler.
- Token dolar değildir. Bir cache okumasının bir aboneliğin limitlerinden ne kadar düştüğü belgelenmemiştir.
- Defter her konuşma için ayrıdır. Yeniden başlatma, `/clear`, resume ve fork defteri boş başlatır. Compact ise defteri korur. Ayrıldığınız bir konuşmadaki subagent sayılmaz. Onun ya da o konuşmanın workflow'unun sonradan başlattığı subagent da sayılmaz. O konuşmaya resume ile dönerseniz, o konuşmanın kendi subagent'ları sıfırdan yeniden sayılır. O sırada hâlâ çalışan bir subagent `agent` etiketiyle görünür. Bitmiş bir subagent'ı mesajla devam ettirirseniz, onu devam ettiren konuşmada sayılır. Bu, fork için de geçerlidir. Sayımlar diske yazılmaz.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
