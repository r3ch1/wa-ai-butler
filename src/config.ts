import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { ROOT } from './db.ts'

export type Interest = {
  name: string
  keywords: string[]
  notes?: string
  max_price?: number | null
}

export type Config = {
  notify_to: string | null
  max_age_hours: number
  groups: {
    anuncios: string[]
    profissional: string[]
  }
  interests: Interest[]
  profissional: {
    repo: string
    extra_dirs: string[]
    tasks_file: string
    model: string
    effort: string
    context_messages: number
    notes: string
    test_groups: string[]
  }
}

const expandHome = (p: string) => (p.startsWith('~') ? p.replace('~', homedir()) : p)

export const CONFIG_PATH = resolve(ROOT, 'config.yaml')

export function loadConfig(): Config {
  const raw = parse(readFileSync(CONFIG_PATH, 'utf8')) ?? {}
  const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map(String).filter(Boolean)
  return {
    notify_to: raw.notify_to && raw.notify_to !== 'self' ? String(raw.notify_to) : null,
    max_age_hours: Number(raw.max_age_hours ?? 24),
    groups: {
      anuncios: list(raw.groups?.anuncios),
      profissional: list(raw.groups?.profissional),
    },
    interests: (raw.interests ?? []) as Interest[],
    profissional: {
      repo: expandHome(String(raw.profissional?.repo ?? '.')),
      extra_dirs: list(raw.profissional?.extra_dirs).map(expandHome),
      tasks_file: resolve(ROOT, expandHome(String(raw.profissional?.tasks_file ?? 'TAREFAS.md'))),
      model: String(raw.profissional?.model ?? 'sonnet'),
      effort: String(raw.profissional?.effort ?? 'high'),
      context_messages: Number(raw.profissional?.context_messages ?? 30),
      notes: String(raw.profissional?.notes ?? ''),
      test_groups: list(raw.profissional?.test_groups),
    },
  }
}

export function watchedGroups(cfg: Config): Set<string> {
  return new Set([...cfg.groups.anuncios, ...cfg.groups.profissional, ...cfg.profissional.test_groups])
}

export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
