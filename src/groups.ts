import { db } from './db.ts'
import { loadConfig, normalize } from './config.ts'

const filter = normalize(process.argv.slice(2).join(' '))
const cfg = loadConfig()
const rows = db.prepare('SELECT jid, subject, size FROM groups ORDER BY subject').all() as { jid: string; subject: string; size: number }[]

if (!rows.length) {
  console.log('Nenhum grupo ainda. Rode o coletor (npm run collector) e espere conectar.')
}
for (const g of rows) {
  if (filter && !normalize(g.subject ?? '').includes(filter)) continue
  const tag = cfg.groups.anuncios.includes(g.jid) ? ' [anuncios]' : cfg.groups.profissional.includes(g.jid) ? ' [profissional]' : ''
  console.log(`${g.jid}  ${g.subject} (${g.size})${tag}`)
}
