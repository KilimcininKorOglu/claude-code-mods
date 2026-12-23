/** The packages a shell command installs, read without a shell. */

export type Ecosystem = 'npm' | 'PyPI' | 'Go' | 'crates.io' | 'Packagist'

/**
 * One package to install: its name as the registry knows it, and the version asked for when one is.
 * `elsewhere` when the command names a registry of its own, which may hold a package the public one does not.
 */
export type Install = { ecosystem: Ecosystem; name: string; version?: string; exact: boolean; elsewhere?: true }

/** What a command installs; `skipped` when it carries the DEP_SENTINEL_SKIP=1 prefix. */
export type Plan = { skipped: boolean; installs: Install[] }

/** One piece of a shell word: a quoted run, an escaped character or plain characters. */
const PIECE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;|&<>()]+)`

/**
 * What a command line is read as, in this order: a heredoc with its end word (1), any other redirection
 * with its target, a comment, what ends a simple command (2), and a word (3). A redirection and a comment
 * are in no group, so they are dropped. `1<<2` is arithmetic, so an end word does not begin with a digit.
 */
const TOKEN = String.raw`\d*<<-?(?!<)[ \t]*(?!\d)(${PIECE}+)|(?:\d+|&)?[<>]+[&|]?[ \t]*${PIECE}*|#[^\n]*|(\n|;+|&&?|\|[|&]?|[()])|(${PIECE}+)`

/** A word with its quotes and backslashes removed, as bash hands it to the program. */
function unquoted(word: string): string {
  return word.replace(/"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|\\([\s\S])/g, (_run: string, double?: string, single?: string, escaped?: string) =>
    double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? escaped ?? '')
}

/** Where the text goes on after the heredoc bodies that begin at `from`, one for each end word. */
function afterBodies(text: string, from: number, ends: readonly string[]): number {
  let at = from
  for (const end of ends) {
    let line: string | undefined
    while (line !== end && at < text.length) {
      const stop = text.indexOf('\n', at)
      const next = stop === -1 ? text.length : stop + 1
      line = text.slice(at, next).replace(/^\t+/, '').replace(/\n$/, '')
      at = next
    }
  }
  return at
}

/** The words of each simple command of a command line. A heredoc's body is text, so it holds no command. */
function simpleCommands(command: string): string[][] {
  const text = command.replace(/\\\n/g, '')
  const re = new RegExp(TOKEN, 'g')
  const out: string[][] = [[]]
  let ends: string[] = []
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    if (m[1] !== undefined) ends.push(unquoted(m[1]))
    if (m[3] !== undefined) out.at(-1)?.push(unquoted(m[3]))
    if (m[2] !== undefined) out.push([])
    if (m[2] !== '\n') continue
    re.lastIndex = afterBodies(text, re.lastIndex, ends)
    ends = []
  }
  return out
}

/** The words of bash's own that stand in front of a command in the same simple command. */
const SHELL_WORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{'])

/** A program that runs the command after it: its options that take a value, and its own words before the command. */
type Wrapper = { valued: ReadonlySet<string>; words: number }
const wrapper = (valued: string, words = 0): Wrapper => ({ valued: new Set(valued.split(' ')), words })
const WRAPPERS = new Map<string, Wrapper>([
  ['sudo', wrapper('-u --user -g --group -h --host -p --prompt -C -D --chdir -R -T -U -r -t')],
  ['doas', wrapper('-u -C')],
  ['env', wrapper('-u --unset -C --chdir')],
  ['timeout', wrapper('-s --signal -k --kill-after', 1)],
  ['nice', wrapper('-n --adjustment')],
  ['time', wrapper('-f --format -o --output')],
  ['exec', wrapper('-a')],
  ['command', wrapper('')],
  ['nohup', wrapper('')],
])

/** The program a word names: the last segment of its path. */
const programOf = (word: string): string => word.slice(word.lastIndexOf('/') + 1)

/** Where the command begins that the wrapper before `from` runs. */
function afterWrapper(all: readonly string[], from: number, { valued, words }: Wrapper): number {
  let i = from
  while (all[i]?.startsWith('-') === true) i += valued.has(all[i] ?? '') ? 2 : 1
  return i + words
}

/** A simple command without what stands in front of its program: `VAR=value` words, `if`, `sudo`, `timeout 60`. */
function unwrapped(all: readonly string[]): { env: string[]; argv: string[] } {
  const env: string[] = []
  let i = 0
  for (let w = all[i]; w !== undefined; w = all[i]) {
    // The value of `TOOL=/usr/bin/timeout` is no program.
    const isAssignment = /^[A-Za-z_]\w*=/.test(w)
    const found = isAssignment ? undefined : WRAPPERS.get(programOf(w))
    if (isAssignment) env.push(w)
    else if (found === undefined && !SHELL_WORDS.has(w)) break
    i = found === undefined ? i + 1 : afterWrapper(all, i + 1, found)
  }
  return { env, argv: all.slice(i) }
}

/** The simple commands of a command line that run a program. */
const commands = (command: string): { env: string[]; argv: string[] }[] => simpleCommands(command).map(unwrapped).filter(c => c.argv.length > 0)

const EXACT = /^v?\d+\.\d+\.\d+([-+][\w.]+)?$/

/** The words that are no option and no option's value; cargo's `+nightly` is an option too. */
function operands(argv: readonly string[], valued: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? ''
    if (valued.has(w)) i++
    else if (!/^[-+]/.test(w)) out.push(w)
  }
  return out
}

const isLocal = (spec: string): boolean => /^(\.|\/|~|file:|git[+:]|https?:|link:|workspace:|npm:)/.test(spec) || /\.(tgz|tar\.gz|whl|zip)$/.test(spec)

/**
 * An npm package word. `x@npm:react@18` installs react under the name x, so react is the one to check; any
 * other range with a `/` or a `:` (`x@file:../x`, `x@github:a/x`, `x@workspace:*`) is no registry's package.
 */
export function npmSpec(word: string): Install | undefined {
  const spec = word.replace(/^(?:@[\w.-]+\/)?[\w.-]+@npm:/, '')
  if (isLocal(spec)) return undefined
  const m = /^((?:@[\w.-]+\/)?[\w.-]+)(?:@([^/:]+))?$/.exec(spec)
  if (m === null) return undefined
  const version = m[2]?.replace(/^=/, '')
  return { ecosystem: 'npm', name: (m[1] ?? '').toLowerCase(), ...(version === undefined ? {} : { version }), exact: version !== undefined && EXACT.test(version) }
}

/** A PyPI name in its normalized form (PEP 503). */
export const pypiName = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-')

/** One version as PEP 440 writes it, a pre-release, a post-release or a dev release included. */
const PY_VERSION = /^\d+(\.\d+)*((a|b|rc|\.post|\.dev)\d+)*$/

/** A Python requirement; `x@1.2.3` is how poetry and `uv tool install` pin a version. */
export function pySpec(spec: string): Install | undefined {
  if (isLocal(spec) || spec.includes('/')) return undefined
  // A name the shell builds at run time (`foo$X`) is not known here, so the name ends at a mark of its own.
  const m = /^([A-Za-z0-9][\w.-]*)(?=$|[[\s;,@=<>~!])(?:\[[^\]]*\])?\s*(===|==|>=|<=|~=|!=|>|<|@)?\s*([^;,\s]*)/.exec(spec)
  if (m === null) return undefined
  const exact = ['==', '===', '@'].includes(m[2] ?? '') && PY_VERSION.test(m[3] ?? '')
  return { ecosystem: 'PyPI', name: pypiName(m[1] ?? ''), ...(exact ? { version: m[3] } : {}), exact }
}

/** A Go package path; `x@none` takes a module out, and `dl/go${V}` is a path the shell builds at run time. */
export function goSpec(spec: string): Install | undefined {
  const [path = '', version] = spec.split('@')
  // A module may be a bare host (go.starlark.net), which a file name (main.go) looks like.
  if (!/^[a-z0-9.-]+\.(?!go$)[a-z]{2,}(\/[\w.~+-]+)*$/i.test(path) || path.includes('...') || version === 'none') return undefined
  const exact = version !== undefined && EXACT.test(version)
  return { ecosystem: 'Go', name: path, ...(exact ? { version } : {}), exact }
}

/** `cargo add x@1.2.3` asks for the range `^1.2.3`, while `cargo install x@1.2.3` installs exactly that version. */
export function crateSpec(spec: string, _next?: string, verb?: string): Install | undefined {
  const m = /^([A-Za-z0-9_-]+)(?:@(=?)(.+))?$/.exec(spec)
  if (m === null) return undefined
  const exact = (m[2] === '=' || verb === 'install') && EXACT.test(m[3] ?? '')
  return { ecosystem: 'crates.io', name: (m[1] ?? '').toLowerCase(), ...(m[3] === undefined ? {} : { version: m[3] }), exact }
}

/** A Packagist package; its version follows a `:`, a `=` or a space. */
export function composerSpec(spec: string, next?: string): Install | undefined {
  const m = /^([\w.-]+\/[\w.-]+)(?:[:=](.+))?$/.exec(spec)
  if (m === null) return undefined
  const [, name = '', inline] = m
  const version = inline ?? (next !== undefined && /^[v\d^~*<>=]/.test(next) ? next : undefined)
  return { ecosystem: 'Packagist', name: name.toLowerCase(), ...(version === undefined ? {} : { version }), exact: version !== undefined && EXACT.test(version) }
}

/**
 * How one tool installs: the words that ask for it (`*` is any one word), the options whose next word is
 * their value, so that word is no package, and how a package word reads. The options are each tool's own,
 * because one letter differs between them: `-w` names a workspace to npm and takes no value from pnpm. An
 * option of `source` says the packages come from a directory or a git repository, so no registry holds them.
 */
type Installer = { verbs: string[][]; valued: ReadonlySet<string>; source?: ReadonlySet<string>; spec: (spec: string, next?: string, verb?: string) => Install | undefined }

const list = (text: string): string[] => text.split(' ')
const flags = (text: string): ReadonlySet<string> => new Set(list(text))

const PIP_VALUED = '-r --requirement -c --constraint --build-constraint --requirements-from-script -e --editable -t --target --platform --python-version --implementation --abi --root --prefix --src --upgrade-strategy -C --config-settings --progress-bar --root-user-action --report --group --no-binary --only-binary -i --index-url --extra-index-url -f --find-links --python --log --keyring-provider --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert --cache-dir --use-feature --use-deprecated --resume-retries'

const INSTALLERS = new Map<string, Installer>([
  ['npm', {
    verbs: list('install add i in ins inst insta instal isnt isnta isntal isntall').map(v => [v]),
    valued: flags('-w --workspace -C --prefix -L --location --registry --tag --omit --include --install-strategy --cache --userconfig --globalconfig --cpu --os --libc --before --min-release-age --min-release-age-exclude --allow-scripts --allow-git --allow-remote --allow-file --allow-directory --loglevel --otp --scope --save-prefix --script-shell --node-options --fetch-retries --fetch-timeout --maxsockets --https-proxy --noproxy --cafile'),
    spec: npmSpec,
  }],
  ['pnpm', {
    verbs: [['add'], ['install'], ['i']],
    valued: flags('-C --dir --prefix -F --filter --filter-prod --registry --loglevel --reporter --store-dir --virtual-store-dir --global-dir --lockfile-dir --save-catalog-name --changed-files-ignore-pattern --test-pattern --workspace-concurrency --allow-build'),
    spec: npmSpec,
  }],
  ['bun', {
    verbs: [['add'], ['install'], ['a'], ['i']],
    valued: flags('--cwd --registry --cache-dir --backend --ca --cafile --concurrent-scripts --network-concurrency --omit --linker --minimum-release-age --cpu --os -F --filter'),
    spec: npmSpec,
  }],
  ['yarn', { verbs: [['add'], ['global', 'add'], ['workspace', '*', 'add']], valued: flags('--cwd --registry --mode --mutex --cache-folder --modules-folder --network-timeout'), spec: npmSpec }],
  ['pip', { verbs: [['install']], valued: flags(PIP_VALUED), spec: pySpec }],
  ['uv', {
    verbs: [['add'], ['pip', 'install'], ['tool', 'install']],
    valued: flags(`${PIP_VALUED} --requirements --constraints --build-constraints --overrides --excludes -b -m --marker --optional --bounds --rev --tag --branch --extra --package --script -w --with --with-requirements --with-editable --with-executables-from --index --default-index --index-strategy -P --upgrade-package --upgrade-group --resolution --prerelease --fork-strategy --exclude-newer --exclude-newer-package --reinstall-package --refresh-package --link-mode --config-setting --python-platform --torch-backend -p --color --allow-insecure-host --directory --project --config-file`),
    spec: pySpec,
  }],
  ['pipx', { verbs: [['install']], valued: flags('--suffix --python --preinstall --app --lock -i --index-url --pip-args --cooldown --include-resources-from'), spec: pySpec }],
  ['poetry', { verbs: [['add']], valued: flags('-G --group -E --extras --optional --python --platform --markers --source -C --directory -P --project'), spec: pySpec }],
  ['go', { verbs: [['get'], ['install']], valued: flags('-C -p -covermode -coverpkg -asmflags -buildmode -compiler -gccgoflags -gcflags -installsuffix -ldflags -mod -modfile -overlay -pgo -pkgdir -tags -toolexec'), spec: goSpec }],
  ['cargo', {
    verbs: [['add'], ['install']],
    valued: flags('-F --features --rename --color --config --manifest-path --lockfile-path -p --package --path --base --git --branch --tag --rev --registry --index --target --version --root --message-format --bin --example -j --jobs --profile --target-dir'),
    source: flags('--path --git'),
    spec: crateSpec,
  }],
  ['composer', { verbs: [['require'], ['global', 'require']], valued: flags('-d --working-dir --ignore-platform-req --prefer-install --audit-format'), spec: composerSpec }],
])

/** The options by which any of the tools names a registry of its own. */
const REGISTRY_FLAGS = flags('--registry -i --index-url --extra-index-url --index --default-index -f --find-links --source')

/** The tool a command runs and its arguments; `.venv/bin/pip`, `pip3.12` and `python3 -m pip` are pip. */
function toolOf(argv: readonly string[]): { tool: string; args: readonly string[] } {
  const [first = '', ...args] = argv
  const tool = programOf(first).replace(/^(pip|python)[\d.]+$/, '$1')
  return tool === 'python' && args[0] === '-m' && args[1] === 'pip' ? { tool: 'pip', args: args.slice(2) } : { tool, args }
}

/** Whether an argument is one of the options, with its value in the next word or after a `=`. */
const hasFlag = (args: readonly string[], options: ReadonlySet<string> | undefined): boolean => args.some(a => options?.has(a.split('=')[0] ?? '') === true)

/** Whether the command names a registry; `-f` is one only to a tool that gives it a value (npm's `-f` is `--force`). */
const hasRegistry = (args: readonly string[], valued: ReadonlySet<string>): boolean => hasFlag(args, new Set([...REGISTRY_FLAGS].filter(f => valued.has(f))))

function installsOf(argv: readonly string[]): Install[] {
  const { tool, args } = toolOf(argv)
  const installer = INSTALLERS.get(tool)
  if (installer === undefined || hasFlag(args, installer.source)) return []
  const words = operands(args, installer.valued)
  const verb = installer.verbs.find(v => v.every((w, i) => (w === '*' ? words[i] !== undefined : words[i] === w)))
  if (verb === undefined) return []
  const specs = words.slice(verb.length)
  const installs = specs.map((s, i) => installer.spec(s, specs[i + 1], verb.at(-1))).filter((p): p is Install => p !== undefined)
  return hasRegistry(args, installer.valued) ? installs.map(p => ({ ...p, elsewhere: true })) : installs
}

/** The packages a command installs, each name and version once, and whether it carries the skip prefix. */
export function planOf(command: string): Plan {
  const cmds = commands(command)
  const installs = cmds.flatMap(c => installsOf(c.argv))
  const unique = new Map(installs.map(p => [`${p.ecosystem}:${p.name}@${p.version ?? ''}`, p]))
  return { skipped: cmds.some(c => c.env.includes('DEP_SENTINEL_SKIP=1')), installs: [...unique.values()] }
}
