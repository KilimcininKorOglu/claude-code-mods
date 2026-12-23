'use strict'

// Every note field is treated as data: text reaches the page only through textContent, never innerHTML.

// The form takes no anchor, so the kinds that need one (file_note, symbol_note, command_note) are left out.
const KINDS = [
  'fact', 'decision', 'convention', 'preference', 'warning', 'anti_pattern', 'workflow',
  'bug_root_cause', 'tool_outcome', 'error_pattern', 'security_signal', 'fleet_convention',
]

// `view` numbers each load of the list, so an answer that comes after a newer load began is dropped.
const state = { project: null, view: 0 }

const el = id => document.getElementById(id)
const setStatus = (text, isError) => {
  const node = el('status')
  node.textContent = text
  node.className = isError ? 'status error' : 'status'
}

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  })
  let reply = null
  try {
    reply = await res.json()
  } catch {
    throw new Error(`${path}: HTTP ${res.status}`)
  }
  if (!res.ok || !reply.ok) throw new Error(reply && reply.error ? reply.error : `${path}: HTTP ${res.status}`)
  return reply.value
}

function fillKinds(select) {
  for (const kind of KINDS) {
    const option = document.createElement('option')
    option.value = kind
    option.textContent = kind
    select.appendChild(option)
  }
}

function projectItem(ref) {
  const li = document.createElement('li')
  const button = document.createElement('button')
  const name = document.createElement('span')
  name.textContent = ref.name || ref.key
  const key = document.createElement('span')
  key.className = 'key'
  key.textContent = ref.key
  button.append(name, key)
  button.addEventListener('click', () => selectProject(ref, button))
  li.appendChild(button)
  return li
}

async function loadProjects() {
  const list = el('project-list')
  list.textContent = ''
  const refs = await api('/api/projects', {})
  if (refs.length === 0) {
    const li = document.createElement('li')
    li.className = 'empty'
    li.textContent = 'No project stores on this machine yet.'
    list.appendChild(li)
    return
  }
  for (const ref of refs) list.appendChild(projectItem(ref))
}

function markActive(button) {
  for (const node of el('project-list').querySelectorAll('button')) node.removeAttribute('aria-current')
  button.setAttribute('aria-current', 'true')
}

async function selectProject(ref, button) {
  state.project = ref
  markActive(button)
  el('project-name').textContent = ref.name || ref.key
  el('search').value = ''
  el('show-deleted').checked = false
  await refresh()
}

async function loadStats(key) {
  const { project, global } = await api('/memory/stats', { key })
  return `${project.byStatus.active} active in the project · ${global.byStatus.active} active global`
}

// The most one request answers; a longer list goes on with the cursor.
const PAGE = 100

/** One page of the list, or the best matches of a search, which has no second page. */
async function fetchNotes(key, { query, isDeleted }, cursor) {
  // Search finds no deleted memory, so their list is filtered by its text instead.
  if (isDeleted) return api('/memory/list', { key, limit: PAGE, cursor, statuses: ['deleted'], query: query || undefined })
  if (!query) return api('/memory/list', { key, limit: PAGE, cursor })
  const memories = await api('/memory/search', { key, query, limit: PAGE })
  return { memories, nextCursor: null, total: memories.length }
}

function metaLine(note) {
  const meta = document.createElement('div')
  meta.className = 'meta'
  for (const text of [note.kind, note.scope, note.status]) {
    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.textContent = text
    meta.appendChild(tag)
  }
  const when = document.createElement('span')
  when.textContent = `updated ${(note.updatedAt || '').slice(0, 10)}`
  meta.appendChild(when)
  return meta
}

function actionButton(label, kind, handler) {
  const button = document.createElement('button')
  button.textContent = label
  if (kind) button.className = kind
  button.addEventListener('click', handler)
  return button
}

function beginEdit(note, card) {
  const area = document.createElement('textarea')
  area.rows = 3
  area.maxLength = 250
  area.value = note.text
  const save = actionButton('Save', 'primary', async () => {
    try {
      await api('/memory/update', { key: state.project.key, id: note.id, patch: { text: area.value } })
      setStatus('Saved.')
      await refresh()
    } catch (err) {
      setStatus(err.message, true)
    }
  })
  const cancel = actionButton('Cancel', '', () => refresh())
  const actions = document.createElement('div')
  actions.className = 'actions'
  actions.append(save, cancel)
  card.textContent = ''
  card.append(area, actions)
}

async function removeNote(note) {
  try {
    await api('/memory/delete', { key: state.project.key, id: note.id, force: true, reason: 'deleted from web ui' })
    setStatus('Deleted.')
    await refresh()
  } catch (err) {
    setStatus(err.message, true)
  }
}

async function recoverNote(note) {
  try {
    await api('/memory/recover', { key: state.project.key, id: note.id, reason: 'recovered from web ui' })
    setStatus('Recovered.')
    await refresh()
  } catch (err) {
    setStatus(err.message, true)
  }
}

function noteCard(note) {
  const card = document.createElement('li')
  card.className = note.status === 'deleted' ? 'note deleted' : 'note'
  const text = document.createElement('div')
  text.className = 'text'
  text.textContent = note.text
  const actions = document.createElement('div')
  actions.className = 'actions'
  if (note.status === 'deleted') {
    actions.appendChild(actionButton('Recover', 'primary', () => recoverNote(note)))
  } else {
    actions.appendChild(actionButton('Edit', '', () => beginEdit(note, card)))
    actions.appendChild(actionButton('Delete', '', () => removeNote(note)))
  }
  card.append(text, metaLine(note), actions)
  return card
}

/** Adds a page to the list, with a button for the next one of the same question while there is one. */
function showPage(key, view, asked, page) {
  const list = el('note-list')
  for (const note of page.memories) list.appendChild(noteCard(note))
  const shown = list.querySelectorAll('.note').length
  setStatus(`${shown} of ${page.total} shown.`)
  if (page.nextCursor === null) return
  const row = document.createElement('li')
  const more = actionButton('Load more', '', async () => {
    more.disabled = true
    try {
      const next = await fetchNotes(key, asked, page.nextCursor)
      if (view !== state.view) return
      row.remove()
      showPage(key, view, asked, next)
    } catch (err) {
      more.disabled = false
      setStatus(err.message, true)
    }
  })
  row.appendChild(more)
  list.appendChild(row)
}

async function refresh() {
  if (!state.project) return
  const key = state.project.key
  const view = ++state.view
  const asked = { query: el('search').value.trim(), isDeleted: el('show-deleted').checked }
  const list = el('note-list')
  list.textContent = ''
  setStatus('Loading…')
  try {
    const [counts, page] = await Promise.all([loadStats(key), fetchNotes(key, asked)])
    if (view !== state.view) return
    el('counts').textContent = counts
    showPage(key, view, asked, page)
    if (page.memories.length === 0) {
      const li = document.createElement('li')
      li.className = 'empty'
      li.textContent = 'No notes.'
      list.appendChild(li)
    }
  } catch (err) {
    if (view === state.view) setStatus(err.message, true)
  }
}

async function addNote(event) {
  event.preventDefault()
  if (!state.project) return setStatus('Pick a project first.', true)
  const text = el('add-text').value.trim()
  if (!text) return
  try {
    await api('/memory/remember', { key: state.project.key, input: { text, kind: el('add-kind').value, scope: el('add-scope').value } })
    el('add-text').value = ''
    setStatus('Added.')
    await refresh()
  } catch (err) {
    setStatus(err.message, true)
  }
}

// The daemon closes after five idle minutes; a request keeps it alive, so an open tab pings it under that.
const HEARTBEAT_MS = 240000

async function heartbeat() {
  try {
    await api('/api/heartbeat', {})
  } catch {
    setStatus('The memory daemon has closed. Reopen the ui with /sage-memory webui.', true)
  }
}

function wireForms() {
  el('add-form').addEventListener('submit', addNote)
  el('search-form').addEventListener('submit', event => {
    event.preventDefault()
    refresh()
  })
  el('show-deleted').addEventListener('change', refresh)
  el('clear-search').addEventListener('click', () => {
    el('search').value = ''
    refresh()
  })
}

async function main() {
  fillKinds(el('add-kind'))
  wireForms()
  setInterval(heartbeat, HEARTBEAT_MS)
  try {
    await loadProjects()
    setStatus('Pick a project.')
  } catch (err) {
    setStatus(err.message, true)
  }
}

main()
