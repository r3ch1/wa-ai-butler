import { spawn } from 'node:child_process'

type Options = {
  prompt: string
  schema: object
  model?: string
  cwd?: string
  tools?: string
  timeoutMs?: number
  addDirs?: string[]
  effort?: string
}

export function askClaude<T>({ prompt, schema, model = 'haiku', cwd, tools = '', timeoutMs = 300_000, addDirs = [], effort }: Options): Promise<T> {
  const args = [
    '-p',
    '--model', model,
    '--output-format', 'json',
    '--no-session-persistence',
    '--tools', tools,
    ...(tools ? ['--allowedTools', tools] : []),
    ...addDirs.flatMap((d) => ['--add-dir', d]),
    '--json-schema', JSON.stringify(schema),
    ...(effort ? ['--effort', effort] : []),
  ]
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.env.CLAUDE_BIN ?? 'claude', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error('claude timeout'))
    }, timeoutMs)
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (err += c))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      try {
        const res = JSON.parse(out)
        if (res.is_error || !res.structured_output) throw new Error(res.result ?? `sem structured_output (exit ${code})`)
        console.log(`[claude] ${model}: ${res.num_turns ?? '?'} turnos, ${Math.round((res.duration_ms ?? 0) / 1000)}s`)
        resolvePromise(res.structured_output as T)
      } catch (e) {
        reject(new Error(`claude falhou: ${(e as Error).message}\n${err}`))
      }
    })
    child.stdin.end(prompt)
  })
}
