# context-restore

![](.claude-plugin/icon.png)

Session'ın ortasında bir skill'i, bir komutu ya da bir rules dosyasını düzeltirsiniz. Ancak model hâlâ eski metne göre davranır. Claude Code, değişen bir skill'i ya da komutu yazıldıktan birkaç saniye sonra fark eder. Bir rules dosyasının ilk değişikliğini modele bildirir, sonraki değişikliklerini bildirmez. Bu mod her dosyayı modele verilen metinle karşılaştırır. Ardından modelin güncel metni almasını sağlar.

## Ne yapar

Claude Code'da ölçülen davranış şudur:

- Engine değişen bir skill ya da komut dosyasını kendisi yeniden yükler. Bu, dosya yazıldıktan birkaç saniye sonra olur. Bundan önce yapılan bir çağrı eski metni alır.
- Compaction bir skill'i kestiyse, skill yeniden çağrıldığında engine onu kendisi baştan gönderir. Skill elle yazılarak ya da Skill tool'uyla çağrılabilir. Mod bu durumda bir şey yapmaz.
- Bir rules dosyası ya da global `~/.claude/CLAUDE.md` değiştiğinde engine bunu modele bir kez bildirir. Bildirim bir sonraki prompt ile gider. İçinde değişen satırlar ve çevresindeki birkaç satır bulunur. Aynı dosyanın ikinci değişikliği modele ulaşmaz. Model bir önceki sürüme göre davranmaya devam eder. `/clear` ve compaction dosyaları yeniden gönderir. Resume ise değişenleri gönderir. `/branch` hiçbirini göndermez. Frontmatter'ında `paths:` bulunan bir rules dosyası bu gönderilen dosyalar arasında yer almaz. Compaction ya da resume'dan sonra, model ilgili bir dosyayı okuyunca yeniden gönderilir.
- Bir skill'in diğer dosyaları (`subcommands/*.md`, `references/*.md`) engine'in kopyasına hiç girmez. Model bu dosyaları Read tool'uyla okur. Session'da daha önce okunan kopya, dosya değiştikten sonra da context'te kalır.

Bu yüzden mod üç iş yapar:

1. Bir skill ya da komut her çağrıldığında mod, engine'in o çağrı için bildirdiği dosyayı okur. Çağrı `/ad` olarak yazılmış, Skill tool'uyla yapılmış ya da bir subagent'a önceden yüklenmiş olabilir. Yerleşik bir komutun dosyası yoktur.
   - Karşılaştırmada engine'in çağrı için ürettiği metin kullanılır. Bu, bu modun altındaki bir plugin'in eklediği metinden önceki halidir. Bu yüzden bir skill'e metin ekleyen bir plugin, değişmemiş bir dosyayı değişmiş gibi göstermez. Örneğin git-commit depo durumunu, slash-chain ise bir not ekler.
   - Dosya kalıp olarak karşılaştırılır. Frontmatter karşılaştırmaya girmez. Her kısım kelimesi kelimesine aynı olmalıdır. Her placeholder ise herhangi bir metinle eşleşir. Placeholder'lar şunlardır: `$ARGUMENTS`, `$ARGUMENTS[0]`, `$0`, `$issue` gibi adı olan bir argüman, `${...}`, `` !`...` `` ve ` ```! ` bloğu. Engine'in metnin arkasına eklediği argümanlar (`ARGUMENTS: ...`) da karşılaştırmaya girmez.
   - Dosya değiştiyse çağrının metni geldiği gibi kalır. Argümanlar ve diğer plugin'lerin ekledikleri de yerinde kalır. Arkasından dosyanın güncel metni gelir. Yanında bir not bulunur. Not, bu metnin yukarıdaki skill ya da komut talimatlarının yerine geçtiğini söyler. Yukarıdaki argümanların ve eklenen diğer metinlerin hâlâ geçerli olduğunu da söyler. Model bu metni Skill tool çağrısında da alır.
   - Yeniden çağrılmayan bir skill ya da komut yeniden gönderilmez.
2. Mod, session'ın yüklediği her rules dosyasını kaydeder. Path'inde `/rules/` geçen dosyalar sayılır. Frontmatter'ında `paths:` bulunan bir rules dosyası da sayılır. Engine böyle bir dosyayı, model ilgili bir dosyayı okuduğunda yükler. Global `CLAUDE.md` dosyası ve bu dosyanın `@` ile bağladığı her dosya da kaydedilir. Bunlar `~/.claude` altındaki dosyalardır. `CLAUDE_CONFIG_DIR` tanımlıysa onun altındaki dosyalardır. Sadece path'inde `..` geçmeyen markdown dosyaları sayılır. Bunun nedeni, bir dosyanın metninin engine'in her dosyanın önüne koyduğu başlığa benzeyen bir satır içerebilmesidir. Projenin `CLAUDE.md` dosyası, bu dosyanın bağladığı dosyalar ve bir subagent'ın aldığı talimatlar sayılmaz. Session bir rules dosyasını okuduktan sonra dosyanın metni değişmiş olabilir. Bu durumda dosya, gönderdiğiniz bir sonraki prompt ile birlikte modele bir not olarak gönderilir. Bu notu sadece model okur. Not dosyanın adını ve eski metnin yerine geçen güncel metni içerir. Aynı metinle yeniden kaydedilen bir dosya için hiçbir şey gönderilmez. Her değişiklik sadece bir kez gönderilir. Resume ya da compaction'dan önce yapılan bir değişikliği mod göndermez, çünkü engine onu kendisi gönderir. `/branch`'ten önce yapılan bir değişikliği ise mod gönderir. Frontmatter'ında `paths:` bulunan bir dosyanın compaction'dan önceki değişikliğini de mod gönderir.
3. Mod, ana loop'un Read tool'uyla okuduğu her dosyayı son yazılma zamanıyla kaydeder. Model böyle bir dosyayı kendisi Edit ya da Write ile değiştirirse bu bir değişiklik sayılmaz. Subagent'ların okudukları kendi context'lerinde kalır, bu yüzden kaydedilmez. Bir skill her çağrıldığında, o skill'in dizinindeki bazı dosyalar modele gösterilir. Bunlar modelin okuduğu ve o zamandan beri yeniden yazılan dosyalardır. Bu dosyalar çağrının metninin sonunda tek bir satırla gösterilir. Satır dosyaların adlarını verir ve modelden onları yeniden okumasını ister. Dosyaların metni gönderilmez. Satır, model dosyayı yeniden okuyana kadar her çağrıda gelir. Bu davranış bir skill ile ölçüldü. Skill'in metni her çağrıda `sub/a.md` dosyasının okunmasını istiyordu. Model değişen dosyayı hem satır varken hem de satır yokken yeniden okudu. Bu yüzden bu satır, her çağrıda dosyanın yeniden okunmasını istemeyen bir skill için önemlidir.

Her olay için [sidebar](../sidebar) stream'inde tek bir satır görürsünüz. Sidebar kapalıysa satır transcript'e yazılır. Baştaki kısım gri, dosya adları varsayılan renktedir. Modelin yeniden okuması gereken dosyaların adları sarı renktedir:

    context-restore: changed on disk, the call got the current text: commit
    context-restore: changed on disk, the new text went to the model: context7.md
    context-restore: changed on disk since the model read it, the call asks to read again: subcommands/ssrf.md (bug-report)

Modun kendi adımlarından biri başarısız olursa, örneğin bir rules dosyası okunamazsa, tek bir satır bu adımı bildirir. Bu satır sidebar açıksa oraya sarı bir kayıt olarak, değilse transcript'e yazılır. Her adım kendi satırını bir kez yazar. Aynı adım farklı bir hata vermedikçe satır tekrar yazılmaz.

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

    ❯ ./register.ts hooks: session.start, command.run{command=context-restore}, skill.prompt, tool.call{tool=Read}, tool.call{tool=Edit}, tool.call{tool=Write}, prompt.attachment{type=/"^(?:instructions|nested_memory)$"/}, prompt.submit, classic.SessionStart
    ❯ ./register.ts calls: $.command.register, $.env.get (via readConfig), $.fs.exists (via mtimeOf, withFileText), $.fs.read (via changedRule, recordRule, withFileText), $.fs.stat (via mtimeOf), $.sidebar.set (via toStream), $.store.get (via runCommand, settingOf), $.store.set (via setEnabled), $.ui.log (via toStream)
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1: mod dosya okur.

    1. Okur:         session'ın çağırdığı her skill'in ve komutun dosyasını; session'ın okuduğu rules dosyalarını, global CLAUDE.md'yi ve onun bağladığı dosyaları, son yazılma zamanlarıyla; modelin Read tool'uyla okuduğu her dosyanın son yazılma zamanını
    2. Çalıştırır:   hiçbir şey
    3. Gönderir:     modele: dosyası değişmiş olarak çağrılan bir skill'in ya da komutun güncel metnini; okunmuş bir rules dosyasının, global CLAUDE.md'nin ya da onun bağladığı bir dosyanın diskte değişen metninin tamamını; çağrılan bir skill'in, model okuduktan sonra değişen dosyalarının adlarını
    4. Saklar:       açık/kapalı ayarını $.store içinde; rules ve okuma kayıtları bellekte tutulur ve session ile birlikte silinir
    5. Düşman girdi: gönderilen her metin, session'ın zaten kullandığı bir dosyadır; düşmanca metin içeren bir skill ya da rules dosyası modele engine üzerinden de ulaşır; bir dosyanın metnindeki sahte bir `Contents of <path>` başlığı, path'inde `..` geçen ya da markdown olmayan bir dosyayı izletemez

## Sınırlar

- Bir placeholder herhangi bir metinle eşleşir. Bu yüzden placeholder'ın içindeki bir değişiklik, engine dosyayı yeniden yükleyene kadar fark edilmez. Örnek, `` !`...` `` içindeki komutun değişmesidir. Placeholder'ın yanındaki metni sadece silen bir değişiklik de aynı şekilde fark edilmez. Örnek, `Old $ARGUMENTS` metninin `$ARGUMENTS` olmasıdır.
- Değişen bir dosyanın güncel metni eski metnin arkasından gelir. Bu yüzden çağrı iki metni birlikte taşır. Placeholder içeren bir dosyanın placeholder'ları doldurulmaz.
- Değişen bir rules dosyası modele yazıldığı anda değil, bir sonraki prompt'unuzla ulaşır. İlk değişikliği engine de modele bildirir. Bu yüzden o değişikliğin satırları modele iki kez gider.
- Resume'dan sonra, frontmatter'ında `paths:` bulunan bir rules dosyası ancak engine onu yeniden yükleyince izlenir. Bundan önce yapılan bir değişiklik modele ulaşmaz.
- `/reload-plugins` engine'in instruction dosyalarını yeni metinleriyle yeniden göndermesine neden olur. Yeniden yüklenen modül de bu metni başlangıç metni olarak alır. Bu yüzden bir düzenlemeden sonra reload yapıldıysa mod hiçbir şey göndermez, çünkü engine metni zaten göndermiştir.
- Projenin CLAUDE.md dosyası izlenmez. Sadece global CLAUDE.md ve bu dosyanın `~/.claude` altında bağladığı dosyalar izlenir. Global CLAUDE.md'nin `~/.claude` dışından bağladığı bir dosya izlenmez. Session başladıktan sonra bağladığı bir dosya da izlenmez.
- Global CLAUDE.md her değişiklikte modele tamamıyla gönderilir. 21 KB'lık bir dosya için bu yaklaşık 5k token'dır.
- Modelin bir Bash komutuyla değiştirdiği bir skill dosyası değişmiş sayılır, çünkü mod sadece Read, Edit ve Write çağrılarını görür.
- Modelin okuduğu ve sonra değişen bir skill dosyası sadece skill'in bir sonraki çağrısında gösterilir. İki çağrı arasında gösterilmez. `skill.prompt`, skill'i hangi loop'un çağırdığını söylemez. Bu yüzden bir subagent'a önceden yüklenen bir skill, sadece ana loop'un okuduğu bir dosya için de bu satırı alabilir.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
