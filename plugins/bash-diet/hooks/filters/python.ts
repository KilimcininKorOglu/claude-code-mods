import { byRule, plural, type Issue } from './blocks'
import { CAP_INVENTORY, CAP_LIST, capped, hasArg, linesOf, whole, type FilterResult, type FilterTable } from './common'
import { cleanup } from './generic'

// ---------------------------------------------------------------------------------------------- pytest

/** How many failure sections pytest's report keeps. */
const MAX_FAILURES = 10

/**
 * A section rule: `==== FAILURES ====`, `____ test_x ____`. Pytest centres the title, so the two runs can
 * differ by one character; each side is its own run of the same character.
 */
const RULE = /^(=+|_+) (.*?) (?:=+|_+)$/

/** A run as read so far; `lost` is whether a line outside every section was more than pytest's header and progress. */
type Report = { sections: Map<string, string[]>; current?: string; summary: string[]; lost: boolean }

/** The section that opens a run, and the one that repeats each warning; only the full output keeps the second. */
const SESSION = 'test session starts'
const WARNINGS = 'warnings summary'

/** pytest's session header and its progress: the rows of dots, or a test with its verdict under `-v`. */
const SESSION_LINE = /^(platform |cachedir: |rootdir: |configfile: |testpaths: |plugins: |asyncio: |collecting |collected \d|bringing up nodes|created: \d|\d+ workers? \[|[^\s:]+::.* (PASSED|FAILED|ERROR)\b|(\S+ )?[.FEsxXpP]+\s*(\[\s*\d+%\])?$)/

/** The result line: `2 failed, 1 passed in 0.01s`, inside a rule by default and bare under `-q`. */
const RESULT = /^(\d+ (passed|failed|errors?|skipped|deselected|xfailed|xpassed|warnings?)\b.* in [\d.]+s|no tests ran)/

/** A `=== name ===` rule: the result line, or the start of a section. */
function sectionRule(r: Report, name: string): void {
  if (RESULT.test(name)) {
    r.summary.push(name)
    r.current = undefined
    return
  }
  r.current = name
  r.sections.set(name, [])
}

/** The title of a `===` rule, or a bare result line; undefined for every other line. */
function titleOf(line: string): string | undefined {
  const rule = RULE.exec(line)
  if (rule === null) return RESULT.test(line) && !line.startsWith(' ') ? line.trim() : undefined
  return line.startsWith('=') ? rule[2] : undefined
}

function reportLine(r: Report, line: string): void {
  const title = titleOf(line)
  if (title !== undefined) return sectionRule(r, title)
  if (r.current !== undefined && r.current !== SESSION) r.sections.get(r.current)?.push(line)
  else if (line.trim() !== '' && !SESSION_LINE.test(line)) r.lost = true
}

/** The failure sections cut to `MAX_FAILURES` tests. */
function failures(lines: string[]): { lines: string[]; elided: boolean } {
  const starts = lines.map((l, i) => (/^_+ .* _+$/.test(l) ? i : -1)).filter(i => i >= 0)
  if (starts.length <= MAX_FAILURES) return { lines, elided: false }
  const end = starts[MAX_FAILURES] ?? lines.length
  return { lines: [...lines.slice(0, end), `… +${starts.length - MAX_FAILURES} more failures`], elided: true }
}

/**
 * A pytest run: every section but the header and the warnings, so the failures, the short summary and a
 * report the arguments asked for (coverage, durations), then the result line; progress dots go.
 */
function pytest(input: { text: string }): FilterResult {
  const r: Report = { sections: new Map(), summary: [], lost: false }
  for (const line of linesOf(input.text)) reportLine(r, line)
  if (r.summary.length === 0) return cleanup(input.text)
  let elided = r.lost || r.sections.has(WARNINGS)
  const out: string[] = []
  for (const [name, lines] of r.sections) {
    if (name === SESSION || name === WARNINGS) continue
    const body = name === 'FAILURES' ? failures(lines) : { lines, elided: false }
    out.push(`== ${name} ==`, ...body.lines)
    elided ||= body.elided
  }
  return { text: [...out, `pytest: ${r.summary.join('; ')}`].join('\n'), elided }
}

/** A short traceback, quiet progress and the xfail/xpass summary, unless the arguments choose their own. */
function pytestFlags(args: string[]): string[] | undefined {
  if (hasArg(args, '--tb', '-q', '--quiet', '-v', '--verbose', '-r', '--collect-only', '--co')) return undefined
  return ['--tb=short', '-q']
}

// -------------------------------------------------------------------------------------------- linters

/** `path:1:2: E501 Line too long` */
const RUFF_LINE = /^(.+?):\d+:\d+: ([A-Z]+\d+) (.*)$/

function ruffJson(text: string): Issue[] | undefined {
  try {
    const rows = JSON.parse(text) as { code?: string; message?: string; filename?: string }[]
    return Array.isArray(rows) ? rows.map(r => ({ file: r.filename ?? '', code: r.code ?? 'syntax', text: r.message ?? '' })) : undefined
  } catch {
    return undefined
  }
}

/** The full text format: `F401 [*] message` on one line, ` --> file:1:8` on the next. */
function ruffFull(lines: string[]): Issue[] {
  return lines.flatMap((l, i) => {
    const head = /^([A-Z]+\d+) (?:\[\*\] )?(.*)$/.exec(l)
    const at = /^\s*--> (.+?):\d+:\d+$/.exec(lines[i + 1] ?? '')
    return head === null || at === null ? [] : [{ file: at[1] ?? '', code: head[1] ?? '', text: head[2] ?? '' }]
  })
}

/** The concise text format, one issue a line. */
const ruffConcise = (lines: string[]): Issue[] =>
  lines.map(l => RUFF_LINE.exec(l)).filter(m => m !== null).map(m => ({ file: m[1] ?? '', code: m[2] ?? '', text: m[3] ?? '' }))

/**
 * A ruff run grouped by rule. Only ruff's own clean line or an empty JSON report says there are no issues:
 * `ruff rule`, `ruff config` and `--version` also end with 0 and hold no row this reads.
 */
function ruff(input: { args: string[]; text: string; exitCode: number }): FilterResult {
  if (input.args[0] === 'format' || hasArg(input.args, '--statistics', '--show-fixes')) return cleanup(input.text)
  const fromJson = input.text.trimStart().startsWith('[') ? ruffJson(input.text) : undefined
  const lines = linesOf(input.text)
  const issues = fromJson ?? [...ruffConcise(lines), ...ruffFull(lines)]
  if (issues.length > 0) return byRule(issues, 'ruff')
  const clean = input.exitCode === 0 && (fromJson !== undefined || input.text.trim() === 'All checks passed!')
  return clean ? whole(['ruff: no issues']) : cleanup(input.text)
}

/** `path:12: error: Message  [code]` */
const MYPY_LINE = /^(.+?):\d+(?::\d+)?: error: (.*?)(?:\s+\[([\w-]+)\])?$/

function mypy(input: { text: string }): FilterResult {
  const lines = linesOf(input.text)
  const issues = lines.map(l => MYPY_LINE.exec(l)).filter(m => m !== null).map(m => ({ file: m[1] ?? '', code: m[3] ?? 'error', text: m[2] ?? '' }))
  if (issues.length === 0) return cleanup(input.text)
  return byRule(issues, 'mypy')
}

/**
 * flake8's default format, `path:3:1: E302 message`, grouped by code. Another format (`-q`,
 * `--statistics`, `--count`) prints lines of its own, which the cleanup keeps.
 */
function flake8(input: { text: string; exitCode: number }): FilterResult {
  const lines = linesOf(input.text).filter(l => l.trim() !== '')
  const issues = ruffConcise(lines)
  if (lines.length === 0 && input.exitCode === 0) return whole(['flake8: no issues'])
  if (issues.length === 0 || issues.length < lines.length) return cleanup(input.text)
  return byRule(issues, 'flake8')
}

/** `path:1:0: C0114: Missing module docstring (missing-module-docstring)`; R0801 has no symbol on its line. */
const PYLINT_LINE = /^(.+?):\d+:\d+: ([A-Z]\d{4}): (.*?)(?: \(([\w-]+)\))?$/

/** A pylint line that says nothing on its own: a module header, the rule above the rating, a blank. */
const PYLINT_FRAME = /^(\*{5,} Module |-{5,}$|\s*$)/

/**
 * pylint's text report grouped by message, the rating as one line. The lines a `duplicate-code`
 * message quotes are left out, and the full output keeps them.
 */
function pylint(input: { text: string }): FilterResult {
  if (input.text.trimStart().startsWith('[')) return cleanup(input.text)
  const lines = linesOf(input.text)
  const found = lines.map(l => PYLINT_LINE.exec(l))
  const issues = found.filter(m => m !== null).map(m => ({ file: m[1] ?? '', code: m[4] === undefined ? m[2] ?? '' : `${m[2]} ${m[4]}`, text: m[3] ?? '' }))
  const rating = lines.find(l => /Your code has been rated at/.test(l))?.trim()
  if (issues.length === 0) return rating === undefined ? cleanup(input.text) : whole([`pylint: ${rating}`])
  const dropped = lines.some((l, i) => found[i] === null && !PYLINT_FRAME.test(l) && l.trim() !== rating)
  const r = byRule(issues, 'pylint')
  return { text: rating === undefined ? r.text : `${r.text}; ${rating}`, elided: r.elided || dropped }
}

// ------------------------------------------------------------------------------------------ packages

/** A pip table's rows as cells, and the warnings printed around it; pip's notice of a new release goes. */
function pipTable(text: string): { rows: string[][]; said: string[] } {
  const lines = linesOf(text).filter(l => !/^(Package\s+Version|-{3,}|\[notice\])/.test(l) && l.trim() !== '')
  const isSaid = (l: string): boolean => /^(WARNING|DEPRECATION|ERROR): /.test(l)
  return { rows: lines.filter(l => !isSaid(l)).map(l => l.trim().split(/\s+/)), said: lines.filter(isSaid) }
}

/** `pip list`: `Package Version` rows as one `name version` list; the full output keeps any other column. */
function pipList(input: { text: string }): FilterResult {
  const { rows, said } = pipTable(input.text)
  if (rows.length === 0) return cleanup(input.text)
  const c = capped(rows.map(r => r.slice(0, 2).join(' ')), CAP_INVENTORY, 'packages')
  return { text: [...said, `${plural(rows.length, 'package')}:`, ...c.lines].join('\n'), elided: c.elided || rows.some(r => r.length > 2) }
}

/** `pip list --outdated`: `name current → latest`. */
function pipOutdated(input: { text: string }): FilterResult {
  const { rows, said } = pipTable(input.text)
  if (rows.length === 0) return cleanup(input.text)
  const c = capped(rows.map(([name, current, latest]) => `${name} ${current} → ${latest}`), CAP_LIST, 'packages')
  return { text: [...said, `${plural(rows.length, 'outdated package')}:`, ...c.lines].join('\n'), elided: c.elided }
}

/** An install: resolving, downloading and already-satisfied lines go; what changed and every error stay. */
const INSTALL_NOISE = /^\s*(Requirement already satisfied|Collecting|Downloading|Using cached|Obtaining|Preparing metadata|Building wheel|Created wheel|Stored in directory|Looking in indexes|Resolved \d+ packages?|Prepared \d+ packages?|Audited \d+ packages?|Downloaded \S+|Installing collected packages|Attempting uninstall|Found existing installation|Uninstalling|Successfully uninstalled|━)/

const install = (input: { text: string }): FilterResult => whole(linesOf(input.text).filter(l => !INSTALL_NOISE.test(l) && !/^\s*[━╸─]+/.test(l)))

/** `pip list` with the arguments after `list`: outdated packages, the list, or a format of its own. */
function listing(input: { args: string[]; text: string }): FilterResult {
  if (hasArg(input.args, '--outdated', '-o')) return pipOutdated(input)
  return hasArg(input.args, '--format') ? cleanup(input.text) : pipList(input)
}

const INSTALLS = ['install', 'uninstall', 'sync', 'download']

/** `uv pip <sub>`: the subcommand is the first argument here, because `pip` is uv's own subcommand. */
function uvPip(input: { args: string[]; text: string; exitCode: number }): FilterResult {
  const [sub = '', ...rest] = input.args
  if (sub === 'list') return listing({ ...input, args: rest })
  return INSTALLS.includes(sub) ? install(input) : cleanup(input.text)
}

/** `pip` and `pip3`: the subcommand is classified apart from the arguments, so each has its own entry. */
const PIP: FilterTable = Object.fromEntries(['pip', 'pip3'].flatMap(tool => [
  [`${tool} list`, { run: listing }],
  ...INSTALLS.map(sub => [`${tool} ${sub}`, { run: install }]),
]))

export const PYTHON: FilterTable = {
  ...PIP,
  pytest: { run: pytest, flags: pytestFlags },
  'ruff check': { run: ruff },
  'ruff format': { run: ({ text }) => cleanup(text) },
  ruff: { run: ruff },
  mypy: { run: mypy },
  flake8: { run: flake8 },
  pylint: { run: pylint },
  pip: { run: ({ text }) => cleanup(text) },
  pip3: { run: ({ text }) => cleanup(text) },
  'uv pip': { run: uvPip },
  'uv sync': { run: install },
  'uv add': { run: install },
  'uv lock': { run: install },
  'poetry install': { run: install },
  'poetry add': { run: install },
  'poetry update': { run: install },
}
