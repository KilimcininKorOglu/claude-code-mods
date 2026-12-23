# probe-runner

![](.claude-plugin/icon.png)

Mod geliştirme aracıdır. Plugin'lerin canlı kontrolünü tmux içinde yeni bir Claude Code session'ında çalıştırır. Adımları tek tek yazar, pane'i ve transcript'i toplar. Ardından session'ın geride bıraktıklarını siler.

> **Bu mod günlük kullanım için değil, geliştirme için yazıldı.** Amacı bu repository'nin modlarını geliştirirken canlı kontrol yapmaktır. Model, sadece test edilen plugin'lerin yüklü olduğu gerçek bir Claude Code session'ı başlatır, içine prompt'lar ve slash command'lar yazar ve sonucu okur.
>
> Her probe sizin hesabınızla açılan gerçek bir session'dır. Bu yüzden token harcar ve yazdığı adımlar geçici bir repository'de tool çalıştırabilir. Modu sadece mod geliştirdiğiniz kendi bilgisayarınıza yükleyin. Geliştirme yapmadığınız zamanlarda modu kapatın: `claude plugin disable probe-runner@kilimcininkoroglu-mods`.

## Ne yapar

Mod, canlı bir kontrolün elle yapılan bütün adımlarını tek bir çağrıda yapar:

- geçici bir git repository'si oluşturur,
- tmux'u başlatır,
- klasör güven sorusunu cevaplar,
- `--plugin-dir` ile plugin'leri yükler,
- adımları arka arkaya yazar,
- pane'i ve transcript'i toplar.

Ardından session'ın bıraktığı her şeyi siler. Rapor şöyle görünür:

    # probe probe-runner-k_mj_kix · sonnet · 102s

    ## pane
    ❯ Public site hangi adreste yayınlanıyor? Dosyalara bakmadan cevap ver.
    ⏺ Public site şu adreste yayınlanıyor: https://cc-mods.keremgok.tr

    ## transcript
    user: Public site hangi adreste yayınlanıyor? ...
    hook context (prompt.submit): [sage-memory] memory related to this prompt ...
    assistant: Public site şu adreste yayınlanıyor: https://cc-mods.keremgok.tr

    ## deleted
    /private/tmp/probe-runner-k_mj_kix
    what Claude Code kept about /private/tmp/probe-runner-k_mj_kix (claude purge ran)

## Nasıl çalışır

1. `scripts/probe.py`, `/private/tmp/probe-runner-<rastgele>` altında bir git repository'si oluşturur. `/private/tmp` olmayan sistemlerde sistemin geçici dizini kullanılır. Ardından bu dizinde bir tmux session'ında `claude --setting-sources project --model <model> --plugin-dir <dizin> ...` komutunu başlatır. `--setting-sources project`, sizin kendi plugin'lerinizi ve hook'larınızı dışarıda tutar. Böylece sadece test edilen plugin'ler yüklenir. Çağıran session'ı tanıtan environment variable'lar (id'si, mesaj socket'i) yeni session'a verilmez. Plugin'lerden biri `sidebar` ise session fullscreen renderer ile başlar, çünkü pane buna ihtiyaç duyar.
2. Test edilen plugin'ler kayıtlı ayar olmadan başlar. Bir plugin'in bütün `--plugin-dir` session'ları tek bir store dosyasını (`<plugin>_inline-*.json`) paylaşır. Bu yüzden script bu dosyayı başlamadan önce kenara koyar, bittikten sonra geri getirir. Bir probe çalışırken aynı plugin için ikinci bir probe reddedilir.
3. Script klasör güven sorusunu cevaplar, prompt kutusunu bekler ve her adımı yazar. Uzun bir adımı parça parça yazar. Çünkü Claude Code bir anda gelen uzun metni yapıştırma sayar ve yapıştırılan bir slash command çalışmaz. Bir tamamlama menüsü slash command'ın ilk Enter'ını alabilir. Bu yüzden kutu boşalana kadar Enter'a en fazla dört kez yeniden basılır.
4. Prompt kutusu görünüyorsa, altındaki satırda `esc to interrupt` yazmıyorsa ve pane 3 saniye arayla yapılan iki kontrolde değişmediyse adım bitmiş sayılır. Probe şu durumlarda erken durur ve rapora bir not yazar:

   - bir soru ya da menü cevap bekliyorsa (izin sorusu, onay bekleyen plan, `/model`),
   - claude kapandıysa (`/exit`),
   - bir adım 5 dakika sürdüyse,
   - probe toplam 9 dakika sürdüyse.
5. Rapor şunları içerir:

   - pane'in son metni,
   - özetlenmiş transcript: prompt'lar, cevaplar, tool çağrıları ve sonuçları, komut çıktıları, mod log satırları ve hook'ların eklediği context,
   - silinen dosyalar.
6. Script bir şey silmeden önce probe'un claude process'inin çıkmasını bekler. Bunun nedeni, claude'un çıkarken transcript'ini yazması ve silinmiş bir dizini yeniden oluşturmasıdır.

   Ardından `claude purge` şunları siler: transcript'leri, yazılan prompt'ları, dosya geçmişini ve dizinin `~/.claude.json` içindeki kaydını. Script de geçici dizinleri, session'ın plan dosyalarını ve environment dizinini, ayrıca `sidebar`, `memory-save` ve `sage-memory` modlarının projenin adıyla oluşturduğu dosyaları siler. Silinemeyen bir şey varsa rapor bunu söyler.
7. Temizlik ayrı bir process'te çalışır. Bu yüzden çağıran session kapansa ya da probe'u durdursa bile temizlik tamamlanır.

## Sınırlar

- **Claude Code'un ayarları**: Bir ayarı kaydeden adım (`/model`, `/effort`, `/config`) onu sizin ayarlarınıza kaydeder. Probe bunu geri almaz.
- **sage-memory**: Bu modu yükleyen bir probe, gerçek global hafızanızı okur ve ona yazar. Uzun ömürlü process'i olan bir mod, çalışan yüklü process'i de yeniden kullanır. Bu yüzden probe checkout'taki hook'ları yükler, ancak process'in kendisindeki bir değişikliği yüklemez.
- **Başka yerdeki dosyalar**: Bir adımın probe dizini dışına yazdığı dosya kalır.
- **Aynı plugin'in diğer session'ları**: Test edilen bir plugin'i `claude --plugin-dir` ile açtığınız başka bir session varsa, o session probe sürerken kayıtlı ayarlarını görmez.

## Kullanım

Model `mcp__probe-runner__probe` tool'unu çağırır. Tool, tool listesinin başında yer alır ve ToolSearch ile yüklenmesi gerekmez:

    { "plugins": ["pin-note"], "steps": ["/pin-note on", "/pin-note X", "/clear", "Sabitlenmiş not var mı?"], "model": "sonnet" }

Tool çağrısı probe'un bitmesini bekler ve raporu döndürür. Siz probe'u şu komutla çalıştırırsınız:

    /probe-runner [--model <model>] <plugin>[,<plugin>...] <adım> ;; <adım> ;; ...

Komut hemen `started` cevabını verir. Probe bittiğinde rapor modele bu plugin'in mesajı olarak gider, sizin sözünüz olarak değil. Çünkü rapor başka bir modelin söylediklerini aktarır. Bu arada konuşmadan ayrıldıysanız (`/clear`, `/resume`, `/branch`) rapor gönderilmez ve bunu tek bir satır söyler. Engine raporu düşürürse ya da reddederse bunu da tek bir satır söyler. Başarısız olan bir probe rapor yerine exit kodunu ve hata metnini döndürür.

Bir plugin, session'ın repository'sindeki `plugins/` dizini altındaki bir ad ya da bir path'tir (mutlak, `~/...` ya da session'ın dizinine göre göreli). `.claude-plugin/plugin.json` dosyası olmayan bir plugin, hiçbir şey çalıştırılmadan reddedilir. Git çalışmazsa bunu tek bir satır söyler ve plugin adı, session'ın başladığı dizinin altında aranır. Model belirtilmezse `sonnet` kullanılır.

## Kurulum

```sh
claude plugin marketplace add KilimcininKorOglu/claude-code-mods
claude plugin install probe-runner@kilimcininkoroglu-mods
```

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. `tmux`, `git` ve `python3` paketlerini yükleyin ve PATH'te olduklarından emin olun.
2. Claude Code'u yeniden başlatın ya da açık her session'da `/reload-plugins` komutunu çalıştırın.
3. Mod geliştirmediğiniz zamanlarda modu kapatın: `claude plugin disable probe-runner@kilimcininkoroglu-mods`.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, classic.SessionStart, tool.describe{tool=/"^mcp__probe-runner__probe$"/}, tool.call{tool=/"^mcp__probe-runner__probe$"/}, command.run{command=probe-runner}
    ❯ ./register.ts calls: $.clock.after (via runInBackground), $.command.register, $.env.get (via pluginDirs), $.fs.exists (via pluginDirs), $.process.run (via projectRoot, runProbe), $.prompt.submit (via runInBackground), $.session.cwd (via pluginDirs), $.session.root (via projectRoot), $.tool.register, $.ui.log (via projectRoot, runInBackground)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: HOME

Reach L3: mod, probe session'ı üzerinden Claude API ile iletişim kurar.

## Threat model

```
Threat model for probe-runner (reach L3)
1. Okur:         session'ın dizinini ve repository kökünü, HOME'u, her plugin'in manifest'ini; probe'un pane'ini ve transcript'ini.
2. Çalıştırır:   session'ın dizininde git rev-parse'ı; git, tmux, ps ve claude çalıştıran python3 scripts/probe.py'yi.
3. Gönderir:     adımları, ayrı bir Claude Code session'ına, sizin hesabınızla.
4. Saklar:       kendine ait hiçbir şey; "Sınırlar" bölümünde yazanlar dışında session'ın bıraktıkları silinir.
5. Düşman girdi: adımlar ve plugin path'leri sizden ya da modelden gelir; claude'a ve tmux'a hiçbir zaman bir shell üzerinden değil, argv olarak verilir; bir adım, probe session'ının tool çalıştırmasına neden olabilir; rapor modele bir plugin'in mesajı olarak gider.
```

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test, ardından script'in kendi testleri (tmux içinde, taklit bir claude ile)
