# context-restore

![](.claude-plugin/icon.png)

Session'ın ortasında bir skill'i, bir komutu ya da bir rules dosyasını düzeltirsiniz ve yeniden çağırırsınız. Ancak model hâlâ eski metne göre davranır. Claude Code bu dosyaları bir kez yükler. Session'ın geri kalanında hep bu ilk kopyayı kullanır. Bu mod, böyle bir dosyanın diskte değiştiğini fark eder. Ardından modelin güncel metni almasını sağlar.

## Ne yapar

Claude Code'da ölçülen davranış şudur:

- Engine her skill'i ve komutu bir kez yükler. Dosya diskte değişse bile her çağrıda bu kopyayı kullanır. Elle yazılan bir `/ad` eski metni gönderir. Skill tool çağrısı da `Skill /<name> is already loaded above; instructions unchanged.` cevabını döndürür.
- Compaction bir skill'i kestiyse, skill yeniden çağrıldığında engine onu kendisi baştan gönderir. Skill elle yazılarak ya da Skill tool'uyla çağrılabilir. Mod bu durumda bir şey yapmaz.
- İki prompt arasında değişen bir rules dosyası modele bir compaction olana kadar ulaşmaz. Global `~/.claude/CLAUDE.md` dosyası için de durum aynıdır.
- Bir skill'in diğer dosyaları (`subcommands/*.md`, `references/*.md`) engine'in kopyasına hiç girmez. Model bu dosyaları Read tool'uyla okur. Session'da daha önce okunan kopya, dosya değiştikten sonra da context'te kalır.

Bu yüzden mod üç iş yapar:

1. Bir skill ya da komut her çağrıldığında mod, metnin geldiği dosyayı okur. Çağrı `/ad` olarak yazılmış, Skill tool'uyla yapılmış ya da bir subagent'a önceden yüklenmiş olabilir. Bir skill dizinini ilk satırında söyler (`Base directory for this skill: <dizin>`). Bu yüzden skill'in dosyası `<dizin>/SKILL.md` dosyasıdır. Bir komutun dosyası aranır. `<plugin>:<ad>` için plugin'in `commands/<ad>.md` dosyasına bakılır. Diğer durumlarda projenin ya da sizin `commands/<ad>.md` dosyanıza bakılır. Yerleşik bir komutun dosyası yoktur.
   - Karşılaştırmada engine'in çağrı için ürettiği metin kullanılır. Bu, bu modun altındaki bir plugin'in eklediği metinden önceki halidir. Bu yüzden bir skill'e metin ekleyen bir plugin, değişmemiş bir dosyayı değişmiş gibi göstermez. Örneğin git-commit depo durumunu, slash-chain ise bir not ekler.
   - Placeholder içermeyen bir dosya engine'in metniyle karşılaştırılır. Engine'in metnin arkasına eklediği argümanlar (`ARGUMENTS: ...`) karşılaştırmaya girmez.
   - Tek placeholder'ı `$ARGUMENTS` olan bir dosya kalıp olarak karşılaştırılır. Diğer bütün kısımlar kelimesi kelimesine karşılaştırılır. Her `$ARGUMENTS` ise herhangi bir metinle eşleşir.
   - Başka bir placeholder (`$1`, `${...}`, `` !`...` ``) içeren dosya karşılaştırılamaz, çünkü engine bu placeholder'ları doldurmuştur. Dosya session başladıktan sonra yazıldıysa değişmiş sayılır.
   - Dosya değiştiyse çağrının metni geldiği gibi kalır. Argümanlar ve diğer plugin'lerin ekledikleri de yerinde kalır. Arkasından dosyanın güncel metni gelir. Yanında bir not bulunur. Not, bu metnin yukarıdaki skill ya da komut talimatlarının yerine geçtiğini söyler. Yukarıdaki argümanların ve eklenen diğer metinlerin hâlâ geçerli olduğunu da söyler. Model bu metni Skill tool çağrısında da alır.
   - Yeniden çağrılmayan bir skill ya da komut yeniden gönderilmez.
2. Mod, `instructions` attachment'ının içerdiği her rules dosyasını kaydeder. Her dosya `Contents of <path> (` ile başlar. Path'inde `/rules/` geçen dosyalar sayılır. Global `CLAUDE.md` dosyası ve bu dosyanın `@` ile bağladığı her dosya da kaydedilir. Bunlar `~/.claude` altındaki dosyalardır. `CLAUDE_CONFIG_DIR` tanımlıysa onun altındaki dosyalardır. Sadece path'inde `..` geçmeyen markdown dosyaları sayılır. Bunun nedeni, attachment'taki bir dosyanın metninin böyle bir başlığa benzeyen bir satır içerebilmesidir. Projenin `CLAUDE.md` dosyası ve bu dosyanın bağladığı dosyalar sayılmaz. Session bir rules dosyasını okuduktan sonra dosyanın metni değişmiş olabilir. Bu durumda dosya, gönderdiğiniz her prompt ile birlikte modele bir not olarak gönderilir. Bu notu sadece model okur. Not dosyanın adını ve eski metnin yerine geçen güncel metni içerir. Aynı metinle yeniden kaydedilen bir dosya için hiçbir şey gönderilmez. Her değişiklik sadece bir kez gönderilir.
3. Mod, ana loop'un Read tool'uyla okuduğu her dosyayı son yazılma zamanıyla kaydeder. Subagent'ların okudukları kendi context'lerinde kalır, bu yüzden kaydedilmez. Bir skill her çağrıldığında, o skill'in dizinindeki bazı dosyalar modele gösterilir. Bunlar modelin okuduğu ve o zamandan beri yeniden yazılan dosyalardır. Bu dosyalar çağrının metninin sonunda tek bir satırla gösterilir. Satır dosyaların adlarını verir ve modelden onları yeniden okumasını ister. Dosyaların metni gönderilmez. Satır, model dosyayı yeniden okuyana kadar her çağrıda gelir. Bu davranış bir skill ile ölçüldü. Skill'in metni her çağrıda `sub/a.md` dosyasının okunmasını istiyordu. Model değişen dosyayı hem satır varken hem de satır yokken yeniden okudu. Bu yüzden bu satır, her çağrıda dosyanın yeniden okunmasını istemeyen bir skill için önemlidir.

Her olay için [sidebar](../sidebar) stream'inde tek bir satır görürsünüz. Sidebar kapalıysa satır transcript'e yazılır. Baştaki kısım gri, dosya adları varsayılan renktedir. Modelin yeniden okuması gereken dosyaların adları sarı renktedir:

    context-restore: changed on disk, the call got the current text: commit
    context-restore: changed on disk, the new text went to the model: context7.md
    context-restore: changed on disk since the model read it, the call asks to read again: subcommands/ssrf.md (bug-report)

`/context-restore` ayarı, kaç rules dosyasının izlendiğini ve son olayı yazar.

## Komut

    /context-restore            ayar, izlenen dosyalar ve son olay
    /context-restore on | off   varsayılan açık

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install context-restore@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.
2. Olay satırlarını sidebar'da görmek için [sidebar](../sidebar) modunu yükleyin. Sidebar yüklü değilse satırlar transcript'e yazılır.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=context-restore}, skill.prompt, tool.call{tool=Read}, prompt.attachment{type=instructions}, prompt.submit, classic.SessionStart
    ❯ ./register.ts calls: $.clock.now (via startTime, startTimeQuiet), $.command.register, $.env.get (via readConfig), $.fs.exists (via firstThere, mtimeOf, pluginDirs), $.fs.read (via changedRule, pluginDirs, readBody, recordRule), $.fs.stat (via mtimeOf), $.session.root (via rootDir), $.sidebar.set (via toPerson), $.store.get (via readSettings, settingOf, startEnabled), $.store.set (via setEnabled), $.ui.log (via logOnce, toPerson)
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1: mod dosya okur.

    1. Okur:         session'ın çağırdığı her skill'in ve komutun dosyasını ve son yazılma zamanını; session'ın okuduğu rules dosyalarını, global CLAUDE.md'yi ve onun bağladığı dosyaları, son yazılma zamanlarıyla; modelin Read tool'uyla okuduğu her dosyanın son yazılma zamanını; bir plugin'in komut dosyasını bulmak için host'un installed_plugins.json dosyasını
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     modele: dosyası değişmiş olarak çağrılan bir skill'in ya da komutun güncel metnini; okunmuş bir rules dosyasının, global CLAUDE.md'nin ya da onun bağladığı bir dosyanın diskte değişen metninin tamamını; çağrılan bir skill'in, model okuduktan sonra değişen dosyalarının adlarını
    4. Saklar:       açık/kapalı ayarını $.store içinde; rules ve okuma kayıtları bellekte tutulur ve session ile birlikte silinir
    5. Düşman girdi: gönderilen her metin, session'ın zaten kullandığı bir dosyadır; düşmanca metin içeren bir skill ya da rules dosyası modele engine üzerinden de ulaşır; bir dosyanın metnindeki sahte bir `Contents of <path> (` başlığı, path'inde `..` geçen ya da markdown olmayan bir dosyayı izletemez

## Sınırlar

- `$ARGUMENTS` dışında placeholder içeren bir dosyanın değişip değişmediğine son yazılma zamanına bakılarak karar verilir. Bu zaman session'ın başlangıç zamanıyla karşılaştırılır. `/reload-plugins` değişmemiş bir modülü başlangıç zamanıyla birlikte korur. Bu yüzden session ortasında güncellenip reload edilen bir plugin, böyle bir dosyanın her çağrısında değişmiş görünür.
- `$ARGUMENTS` kalıbı gevşek eşleşir. `Old $ARGUMENTS` metninden `$ARGUMENTS` metnine değişen bir dosya, engine'in her metnine uyar. Bu yüzden bu değişiklik fark edilmez.
- Değişen bir dosyanın güncel metni eski metnin arkasından gelir. Bu yüzden çağrı iki metni birlikte taşır. Placeholder içeren bir dosyanın placeholder'ları doldurulmaz.
- Bazı komutların dosyası, modun baktığı iki yerde de yoktur. Örnekler bir `--plugin-dir` plugin'i ya da `commands/` altındaki bir alt dizinde bulunan bir komuttur. Bu komutlar engine'in metnini korur.
- Değişen bir rules dosyası modele yazıldığı anda değil, bir sonraki prompt'unuzla ulaşır. Değişiklik ile bir sonraki prompt arasında bir compaction olursa engine dosyayı zaten gönderir.
- `/reload-plugins` engine'in instruction dosyalarını yeni metinleriyle yeniden göndermesine neden olur. Yeniden yüklenen modül de bu metni başlangıç metni olarak alır. Bu yüzden bir düzenlemeden sonra reload yapıldıysa mod hiçbir şey göndermez, çünkü engine metni zaten göndermiştir. Mod, arada reload ya da yeniden başlatma olmayan bir düzenleme için işe yarar.
- Projenin CLAUDE.md dosyası izlenmez. Sadece global CLAUDE.md ve bu dosyanın `~/.claude` altında bağladığı dosyalar izlenir. Global CLAUDE.md'nin `~/.claude` dışından bağladığı bir dosya izlenmez. Session başladıktan sonra bağladığı bir dosya da izlenmez.
- Global CLAUDE.md her değişiklikte modele tamamıyla gönderilir. 21 KB'lık bir dosya için bu yaklaşık 5k token'dır.
- Modelin okuduğu ve sonra değişen bir skill dosyası sadece skill'in bir sonraki çağrısında gösterilir. İki çağrı arasında gösterilmez. `skill.prompt`, skill'i hangi loop'un çağırdığını söylemez. Bu yüzden bir subagent'a önceden yüklenen bir skill, sadece ana loop'un okuduğu bir dosya için de bu satırı alabilir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
