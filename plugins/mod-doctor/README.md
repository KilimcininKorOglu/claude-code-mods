# mod-doctor

![](.claude-plugin/icon.png)

You run `claude plugin marketplace update`, the clone gets the new versions, and the installed plugins stay where they were until you also run `claude plugin update` for each one. That second step is easy to forget. This mod names each installed plugin, of every marketplace, whose local clone already offers a newer version, so an update you ran for the marketplace and not for the plugin does not stay unnoticed.

## What it does

1. At each session start, at the end of each main-loop turn, and every 60 s in an interactive session, the mod reads what the host keeps on disk:
   - `~/.claude/plugins/installed_plugins.json` (`$CLAUDE_CONFIG_DIR/plugins/` instead when `CLAUDE_CONFIG_DIR` is set, as the host reads it), which names the version installed of each `<plugin>@<marketplace>` per scope: the user install, and a project install for the project it names. A project install counts only in a session started in that very directory, because Claude Code does not load it in a subfolder or in another project. Of two installs in force the older version is compared;
   - each marketplace's own `.claude-plugin/marketplace.json` in its clone, which says where that plugin sits inside it (one marketplace keeps its plugins under `plugins/`, another is one plugin at its root, a third names its folder once in `metadata.pluginRoot`);
   - that plugin's `.claude-plugin/plugin.json`, the version the clone offers. When that file names none, the `version` in the marketplace's own entry counts, as it does for the host.
2. It compares installed against offered by the numbers of each part, so `0.10.0` counts as newer than `0.9.0`. A pre-release is older than its release: `1.0.0-rc.1` comes before `1.0.0` and after `1.0.0-beta.2`. A version needs at least one dot to be comparable; a dotless tag such as a commit sha or a bare number is opaque and never asks for an update.
3. While the [sidebar](../sidebar) is open, the plugins that are behind are one `update available` section that stays for the session:

       update available
       sidebar 0.4.1 → 0.5.0
       turkish-native 1.0.0 → 1.2.0
       claude plugin update sidebar@kilimcininkoroglu-mods; claude plugin update turkish-native@turkish-native

   In each row the installed version is faint and the offered version is coloured by the jump: a new major version red, a new minor version yellow, a new patch green. The rows past the eighth are counted in one faint line, and the faint line under them holds the update commands of the first eight rows. Each plugin has its own command, because `claude plugin update` updates only the first of several names. A plugin with more than one install gets `--scope`, so the command reaches the install the row names. With the sidebar closed, or without that mod installed, the same finding is one transcript line, with the same commands.
4. Nothing is drawn while no installed plugin is behind its clone, and the section is taken down as soon as that is true.
5. The measure at each turn's end and the 60 s one catch what the session start cannot: a plugin or a marketplace you updated in another window while this session was open, and a sidebar whose own plugin had not opened its pane yet when this mod first measured. The 60 s measure also catches them while this session is idle. The finding reaches the transcript once; a later measure of the same finding says nothing. A `/clear`, a resume or a fork begins a new conversation: the mod drops the old finding and measures again a second later, once the new transcript is on the screen, so the new conversation sees it; a compaction keeps the conversation and repeats nothing.
6. `/mod-doctor` measures again on the spot and prints the setting, the scope, how many plugins it holds, which are behind and how many have no version to compare; while off it answers the setting and the scope alone and measures nothing. `/mod-doctor marketplace <name>` narrows it to one marketplace, and `marketplace all` widens it back. A measure that fails, for example because the stored setting cannot be read, is one line in the sidebar's stream, or in the transcript while the sidebar is closed. It is not repeated until a measure succeeds, and never written while off. A clone file that cannot be read gives no line; its plugins count as having no version to compare.

The clone is only as new as the last `claude plugin marketplace update`, so this mod answers "I updated the marketplace, did I update the plugins?", not "is there a newer version on GitHub?".

## Command

    /mod-doctor                        the setting, the scope, and every plugin that is behind
    /mod-doctor on | off               on by default
    /mod-doctor marketplace my-mods    that marketplace alone
    /mod-doctor marketplace all        every marketplace the host cloned; the default, stored across sessions

## Install

    claude plugin marketplace add KilimcininKorOglu/claude-code-mods
    claude plugin install mod-doctor@kilimcininkoroglu-mods

Function hooks are early access. Claude Code loads them by default, so there is nothing to switch on.

## After installing

1. Restart Claude Code.
2. Install the [sidebar](../sidebar) mod for the per-plugin rows. Without it the mod writes one transcript line instead.

## What it can reach

Validated with `claude plugin validate`:

    ❯ ./register.ts hooks: session.start, command.run{command=mod-doctor}, turn.complete, classic.SessionStart
    ❯ ./register.ts calls: $.clock.after, $.clock.every, $.command.register, $.env.get, $.fs.read (via readText), $.session.root, $.sidebar.clear (via clearShown), $.sidebar.set (via toPerson, toStream), $.store.get (via readScope, readSettings), $.store.set (via setEnabled, setScope), $.ui.log (via reportFailure, toPerson)
    ❯ ./register.ts env writes: nothing
    ❯ ./register.ts env reads: CLAUDE_CONFIG_DIR, HOME

Reach L1, it reads files.

    1. Reads:    CLAUDE_CONFIG_DIR, HOME, the host's install record, each marketplace clone's manifest, and one plugin.json per installed plugin. No project file, no prompt, no transcript.
    2. Runs:     nothing; the update command is text for the person to run
    3. Sends:    nothing to the model and nothing to the network; the rows are for the person only
    4. Persists: in $.store, the on/off setting and the scope
    5. Hostile input: every file is read as data; an install record id that is not plugin@marketplace of two safe names (each neither . nor .., at most 64 characters) is skipped, a version laced with any other character or over 64 characters is refused, a marketplace source that is absolute or climbs out with .. is left out, and a file of another shape is skipped without a finding

## Limits

- The clone is the measure, not the upstream repository. Run `claude plugin marketplace update <marketplace>` first, or the mod reports nothing new.
- A plugin that names no version is recorded by its commit sha. A sha has no dot, so it is not comparable, and an update of such a plugin is not reported. Some plugins of the official marketplace are like this.
- A plugin the marketplace pulls from another repository has no version in the clone, so it is skipped.
- A marketplace added from a local directory has no clone. Claude Code runs its plugins from that directory, so there is nothing to update and nothing is reported.
- Only a newer version is reported. After a marketplace goes back to an older version the mod says nothing.
- It does not say whether the running session loaded the new code. A `claude plugin update` during a session leaves the old code loaded until `/reload-plugins` or a restart.
- Nothing is updated for you. The mod names the command; running it is yours.

## Development

    make install     # eslint, typescript-eslint, typescript
    make lint        # complexity limit 10, the build fails above it
    make validate
    make test        # claude plugin test
