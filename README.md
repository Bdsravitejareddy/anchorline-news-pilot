# Anchorline Capital — News-Driven Paper-Trading Pilot

An autonomous system that reads public news and filings, decides (with Gemini) which specific news events justify a trade, enforces the committee's risk rules in deterministic code, trades an **Alpaca paper account** (no real money), learns which sources to trust, takes rule changes by email, and reports every evening.

## How it works
1. **Ingest** — Alpaca/Benzinga news, SEC EDGAR 8-K filings, PR Newswire, Business Wire, Federal Reserve press releases (`src/lib/engine/news.ts`).
2. **Analyse** — Gemini proposes candidates; each must cite news items we actually fetched (`analyze.ts`).
3. **Risk** (code, not AI) — ≤10% per stock, cash floor (no margin), max open positions, sell within 3 trading days, score = conviction × learned source trust ≥ threshold (`risk.ts`).
4. **Execute** — bracket orders (market entry + stop-loss + take-profit, GTC) with a written, checkable reason and news links (`execute.ts`).
5. **Exit & reconcile** — deadline exits, position-cap trims, full close-out on the last pilot day; fills synced, P&L and alpha vs SPY computed (`exits.ts`, `reconcile.ts`).
6. **Learn** — each closed trade updates its source's trust and gets an AI post-mortem lesson (`learn.ts`).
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
| `/family/1`, `/anand` | Client-family view (one of 14) and owner summary |

## Schedule (Vercel Cron, UTC, Mon–Fri; December = EST)
| Job | UTC | New York | India | Steps |
|---|---|---|---|---|
| `/api/cron/morning` | 13:00 | 8:00 am | 6:30 pm | inbox → trade (queued for open) → **daily report** |
| `/api/cron/midday`  | 15:00 | 10:00 am | 8:30 pm | inbox → trade |
| `/api/cron/afternoon` | 17:00 | 12:00 pm | 10:30 pm | inbox → trade |
| `/api/cron/exit`    | 19:30 | 2:30 pm | 1:00 am | inbox → exits (close-all on last pilot day) |

Vercel Hobby crons may fire anywhere within the scheduled hour. For tighter timing or more frequent inbox checks, also point an external scheduler (e.g. cron-job.org) at `https://<app>/api/cron/inbox?key=<CRON_SECRET>` every 15 minutes.

## Deploy
1. **Neon**: create a database, open the SQL editor and run `db/schema.sql` (or `npm run db:migrate` with `DATABASE_URL` in `.env.local`).
2. **Vercel**: import this repo, add every variable from `.env.example` (Production), deploy. Set `APP_URL` to the deployed URL and `CRON_SECRET` to a long random string.
3. **Gmail**: enable 2-step verification, create an App Password, set `GMAIL_USER` / `GMAIL_APP_PASSWORD`. IMAP must be enabled.
4. Smoke test: `curl "https://<app>/api/cron/midday?key=<CRON_SECRET>"` — before 14 Dec it runs in **dry-run** (no orders); set `FORCE_TRADING=true` temporarily to test real paper orders.

Paper trading only — the Alpaca base URL is hard-wired to `paper-api.alpaca.markets`. Not investment advice.
