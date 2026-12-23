/** Which desktop notification goes out for which moment of a session, and the command that shows it. */

/** The moments the mod can report; each is turned on and off on its own. */
export const EVENTS = ['ask', 'plan', 'permission', 'stop'] as const
export type Event = (typeof EVENTS)[number]

/** The events of the versions before `permission`. */
const OLDER_EVENTS = ['ask', 'plan', 'stop'] as const

/**
 * Each event's setting from what the store holds: on, unless it was turned off. A person who turned every
 * older event off turned the mod off, so while they set nothing for `permission` it stays off with them.
 */
export function settingsOf(stored: Partial<Record<Event, unknown>>): Record<Event, boolean> {
  const isAllOff = OLDER_EVENTS.every(ev => stored[ev] === false)
  const permission = stored.permission === undefined ? !isAllOff : stored.permission !== false
  return { ask: stored.ask !== false, plan: stored.plan !== false, permission, stop: stored.stop !== false }
}

/** The desktop the notification is shown on; each has its own command. */
export type Platform = 'darwin' | 'linux' | 'windows'

/** A desktop that was read: its platform, or `none` where the mod has no notification command. */
export type Desktop = Platform | 'none'

export const NO_COMMAND_TEXT = 'no notification command on this system; nothing is sent'

/** One notification: a title, a body and a small line under the title. */
export type Notice = { title: string; message: string; subtitle: string }

/** A failed turn names the first line of its error, cut to this many characters. */
export const SUMMARY_MAX_CHARS = 60

const SUBTITLE = 'Claude Code'

/** What each event is, as the status and the usage name it. */
const EVENT_TEXT: Record<Event, string> = {
  ask: 'a question waits for your answer',
  plan: 'a plan waits for your approval',
  permission: 'a tool call waits for your permission',
  stop: 'a turn ended or failed',
}

export const USAGE = 'expects nothing (the status), or ask, plan, permission or stop followed by on or off'

/**
 * The platform `uname -s` names, with the Windows `OS` variable read first, because Windows has no uname.
 * Undefined for a system the mod has no notification command for.
 */
export function platformOf(osVar: string | undefined, uname: string | undefined): Platform | undefined {
  if (osVar === 'Windows_NT') return 'windows'
  const name = uname?.trim()
  if (name === 'Darwin') return 'darwin'
  if (name === 'Linux') return 'linux'
  return undefined
}

/** A string for an AppleScript double-quoted literal. */
export function escapeApplescript(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64(bytes: readonly number[]): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = bytes.slice(i, i + 3)
    const n = (a << 16) | (b << 8) | c
    const left = bytes.length - i
    out += BASE64.charAt((n >> 18) & 63) + BASE64.charAt((n >> 12) & 63) + (left > 1 ? BASE64.charAt((n >> 6) & 63) : '=') + (left > 2 ? BASE64.charAt(n & 63) : '=')
  }
  return out
}

/**
 * A text as base64 of its UTF-16LE bytes: what `[Text.Encoding]::Unicode` decodes and what
 * `powershell.exe -EncodedCommand` takes. The base64 alphabet holds no quote character, so a text
 * passed this way cannot end a PowerShell string literal, whichever of its five single quotes
 * (`'` and U+2018 to U+201B) the text holds.
 */
export function utf16Base64(s: string): string {
  const bytes: number[] = []
  for (let i = 0; i < s.length; i++) {
    const unit = s.charCodeAt(i)
    bytes.push(unit & 0xff, unit >> 8)
  }
  return base64(bytes)
}

/** A PowerShell expression that decodes a text the script itself never holds as a literal. */
const decoded = (s: string): string => `[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${utf16Base64(s)}'))`

function windowsScript(n: Notice): string {
  return (
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null; ' +
    '$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); ' +
    "$t = $x.GetElementsByTagName('text'); " +
    `$t.Item(0).AppendChild($x.CreateTextNode(${decoded(n.title)})) > $null; ` +
    `$t.Item(1).AppendChild($x.CreateTextNode(${decoded(`${n.subtitle} - ${n.message}`)})) > $null; ` +
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe')" +
    '.Show([Windows.UI.Notifications.ToastNotification]::new($x))'
  )
}

/**
 * The command that shows one notification and returns at once: `osascript` on macOS, `notify-send` on
 * Linux, which has no subtitle and takes it into the body, and a PowerShell toast on Windows, which never
 * waits on a click.
 */
export function argvFor(platform: Platform, notice: Notice): string[] {
  // An argv entry holds no NUL, and an error text can carry one or a terminal's colour codes.
  const n = { ...notice, message: notice.message.replace(/\p{Cc}+/gu, ' ') }
  if (platform === 'darwin') {
    return ['osascript', '-e', `display notification "${escapeApplescript(n.message)}" with title "${escapeApplescript(n.title)}" subtitle "${escapeApplescript(n.subtitle)}"`]
  }
  if (platform === 'linux') return ['notify-send', n.title, `${n.subtitle}\n${n.message}`]
  // -EncodedCommand takes the script as base64, so no command-line quoting applies to it either.
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', utf16Base64(windowsScript(n))]
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * The first `count` characters of `text` as the screen draws them: a flag, a joined emoji or a letter
 * with a separate accent is one, so a cut never splits one. It reads no further than it keeps.
 */
function headOf(text: string, count: number): string {
  let seen = 0
  for (const { index } of GRAPHEMES.segment(text)) {
    if (seen === count) return text.slice(0, index)
    seen++
  }
  return text
}

/** The first line of a text with its markdown marks taken off, cut to SUMMARY_MAX_CHARS; '' for none. */
export function summarize(text: unknown): string {
  if (typeof text !== 'string') return ''
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^[#*\->| ]+/, '').trim().split(/\s+/).join(' ')
    if (line === '') continue
    return headOf(line, SUMMARY_MAX_CHARS) === line ? line : `${headOf(line, SUMMARY_MAX_CHARS - 1)}…`
  }
  return ''
}

/** The notification of a question the model put to the person. */
export function askNotice(project: string): Notice {
  return { title: 'Question awaiting your answer', message: project, subtitle: SUBTITLE }
}

/** The notification of a plan put up for approval. */
export function planNotice(project: string): Notice {
  return { title: 'Plan awaiting your approval', message: project, subtitle: SUBTITLE }
}

/** The notification of a tool call that waits at the permission prompt. */
export function permissionNotice(project: string): Notice {
  return { title: 'Tool call awaiting your permission', message: project, subtitle: SUBTITLE }
}

/** The notification of a turn that ended with an answer. */
export function stopNotice(project: string): Notice {
  return { title: 'Turn finished', message: project, subtitle: SUBTITLE }
}

/** The notification of a turn an API error ended: the error's first line, else the turn's last words. */
export function failNotice(project: string, error: unknown, lastMessage: unknown): Notice {
  const summary = summarize(error) || summarize(lastMessage)
  return { title: 'Turn failed', message: summary === '' ? project : `${project}: ${summary}`, subtitle: SUBTITLE }
}

/** The project name: the primary repository in a worktree too, else the git root, else the directory. */
export function projectNameOf(commonDir: string, top: string, cwd: string): string {
  const parts = commonDir.replace(/\/+$/, '').split('/')
  const last = parts.at(-1)
  if (last === '.git') return parts.at(-2) ?? cwd
  if (parts.at(-2) === 'worktrees' && parts.at(-3) === '.git') return parts.at(-4) ?? cwd
  return (top === '' ? cwd : top).replace(/\/+$/, '').split('/').at(-1) ?? cwd
}

/** What the status says of the desktop; undefined is one that could not be read. */
function desktopText(desktop: Desktop | undefined): string {
  if (desktop === undefined) return 'the desktop could not be read; the next notification reads it again'
  return desktop === 'none' ? NO_COMMAND_TEXT : `notifications on ${desktop}`
}

/** The `/desk-notify` status: the desktop and each event with its setting. */
export function statusText(desktop: Desktop | undefined, on: Record<Event, boolean>): string {
  return [desktopText(desktop),...EVENTS.map(ev => `${ev} ${on[ev] ? 'on' : 'off'}: ${EVENT_TEXT[ev]}`)].join('\n')
}

/** The event and setting a `/desk-notify <event> on|off` argument names, or undefined when it names none. */
export function settingOf(args: string): { event: Event; on: boolean } | undefined {
  const [word = '', value = '', ...rest] = args.trim().split(/\s+/)
  const event = EVENTS.find(ev => ev === word)
  if (event === undefined || rest.length > 0 || (value !== 'on' && value !== 'off')) return undefined
  return { event, on: value === 'on' }
}
