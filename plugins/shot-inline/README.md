# shot-inline

![](.claude-plugin/icon.png)

The model takes a screenshot or reads a picture, draws a conclusion from it, and you see only a file path. To check what it looked at you open the file yourself. This mod draws each PNG or JPG the model saves or reads under its tool row, so you see the screenshot the model looked at without opening the file.

## What it does

1. The mod watches three kinds of tool call and takes the image path from each:
   - a Playwright `browser_take_screenshot`: the file its result links to, a relative link read against the directory the session started in, where the Playwright server writes it, also after a Bash `cd`;
   - a `Read` of a `.png`, `.jpg` or `.jpeg` file;
   - a Bash command that names such a file and wrote it (the last one named first). A command that only names a picture (`ls`, `git add`) draws nothing. A relative path is read against the `cd` at the start of the command, else against the directory the shell stands in.
2. Each tool row keeps its own PNG copy of the picture, `$TMPDIR/shot-inline/<tool call id>.png`. The row shows what the model looked at then, also after the next screenshot was saved over the same file or the file was deleted. A file that is a PNG by its content is copied as it is; any other becomes a PNG with `sips`, because the terminal draws PNG only.
3. The tool row draws the picture under itself, in the picture's shape: at most 80 columns wide (fewer when the terminal is narrower, and one column per 8 pixels for a small picture, so it is not stretched) and 24 rows tall.
4. The terminal decides how the picture is drawn:
   - kitty and Ghostty (`TERM` is `xterm-kitty` or `xterm-ghostty`) draw the pixels themselves. The terminal reads the copy itself; over ssh it cannot, so it gets the bytes.
   - iTerm2 3.5 or later draws the pixels under fullscreen rendering (`/tui fullscreen`). It gets the bytes, at most 2 MiB of them, so a larger copy is made smaller with `sips` first.
   - Every other terminal, iTerm2 outside fullscreen rendering included, draws the same box as block cells: `sips` writes a BMP of exactly the pixels the cells hold, and the mod reads its rows.
5. By default a block cell is a quadrant character (`▘`, `▞`, `▐`, `▙` and the rest) over two by two pixels: the cell's pixels are split at the middle of the colour channel that spreads widest, the brighter side is drawn in its mean colour and the darker side is the background. That is twice the pixels of a half block across, at the cost of two colours per four pixels. `/shot-inline glyphs half` goes back to half blocks (`▀`), two pixels a cell, each in its own colour. A transparent pixel shows the background of the terminal.
6. The cells of each picture are kept for the newest box it was drawn in, so a resize replaces them, and they go with the picture once the newest 200 pictures push it out. A drawing that failed is reported once and not tried again at the same size.
7. A resumed or branched conversation, and a session whose mod was loaded again, draws its old rows from their copies. `/clear` starts with no pictures.

The finer sextant (2 by 3) and octant (2 by 4) characters cannot be used: they lie beyond the Basic Multilingual Plane, and `Raster` refuses them (measured: `cell 42 holds code point 118089, beyond the Basic Multilingual Plane; the engine drew its own`).

In the live check in tmux two parallel `Read` calls, a third `Read` and a Playwright screenshot each drew under their own row. After the first file was written over and the third deleted, each row still drew its first picture at two other window sizes, and `claude --continue` drew the old rows again.

## Command

    /shot-inline                      on or off, the pictures of this conversation, and how this terminal draws them
    /shot-inline on | off             on by default
    /shot-inline glyphs half | quadrant   the cells where the terminal draws no picture itself; quadrant by default

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install shot-inline@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Use kitty, Ghostty, or iTerm2 under `/tui fullscreen` for the picture itself. The VS Code terminal, Terminal.app, Windows Terminal, conhost and a session inside tmux get the block cells.
2. `sips` is part of macOS, and the copy of a JPG, the smaller copy for iTerm2 and the block cells need it. Elsewhere a PNG still draws in kitty and Ghostty, and every other path logs `a picture was not drawn: ...` once.
3. Restart Claude Code.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.tsx hooks: session.start, classic.SessionStart, command.run{command=shot-inline}, tool.call{tool=Read}, tool.call{tool=Bash}, tool.call{tool=?}, ui.render{component=ToolUse}
    ❯ ./register.tsx calls: $.clock.after (via pixelsFor), $.clock.now, $.command.register, $.env.get (via copyPath, readPixels), $.fs.copy (via keepCopy), $.fs.exists (via dropBmp, keepCopy, prepare, recall), $.fs.read (via headSize, imageOf, pixelsFor), $.fs.remove (via dropBmp), $.fs.stat (via keepCopy, prepare, recall), $.fs.write, $.process.run (via makeDir, sips), $.session.cwd, $.session.root, $.store.get (via readSettings), $.store.set (via runCommand, setGlyphs), $.ui.invalidate (via readSettings, remember, runCommand, setGlyphs), $.ui.log (via report), $.ui.resolve
    ❯ ./register.tsx env writes: nothing
    ❯ ./register.tsx env reads: SSH_CONNECTION, TERM, TERM_PROGRAM, TERM_PROGRAM_VERSION, TMPDIR

`tool.call{tool=?}` is the Playwright screenshot tool, `/^mcp__(plugin_playwright_)?playwright__browser_take_screenshot$/`, which the validator does not print because it is a constant. `$.fs.write` is how it lists `$.fs.copy`; the mod makes no such call of its own.

Reach L2, runs processes and writes files.

    1. Reads:    the input of Read and Bash calls, the Playwright screenshot result, each image file named, its own copies and BMPs, and TERM, TERM_PROGRAM, TERM_PROGRAM_VERSION, SSH_CONNECTION and TMPDIR
    2. Runs:     sips (the PNG of a JPG, a smaller PNG, the BMP of the cells) and mkdir -p, by argv
    3. Sends:    nothing to the model; nothing leaves the machine, except that a terminal over ssh gets the picture's bytes
    4. Persists: a PNG copy of each picture drawn under $TMPDIR/shot-inline, readable by you alone, a BMP for as long as a drawing takes (half a minute when a redraw cuts it), and the on/off and glyphs settings in $.store
    5. Hostile input: a path comes from the model's command text; it reaches sips as one absolute argv item, never through a shell, and only after the file is found to exist

## Limits

- A Bash command that writes an image under a name it builds at run time (a variable, a glob) is not seen. A picture it only moved, or copied with its old time, counts as not written.
- A path starting with `~` is not expanded.
- The copies under `$TMPDIR/shot-inline` are not deleted by the mod; the system clears the temp directory. An old row without its copy draws no picture. A BMP stays there too when the session ends in the half minute after a cut drawing.
- A JPG is not turned by its EXIF orientation.
- Under fullscreen rendering in kitty and Ghostty, Claude Code draws a preview of its own for a `Read` of a picture (27 by 8 cells for a 640 by 400 picture). The mod's larger picture is drawn as well, not in its place.
- A quadrant cell holds four pixels in two colours, so an 80 by 24 box is 160 by 48 pixels; a half-block cell holds two in their own colours, 80 by 48. The picture is recognizable, not sharp.
- The terminal's colour depth is the engine's to pick: in tmux it wrote 256-colour codes, not 24-bit ones.
- Only the terminal surface draws a picture; the desktop app shows its rows as they are.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
