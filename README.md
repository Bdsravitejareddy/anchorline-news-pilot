# Anchorline Capital — News-Driven Paper-Trading Pilot

An autonomous system that reads public news and filings, decides (with Gemini) which specific news events justify a trade, enforces the committee's risk rules in deterministic code, trades an **Alpaca paper account** (no real money), learns which sources to trust, takes rule changes by email, and reports every evening.

## How it works
1. **Ingest** — Alpaca/Benzinga news, SEC EDGAR 8-K filings, PR Newswire, Business Wire, Federal Reserve press releases (`src/lib/engine/news.ts`).
2. **Analyse** — Gemini proposes candidates; each must cite news items we actually fetched (`analyze.ts`).
3. **Risk** (code, not AI) — ≤10% per stock, cash floor (no margin), max open positions, sell within 3 trading days. **Buy on the news:** score = 0.5 × source trust (0–2, every source starts at 1) + 0.5 × AI conviction (0–1); buy at a score of 0.75 or more. **Size by score (tranches):** 0.75–0.84 buys one share, 0.85–0.99 buys $500, 1.00–1.14 buys $1,000, 1.15 and above buys 10% of the portfolio (capped at the 10% per-stock limit, so about 9% in practice) (`risk.ts`, `util.ts`).
4. **Execute** — bracket orders (market entry + stop-loss + take-profit, GTC) with a written, checkable reason and news links (`execute.ts`).
5. **Exit & reconcile** — deadline exits, position-cap trims, full close-out on the last pilot day; fills synced, P&L and alpha vs SPY computed (`exits.ts`, `reconcile.ts`).
6. **Learn** — each closed trade moves its source's trust (a +3% win vs SPY takes 1.0 → ~1.25, a −3% loss → ~0.75, then blended toward the source's hit rate) and gets an AI post-mortem lesson (`learn.ts`). A source with 4+ trades and under 25% wins is ignored.
7. **Email** — only authenticated mail from the investment head's address can change the rules; others are logged and ignored. Daily report before US open (`src/lib/email/`).

## Dashboard
| Page | What it shows |
|---|---|
| `/` Overview | Plain-language insights, KPIs (value, vs SPY, trades /20, win rate, cash, positions), equity curve, open positions, next runs |
| `/strategy` | What the AI recommends now and why (conviction × trust vs threshold), rejected ideas, source weights, **interventions** (password: `ADMIN_PASSWORD`, falls back to `CRON_SECRET`) — every change is logged and reported |
| `/trades`, `/trades/[id]` | All trades and ideas; per-trade evidence, price levels, outcome vs SPY, lesson |
| `/sources` | Learned trust, manual weight, record and trust history per news source |
| `/activity` | Runs, emails in/out, rule changes and interventions |
| `/costs` | AI cost per day / per trade (infrastructure is free tier) |
| `/family`, `/family/[1-14]`, `/anand` | All 14 client families (share, value, gain), each family's own view, and owner summary |
| `/health` | Every error in plain language: what happened, root cause, what to do; config checks; last run of each kind. Critical problems are also emailed (`ALERT_TO`, else first `REPORT_TO`) and listed in the daily report |

## Schedule (Vercel Cron, UTC, Mon–Fri; December = EST)
| Job | UTC | New York | India | Steps |
|---|---|---|---|---|
| `/api/cron/morning` | 13:00 | 8:00 am | 6:30 pm | inbox → trade (queued for open) → **daily report** |
| `/api/cron/midday`  | 15:00 | 10:00 am | 8:30 pm | inbox → trade |
| `/api/cron/afternoon` | 17:00 | 12:00 pm | 10:30 pm | inbox → trade |
| `/api/cron/exit`    | 19:30 | 2:30 pm | 1:00 am | inbox → exits (close-all on last pilot day) |

Vercel Hobby crons may fire anywhere within the scheduled hour. For on-time runs, point an external scheduler (e.g. cron-job.org) at `https://<app>/api/cron/inbox?key=<CRON_SECRET>` every 10 minutes. Each tick:

- **emails a trading summary twice a day** instead of one email per trade: a midday update and an end-of-day report after the close, each listing what was bought (with the news link and reason), what was sold and why, what is still open, and the account value. Quiet days still get both. The 08:00 pre-open daily report is unchanged. Set `TRADE_EMAILS=each` to go back to one email per trade;
- **starts a trading slot on time** if its window is open and it has not run today (New York time: morning 06:00–09:25, midday 10:00–11:30, afternoon 12:00–13:30, midday update email 13:35–14:25, exit 14:30–15:45, end-of-day report email 16:05–18:00). Each slot runs once a day; Vercel's own late call for the same slot is skipped;
- otherwise reads the inbox **and syncs with Alpaca**, so a buy queued before the open gets its stop-loss / take-profit (set from the actual fill price) within minutes of the open.

Time limits: every Gemini call is cut off after 90–100s, and news analysis must finish ~200s into a run, so risk checks and orders always fit inside Vercel's 5-minute limit (unread batches wait for the next run). A run the host still stops part-way is marked `timeout` on the next run, with a plain-language alert, and its slot is retried while the window is open. Run logs are saved as the run goes, so a cut-off run shows how far it got.

## Mock-data test (whole pilot week, no live systems)
`scripts/sim/` replays a simulated Mon–Fri against a fake Alpaca broker, fake news feeds, a scripted AI and injected failures
(AI quota, malformed AI output, broker 500, blocked feed), plus spoofed / unauthorised / vague / question emails. The real cron
handlers, engine, risk checks, inbox and report code run unchanged on a throwaway local Postgres; nothing reaches Alpaca, Neon, Gemini or Gmail.

```bash
SIM_DATABASE_URL=postgres://postgres@localhost:5432/anchorline_sim npm run sim
```
It prints PASS/FAIL per check and writes a markdown report (latest: `scripts/sim/LAST_RUN.md`).

## Deploy
1. **Neon**: create a database, open the SQL editor and run `db/schema.sql` (or `npm run db:migrate` with `DATABASE_URL` in `.env.local`).
2. **Vercel**: import this repo, add every variable from `.env.example` (Production), deploy. Set `APP_URL` to the deployed URL and `CRON_SECRET` to a long random string.
3. **Gmail**: enable 2-step verification, create an App Password, set `GMAIL_USER` / `GMAIL_APP_PASSWORD`. IMAP must be enabled.
4. Smoke test: `curl "https://<app>/api/cron/midday?key=<CRON_SECRET>"` — before 14 Dec it runs in **dry-run** (no orders); set `FORCE_TRADING=true` temporarily to test real paper orders.

Paper trading only — the Alpaca base URL is hard-wired to `paper-api.alpaca.markets`. Not investment advice.
