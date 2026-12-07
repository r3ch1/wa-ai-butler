import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  normalizeMessageContent,
  useMultiFileAuthState,
  type WAMessage,
} from 'baileys'
import { pino } from 'pino'
import qrcode from 'qrcode-terminal'
import { watchFile } from 'node:fs'
import { resolve } from 'node:path'
import { db, enqueue, now, ROOT } from './db.ts'
import { CONFIG_PATH, loadConfig, watchedGroups } from './config.ts'

const AUTH_DIR = resolve(ROOT, 'data/auth')
const PAIR_PHONE = process.env.PAIR_PHONE?.replace(/\D/g, '')
const logger = pino({ level: process.env.LOG_LEVEL ?? 'warn' })

let cfg = loadConfig()
let watched = watchedGroups(cfg)
watchFile(CONFIG_PATH, { interval: 5000 }, () => {
  try {
    cfg = loadConfig()
    watched = watchedGroups(cfg)
    console.log(`[config] recarregado: ${watched.size} grupo(s) monitorado(s)`)
  } catch (e) {
    console.error('[config] erro ao recarregar', e)
  }
})

const insertMsg = db.prepare(`
  INSERT OR IGNORE INTO messages (chat_jid, id, sender, sender_name, ts, text, from_me, participant)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`)

function extractText(msg: WAMessage): string | null {
  const c = normalizeMessageContent(msg.message)
  if (!c) return null
  return (
    c.conversation ||
    c.extendedTextMessage?.text ||
    c.imageMessage?.caption ||
    c.videoMessage?.caption ||
    c.documentMessage?.caption ||
    c.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    null
  )
}

function store(msg: WAMessage) {
  const chat = msg.key.remoteJid
  if (!chat || !watched.has(chat) || !msg.key.id) return
  const text = extractText(msg)
  if (!text?.trim()) return
  const ts = Number(msg.messageTimestamp ?? now())
  const sender = msg.key.participantAlt || msg.key.participant || null
  insertMsg.run(chat, msg.key.id, sender, msg.pushName ?? null, ts, text, msg.key.fromMe ? 1 : 0, msg.key.participant ?? null)
}

const LEGACY_CMD = /^\s*(?:enviar\s+)?r(\d+)\s*(?::\s*([\s\S]+))?$/i
const MENU_CMD = /^\s*([012])\s*(?:[:\-]\s*)?([\s\S]*)$/
const AWAIT_MS = 10 * 60_000
let awaiting: { draftId: number; until: number } | null = null

type Draft = { id: number; chat_jid: string; text: string; sent_at: number | null; quote_json: string | null }
const getDraft = (id: number) => db.prepare('SELECT id, chat_jid, text, sent_at, quote_json FROM drafts WHERE id = ?').get(id) as Draft | undefined
const pendingDrafts = () =>
  db.prepare('SELECT id, chat_jid, text, sent_at, quote_json FROM drafts WHERE sent_at IS NULL AND created_at > ? ORDER BY id DESC').all(now() - 86400) as Draft[]

function quotedDraftId(msg: WAMessage): number | null {
  const stanza = normalizeMessageContent(msg.message)?.extendedTextMessage?.contextInfo?.stanzaId
  if (!stanza) return null
  const row = db.prepare('SELECT draft_id FROM outbox WHERE wa_id = ?').get(stanza) as { draft_id: number | null } | undefined
  return row?.draft_id ?? null
}

function sendDraft(d: Draft, text: string) {
  enqueue(text, d.chat_jid, null, d.quote_json)
  db.prepare('UPDATE drafts SET sent_at = ? WHERE id = ?').run(now(), d.id)
  enqueue(`🤖 R${d.id} enviado ✅`)
}

function handleCommand(sock: ReturnType<typeof makeWASocket>, msg: WAMessage) {
  if (!msg.key.fromMe || !sock.user || !msg.key.remoteJid) return
  const selfIds = [sock.user.id, sock.user.lid].filter(Boolean).map((j) => jidNormalizedUser(j!))
  const chatIds = [msg.key.remoteJid, msg.key.remoteJidAlt].filter(Boolean).map((j) => jidNormalizedUser(j!))
  if (!chatIds.some((j) => selfIds.includes(j))) return
  const text = extractText(msg)?.trim()
  if (!text || text.startsWith('🤖')) return

  const legacy = LEGACY_CMD.exec(text)
  if (legacy) {
    const d = getDraft(Number(legacy[1]))
    if (!d) return enqueue(`🤖 R${legacy[1]} não encontrado.`)
    if (d.sent_at) return enqueue(`🤖 R${d.id} já foi resolvido.`)
    return sendDraft(d, legacy[2]?.trim() || d.text)
  }

  const quoted = quotedDraftId(msg)
  const menu = MENU_CMD.exec(text)

  if (awaiting && !menu && !quoted) {
    const a = awaiting
    awaiting = null
    if (Date.now() > a.until) return
    const d = getDraft(a.draftId)
    if (!d || d.sent_at) return
    console.log(`[cmd] R${d.id} texto próprio`)
    return sendDraft(d, text)
  }
  if (!menu) return
  if (awaiting && !quoted && menu[1] === '0') {
    const id = awaiting.draftId
    awaiting = null
    return enqueue(`🤖 Ok, R${id} continua pendente.`)
  }

  let draft: Draft | undefined
  if (quoted) draft = getDraft(quoted)
  else {
    const pending = pendingDrafts()
    if (pending.length > 1) {
      return enqueue(`🤖 Há ${pending.length} rascunhos pendentes (${pending.map((p) => 'R' + p.id).join(', ')}). Responda arrastando a mensagem do rascunho.`)
    }
    draft = pending[0]
  }
  if (!draft) return
  if (draft.sent_at) return enqueue(`🤖 R${draft.id} já foi resolvido.`)

  const [, option, rest] = menu
  console.log(`[cmd] R${draft.id} opção ${option}`)
  if (option === '0') {
    db.prepare('UPDATE drafts SET sent_at = -1 WHERE id = ?').run(draft.id)
    awaiting = null
    return enqueue(`🤖 R${draft.id} descartado.`)
  }
  if (option === '1') return sendDraft(draft, draft.text)
  if (rest.trim()) return sendDraft(draft, rest.trim())
  awaiting = { draftId: draft.id, until: Date.now() + AWAIT_MS }
  enqueue(`🤖 Escreva agora a mensagem para R${draft.id} (vai exatamente como você escrever). Válido por 10 min; mande 0 para cancelar.`)
}

async function syncGroups(sock: ReturnType<typeof makeWASocket>) {
  const groups = await sock.groupFetchAllParticipating()
  const up = db.prepare(`
    INSERT INTO groups (jid, subject, size, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(jid) DO UPDATE SET subject = excluded.subject, size = excluded.size, updated_at = excluded.updated_at
  `)
  for (const g of Object.values(groups)) up.run(g.id, g.subject, g.participants?.length ?? 0, now())
  console.log(`[groups] ${Object.keys(groups).length} grupos sincronizados (npm run groups para listar)`)
}

let outboxTimer: NodeJS.Timeout | undefined

function startOutbox(sock: ReturnType<typeof makeWASocket>) {
  clearInterval(outboxTimer)
  const pending = db.prepare('SELECT id, to_jid, text, quote_json FROM outbox WHERE sent_at IS NULL AND error IS NULL ORDER BY id LIMIT 10')
  const markSent = db.prepare('UPDATE outbox SET sent_at = ?, wa_id = ? WHERE id = ?')
  const markErr = db.prepare('UPDATE outbox SET error = ? WHERE id = ?')
  let busy = false
  outboxTimer = setInterval(async () => {
    if (busy || !sock.user) return
    busy = true
    try {
      const self = jidNormalizedUser(sock.user.id)
      for (const row of pending.all() as { id: number; to_jid: string | null; text: string; quote_json: string | null }[]) {
        try {
          let quoted: WAMessage | undefined
          if (row.quote_json) {
            quoted = JSON.parse(row.quote_json) as WAMessage
            if (quoted.key.fromMe && !quoted.key.participant) quoted.key.participant = self
          }
          const sent = await sock.sendMessage(row.to_jid ?? cfg.notify_to ?? self, { text: row.text }, quoted ? { quoted } : undefined)
          markSent.run(now(), sent?.key.id ?? null, row.id)
        } catch (e) {
          markErr.run(String(e), row.id)
        }
      }
    } finally {
      busy = false
    }
  }, 5000)
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR)
  const { version } = await fetchLatestBaileysVersion()
  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  })

  sock.ev.on('creds.update', saveCreds)

  let pairingRequested = false
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (PAIR_PHONE && !pairingRequested) {
        pairingRequested = true
        const code = await sock.requestPairingCode(PAIR_PHONE)
        console.log(`\nCódigo de pareamento: ${code}\nWhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone\n`)
      } else if (!PAIR_PHONE) {
        qrcode.generate(qr, { small: true })
        console.log('Escaneie o QR em WhatsApp > Aparelhos conectados > Conectar aparelho')
      }
    }
    if (connection === 'open') {
      console.log(`[wa] conectado como ${sock.user?.id}`)
      syncGroups(sock).catch((e) => console.error('[groups] falhou', e))
      startOutbox(sock)
    }
    if (connection === 'close') {
      clearInterval(outboxTimer)
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode
      if (code === DisconnectReason.loggedOut) {
        console.error('[wa] sessão deslogada. Apague data/auth e pareie de novo.')
        process.exit(1)
      }
      console.log(`[wa] conexão fechada (${code}), reconectando em 3s`)
      setTimeout(() => connect().catch(fatal), 3000)
    }
  })

  sock.ev.on('messages.upsert', ({ messages, type }) => {
    for (const m of messages) {
      try {
        if (type === 'notify') handleCommand(sock, m)
        store(m)
      } catch (e) {
        console.error('[store] falhou', e)
      }
    }
  })
}

function fatal(e: unknown) {
  console.error(e)
  process.exit(1)
}

connect().catch(fatal)
