# wa-ai-butler

A personal WhatsApp assistant that runs on your own machine. It does two jobs:

- **Deal alerts:** watches deal/announcement groups and pings you when something on your interest list shows up. A cheap keyword pre-filter decides what reaches the model, and Claude Haiku filters out the noise.
- **Work group assistant:** reads your work group, investigates your codebase (read-only) with Claude Code, and sends you a draft reply (with a translation) plus tasks written to a markdown file. Nothing goes to the group until you approve it.

Everything is delivered to your own "Message yourself" chat. You approve replies from your phone:

```
🤖 R12 · Work Group
↪ Maria: asks for a school filter on the timesheet list
📝 Task noted: School filter on the timecard list

🔎 In the code: the list is always scoped to the school selected in the header (...)

💬 Suggested reply (EN): Hi Maria! Today that list only shows one school at a time...
🇧🇷 Translation: ...

Reply (swipe this message):
1 = send the suggestion
2 = write your own message
0 = discard
```

Replies are sent as a quote of the original message.

## How it works

```
collector (always on) ──▶ SQLite ◀── timers: anuncios (15 min), profissional (30 min)
  Baileys, stores only                       │
  configured groups,                         ▼
  sends the outbox,                  claude -p (headless, structured output)
  handles 1/2/0 commands
```

- `src/collector.ts`: stays connected to WhatsApp as a linked device, stores only the configured groups, sends queued messages, and handles your approvals.
- `src/anuncios.ts`: runs the keyword pre-filter, then asks Claude Haiku (no tools) to decide which deals are relevant.
- `src/profissional.ts`: runs Claude Sonnet in your repo with `Read,Grep,Glob` only. It has no shell access, so messages in the group can't make it run anything.

It uses your existing [Claude Code](https://claude.com/claude-code) login (`claude -p`), so you don't need an API key.

## Requirements

- Node.js 22.18+ (it uses native TypeScript type stripping and `node:sqlite`)
- Claude Code installed and logged in (`claude` in your PATH). For unattended runs, prefer a long-lived token:
  ```bash
  claude setup-token
  mkdir -p ~/.config/wa-ai-butler
  echo 'CLAUDE_CODE_OAUTH_TOKEN=<token>' > ~/.config/wa-ai-butler/env && chmod 600 ~/.config/wa-ai-butler/env
  ```
  The services load this file automatically. If a job fails (expired login, rate limit...), you get a WhatsApp warning at most every 6 h, and the job retries on its next run.
- Linux with systemd user services (WSL2 with systemd works) to run it in the background

## Setup

```bash
npm install
cp config.example.yaml config.yaml

# 1. Link your WhatsApp (Settings > Linked devices > Link with phone number)
PAIR_PHONE=5511999999999 npm run pair
#    Once you see "conectado como ...", leave it running for a minute so it can sync groups, then press Ctrl+C

# 2. Find the group IDs and put them in config.yaml
npm run groups -- part-of-the-name

# 3. Try it without sending anything
npm run anuncios -- --dry --since-hours 6
npm run profissional -- --dry --since-hours 6

# 4. Run it as services (collector + timers)
npm run install-services
npm run logs
```

Don't run `npm run collector` / `pair` while the service is running. Two connections with the same session keep kicking each other out.

## Configuration

See [`config.example.yaml`](config.example.yaml). The main fields:

| Key | What it does |
|---|---|
| `groups.anuncios` / `groups.profissional` | Group JIDs to watch |
| `interests` | What you're looking for: keywords (accent-insensitive), notes for the model, `max_price` |
| `profissional.repo` / `extra_dirs` | Codebase the assistant may read |
| `profissional.model` / `effort` | Model and reasoning effort for the work group (default `sonnet` / `high`) |
| `profissional.notes` | Short project context and team rules |
| `profissional.test_groups` | Groups where your own messages count as a colleague's, so you can test alone |

The collector reloads `config.yaml` automatically.

## Stopping

```bash
systemctl --user stop wa-collector wa-anuncios.timer wa-profissional.timer
systemctl --user disable wa-collector wa-anuncios.timer wa-profissional.timer
```

To unlink for good, remove the device under WhatsApp > Linked devices and delete `data/auth`.

## Privacy and disclaimer

- `data/` (WhatsApp session and message database), `config.yaml` and `TAREFAS.md` are git-ignored. **Never commit `data/auth`.** Anyone with it can use your WhatsApp.
- Messages from the watched groups are sent to Claude to be analyzed. Make sure that's acceptable for the people in those groups.
- This project uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial WhatsApp Web client. Automating WhatsApp is against its Terms of Service and may get your number banned. It's a personal project; use it at your own risk.

## License

[MIT](LICENSE)
