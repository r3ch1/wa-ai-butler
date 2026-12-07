import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..')
const DB_PATH = resolve(ROOT, 'data/whatsapp.db')

mkdirSync(dirname(DB_PATH), { recursive: true })

export const db = new DatabaseSync(DB_PATH)

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS messages (
    chat_jid    TEXT NOT NULL,
    id          TEXT NOT NULL,
    sender      TEXT,
    sender_name TEXT,
    ts          INTEGER NOT NULL,
    text        TEXT NOT NULL,
    from_me     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_jid, id)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages (chat_jid, ts);

  CREATE TABLE IF NOT EXISTS groups (
    jid        TEXT PRIMARY KEY,
    subject    TEXT,
    size       INTEGER,
    updated_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS outbox (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    to_jid     TEXT,
    text       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    sent_at    INTEGER,
    error      TEXT
  );

  CREATE TABLE IF NOT EXISTS checkpoints (
    job       TEXT PRIMARY KEY,
    last_rowid INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alerts (
    chat_jid   TEXT NOT NULL,
    msg_id     TEXT NOT NULL,
    interest   TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (chat_jid, msg_id, interest)
  );

  CREATE TABLE IF NOT EXISTS drafts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_jid   TEXT NOT NULL,
    text       TEXT NOT NULL,
    about      TEXT,
    created_at INTEGER NOT NULL,
    sent_at    INTEGER
  );
`)

function addColumn(table: string, col: string, type: string) {
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`)
}
addColumn('outbox', 'wa_id', 'TEXT')
addColumn('outbox', 'draft_id', 'INTEGER')
addColumn('outbox', 'quote_json', 'TEXT')
addColumn('messages', 'participant', 'TEXT')
addColumn('drafts', 'quote_json', 'TEXT')

export const now =() => Math.floor(Date.now() / 1000)

export function enqueue(text: string, toJid: string | null = null, draftId: number | null = null, quoteJson: string | null = null) {
  db.prepare('INSERT INTO outbox (to_jid, text, created_at, draft_id, quote_json) VALUES (?, ?, ?, ?, ?)').run(toJid, text, now(), draftId, quoteJson)
}

export function getCheckpoint(job: string): number {
  const row = db.prepare('SELECT last_rowid FROM checkpoints WHERE job = ?').get(job) as { last_rowid: number } | undefined
  return row?.last_rowid ?? 0
}

export function setCheckpoint(job: string, rowid: number) {
  db.prepare(
    'INSERT INTO checkpoints (job, last_rowid) VALUES (?, ?) ON CONFLICT(job) DO UPDATE SET last_rowid = excluded.last_rowid'
  ).run(job, rowid)
}

export function notifyFailure(job: string, err: unknown, everyHours = 6) {
  const key = `fail:${job}`
  if (now() - getCheckpoint(key) < everyHours * 3600) return
  const msg = String((err as Error)?.message ?? err).split('\n')[0].slice(0, 300)
  enqueue(`🤖 ⚠️ O job *${job}* falhou: ${msg}\nAs mensagens não se perdem: ele tenta de novo na próxima rodada. Veja: npm run logs`)
  setCheckpoint(key, now())
}
