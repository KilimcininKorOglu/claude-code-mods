import type { DatabaseSync } from 'node:sqlite'
import { searchableText } from './searchable.ts'

/** The schema this daemon writes. A database at a higher version is refused, never downgraded. */
export const SCHEMA_VERSION = 4

const PRAGMAS = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 30000;
  PRAGMA temp_store = MEMORY;
  PRAGMA foreign_keys = ON;
`

/**
 * Version 1. `memories.data` holds the whole record as JSON and is the source of truth; the other
 * columns are copies for filtering and sorting. `memories_fts` follows `text`, `tags` and
 * `audience` through triggers; the update trigger runs only when one of them changed, so a write
 * that leaves them alone costs no reindex. `reminders` records which memory a loop of a session
 * was already given in the current context epoch, so a memory goes to a context once.
 */
export const SCHEMA_V1 = `
  CREATE TABLE memories (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    kind TEXT NOT NULL,
    scope TEXT NOT NULL,
    persistence TEXT NOT NULL,
    context_policy TEXT NOT NULL,
    importance REAL NOT NULL,
    confidence REAL NOT NULL,
    freshness REAL NOT NULL,
    audience TEXT,
    tags TEXT NOT NULL,
    owner_session_id TEXT,
    canonical_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT
  );
  CREATE INDEX memories_status ON memories (status, scope);
  CREATE INDEX memories_canonical ON memories (canonical_text);
  CREATE INDEX memories_rank ON memories (importance DESC, updated_at DESC);

  CREATE VIRTUAL TABLE memories_fts USING fts5 (
    text, tags, audience,
    content = 'memories', content_rowid = 'rowid',
    tokenize = 'porter unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts (rowid, text, tags, audience) VALUES (new.rowid, new.text, new.tags, COALESCE(new.audience, ''));
  END;
  CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, text, tags, audience) VALUES ('delete', old.rowid, old.text, old.tags, COALESCE(old.audience, ''));
  END;
  CREATE TRIGGER memories_fts_update AFTER UPDATE ON memories
  WHEN old.text IS NOT new.text OR old.tags IS NOT new.tags OR old.audience IS NOT new.audience
  BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, text, tags, audience) VALUES ('delete', old.rowid, old.text, old.tags, COALESCE(old.audience, ''));
    INSERT INTO memories_fts (rowid, text, tags, audience) VALUES (new.rowid, new.text, new.tags, COALESCE(new.audience, ''));
  END;

  CREATE TABLE edges (
    from_node TEXT NOT NULL,
    to_node TEXT NOT NULL,
    relation TEXT NOT NULL,
    weight REAL NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (from_node, to_node, relation)
  );
  CREATE INDEX edges_to ON edges (to_node, relation);

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    memory_id TEXT,
    session_id TEXT,
    detail TEXT
  );

  CREATE TABLE candidates (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    status TEXT NOT NULL,
    target_memory_id TEXT,
    canonical_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX candidates_status ON candidates (status, created_at DESC);
  CREATE INDEX candidates_target ON candidates (target_memory_id);

  CREATE TABLE vectors (
    memory_id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    text_hash TEXT NOT NULL
  );

  CREATE TABLE contexts (
    session_id TEXT NOT NULL,
    loop_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, loop_id)
  );

  CREATE TABLE reminders (
    session_id TEXT NOT NULL,
    loop_id TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    memory_id TEXT NOT NULL,
    trigger TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (session_id, loop_id, epoch, memory_id)
  );
`

/**
 * Version 2. The text index holds `memories.search_text`, which `writeMemory` fills from the text
 * (`searchableText`): each run of Chinese, Japanese or Korean letters as its pairs, and each
 * camelCase identifier followed by its words. The column is filled before the index and its triggers
 * exist, then `rebuild` indexes every row once.
 */
const SCHEMA_V2_DROP = `
  ALTER TABLE memories ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
  DROP TRIGGER memories_fts_insert;
  DROP TRIGGER memories_fts_delete;
  DROP TRIGGER memories_fts_update;
  DROP TABLE memories_fts;
`

const SCHEMA_V2_INDEX = `
  CREATE VIRTUAL TABLE memories_fts USING fts5 (
    search_text, tags, audience,
    content = 'memories', content_rowid = 'rowid',
    tokenize = 'porter unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts (rowid, search_text, tags, audience) VALUES (new.rowid, new.search_text, new.tags, new.audience);
  END;
  CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, search_text, tags, audience) VALUES ('delete', old.rowid, old.search_text, old.tags, old.audience);
  END;
  CREATE TRIGGER memories_fts_update AFTER UPDATE ON memories
  WHEN old.search_text IS NOT new.search_text OR old.tags IS NOT new.tags OR old.audience IS NOT new.audience
  BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, search_text, tags, audience) VALUES ('delete', old.rowid, old.search_text, old.tags, old.audience);
    INSERT INTO memories_fts (rowid, search_text, tags, audience) VALUES (new.rowid, new.search_text, new.tags, new.audience);
  END;
  INSERT INTO memories_fts (memories_fts) VALUES ('rebuild');
`

/** Schema 1 to 2: the column, filled from each memory's text, then the index over it. */
function toVersion2(db: DatabaseSync): void {
  db.exec(SCHEMA_V2_DROP)
  const fill = db.prepare('UPDATE memories SET search_text = ? WHERE rowid = ?')
  for (const row of db.prepare('SELECT rowid AS id, text FROM memories').all() as Array<{ id: number; text: string }>) fill.run(searchableText(row.text), row.id)
  db.exec(SCHEMA_V2_INDEX)
}

/**
 * Version 3. The cross-project scope is named `global`, because `user` read as the person rather
 * than the store. Every row and candidate of any status is renamed, so `recover` never brings back
 * a scope the daemon refuses; a source type of `user` is a different field and stays. The version
 * raise makes an older daemon refuse the store instead of reading it with no global rules.
 */
const SCHEMA_V3 = `
  UPDATE memories SET scope = 'global', data = json_set(data, '$.scope', 'global') WHERE scope = 'user' OR json_extract(data, '$.scope') = 'user';
  UPDATE candidates SET data = json_set(data, '$.scope', 'global') WHERE json_extract(data, '$.scope') = 'user';
`

/**
 * Version 4. The `file` and `symbol` scopes are gone: a file or symbol anchor on a project memory
 * does the same work. A row or candidate of either scope becomes a project one and keeps its
 * anchors, so it still comes with its file.
 */
const SCHEMA_V4 = `
  UPDATE memories SET scope = 'project', data = json_set(data, '$.scope', 'project') WHERE scope IN ('file', 'symbol') OR json_extract(data, '$.scope') IN ('file', 'symbol');
  UPDATE candidates SET data = json_set(data, '$.scope', 'project') WHERE json_extract(data, '$.scope') IN ('file', 'symbol');
`

/** Sets the connection pragmas every store runs with. */
export function applyPragmas(db: DatabaseSync): void {
  db.exec(PRAGMAS)
}

function versionOf(db: DatabaseSync): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as { value: string } | undefined
  return row ? Number(row.value) : 0
}

/**
 * Kinds no writer uses any more: a session digest, a summary and a task outcome report one turn's
 * work, which the store does not keep. A memory or candidate still of one becomes a fact. The
 * rewrite is idempotent and keeps the schema version, so a daemon of an older release still opens
 * the database.
 */
const RETIRE_KINDS = `
  UPDATE memories SET kind = 'fact', data = json_set(data, '$.kind', 'fact') WHERE kind IN ('session_digest', 'summary', 'task_outcome');
  UPDATE candidates SET data = json_set(data, '$.kind', 'fact') WHERE json_extract(data, '$.kind') IN ('session_digest', 'summary', 'task_outcome');
`

/**
 * One vector per sentence of a memory of two sentences or more, beside the whole-text vector in
 * `vectors`, so a fact stated in one sentence of a long memory is found by meaning. The table is
 * added without a version raise, so a daemon of an older release still opens the database; it
 * neither reads nor writes the table, and the text hash makes the rows it leaves behind stale.
 */
const SENTENCE_VECTORS = `
  CREATE TABLE IF NOT EXISTS sentence_vectors (
    memory_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    model_id TEXT NOT NULL,
    vector BLOB NOT NULL,
    text_hash TEXT NOT NULL,
    PRIMARY KEY (memory_id, position)
  );
`

/**
 * The parts a split (`memory.replaced` in the audit log) wrote before they carried the old memory's
 * creation time got the time of the split, so a 250-character rewrite dated every split memory to
 * that day. Each part takes the creation time of the memory it replaced, in log order, so a part
 * split again inherits the first one's. Idempotent and without a version raise: a part already
 * carrying the older time is left alone, and a daemon of an older release still opens the database.
 */
const SPLIT_PARTS = `
  SELECT a.memory_id AS old, j.value AS part FROM audit_log a, json_each(json_extract(a.detail, '$.parts')) j
  WHERE a.action = 'memory.replaced' ORDER BY a.id`

function datePartsBack(db: DatabaseSync): void {
  const createdOf = db.prepare('SELECT created_at AS at FROM memories WHERE id = ?')
  const set = db.prepare("UPDATE memories SET created_at = ?, data = json_set(data, '$.createdAt', ?) WHERE id = ? AND created_at > ?")
  for (const { old, part } of db.prepare(SPLIT_PARTS).all() as Array<{ old: string; part: string }>) {
    const at = (createdOf.get(old) as { at: string } | undefined)?.at
    if (at !== undefined) set.run(at, at, part, at)
  }
}

/**
 * The role and mode each subagent loop was spawned with, so its audience memories come again after
 * a compaction. Added in place with no version raise: a window not yet reloaded may still start a
 * daemon of the older release, which opens the store and leaves the two columns alone.
 */
function addLoopAudience(db: DatabaseSync): void {
  const columns = new Set((db.prepare('PRAGMA table_info(contexts)').all() as Array<{ name: string }>).map(column => column.name))
  if (!columns.has('role')) db.exec('ALTER TABLE contexts ADD COLUMN role TEXT')
  if (!columns.has('mode')) db.exec('ALTER TABLE contexts ADD COLUMN mode TEXT')
}

function inTransaction(db: DatabaseSync, work: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    work()
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

/** Brings a database to `SCHEMA_VERSION` in one transaction, or throws when it is newer; then retires the unused kinds, adds the sentence vectors and dates split parts back. */
export function migrate(db: DatabaseSync): void {
  const current = versionOf(db)
  if (current > SCHEMA_VERSION) {
    throw new Error(`the database is at schema ${current}, newer than this daemon's ${SCHEMA_VERSION}`)
  }
  if (current < SCHEMA_VERSION) {
    inTransaction(db, () => {
      if (current < 1) db.exec(SCHEMA_V1)
      if (current < 2) toVersion2(db)
      if (current < 3) db.exec(SCHEMA_V3)
      db.exec(SCHEMA_V4)
      db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION))
    })
  }
  inTransaction(db, () => {
    db.exec(RETIRE_KINDS + SENTENCE_VECTORS)
    datePartsBack(db)
    addLoopAudience(db)
  })
}
