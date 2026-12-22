import { byRule, plural, type Issue } from './blocks'
import { CAP_ERRORS, CAP_INVENTORY, CAP_LIST, capped, collapseBlanks, hasArg, linesOf, whole, type FilterResult, type FilterTable } from './common'
import { cleanup } from './generic'

/** npm's own chatter: notices, and funding and audit nags. */
const NPM_NOISE = /^npm (notice|verb|http|timing|sill)\b|^\d+ packages? (are|is) looking for funding|^\s*run `npm fund`|^Run `npm audit` for details|^npm warn (config|using --force)/

/** The first line of the header npm and pnpm print above a script: `> pkg@1.0.0 build`. The command follows on `> ` lines. */
const SCRIPT_HEAD = /^> \S+@\S+ \S+/

/** The lines without npm's chatter and script headers; a `> ` line the script printed itself stays. */
function withoutNpm(lines: string[]): string[] {
  let inHead = false
  return lines.filter(l => {
    inHead = SCRIPT_HEAD.test(l) || (inHead && l.startsWith('> '))
    return !inHead && !NPM_NOISE.test(l)
  })
}

/** How many lines of one failure message a test report keeps. */
const FAILURE_LINES = 12

// -------------------------------------------------------------------------------------- package managers

/**
 * An npm run, exec or install: npm's chatter goes, deprecation warnings become one count, and the full
 * output keeps them. A failed call that leaves nothing else keeps what it printed, since `ok` or a bare
 * count would hide the failure.
 */
function npm(input: { text: string; exitCode: number }): FilterResult {
  const lines = withoutNpm(linesOf(input.text))
  const deprecated = lines.filter(l => /^npm warn deprecated /.test(l)).length
  const kept = lines.filter(l => !/^npm warn deprecated /.test(l) && l.trim() !== '')
  if (kept.length === 0 && input.exitCode !== 0) return cleanup(input.text)
  const tail = deprecated > 0 ? [`(${plural(deprecated, 'deprecation warning')})`] : []
  return { text: [...(kept.length === 0 && tail.length === 0 ? ['ok'] : kept), ...tail].join('\n'), elided: deprecated > 0 }
}

/** A dependency tree: the rows, capped. */
function tree(input: { text: string }): FilterResult {
  const rows = withoutNpm(linesOf(input.text)).filter(l => l.trim() !== '' && !/^Legend:/.test(l))
  const c = capped(rows, CAP_INVENTORY, 'rows')
  return { text: c.lines.join('\n'), elided: c.elided }
}

/**
 * pnpm, bun and yarn installs: progress lines and bars go; what was added and every warning stay. A
 * failed install that leaves nothing else keeps what it printed.
 */
function install(input: { text: string; exitCode: number }): FilterResult {
  const kept = withoutNpm(linesOf(input.text)).filter(l => l.trim() !== '' && !/^(Progress: |Packages: [+-]|[+-]{2,}$|Already up to date|Lockfile is up to date|Resolving dependencies|Resolved, downloaded and extracted|\[\d+(\.\d+)?m?s\] )/.test(l.trim()))
  if (kept.length > 0) return whole(kept)
  return input.exitCode === 0 ? whole(['ok']) : cleanup(input.text)
}

/** pnpm's subcommands: the classifier keeps the subcommand apart from the arguments, so each has its own entry. */
const PNPM: FilterTable = Object.fromEntries([
  ...['list', 'ls', 'outdated', 'why'].map(sub => [`pnpm ${sub}`, { run: tree }]),
  ...['install', 'i', 'add', 'remove', 'rm', 'update', 'up'].map(sub => [`pnpm ${sub}`, { run: install }]),
])

// ------------------------------------------------------------------------------------------- tests

type Assertion = { fullName?: string; title?: string; status?: string; failureMessages?: string[] }
type Suite = { name?: string; status?: string; message?: string; assertionResults?: Assertion[] }
type Report = { numPassedTests?: number; numFailedTests?: number; numPendingTests?: number; numTotalTestSuites?: number; testResults?: Suite[] }

/** The JSON report jest and vitest print, found after any line a script printed before it. */
function reportOf(text: string): Report | undefined {
  const at = text.indexOf('{"num')
  if (at < 0) return undefined
  try {
    return JSON.parse(text.slice(at, text.lastIndexOf('}') + 1)) as Report
  } catch {
    return undefined
  }
}

type Failure = { lines: string[]; cut: boolean }

const nonBlank = (lines: readonly string[]): number => lines.filter(l => l.trim() !== '').length

/** A failure message up to its stack, and the first frame outside node_modules; `cut` when lines were left out. */
function failureLines(message: string): Failure {
  const lines = message.split('\n')
  const stackAt = lines.findIndex(l => /^\s+at /.test(l))
  const head = (stackAt < 0 ? lines : lines.slice(0, stackAt)).slice(0, FAILURE_LINES)
  const frame = lines.slice(Math.max(stackAt, 0)).find(l => /^\s+at /.test(l) && !/node_modules|node:internal|<anonymous>\)?$/.test(l))
  const kept = [...head, ...(frame === undefined ? [] : [frame.trim()])]
  return { lines: kept.map(l => `  ${l}`), cut: nonBlank(kept) < nonBlank(lines) }
}

function withName(name: string, f: Failure): Failure {
  return { lines: [name, ...f.lines], cut: f.cut }
}

function suiteFailures(s: Suite): Failure[] {
  const failed = (s.assertionResults ?? []).filter(a => a.status === 'failed')
  if (failed.length === 0 && s.status === 'failed' && s.message) return [withName(`FAIL ${s.name ?? ''}`, failureLines(s.message))]
  return failed.map(a => withName(`FAIL ${s.name ?? ''} > ${a.fullName ?? a.title ?? ''}`, failureLines((a.failureMessages ?? []).join('\n'))))
}

/** A JSON report as each failed test with its message, and one counting line. */
function fromReport(tool: string, r: Report): FilterResult {
  const failures = (r.testResults ?? []).flatMap(suiteFailures)
  const c = capped(failures.flatMap(f => f.lines), CAP_ERRORS * FAILURE_LINES, 'lines')
  const pending = (r.numPendingTests ?? 0) > 0 ? `, ${r.numPendingTests} skipped` : ''
  const summary = `${tool}: ${r.numPassedTests ?? 0} passed, ${r.numFailedTests ?? 0} failed${pending} (${plural(r.numTotalTestSuites ?? (r.testResults ?? []).length, 'file')})`
  return { text: [...c.lines, summary].join('\n'), elided: c.elided || failures.some(f => f.cut) }
}

/** A test runner's text report: passing lines go; failure blocks and the summary stay. */
function testText(input: { text: string }): FilterResult {
  const lines = withoutNpm(linesOf(input.text))
  const kept = lines.filter(l => !/^\s*(✓|√|\(pass\)|ok \d+|PASS\s)/.test(l) && !/^\s*(RUN\b|Start at\b|Snapshots:|Ran all test suites|Duration\b|Time:)/.test(l.trim()) && !/^bun test v/.test(l))
  return whole(kept.filter((l, i) => l.trim() !== '' || (kept[i - 1] ?? '').trim() !== ''))
}

/** Whether the run printed lines of its own around the JSON report, which only the full output keeps. */
const printsAround = (text: string): boolean =>
  withoutNpm(linesOf(`${text.slice(0, text.indexOf('{"num'))}\n${text.slice(text.lastIndexOf('}') + 1)}`)).some(l => l.trim() !== '')

function tests(tool: string) {
  return (input: { args: string[]; text: string }): FilterResult => {
    const report = reportOf(input.text)
    if (report === undefined) return testText(input)
    const r = fromReport(tool, report)
    return { ...r, elided: r.elided || printsAround(input.text) }
  }
}

// ---------------------------------------------------------------------------------------- compilers

/** `src/a.ts(1,14): error TS2322: Type ...` */
const TSC_LINE = /^(.+?)\((\d+,\d+)\): (?:error|warning) (TS\d+): (.*)$/

/** What a tsc run holds: errors by file, the file the last one belongs to, and the lines that name no file. */
type TscScan = { files: Map<string, string[]>; last: string[] | undefined; other: string[]; count: number }

/** One line: an error in a file, a row that goes on under it, or a line of its own, as `error TS5023: ...` is. */
function tscLine(s: TscScan, line: string): void {
  const m = TSC_LINE.exec(line)
  if (m !== null) {
    const file = m[1] ?? ''
    s.last = s.files.get(file) ?? []
    s.files.set(file, s.last)
    s.last.push(`  (${m[2]}) ${m[3]}: ${m[4]}`)
    s.count += 1
  } else if (s.last !== undefined && /^\s/.test(line)) s.last.push(`  ${line}`)
  else if (line.trim() !== '') {
    s.last = undefined
    s.other.push(line)
    if (/^error TS\d+: /.test(line)) s.count += 1
  }
}

/** tsc's errors grouped by file, below the lines that belong to none. */
function tsc(input: { args: string[]; text: string }): FilterResult {
  if (hasArg(input.args, '--pretty', '--watch', '-w', '--listFiles', '--showConfig')) return cleanup(input.text)
  const s: TscScan = { files: new Map(), last: undefined, other: [], count: 0 }
  for (const line of withoutNpm(linesOf(input.text))) tscLine(s, line)
  if (s.files.size === 0) return cleanup(input.text)
  const c = capped([...s.files].flatMap(([file, errs]) => [file, ...errs]), CAP_ERRORS * 5, 'lines')
  return { text: [...s.other, ...c.lines, `tsc: ${plural(s.count, 'error')} in ${plural(s.files.size, 'file')}`].join('\n'), elided: c.elided }
}

/** eslint's JSON: messages grouped by rule. */
function eslintJson(text: string): Issue[] | undefined {
  const at = text.indexOf('[{"filePath"')
  if (at < 0) return undefined
  try {
    const files = JSON.parse(text.slice(at, text.lastIndexOf(']') + 1)) as { filePath: string; messages: { ruleId: string | null; message: string }[] }[]
    return files.flatMap(f => f.messages.map(m => ({ file: f.filePath, code: m.ruleId ?? 'parse', text: m.message })))
  } catch {
    return undefined
  }
}

/** eslint's stylish text: a file line, then `  1:7  error  message  rule` rows. */
function eslintText(lines: string[]): Issue[] {
  let file = ''
  const issues: Issue[] = []
  for (const line of lines) {
    const row = /^\s+\d+:\d+\s+(error|warning)\s+(.*?)(?:\s{2,}(\S+))?$/.exec(line)
    if (row !== null) issues.push({ file, code: row[3] ?? 'parse', text: row[2] ?? '' })
    else if (/^\S/.test(line) && !/^✖/.test(line)) file = line.trim()
  }
  return issues
}

/**
 * An eslint run grouped by rule. Only a run that printed nothing, or an empty JSON report, says there are no
 * issues: another format, `--version` or `--print-config` also ends with 0 and holds no row this reads.
 */
function eslint(input: { args: string[]; text: string; exitCode: number }): FilterResult {
  const json = eslintJson(input.text)
  const issues = json ?? eslintText(linesOf(input.text))
  if (issues.length > 0) return byRule(issues, 'eslint')
  const clean = input.exitCode === 0 && (json !== undefined || input.text.trim() === '')
  return clean ? whole(['eslint: no issues']) : cleanup(input.text)
}

/** `[warn] src/a.ts` lines as one list of the files prettier would change, below the errors of the files it could not read. */
function prettier(input: { args: string[]; text: string; exitCode: number }): FilterResult {
  const lines = linesOf(input.text)
  const files = lines.map(l => /^\[warn\] (?!Code style issues)(.+)$/.exec(l)?.[1]).filter(f => f !== undefined)
  if (files.length === 0) return input.exitCode === 0 && hasArg(input.args, '--check', '-c') ? whole(['prettier: all files formatted']) : cleanup(input.text)
  const errors = lines.filter(l => l.startsWith('[error] '))
  const c = capped(files.map(f => `  ${f}`), CAP_LIST, 'files')
  return { text: [...errors, `prettier: ${plural(files.length, 'file')} need formatting`, ...c.lines].join('\n'), elided: c.elided }
}

/** A Next.js build: the route table becomes a count, progress lines go. */
function nextBuild(input: { text: string }): FilterResult {
  const lines = withoutNpm(linesOf(input.text))
  const routes = lines.filter(l => /^[┌├└│]\s|^[○ƒ●◐λ]\s/.test(l.trim()))
  const kept = lines.filter(l => !routes.includes(l) && !/^\s*(Collecting page data|Generating static pages|Finalizing page optimization|Collecting build traces|Creating an optimized production build|Linting and checking validity)/.test(l.trim()) && !/^\s*\+ First Load JS shared/.test(l))
  const count = routes.length > 0 ? [`(${plural(routes.length, 'route line')} left out)`] : []
  return { text: [...kept.filter(l => l.trim() !== ''), ...count].join('\n'), elided: routes.length > 0 }
}

/** Prisma's boxes go, and the full output keeps what they say, since one can hold a warning; what it generated or migrated stays. */
function prisma(input: { text: string }): FilterResult {
  const lines = linesOf(input.text).filter(l => !/^[┌│└─╭╮╰╯┐┘\s]*$/.test(l) && !/^(Tip:|Start (by|using)|Environment variables loaded|Prisma schema loaded)/.test(l.trim()))
  const kept = lines.filter(l => !/^\s*[│┃]/.test(l))
  return { text: kept.join('\n'), elided: kept.length < lines.length }
}

/** Deno's download lines go. */
const deno = (input: { text: string }): FilterResult => whole(linesOf(input.text).filter(l => !/^(Download|Check|Compile) /.test(l) && !/ \.\.\. ok \(/.test(l)))

// ---------------------------------------------------------------------------------------------- mocha

/** mocha's summary head: `  13 passing (5ms)`. */
const MOCHA_SUMMARY = /^\s*\d+ passing \(/

/** A stack frame in Node itself or a dependency, which says nothing about the project. */
const FOREIGN_FRAME = /^\s+at .*(\(node:|node:internal|node_modules)/

/**
 * mocha's spec report: the tests above the summary go, since each failure is written again below it,
 * while a line at column 0 there is the project's own console output and stays. Below the summary the
 * counts and every failure stay, without the frames in Node and dependencies. Another reporter is left
 * to the cleanup.
 */
function mocha(input: { args: string[]; text: string }): FilterResult {
  const lines = linesOf(input.text)
  const reporter = input.args.findIndex(a => a === '--reporter' || a === '-R')
  if (!lines.some(l => MOCHA_SUMMARY.test(l)) || (reporter >= 0 && input.args[reporter + 1] !== 'spec')) return cleanup(input.text)
  return { text: collapseBlanks(specReport(lines)).join('\n').trim(), elided: true }
}

/** A spec report's lines without the passing tests: the column-0 output above the summary, then the summary and the failures. */
function specReport(lines: string[]): string[] {
  const at = lines.findIndex(l => MOCHA_SUMMARY.test(l))
  const own = lines.slice(0, at).filter(l => l.trim() !== '' && !/^\s/.test(l))
  return [...own, ...lines.slice(at).filter(l => !FOREIGN_FRAME.test(l))]
}

// -------------------------------------------------------------------------------------------- cypress

/** cypress's own frame: the first-run check, the banners, the boxes, the header of the closing table, the Electron notice. */
const CYPRESS_NOISE = /^(\s*[┌├└│]|=+$|─+$|\s*\((Run Starting|Results|Run Finished)\)$|Opening Cypress|It looks like this is your first time|❯ {2}Verifying|✔ {2}Verified|Warning: The Electron browser is deprecated|Switch to Chrome or another|Read more about supported browsers|\s+Spec\s+Tests\s+Passing)/

type CypressScan = { out: string[]; spec: string[]; name: string; inSpec: boolean }

/** A spec with a failure: its name, then its report without the passing tests. A passing spec only counts in the closing line. */
function closeSpec(s: CypressScan): void {
  s.inSpec = false
  if (s.spec.some(l => /^\s*\d+ failing/.test(l))) s.out.push(`${s.name}:`, ...specReport(s.spec))
}

/** A row of the closing table, `│ ✖  math.cy.js  134ms  9  8  1  -  - │`, or its total line, as columns two spaces apart. */
function closingRow(line: string): string | undefined {
  const row = /^\s*│ (✖.*?)\s*│$/.exec(line)?.[1] ?? (/^\s+(✖|✔)\s+(\d+ of \d+ failed|All specs passed)/.test(line) ? line : undefined)
  return row?.trim().replace(/\s{2,}/g, '  ')
}

function cypressLine(s: CypressScan, line: string): void {
  const running = /^\s*Running:\s+(\S+)/.exec(line)
  if (running !== null) { s.name = running[1] ?? ''; s.spec = []; s.inSpec = true; return }
  if (s.inSpec && /^\s*\(Results\)$/.test(line)) { closeSpec(s); return }
  if (s.inSpec) { s.spec.push(line); return }
  const row = closingRow(line)
  if (row !== undefined) s.out.push(row)
  else if (!CYPRESS_NOISE.test(line) && line.trim() !== '') s.out.push(line)
}

/**
 * `cypress run`: each failed spec with its failures, the failed rows of the closing table and its total
 * line. The banners, the result boxes and the passing specs go.
 */
function cypress(input: { args: string[]; text: string }): FilterResult {
  if (input.args[0] !== 'run') return cleanup(input.text)
  const s: CypressScan = { out: [], spec: [], name: '', inSpec: false }
  for (const line of linesOf(input.text)) cypressLine(s, line)
  if (s.inSpec) s.out.push(...s.spec)
  return { text: collapseBlanks(s.out).join('\n').trim(), elided: true }
}

export const JS: FilterTable = {
  npm: { run: npm },
  'npm run': { run: npm },
  'npm test': { run: npm },
  'npm run-script': { run: npm },
  'npm exec': { run: npm },
  'npm install': { run: npm },
  'npm i': { run: npm },
  'npm ci': { run: npm },
  'npm ls': { run: tree },
  'npm list': { run: tree },
  'npm outdated': { run: tree },
  ...PNPM,
  pnpm: { run: npm },
  'bun install': { run: install },
  'bun add': { run: install },
  'bun remove': { run: install },
  'bun test': { run: tests('bun test') },
  'yarn install': { run: install },
  'yarn add': { run: install },
  jest: { run: tests('jest') },
  vitest: { run: tests('vitest') },
  mocha: { run: mocha },
  cypress: { run: cypress },
  playwright: { run: ({ text }) => testText({ text }) },
  tsc: { run: tsc },
  eslint: { run: eslint },
  prettier: { run: prettier },
  'next build': { run: nextBuild },
  prisma: { run: prisma },
  'deno test': { run: deno },
  'deno lint': { run: deno },
  'deno check': { run: deno },
}
