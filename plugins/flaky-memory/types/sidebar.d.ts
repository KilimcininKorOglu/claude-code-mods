/**
 * `$.sidebar`, added by the sidebar plugin: one shared pane every other mod writes into.
 *
 * `set` answers whether the section was taken: `false` means the sidebar is closed (or the plugin is
 * not installed, where the call throws), so the caller keeps its own way of showing the same finding.
 */

/** How a line or a part of one is coloured: `ok` green, `warn` yellow, `error` red, `dim` faint, `info` blue. */
export type SidebarKind = 'ok' | 'warn' | 'error' | 'dim' | 'info'

/** A piece of a line in its own colour; a part without `kind` takes the line's. */
export type SidebarPart = { text: string; kind?: SidebarKind }

/**
 * One line of a section; `kind` colours it. `parts`, when given, colour pieces of the line instead, and
 * their texts joined are the line the pane draws. `text` still holds the whole line, because a sidebar
 * older than 0.11.0 draws `text` alone.
 *
 * `button`, when given, makes the line one pressable item: the pane draws `[ <label> ]` in front of
 * the line, the line keeps its colours, and pressing any part of it runs the button's command. The
 * line is cut to one row, and a stream entry draws no button. A sidebar older than the field draws the
 * line without it, so a mod that must stay usable there sends the same action another way too.
 */
export type SidebarLine = { text: string; kind?: SidebarKind; parts?: readonly SidebarPart[]; button?: SidebarButton }

/** A button under a section: pressing it runs the slash command `/<command> <args>`. */
export type SidebarButton = { label: string; command: string; args?: string }

/**
 * How long a section stays.
 *
 * - `session`: it stands at the top of the pane until the mod replaces or clears it.
 * - `stream`: it joins the stream under the standing sections, newest first, and stays there until
 *   newer entries push it off the pane's last row. A second `set` with the same key adds an entry
 *   rather than replacing one, so the stream reads as a log.
 * - `turn`: it goes when the turn ends.
 */
export type SidebarUntil = 'turn' | 'session' | 'stream'

export type SidebarSection = {
  /** The mod writing it, drawn in front of the title. */
  consumer: string
  /** Names the section inside that mod; a second `set` with the same key replaces it, except in the stream. */
  key: string
  title: string
  lines: readonly SidebarLine[]
  buttons?: readonly SidebarButton[]
  until: SidebarUntil
  /** Lower comes first; 100 when absent. */
  order?: number
}

export type Sidebar = {
  /** Writes the section and draws it. `false`: the sidebar is closed and nothing was kept. */
  set(section: SidebarSection): Promise<boolean>
  /**
   * Drops one section, and every stream entry of that key. A key this window does not hold writes a
   * cleared line only while the project's log still holds a live entry of it, such as one another
   * window wrote; otherwise it is left alone.
   */
  clear(input: { consumer: string; key: string }): Promise<void>
  /** Whether the pane is open now. */
  isOpen(): Promise<boolean>
}

declare module 'claude-code' {
  interface EngineInterface {
    sidebar: Sidebar
  }
}
