# diagram-render

![](.claude-plugin/icon.png)

When the model explains a flow or an architecture, it often writes a mermaid diagram, and in the terminal you only see the source code of that diagram. This mod renders each mermaid block with an installed `mmdc` and draws the picture under its reply. The block stays in the reply as text; the picture comes beneath it.

## What it does

1. When a reply is drawn, each closed ` ```mermaid ` block in it is queued, and the last text of each turn is queued at the turn's end too. A block that is still streaming has no closing fence yet, so it waits.
2. After the turn ends, the queued blocks render one at a time in the background: `mmdc -i <hash>.mmd -o <hash>.png -b transparent -t dark -q -p <mod>/hooks/puppeteer.json`, by argv, at most 60 s each. The files live under `$TMPDIR/diagram-render`, named after a hash of the block, so a block renders once per session.
3. When a picture is ready, the reply redraws with the picture under it: at most 100 columns wide and 30 rows tall, keeping the picture's shape. `/diagram-render off` during a render stops the blocks after it, and nothing is written.
4. A block mmdc refuses (a syntax error) logs `a diagram was not rendered: Error: Parse error ...` once and stays text.
5. Without `mmdc` on PATH the mod logs `mmdc is not installed, so mermaid blocks stay text: npm i -g @mermaid-js/mermaid-cli` once and runs nothing more. `/diagram-render on` looks for mmdc again, so an install needs no restart.
6. When mmdc has no browser, the mod logs once that `PUPPETEER_EXECUTABLE_PATH` must name an installed Chrome, and runs nothing more.
7. When mmdc does not answer in time, the mod says so once and asks again at the next turn's end.

A block shown inside a longer fence (a mermaid example in a ` ````markdown ` block) is text and is not rendered.

The picture shows in a terminal with the kitty graphics protocol (kitty, Ghostty), also across ssh, and in iTerm2 3.5 or later with Claude Code's fullscreen view. tmux shows it only when `allow-passthrough` and `focus-events` are on and the terminal around it can. Other terminals show `mermaid diagram 1` in its place. Only the terminal surface draws it.

mmdc runs in a headless browser, so the mod keeps two things away from it. The browser gets a proxy that nobody listens on and no name lookup, so a block that names a picture on the web sends no request. mmdc runs in the mod's own directory, because puppeteer runs a `.puppeteerrc.cjs` it finds in the working directory, and a cloned repository could hold one.

In the live check on macOS a two-node flowchart rendered in 1.4 s. The picture's bytes reached a terminal that answers as Ghostty, the same terminal across ssh, and one that answers as iTerm2. Four blocks that reach a local test server without the mod's browser settings sent it no request with them.

## Command

    /diagram-render            on or off, whether mmdc was found, and the counts of this session
    /diagram-render on | off   on by default

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install diagram-render@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Install the mermaid CLI: `npm i -g @mermaid-js/mermaid-cli`. It renders through puppeteer. If npm skips puppeteer's browser download, set `PUPPETEER_EXECUTABLE_PATH` to an installed Chrome, for example `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
2. Use a terminal that shows pictures (kitty, Ghostty, iTerm2 with the fullscreen view) to see them.
3. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, command.run{command=diagram-render}, turn.complete, ui.render{component=AssistantMessage}
    ❯ ./register.tsx calls: $.clock.after, $.command.register, $.env.get (via workDir), $.fs.read (via renderOne), $.fs.write (via renderOne), $.process.run (via runMmdc), $.store.get (via readSettings), $.store.set (via runCommand), $.ui.invalidate (via drain, readSettings, runCommand), $.ui.log (via mmdcReady, refused, stop), $.ui.resolve
    ❯ ./register.tsx env writes: nothing
    ❯ ./register.tsx env reads: TMPDIR

Reach L2: it runs processes and writes files.

    1. Reads:    the text of the model's replies and each rendered PNG
    2. Runs:     mmdc --version until it answers, and mmdc per new block, by argv, in the mod's own directory
    3. Sends:    nothing to the model; the browser mmdc starts gets no network
    4. Persists: the block source and its PNG under $TMPDIR/diagram-render, and the on/off setting in $.store
    5. Hostile input: the block source comes from the model and reaches mmdc only as a file mmdc parses; mermaid runs it in a headless browser, so a hostile block runs inside that browser, which has no network

## Limits

- The pictures live in memory: a resumed session draws its old replies without them until the next turn ends.
- A picture that a block names on the web is not loaded. A block that uses one as a node's shape is refused.
- The pictures of one reply reach the terminal as bytes up to 2 MiB together. A picture above that is named by its file, which only kitty and Ghostty on the same machine can open.
- The theme is dark on a transparent background, so on a light terminal the lines are hard to see.
- The mod does not delete the files under `$TMPDIR/diagram-render`; the system clears the temp directory.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
