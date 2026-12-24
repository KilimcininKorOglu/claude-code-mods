/** The strings a source text builds: each literal with the values joined into it, in the order they stand. */

export type Lang = 'js' | 'py' | 'php' | 'go' | 'rb' | 'java' | 'kt' | 'cs' | 'rs'

/** A run of literal text, or a value joined between two runs; `at` is its offset in the source. */
export type Part = { text: string; at: number } | { expr: string; at: number }

/** A string with what is joined to it; `isRun` when a call runs it as its only argument, so no parameters go with it. */
export type Built = { parts: Part[]; isRun: boolean }

/** The strings of a source, and the source with its literals and comments blanked out at the same offsets. */
export type Strings = { plain: string; chains: Built[] }

type Source = { text: string; lang: Lang }

/** A comment has neither flag; a literal no value can be read from (a regex, a safe template) is opaque. */
type Token = { start: number; end: number; parts?: Part[]; isOpaque?: true }

type Literal = { start: number; end: number; parts: Part[] }

type Scan = { src: Source; plain: string; literals: Map<number, Literal>; used: Set<number> }

type Chain = { start: number; end: number; parts: Part[] }

/** Where the text of an interpolated literal stops: at a value, an escape or its own end. */
type Body = { stops: RegExp; close: string }

/** Stands for each character of a literal in `Strings.plain`. */
export const LITERAL = '\u0002'

/** An expression longer than this ends its chain, so a hostile file cannot make each literal read the whole rest. */
const MAX_OPERAND = 1000

/** Values nested deeper than this are not read. */
const MAX_DEPTH = 20

/** A literal that never ends is read as code again; a file with more of them is read up to the last one. */
const MAX_UNTERMINATED = 20

const SLASHES = String.raw`\/\/[^\n]*`
const BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|$)`
const DOUBLE = String.raw`"(?:[^"\\\n]|\\[\s\S])*"`
const SINGLE = String.raw`'(?:[^'\\\n]|\\[\s\S])*'`
const DOUBLE_LINES = String.raw`"(?:[^"\\]|\\[\s\S])*"`
const SINGLE_LINES = String.raw`'(?:[^'\\]|\\[\s\S])*'`
const TRIPLE = String.raw`"""(?:[^"\\]|\\[\s\S]|"(?!""))*"""`
const TRIPLE_SINGLE = String.raw`'''(?:[^'\\]|\\[\s\S]|'(?!''))*'''`
/** One character between quotes, so a Rust lifetime (`'a`) opens nothing. */
const CHAR = String.raw`'(?:[^'\\\n]|\\[^\n][^'\n]*)'`

const opens = (...forms: string[]): RegExp => new RegExp(['[{}]', ...forms].join('|'), 'g')

/** What can start a comment or a literal; a form without values matches whole, an interpolated one its opening alone. */
const OPEN: Record<Lang, RegExp> = {
  js: opens(SLASHES, BLOCK, DOUBLE, SINGLE, '`', String.raw`\/`),
  py: opens(String.raw`#[^\n]*`, String.raw`(?<!\w)(?:[fF][rR]?|[rR][fF])(?:"""|'''|"|')`, String.raw`(?:(?<!\w)[rRbBuU]{1,2})?(?:${TRIPLE}|${TRIPLE_SINGLE}|${DOUBLE}|${SINGLE})`),
  // What stands between `?>` and the next `<?php` is a page, not code.
  php: opens(String.raw`(?:\/\/|#(?!\[))(?:(?!\?>)[^\n])*`, BLOCK, String.raw`\?>[\s\S]*?(?:<\?(?:php\b|=)|$)`, String.raw`<<<[ \t]*(["']?)(\w+)\1\r?\n`, SINGLE_LINES, '"'),
  go: opens(SLASHES, BLOCK, DOUBLE, '`[^`]*`', CHAR),
  rb: opens(String.raw`#[^\n]*`, String.raw`<<[~-]?(["']?)([A-Z_]\w*)\1`, SINGLE_LINES, '"'),
  java: opens(SLASHES, BLOCK, TRIPLE, DOUBLE, CHAR),
  kt: opens(SLASHES, BLOCK, '"""', '"', CHAR),
  cs: opens(SLASHES, BLOCK, String.raw`\$"""|\$@"|@\$"|\$"`, TRIPLE, '@"(?:[^"]|"")*"', DOUBLE, CHAR),
  rs: opens(SLASHES, BLOCK, String.raw`(?<!\w)b?r(#*)"[\s\S]*?"\1`, DOUBLE_LINES, CHAR),
}

const COMMENT = /^(?:\/[/*]|#|\?>)/

const PHP_VALUES = String.raw`\\[\s\S]|\{(?=\$)|\$\{|\$[A-Za-z_]\w*(?:->\w+|\[[^\]"\n]*\])?`
const KT_VALUES = String.raw`\$\{|\$[A-Za-z_]\w*`
const RB_VALUES = String.raw`\\[\s\S]|#\{`

const body = (close: string, stops: string): Body => ({ close, stops: new RegExp(`${close}|${stops}`, 'g') })

const JS_TEMPLATE = body('`', String.raw`\\[\s\S]|\$\{`)

const KT_BODIES: Record<string, Body> = {
  '"""': body('"""', KT_VALUES),
  '"': body('"', String.raw`\n|\\[\s\S]|${KT_VALUES}`),
}

const CS_BODIES: Record<string, Body> = {
  '$"""': body('"""', String.raw`\{\{|\{`),
  '$"': body('"', String.raw`\n|\\[\s\S]|\{\{|\{`),
  '$@"': { close: '"', stops: /""|"|\{\{|\{/g },
  '@$"': { close: '"', stops: /""|"|\{\{|\{/g },
}

/** An f-string's body; one between single quotes ends with its line. */
function pyBody(opening: string): Body | undefined {
  const m = /^[fFrR]*[fF][rR]?("""|'''|"|')$/.exec(opening)
  const quote = m?.[1]
  if (quote === undefined) return undefined
  return body(quote, String.raw`${quote.length === 1 ? String.raw`\n|` : ''}\\[\s\S]|\{\{|\{`)
}

/** A PHP or Ruby heredoc ends at its label on a line of its own; a label in single quotes reads no value. */
function heredoc(label: string, quote: string | undefined, values: string): Body {
  return { close: label, stops: new RegExp(String.raw`\n[ \t]*${label}\b${quote === "'" ? '' : `|${values}`}`, 'g') }
}

const PHP_STRING = body('"', PHP_VALUES)
const RB_STRING = body('"', RB_VALUES)

const BODY_OF: Partial<Record<Lang, (m: RegExpExecArray) => Body | undefined>> = {
  js: m => (m[0] === '`' ? JS_TEMPLATE : undefined),
  py: m => pyBody(m[0]),
  php: m => (m[2] === undefined ? (m[0] === '"' ? PHP_STRING : undefined) : heredoc(m[2], m[1], PHP_VALUES)),
  rb: m => (m[2] === undefined ? (m[0] === '"' ? RB_STRING : undefined) : heredoc(m[2], m[1], RB_VALUES)),
  kt: m => KT_BODIES[m[0]],
  cs: m => CS_BODIES[m[0]],
}

/** The first match of a global expression at or after `from`. */
function next(re: RegExp, text: string, from: number): RegExpExecArray | undefined {
  re.lastIndex = from
  return re.exec(text) ?? undefined
}

/** The last name of a template tag that makes the values parameters: sql`...`, sql<User[]>`...`, Prisma.sql`...`, prisma.$queryRaw`...`. */
const SAFE_TAG = /(?:^|[^\w$])(?:sql|SQL|\$queryRaw|\$executeRaw)$/

/** The type arguments between a tag and its template: `<User[]>`, `<Map<string, User>>`. */
const TYPE_ARGUMENTS = /<[^<>`]*(?:<[^<>`]*>[^<>`]*)*>$/

function isSafeTag(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 200), at)
  return SAFE_TAG.test(before.endsWith('>') ? before.replace(TYPE_ARGUMENTS, '') : before)
}

/** What stands before a `/` that starts a regular expression and not a division. */
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{;+\-*%~^>\n]|\b(?:return|typeof|case|in|of|do|else|void|delete))[ \t]*$/

/** Its length is bounded, because a long line of `/[` would be read to its end at each one. */
const REGEX = /\/(?![*/])(?:[^/\\\n[]|\\[^\n]|\[(?:[^\]\\\n]|\\[^\n]){0,200}\]){1,500}\/[a-z]*/y

function regexAt(text: string, at: number): Token | undefined {
  if (!BEFORE_REGEX.test(text.slice(Math.max(0, at - 40), at))) return undefined
  const m = next(REGEX, text, at)
  return m === undefined ? undefined : { start: at, end: at + m[0].length, isOpaque: true }
}

/** A literal without values: its text stands between the opening (a prefix, then quotes) and as many characters. */
function plainLiteral(whole: string, start: number): Token {
  const opening = /^[\w@]*#*(?:"""|'''|["'`])/.exec(whole)?.[0] ?? ''
  const closing = opening.replace(/^[\w@]*/, '').length
  return { start, end: start + whole.length, parts: [{ text: whole.slice(opening.length, whole.length - closing), at: start + opening.length }] }
}

function interpolated(src: Source, m: RegExpExecArray, form: Body, depth: number): Token | undefined {
  const read = readBody(src, m.index + m[0].length, form, depth)
  if (read === undefined) return undefined
  const token: Token = { start: m.index, end: read.end }
  return src.lang === 'js' && isSafeTag(src.text, m.index) ? { ...token, isOpaque: true } : { ...token, parts: read.parts }
}

/** The comment or literal that starts at a match of `OPEN`; undefined for a division, or a literal that never ends. */
function tokenAt(src: Source, m: RegExpExecArray, depth: number): Token | undefined {
  if (COMMENT.test(m[0])) return { start: m.index, end: m.index + m[0].length }
  if (m[0] === '/') return regexAt(src.text, m.index)
  const form = BODY_OF[src.lang]?.(m)
  return form === undefined ? plainLiteral(m[0], m.index) : interpolated(src, m, form, depth)
}

/**
 * The offset of the `}` that ends the value which starts at `from`. A literal in it that never ends leaves the
 * value without an end too: reading on after it would read the rest of the file again at each level.
 */
function valueEnd(src: Source, from: number, depth: number): number | undefined {
  let open = 1
  let at = from
  while (depth < MAX_DEPTH) {
    const m = next(OPEN[src.lang], src.text, at)
    if (m === undefined) return undefined
    at = m.index + m[0].length
    if (m[0] === '{') open++
    else if (m[0] === '}') open--
    else at = literalEnd(src, m, depth + 1) ?? Infinity
    if (open === 0) return m.index
  }
  return undefined
}

/** Where the comment or literal at a match ends, a division right after itself; undefined for one that never ends. */
function literalEnd(src: Source, m: RegExpExecArray, depth: number): number | undefined {
  return tokenAt(src, m, depth)?.end ?? (m[0] === '/' ? m.index + 1 : undefined)
}

const isEscape = (stop: string): boolean => /^(?:\\|\{\{|"")/.test(stop)

/** The value at a stop: a bare `$name`, or the expression up to its `}`; `end` is where the text goes on. */
function valueAt(src: Source, m: RegExpExecArray, depth: number): { part: Part; end: number } | undefined {
  const after = m.index + m[0].length
  if (!m[0].endsWith('{')) return { part: { expr: m[0], at: m.index }, end: after }
  const end = valueEnd(src, after, depth)
  return end === undefined ? undefined : { part: valuePart(src.text, after, end), end: end + 1 }
}

function valuePart(text: string, from: number, to: number): Part {
  const raw = text.slice(from, to)
  return { expr: raw.trim(), at: from + raw.length - raw.trimStart().length }
}

/** The parts of an interpolated literal from after its opening; undefined when it does not end. */
function readBody(src: Source, from: number, form: Body, depth: number): { end: number; parts: Part[] } | undefined {
  const parts: Part[] = []
  let textFrom = from
  let at = from
  for (;;) {
    const m = next(form.stops, src.text, at)
    if (m === undefined || m[0] === '\n') return undefined
    at = m.index + m[0].length
    if (m[0].trim() === form.close) return { end: at, parts: [...parts, { text: src.text.slice(textFrom, m.index), at: textFrom }] }
    if (isEscape(m[0])) continue
    const value = valueAt(src, m, depth)
    if (value === undefined) return undefined
    parts.push({ text: src.text.slice(textFrom, m.index), at: textFrom }, value.part)
    at = value.end
    textFrom = at
  }
}

/** Where the code starts: a PHP file opens as a page, and a fragment of one is code from its first character. */
function codeStart(src: Source): number {
  if (src.lang !== 'php') return 0
  const m = /<\?(?:php\b|=)/.exec(src.text)
  return m === null ? 0 : m.index + m[0].length
}

function tokensOf(src: Source): Token[] {
  const tokens: Token[] = []
  let at = codeStart(src)
  let unterminated = 0
  while (unterminated <= MAX_UNTERMINATED) {
    const m = next(OPEN[src.lang], src.text, at)
    if (m === undefined) break
    at = m.index + m[0].length
    if (m[0] === '{' || m[0] === '}') continue
    const token = tokenAt(src, m, 0)
    if (token !== undefined) {
      tokens.push(token)
      at = Math.max(at, token.end)
    } else if (m[0] !== '/') unterminated++
  }
  return tokens
}

function blanked(text: string, tokens: Token[]): string {
  const out: string[] = []
  let at = 0
  for (const t of tokens) {
    out.push(text.slice(at, t.start), (t.parts !== undefined || t.isOpaque === true ? LITERAL : ' ').repeat(t.end - t.start))
    at = t.end
  }
  return [...out, text.slice(at)].join('')
}

/** Blanks between two operands; a backslash ends a line that goes on. */
const GAP = String.raw`(?:\s|\\\r?\n)*`

const joiner = (lang: Lang): string => (lang === 'php' ? String.raw`\.(?![\d=.])` : String.raw`\+(?![+=])`)

const sticky = (source: string): RegExp => new RegExp(source, 'y')

const JOIN = { php: sticky(`${GAP}${joiner('php')}${GAP}`), other: sticky(`${GAP}${joiner('js')}${GAP}`) }
const STOP = { php: new RegExp(String.raw`[([{)\]},;?:=<>&|\n]|${joiner('php')}`, 'g'), other: new RegExp(String.raw`[([{)\]},;?:=<>&|\n]|${joiner('js')}`, 'g') }

const family = (lang: Lang): 'php' | 'other' => (lang === 'php' ? 'php' : 'other')

/** What lets an operand go on past a character that would end it: `a?.b`, `A::b`, `$a->b`, a call on the next line. */
const GOES_ON = /(?:\?\??->|\?\.|::|\n\s*(?:\?\.|\.|->))/y

/** The offset an operand that starts at `from` ends at: the first joiner, separator or closing bracket outside its own brackets. */
function operandEnd(scan: Scan, from: number): number {
  const { plain, src } = scan
  const limit = Math.min(plain.length, from + MAX_OPERAND)
  let depth = 0
  let at = from
  for (;;) {
    const m = next(STOP[family(src.lang)], plain, at)
    if (m === undefined || m.index >= limit) return limit
    at = m.index + 1
    if ('([{'.includes(m[0])) depth++
    else if (')]}'.includes(m[0])) depth--
    if (depth < 0) return m.index
    if (depth > 0 || ')]}'.includes(m[0])) continue
    const on = passedAt(scan, m)
    if (on === undefined) return m.index
    at = on
  }
}

/** Where the operand goes on after a character that does not end it. */
function passedAt({ plain, src }: Scan, m: RegExpExecArray): number | undefined {
  const goesOn = next(GOES_ON, plain, m.index)
  // On the next line PHP's `.` joins, where another language's calls.
  if (goesOn !== undefined && !(src.lang === 'php' && goesOn[0].endsWith('.'))) return m.index + goesOn[0].length
  return m[0] === '>' && plain[m.index - 1] === '-' ? m.index + 1 : undefined
}

/** The arguments of a call from after its `(` or its first argument, and the offset after its `)`. */
function argumentsFrom({ plain, src }: Scan, from: number): { args: string[]; end: number } {
  const args: string[] = []
  const limit = Math.min(plain.length, from + MAX_OPERAND)
  const re = /[([{)\]},]/g
  let depth = 0
  let start = from
  for (let m = next(re, plain, from); m !== undefined && m.index < limit; m = next(re, plain, m.index + 1)) {
    if ('([{'.includes(m[0])) depth++
    else if (m[0] !== ',') depth--
    if (depth > 0 || (depth === 0 && m[0] !== ',')) continue
    args.push(src.text.slice(start, m.index).trim())
    start = m.index + 1
    if (depth < 0) return { args, end: start }
  }
  return { args, end: limit }
}

const PERCENT = /%%|%(?:\((\w+)\))?(?:\d+\$)?[-+ #0]*\d*(?:\.\d+)?[a-zA-Z]/g
const BRACES = /\{\{|\}\}|\{([^{}\n]*)\}/g

/** The value a placeholder takes: the one it names, the one at its number, or the next. */
function argumentOf(name: string | undefined, args: string[], index: number): string {
  const key = (name ?? '').replace(/[:!].*$/s, '')
  if (/^\d+$/.test(key)) return args[Number(key)] ?? ''
  return key === '' ? (args[index] ?? '') : key
}

/** The parts of a format string with a value at each of its placeholders. */
function formatted(parts: Part[], placeholder: RegExp, args: string[]): Part[] {
  const out: Part[] = []
  let index = 0
  for (const part of parts) {
    if ('expr' in part) {
      out.push(part)
      continue
    }
    let from = 0
    for (const m of part.text.matchAll(placeholder)) {
      if (m[0] === '%%' || m[0] === '{{' || m[0] === '}}') continue
      out.push({ text: part.text.slice(from, m.index), at: part.at + from }, { expr: argumentOf(m[1], args, index), at: part.at + m.index })
      from = m.index + m[0].length
      index++
    }
    out.push({ text: part.text.slice(from), at: part.at + from })
  }
  return out
}

function take(scan: Scan, chain: Chain, literal: Literal): true {
  scan.used.add(literal.start)
  chain.parts.push(...literal.parts)
  chain.end = literal.end
  return true
}

/** A call that gives the same text back: Rust's `"a".to_string() + b`, Kotlin's `"""...""".trimIndent()`. */
const SAME_TEXT = /\s*\.\s*(?:to_string|to_owned|into|trim|trimIndent|trimMargin|strip|squish)\(\)/y

function sameText(scan: Scan, chain: Chain): boolean {
  const m = next(SAME_TEXT, scan.plain, chain.end)
  if (m === undefined) return false
  chain.end += m[0].length
  return true
}

const BLANKS = sticky(GAP)

/** Python joins two literals that stand side by side. */
function adjacent(scan: Scan, chain: Chain): boolean {
  if (scan.src.lang !== 'py') return false
  const literal = scan.literals.get(chain.end + (next(BLANKS, scan.plain, chain.end)?.[0].length ?? 0))
  return literal !== undefined && take(scan, chain, literal)
}

function joined(scan: Scan, chain: Chain): boolean {
  const m = next(JOIN[family(scan.src.lang)], scan.plain, chain.end)
  if (m === undefined) return false
  const from = chain.end + m[0].length
  const literal = scan.literals.get(from)
  if (literal !== undefined) return take(scan, chain, literal)
  const end = operandEnd(scan, from)
  if (end <= from) return false
  chain.parts.push(valuePart(scan.src.text, from, end))
  chain.end = end
  return true
}

const FORMAT_METHOD = /\s*\.\s*format(?:ted)?\(/y

function formatMethod(scan: Scan, chain: Chain): boolean {
  const m = next(FORMAT_METHOD, scan.plain, chain.end)
  if (m === undefined) return false
  const { args, end } = argumentsFrom(scan, chain.end + m[0].length)
  chain.parts = formatted(chain.parts, scan.src.lang === 'py' ? BRACES : PERCENT, args)
  chain.end = end
  return true
}

const FORMAT_OPERATOR = sticky(`${GAP}%(?!=)${GAP}`)

/** Python's and Ruby's `"..." % value` and `"..." % (a, b)`. */
function formatOperator(scan: Scan, chain: Chain): boolean {
  if (scan.src.lang !== 'py' && scan.src.lang !== 'rb') return false
  const m = next(FORMAT_OPERATOR, scan.plain, chain.end)
  if (m === undefined) return false
  const from = chain.end + m[0].length
  const end = operandEnd(scan, from)
  const isList = '(['.includes(scan.plain[from] ?? ' ')
  chain.parts = formatted(chain.parts, PERCENT, isList ? argumentsFrom(scan, from + 1).args : [scan.src.text.slice(from, end).trim()])
  chain.end = Math.max(end, from)
  return true
}

/** An opening bracket that groups and calls nothing; the one after `query<User[]>` calls, the one after `=>` groups. */
const GROUP = /(?<![\w)\]!]|[^=]>)\(\s*$/

function grouped(scan: Scan, chain: Chain): boolean {
  const before = scan.plain.slice(Math.max(0, chain.start - 60), chain.start)
  const open = GROUP.exec(before)
  const close = next(/\s*\)/y, scan.plain, chain.end)
  if (open === null || close === undefined) return false
  chain.start -= before.length - open.index
  chain.end += close[0].length
  return true
}

const STEPS = [sameText, adjacent, joined, formatMethod, formatOperator, grouped]

/** A call whose first argument is a format string, with percent signs or with braces. */
const FORMAT_CALL = /\b(?:(?:v?sprintf|Sprintf|String\.format)|(string\.Format|String\.Format|format!))\s*\(\s*$/

/** A call that runs a query: `query(`, `exec(`, `execute(`, `executeQuery(`, `query<User[]>(`. */
const RUN_CALL = /\b(?:query|exec)\w*(?:<[^()]*>)?\(\s*$/i

/** The end of a call whose only argument was read, unless its parameters are bound after it: `.all(id)`, `.bind(id)`. */
const ONLY_ARGUMENT = /\s*(?:,\s*)?\)(?!\s*\.\s*(?:all|get|run|values|iterate|bind)\(\s*[^)\s])/y

function isRunAlone({ plain }: Scan, { start, end }: Chain): boolean {
  return RUN_CALL.test(plain.slice(Math.max(0, start - 60), start)) && next(ONLY_ARGUMENT, plain, end) !== undefined
}

/** The string that starts at a literal, with what is joined to it after it. */
function chainFrom(scan: Scan, literal: Literal): Built {
  const chain: Chain = { start: literal.start, end: literal.end, parts: [...literal.parts] }
  while (STEPS.some(step => step(scan, chain)));
  const call = FORMAT_CALL.exec(scan.plain.slice(Math.max(0, literal.start - 60), literal.start))
  if (call === null) return { parts: chain.parts, isRun: isRunAlone(scan, chain) }
  // The first argument is the format string itself.
  const { args } = argumentsFrom(scan, chain.end)
  return { parts: formatted(chain.parts, call[1] === undefined ? PERCENT : BRACES, args.slice(1)), isRun: false }
}

/** Every string a source text builds, a joined one once. */
export function stringsOf(text: string, lang: Lang): Strings {
  const src: Source = { text, lang }
  const tokens = tokensOf(src)
  const literals = tokens.filter((t): t is Literal => t.parts !== undefined)
  const scan: Scan = { src, plain: blanked(text, tokens), literals: new Map(literals.map(l => [l.start, l])), used: new Set() }
  const chains = literals.flatMap(l => (scan.used.has(l.start) ? [] : [chainFrom(scan, l)]))
  return { plain: scan.plain, chains }
}
