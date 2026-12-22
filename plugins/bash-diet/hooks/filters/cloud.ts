import { plural } from './blocks'
import { CAP_INVENTORY, CAP_LIST, capped, hasArg, linesOf, optionWords, stripAnsi, whole, type FilterResult, type FilterTable, type OptionSpec } from './common'
import { cleanup } from './generic'
import { pickColumns } from './table'

/** How many log lines a log command keeps: the newest ones, after repeats are folded. */
const LOG_TAIL = 200

/** Options that choose the output format themselves. */
const OWN_FORMAT = ['--format', '-o', '--output', '--quiet', '-q', '--json', '--template']

// -------------------------------------------------------------------------------------------- tables

/** A table command as its chosen columns, capped. */
function columns(wanted: string[], cap = CAP_LIST) {
  return (input: { args: string[]; text: string }): FilterResult => {
    if (hasArg(input.args, ...OWN_FORMAT)) return json(input)
    const t = pickColumns(linesOf(input.text), wanted)
    if (t === undefined) return cleanup(input.text)
    const c = capped(t.rows, cap, 'rows')
    return { text: [`${plural(t.rows.length, 'row')}: ${t.header}`, ...c.lines].join('\n'), elided: c.elided || t.dropped }
  }
}

// ---------------------------------------------------------------------------------------------- json

/** JSON text without the whitespace between its tokens. */
const withoutSpace = (text: string): string => text.replace(/("[^"\\]*(?:\\.[^"\\]*)*")|\s+/g, '$1')

/**
 * JSON printed with indentation, printed again without it. The text is only parsed as a check, because a
 * parsed value prints a long id rounded, `1.10` as `1.1` and a repeated key once. Output that is not one
 * JSON value is left to the cleanup.
 */
export function json(input: { text: string }): FilterResult {
  const text = stripAnsi(input.text).trim()
  if (!/^[[{]/.test(text)) return cleanup(input.text)
  try {
    JSON.parse(text)
    return { text: withoutSpace(text), elided: false }
  } catch {
    return cleanup(input.text)
  }
}

// ---------------------------------------------------------------------------------------------- logs

/** A line with its times, numbers and ids replaced, so two lines that differ only there read as one. */
const shapeOf = (line: string): string =>
  line.replace(/\d{4}-\d\d-\d\d[T ][\d:.,]+(Z|[+-]\d\d:?\d\d)?/g, '<t>').replace(/\b[0-9a-f]{8,}\b/gi, '#').replace(/\d+(\.\d+)?/g, '#')

/**
 * Log lines: runs of the same shape folded into one line with a count, the newest `LOG_TAIL` kept. Lines
 * that differ only in a number still differ (a `200` and a `500`), so the full output keeps a folded run.
 */
export function logs(input: { text: string }): FilterResult {
  const out: string[] = []
  let count = 0
  let folded = false
  const lines = linesOf(input.text)
  for (let i = 0; i < lines.length; i += 1) {
    count += 1
    const next = lines[i + 1]
    if (next !== undefined && shapeOf(next) === shapeOf(lines[i] ?? '')) { folded ||= next !== lines[i]; continue }
    out.push(count > 1 ? `${lines[i]} (×${count} similar)` : (lines[i] ?? ''))
    count = 0
  }
  if (out.length <= LOG_TAIL) return { text: out.join('\n'), elided: folded }
  return { text: [`… ${out.length - LOG_TAIL} earlier lines left out`, ...out.slice(-LOG_TAIL)].join('\n'), elided: true }
}

// --------------------------------------------------------------------------------------------- builds

/** BuildKit's plain progress: step headers and errors stay, cache hits, timings and transfers go. */
function dockerBuild(input: { text: string }): FilterResult {
  const kept = linesOf(input.text).filter(l => !/^#\d+ (DONE|CACHED|sha256:|transferring|resolve |\[internal\])|^#\d+ \d+\.\d+ (?:sha256|extracting|downloading)|^#\d+ \[internal\]|^#\d+ (naming|exporting|writing) /.test(l) && l.trim() !== '' && !/^#\d+ \d+(\.\d+)?s? ?$/.test(l))
  return whole(kept)
}

/** A layer's progress, named by its 12-digit id, or a container that is still waited for. */
const PULL_PROGRESS = /^\s*([0-9a-f]{12}:?\s+(Pulling fs layer|Waiting|Downloading|Download complete|Extracting|Verifying Checksum|Pull complete|Already exists)\b|Container \S+\s+Waiting\s*$)/

/** Pull and up progress: layer lines go; what was created or failed stays, and so does a container's own log. */
const composeOp = (input: { text: string }): FilterResult => whole(linesOf(input.text).filter(l => !PULL_PROGRESS.test(l)))

/** The options of `docker compose` before its subcommand that take a value. */
const COMPOSE_OPTIONS: OptionSpec = { values: ['-f', '--file', '-p', '--project-name', '--profile', '--env-file', '--project-directory', '--ansi', '--progress', '--parallel'] }

/** The subcommands that print pull and container progress. Any other one (`exec`, `run`, `config`) prints lines of its own. */
const COMPOSE_STEPS = new Set(['up', 'pull', 'build', 'create', 'down', 'start', 'stop', 'restart'])

function compose(input: { args: string[]; text: string }): FilterResult {
  const at = optionWords(input.args, COMPOSE_OPTIONS) ?? 0
  const sub = input.args[at] ?? ''
  const own = { text: input.text, args: input.args.slice(at + 1) }
  if (sub === 'logs') return logs(own)
  if (sub === 'ps') return columns(['NAME', 'SERVICE', 'STATUS', 'PORTS'])(own)
  return COMPOSE_STEPS.has(sub) ? composeOp(own) : cleanup(input.text)
}

// ---------------------------------------------------------------------------------------- infrastructure

/** terraform and tofu plans: the refresh lines go, the plan stays. */
const plan = (input: { text: string }): FilterResult =>
  whole(linesOf(input.text).filter(l => !/: (Refreshing state|Reading\.\.\.|Read complete after|Still reading)/.test(l) && !/^(Acquiring|Releasing) state lock/.test(l.trim())))

/** pulumi: the header, the permalink and the duration go. */
const pulumi = (input: { text: string }): FilterResult =>
  whole(linesOf(input.text).filter(l => !/^(View (Live|in Browser)|Previewing update|Updating \(|Duration:|Resources:\s*$|\s*@ (previewing|updating))/.test(l.trim()) && !/^https?:\/\//.test(l.trim())))

/** curl's meter: its two header lines, and a row of numbers, which only counts right under them. */
const METER_HEAD = /^\s*(% Total\s+% Received|Dload\s+Upload)/
const METER_ROW = /^\s*\d+\s+[\d.]+[kMGTP]?\s+\d+\s+[\d.]+[kMGTP]?\s+\d+\s/

/** curl: the progress meter goes; a JSON body is printed again without indentation. */
function curl(input: { text: string }): FilterResult {
  let inMeter = false
  const body = linesOf(input.text).filter(l => {
    inMeter = METER_HEAD.test(l) || (inMeter && METER_ROW.test(l))
    return !inMeter
  })
  return json({ text: body.join('\n') })
}

/** wget's own report: the line it starts with, and its steps and progress dots below that line. */
const WGET_START = /^--\d{4}-\d\d-\d\d [\d:]+--\s/
const WGET_STEP = /^(\s*\d+[KMG]? [.\s]{10,}|(Resolving|Connecting to|HTTP request sent|Length:|Saving to:))/

/** wget: its steps go; the lines above its report are a page it wrote to stdout, which stay as they are. */
function wget(input: { text: string }): FilterResult {
  const lines = linesOf(input.text)
  const at = lines.findIndex(l => WGET_START.test(l))
  if (at < 0) return json(input)
  return json({ text: lines.filter((l, i) => i < at || !WGET_STEP.test(l)).join('\n') })
}

/** `aws s3`: the subcommand is classified apart from the arguments, so `ls` is the first argument; its rows are capped. */
function awsS3(input: { args: string[]; text: string }): FilterResult {
  if (input.args[0] !== 'ls') return json(input)
  const c = capped(linesOf(input.text), CAP_INVENTORY, 'objects')
  return { text: c.lines.join('\n'), elided: c.elided }
}

/** The value of `-o json`, `-ojson`, `--output=json` or `--output json`, or undefined. */
function outputFormat(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? ''
    const joined = /^(?:-o|--output=)(.+)$/.exec(a)?.[1]
    if (joined !== undefined) return joined
    if (a === '-o' || a === '--output') return args[i + 1]
  }
  return undefined
}

/** `kubectl get`: JSON printed again without indentation, a table (also `-o wide`) capped. */
function kubectlGet(input: { args: string[]; text: string }): FilterResult {
  const format = outputFormat(input.args)
  if (format !== undefined && format !== 'wide') return json(input)
  const c = capped(linesOf(input.text), CAP_INVENTORY, 'rows')
  return { text: c.lines.join('\n'), elided: c.elided }
}

export const CLOUD: FilterTable = {
  'docker ps': { run: columns(['NAMES', 'IMAGE', 'STATUS', 'PORTS'], CAP_LIST) },
  'docker images': { run: columns(['IMAGE', 'REPOSITORY', 'TAG', 'DISK USAGE', 'SIZE'], CAP_INVENTORY) },
  'docker image': { run: input => (input.args[0] === 'ls' ? columns(['IMAGE', 'REPOSITORY', 'TAG', 'DISK USAGE', 'SIZE'], CAP_INVENTORY)(input) : cleanup(input.text)) },
  'docker logs': { run: logs },
  'docker build': { run: dockerBuild },
  'docker pull': { run: composeOp },
  'docker inspect': { run: json },
  'docker compose': { run: compose },
  'kubectl get': { run: kubectlGet },
  'kubectl logs': { run: logs },
  'kubectl describe': { run: ({ text }) => cleanup(text) },
  'oc get': { run: kubectlGet },
  'oc logs': { run: logs },
  'aws s3': { run: awsS3 },
  aws: { run: json },
  gcloud: { run: json },
  'terraform plan': { run: plan },
  'terraform apply': { run: plan },
  'tofu plan': { run: plan },
  'tofu apply': { run: plan },
  pulumi: { run: pulumi },
  curl: { run: curl },
  wget: { run: wget },
  'helm list': { run: ({ args, text }) => columns(['NAME', 'NAMESPACE', 'STATUS', 'CHART', 'APP VERSION'])({ args, text }) },
}
