# storage-guard

![](.claude-plugin/icon.png)

Model bir login token'ını en kısa yol olduğu için `localStorage`'a yazar. Bu durumda sayfadaki her script bu token'ı okuyabilir. Bu mod, bir düzenleme browser verisini cookie yerine `localStorage` ya da `sessionStorage` ile sakladığında bunu modele söyler. Not, Edit çağrısının sonucuyla birlikte gelir ve her satırı gösterir. Böylece model veriyi aynı turn'de bir cookie'ye taşır. Varsayılan modda hiçbir işlem durdurulmaz. `deny` modunda bir dosya storage'ı kullandığı sürece commit, push ve merge durdurulur.

## Ne yapar

1. Mod Edit ve Write tool'larını izler. Bir JavaScript, TypeScript ya da component dosyasında (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.vue`, `.svelte`, `.astro`, `.html`) başarılı bir çağrıdan sonra düzenlemenin eklediği satırlar okunur: `new_string` içinde olup `old_string` içinde olmayan satırlar ya da bir Write çağrısının bütün satırları. Test dosyaları da okunur.
2. Bir satır, `localStorage` ya da `sessionStorage`'ı kod olarak kullanıyorsa sayılır:

   | Sayılır | Sayılmaz |
   |---|---|
   | `localStorage.setItem('token', token)` | `// localStorage.setItem(...)` ve `<!-- ... -->` yorum satırları |
   | `window.sessionStorage.getItem(key)` | `save(token) // not localStorage`, koddan sonraki bir yorum |
   | `window['localStorage']` | `"we never use localStorage"`, bir string içindeki kelime |
   | `const { sessionStorage } = window` | `` `localStorage is off` ``, bir template literal'in metnindeki kelime |
   | `` `saved: ${localStorage.getItem(key)}` ``, `${...}` kısmı | `myLocalStorage`, `indexedDB`, `document.cookie` |

3. Model, Edit çağrısının sonucundan sonra şu notu okur:

       storage-guard: this edit stores data in the browser with localStorage or sessionStorage: src/auth.ts:12. Store it in a cookie instead (document.cookie, or the server's Set-Cookie).

   - Satır numarası, düzenlemeden sonraki dosyadan alınır. Bir Write çağrısında numaralar çağrının kendi içeriğinden alınır.
   - En fazla 8 yer adıyla yazılır. Geri kalanı sayı olarak verilir.
   - Dosya okunamazsa path satır numarası olmadan yazılır ve hata bir kez log'a yazılır.
   - Dosya, session'ın başladığı git repository'sinin içindeyse path o repository'nin köküne göre yazılır. Örneğin `api/` içinde açılan bir session, `web/` altındaki bir dosyayı `web/auth.ts` olarak yazar. Git repository'si dışında path, session'ın başladığı dizine göre yazılır.
   - Bu kök dizin session'ın başladığı dizinden alınır. Bu yüzden Bash'te çalışan bir `cd` komutu ve ondan sonraki bir yeniden yükleme onu değiştirmez.
4. Aynı anda transcript'e tek bir satır yazılır. Bu sayede modele ne söylendiğini görürsünüz. Satır talimat içermez, sadece yerleri içerir:

       storage-guard: browser storage instead of a cookie: src/auth.ts:12

   Not ve satır ayrı kanallardan gider: model satırı, siz de notu hiçbir zaman görmezsiniz.
5. [sidebar](../sidebar) açıksa bu yerler transcript yerine sidebar'ın stream'ine bir kayıt olarak yazılır. Her yer kırmızı bir satırdadır. Sekizinci yerden sonrakiler gri tek bir sayı olarak gösterilir. Transcript temiz kalır. Kayıt, yeni kayıtlar onu pane'den çıkarana kadar görünür. Sidebar kapalıysa ya da yüklü değilse satır yukarıdaki gibi transcript'e yazılır.

6. Sorun dosya hakkında bir iddiadır, hiçbir zaman bellekte tutulan bir cevap değildir. Mod açık her dosyayı şu anlarda yeniden okur:
   - sonraki her Edit ya da Write çağrısından sonra,
   - her ana loop turn'ünün sonunda,
   - `deny` modunda korunan bir git komutundan önce.

   Her ölçüm sorunu dosyanın o anki durumuyla değiştirir: gösterilen satırlardan storage'ı hâlâ kullananlar, güncel satır numaralarıyla.
   - Silinen ya da yorum satırına alınan bir satır artık sayılmaz.
   - Kısmi bir düzeltmede sorun, kalan yerlerle açık kalır.
   - Bütün satırları silinen bir dosyanın sorunu kapanır. Artık yerinde olmayan bir dosyanın sorunu da kapanır.
   - Yerinde duran ancak okunamayan bir dosyanın sorunu açık kalır, çünkü okunamayan bir dosya hiçbir şeyi kanıtlamaz.

   Kapanış kaydı yeşil renktedir:

       storage-guard: the browser storage is gone from src/auth.ts: src/auth.ts:12

   Sidebar kapalıysa aynı metin transcript'e tek bir satır olarak yazılır. Model bunların hiçbirini okumaz, çünkü veriyi kendisi taşımıştır.

7. Modelin kapatmadığı bir sorun, her ana loop turn'ünün sonunda yeniden ölçülür. Hâlâ açık olan sorunlar, bir sonraki prompt'unuzla birlikte modele tek bir not olarak gönderilir:

       storage-guard: 1 place(s) still store data in localStorage or sessionStorage: src/auth.ts:12. Move the data to a cookie, or take the lines out.

   - Bu not her turn için bir kez gönderilir, her prompt için değil.
   - Bu not olmasaydı model sorunu sadece düzenleme anında bir kez duyar ve ardından unuturdu. Sorun da pane'de kalırdı.
   - Size yeni bir satır gösterilmez, çünkü pane aynı sorunu zaten gösterir.

8. `deny` modunda bir dosya storage'ı kullandığı sürece mod `git commit`, `git push` ve `git merge` komutlarını da durdurur.
   - Git'ten sadece bilgi isteyen bir komut da (`--dry-run`, `-h`, `--help`) durdurulur.
   - Mod bir komutu durdurmadan önce açık her dosyayı yeniden okur. Böylece modelin düzelttiği bir dosya gate'i otomatik olarak açar.
   - Hangi dosyaları içerirse içersin her commit durdurulur. Çünkü bir komut, index ne zaman okunursa okunsun, ardından bir dosyayı stage edebilir (`git add src/auth.ts && git commit`).
   - Gate'i atlamanın bir yolu yoktur. Gate'i sadece siz `/storage-guard mode note` ile kapatabilirsiniz. Varsayılan mod `note` modudur ve hiçbir işlemi durdurmaz.

Canlı testin sonuçları:

- Model tek bir Edit çağrısıyla bir dosyaya `localStorage.setItem('token', token)` ekledi ve `app.ts:2` satırını gösteren notu kelimesi kelimesine aktardı.
- Bir sonraki prompt'ta turn sonu notunu aktardı ve satırı `document.cookie` ile yeniden yazdı.
- Bu Edit çağrısından sonra `the browser storage is gone from app.ts: app.ts:2` kapanış satırı geldi.

## Komut

    /storage-guard                 açık mı kapalı mı, mod ve storage'ı hâlâ kullanan dosyalar
    /storage-guard on | off        varsayılan açık
    /storage-guard mode note       sadece not verir; varsayılan
    /storage-guard mode deny       bir dosya storage'ı kullandığı sürece commit, push ve merge de durdurulur

## Kurulum

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install storage-guard@kilimcininkoroglu-mods

Function hook'lar early access aşamasındadır. Claude Code onları varsayılan olarak yükler. Bu yüzden açmanız gereken bir ayar yoktur.

## Kurulumdan sonra

1. Claude Code'u yeniden başlatın.

## Nelere erişir

`claude plugin validate` ile doğrulandı:

    ❯ ./register.ts hooks: session.start, command.run{command=storage-guard}, turn.complete, prompt.submit, tool.call{tool=Bash}, tool.call{tool=Edit}, tool.call{tool=Write}
    ❯ ./register.ts calls: $.command.register (via startSteps), $.fs.exists (via isGone), $.fs.read (via fileText), $.process.run (via shownRootOf), $.session.root (via noteFor, shownRootOf), $.sidebar.clear (via dropEntry), $.sidebar.set (via toPerson), $.store.get (via readSettings), $.store.set (via runCommand, setMode), $.ui.log (via fileText, logOnce, toPerson)

Reach L2: mod repository kökünü bulmak için git çalıştırır.

    1. Okur:         her Edit ve Write çağrısının metnini; Bash komutunun metnini; storage ekleyen bir Edit çağrısından sonra satır numaraları için düzenlenen dosyayı; bir sorun açık kaldığı sürece açık her dosyayı yeniden
    2. Çalıştırır:   path'leri repository köküne göre göstermek için session başında bir kez git rev-parse --show-toplevel
    3. Gönderir:     storage ekleyen bir düzenlemeden sonra modele bir not; sorun açık kaldığı sürece bir sonraki prompt'la bir not daha; transcript'e bir satır; makineden dışarı hiçbir şey çıkmaz
    4. Saklar:       açık/kapalı ayarını ve modu $.store içinde
    5. Düşman girdi: düzenlenen metin sadece regular expression'larla karşılaştırılır ve dosya:satır olarak yazılır, hiçbir zaman çalıştırılmaz

## Sınırlar

- Kontrol bir parser ile değil, regular expression'larla satır satır yapılır. Birden çok satıra yayılan bir string ya da yorum satır satır okunur. Bu yüzden içindeki bir kullanım sayılabilir.
- Tırnak içindeki bir HTML ya da component attribute'u (`onclick="localStorage.clear()"`) string olarak okunur ve sayılmaz.
- Başka bir adla erişilen bir storage (`const s = window[name]`, bir wrapper kütüphane, `indexedDB`) fark edilmez.
- Bash ile yapılan bir düzenleme kontrol edilmez.
- Gösterilen satırlar dosyadan silindiğinde ya da yorum satırına alındığında sorun kapanır. Başka bir dosyaya taşınan bir satır sorunu açık tutar.
- `deny` modunu atlamanın bir yolu yoktur. Bir sorun düzeltilemiyorsa gate'i `/storage-guard mode note` ile siz kapatırsınız.
- `deny` modunda bir sorun açık kaldığı sürece hiçbir commit, push veya merge çalışmaz. Dosyayı içermeyen ya da git'ten sadece bilgi isteyen bir komut da durdurulur. Bu komutları ayırt etmek için komutu shell'in okuduğu gibi okumak gerekir. Süslü parantez, glob, `$X`, backquote ve backslash, böyle bir komutu her seferinde gerçek bir commit'e çevirdi.
- Gate'in kendisi hata verirse ya da hook'un süresi dolarsa, açık bir sorun varken komut `deny` modunda `stopped: the gate could not measure the open files (<neden>)` metniyle durdurulur. Komut yeniden çalıştırılınca ölçüm tekrarlanır. Gate son açık sorunu kapattıktan sonra süresi dolarsa komut çalışır, çünkü durdurmak için bir sorun kalmamıştır.
- Modun bir adımı hata verirse (session başı, bir düzenlemeden sonraki kontrol, turn sonu, prompt'la giden not) düzenleme, cevap ya da prompt bundan etkilenmez. Adımın adını taşıyan bir satır görürsünüz (`the edit was not checked: <neden>`). Aynı hata tekrar olursa yeni satır yazılmaz. Turn sonunda ölçüm yapılamazsa açık sorunlar ve notları bir sonraki prompt için korunur.
- Gate yalnızca komutun metnini okur. Bu yüzden shell'in çalışırken kurduğu bir adı (`$g commit`, `$(...)`, kurulmuş metni çalıştıran `eval`), bir script dosyasını ve bir git alias'ını (`git ci`) görmez.

## Geliştirme

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity sınırı 10; aşılırsa build başarısız olur
    make validate
    make test        # claude plugin test
