# dtf-governance-bot

Open-source Telegram bot for on-chain DTF governance alerts on Ethereum and Base.

Built for Reserve DTF communities; works for any project running an OpenZeppelin Governor / FolioGovernor-compatible contract.

## Features

- Watches one or many on-chain Governors across Ethereum + Base
- Telegram alerts on: new proposal, voting started, voting ends in 1 day / 1 hour, terminal state (succeeded / queued / executed / defeated)
- Multi-channel routing — each target sends to its own Telegram channel
- Optional mirror group, optional admin degradation pings
- Live terminal status dashboard (`npm run monitor`)
- SQLite (WAL) persistence — resumes cleanly after restart, no per-proposal duplicate alerts
- Bundled fallback list of public RPC endpoints (36 for Ethereum, 7 for Base) with health cooldown / rotation
- Zero blockchain writes — alert-only, no wallets, no signing surface

## Install

Requires Node.js ≥ 20.

```bash
git clone https://github.com/zknpr/dtf-governance-bot
cd dtf-governance-bot
npm install
mkdir -p logs data                       # PM2 log dir + SQLite dir
cp .env.example .env                     # fill in BOT_TOKEN at minimum
cp targets.example.json targets.json     # edit to point at your DTF(s)
```

> **PM2 host arch mismatch?** `sqlite3` is a native module. If `pm2 start` fails with a load error from `node_sqlite3.node`, run `npm rebuild sqlite3` on the host once and retry.

## Configure

### `.env`

| Variable | Required | Default | Notes |
|---|---|---|---|
| `BOT_TOKEN` | yes | — | Telegram bot token from @BotFather |
| `ETHEREUM_RPC` | no | bundled fallbacks | Strongly recommended for production |
| `BASE_RPC` | no | bundled fallbacks | Strongly recommended for production |
| `CHECK_INTERVAL_MINUTES` | no | `5` | Polling cadence |
| `ADMIN_CHAT_ID` | no | — | Telegram chat to receive degradation alerts |
| `GROUP_CHAT_ID` | no | — | Mirror all alerts here (private group/channel) |
| `DB_PATH` | no | `./data/state.db` | SQLite file path |
| `RETENTION_DAYS` | no | `90` | Prune terminal proposals older than N days |
| `LOG_LEVEL` | no | `info` | |

### `targets.json`

Array of governor targets. Each entry:

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Display name in alerts and dashboard |
| `chain` | yes | `ethereum` or `base` |
| `address` | yes | Governor contract address (checksum auto-applied) |
| `channel` | yes | `@channel`, numeric chat id, or `-100…` group id |
| `governanceUrl` | no | https:// link to vote UI; shown as a button in alerts |
| `startBlock` | no | First block to scan from (defaults to "latest at boot") |

See `targets.example.json` for a working entry.

## Run

```bash
# Local
npm start           # foreground
npm run dev         # foreground with auto-reload
npm run monitor     # live dashboard
node src/monitor.js --once   # snapshot the dashboard and exit

# Tests
npm run test:unit

# Production (PM2)
npm run pm2:start
npm run pm2:logs
npm run pm2:restart
```

## Production tips

- **Set `ADMIN_CHAT_ID`.** Telegram delivery failures (kicked from the channel, invalid chat id, API outage) increment the `alertFailures` metric and ping `ADMIN_CHAT_ID` once per failure. Without it, sustained Telegram outages are silent unless you tail logs.
- **Set `ETHEREUM_RPC` / `BASE_RPC`.** The bundled public-RPC fallback list (36 + 7 endpoints) is a safety net, not a primary. Free public RPCs rate-limit aggressively; a paid or self-hosted endpoint is the production path.
- **Run `npm run monitor` on the host.** The terminal dashboard reads the SQLite store directly and confirms `last seen block` is advancing — the fastest way to verify the bot is healthy without inspecting logs.

## How it works

A single Node process runs two cron tasks:

1. **Main tick** (every `CHECK_INTERVAL_MINUTES`) — for each target, scan new `ProposalCreated` events from the last seen block to head, then re-check the state of every active tracked proposal. Alerts route per-target.
2. **Hourly prune** — delete terminal proposals older than `RETENTION_DAYS`.

State lives in a slim SQLite database (`onchain_proposals` + `last_seen_blocks`). No wallets, no encryption, no signing.

## Extending

- **More chains**: add the chain to the supported set in `src/config/targets.js` and provide a fallback list in `src/config/config.js`. ProviderManager handles the rest.
- **Discord / Slack output**: replace `src/telegram/TelegramClient.js` with another client. `AlertDispatcher` only needs `sendHTML(chatId, text, opts)`.

## Out of scope (by design)

- Snapshot space monitoring — use [snapshot.org notifications](https://snapshot.org) or Tally
- In-bot voting / wallet management
- AI proposal summaries
- Per-target mirroring (single global mirror only)

## Attribution

Extracted from the [SquidDAO / Leviathan governance bot](https://github.com/zknpr/squid_dao) (MIT-licensed) at the request of the Reserve community. Voting, wallet, AI summary, points-program, and Snapshot features were intentionally removed to produce a minimal, self-hostable on-chain alerting bot.

## License

MIT. See `LICENSE`.
