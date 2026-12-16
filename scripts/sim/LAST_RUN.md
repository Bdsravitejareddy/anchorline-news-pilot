# Anchorline mock-data test — simulated week 2027-01-11 → 2027-01-15

Ran the real cron handlers, engine, risk checks, inbox and report code against a fake broker, fake news, a scripted AI and injected failures. Nothing touched the live Alpaca account, Neon database or Gmail.

**42 of 42 checks passed.**

| | Check | Detail |
|---|---|---|
| ✅ | Day 1 morning run succeeds | HTTP 200 |
| ✅ | AI prompt carries market reaction context | {mkt: price reaction so far} |
| ✅ | Day 1 buys exactly the three good candidates | NOVA,HLTH,ORBT |
| ✅ | Pre-open buys get a stop-loss from the real fill price within 10 min of the open | NOVA fill $51 stop $48.96; HLTH fill $73 stop $70.08; ORBT fill $41 stop $39.36 |
| ✅ | No separate email per trade (trades go in the midday and end-of-day emails) | 0 per-trade emails |
| ✅ | Scheduler at 13:40 NY runs midday_report | ran midday_report |
| ✅ | Scheduler at 16:10 NY runs eod_report | ran eod_report |
| ✅ | Scheduler at 16:20 NY runs inbox | ran inbox |
| ✅ | Midday update and end-of-day report each sent once, listing the day's buys with their news | Anchorline midday update, Mon, Jan 11: 3 bought, 0 sold, equity $100,002.00 (+0.00% today) / Anchorline end-of-day report, Mon, Jan 11: 3 bought, 0 sold, equity |
| ✅ | Authenticated rule-change email is applied (cap → 5%) | maxPositionPct=5; reply: Re: New cap: 5% per stock |
| ✅ | Spoofed email (fails DKIM/SPF/DMARC) changes nothing | {"handled":true,"markSeen":true} |
| ✅ | Unknown sender cannot change rules | {"classification":"unauthorized","action_taken":"unauthorized: sender someone@example.org is not on the authorized list; no rule change; polite reply sent"} |
| ✅ | Vague instruction gets a clarifying question, no rule change | Re: Anchorline: be a bit more careful |
| ✅ | Question gets an answer | Re: How are we doing? |
| ✅ | Unsure change is not applied; he is asked to confirm the proposed value | maxPositionPct=5; pending=pending; reply: Re: Tighten up the book |
| ✅ | A confirm reply applies exactly the proposed change | maxPositionPct=4; pending=confirmed |
| ✅ | Personal newsletter: sender, subject and body are not stored or shown | stored rows with its content: 0; logged as 'ignored' |
| ✅ | Gemini key 1 out of quota → work lands on key 2 | calls: k1:429, k2:200 |
| ✅ | WAVE bought within the new 5% cap | 1 sh ≈ $61 |
| ✅ | Broker 500 on FAIL order is logged as a plain-language incident | alpaca_outage: Alpaca was unavailable |
| ✅ | NOVA closed by take-profit | {"status":"closed","exit_reason":"take_profit"} |
| ✅ | ORBT closed by stop-loss | {"status":"closed","exit_reason":"stop_loss"} |
| ✅ | All Gemini keys exhausted → run still completes other steps | {"run":21,"dryRun":false,"inbox":{"processed":0,"ruleChanges":[]},"trade":{"error":"{\"error\":{\"code\":429,\"message\":\"You exceeded your current quota, plea |
| ✅ | AI quota failure explained in plain language (what / why / steps) | Gemini refused requests on every configured key, so news was not analysed and emails may not be understood. / The free-tier daily or per-minute quota is used up |
| ✅ | Malformed AI output is logged as an incident | ai_bad_output |
| ✅ | HLTH sold by its 3-trading-day deadline | {"status":"closed","exit_reason":"deadline","entry_at":"2027-01-11T14:30:00.000Z","exit_at":"2027-01-13T19:30:00.000Z"} |
| ✅ | A run the host stopped is marked 'timeout' with a plain-language alert | timeout; A run was cut off before it finished |
| ✅ | The 10-minute scheduler starts a due slot on time (afternoon at 12:10) | run #32: afternoon |
| ✅ | A late second call for a slot that already ran is skipped | {"skipped":"afternoon already ran today (since 12:00 New York)"} |
| ✅ | Pilot end: no open positions left | db open: none; broker: none |
| ✅ | Every trade's written reason links to its news | 5 trades |
| ✅ | No position above 10% of the $100k book | largest ≈ 0.54% |
| ✅ | Cash never went negative | final cash $100008.58 |
| ✅ | Blocked news feed (PR Newswire 403) is logged once and counted, not spammed | A news source could not be read ×45 in 1 row(s), alerted=true |
| ✅ | Operator alert emails were sent for critical problems | [Anchorline alert] A news source could not be read / [Anchorline alert] AI usage limit reached / [Anchorline alert] A run was cut off before it finished |
| ✅ | A daily report went out every morning | 5/5 |
| ✅ | A hung AI call is cut off by its time limit instead of stalling the run | Gemini call timed out after 2s |
| ✅ | Stake ladder: $100 at trust 1.0, $1,000 at 1.5, $10 at 0.5 | 10 / 100 / 1000 / 10000 |
| ✅ | Trust starts at 1, rises after a win, falls after a loss, and stays within 0–2 | one win → 1.25, one loss → 0.75, 30 wins → 1.98, 30 losses → 0.02 |
| ✅ | Buys from sources with no track record use the $100 starting stake (whole shares, at most 3x) | NOVA $51, HLTH $73, ORBT $82, WAVE $61 |
| ✅ | A source that keeps being right gets bigger positions | LATE $536 (trust 1.37) |
| ✅ | No calls escaped to the real internet |  |

## Trades

| Symbol | Qty | Entry | Status | Exit reason | P&L |
|---|---|---|---|---|---|
| NOVA | 1 | 51 | closed | take_profit | 4.08 |
| HLTH | 1 | 73 | closed | deadline | 1.38 |
| ORBT | 2 | 41 | closed | stop_loss | -3.44 |
| WAVE | 1 | 61 | closed | deadline | 1.73 |
| LATE | 21 | 25.5 | closed | pilot_end | 4.83 |

Total realised P&L: $8.58; final simulated cash $100008.58.

## Problems the system logged (as the operator sees them on /health)

### 🟠 A news source could not be read (×45, alert emailed)
*Where:* news feed prnewswire

**What happened:** One news feed failed (news feed prnewswire); the others were still used.

**Why (root cause):** The feed was down, changed its address, or blocked the request.

**What to do:**
- No action needed if it recovers on the next run.
- If one source fails every run, mute it on the Sources page so it doesn't slow runs down.

<sub>Technical detail: https://www.prnewswire.com/rss/financial-services-latest-news/acquisitions-mergers-and-takeovers-list.rss -> HTTP 403</sub>

### 🟠 Alpaca was unavailable (×1)
*Where:* buy order for FAIL

**What happened:** Alpaca's servers returned an error.

**Why (root cause):** A temporary problem on Alpaca's side.

**What to do:**
- No action needed: the next scheduled run retries.
- If it lasts more than an hour, check status.alpaca.markets.

<sub>Technical detail: Alpaca POST /v2/orders -> 500: {"message":"internal server error"}</sub>

### 🔴 AI usage limit reached (×1, alert emailed)
*Where:* morning run: trade step

**What happened:** Gemini refused requests on every configured key, so news was not analysed and emails may not be understood.

**Why (root cause):** The free-tier daily or per-minute quota is used up on all keys.

**What to do:**
- Add another key as GEMINI_API_KEY2 / GEMINI_API_KEY3 (from a different Google project) or enable billing on the existing one.
- In Vercel: Project → Settings → Environment Variables (Production), then Deployments → Redeploy.
- Quotas reset daily (midnight Pacific).

<sub>Technical detail: {"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}</sub>

### 🟠 AI returned an unreadable answer (×1)
*Where:* midday run: trade step

**What happened:** The AI's reply could not be read (midday run: trade step).

**Why (root cause):** The model occasionally returns malformed or incomplete output.

**What to do:**
- No action needed for a one-off: the step is retried on the next run (emails get a 'please resend' reply).
- If it repeats, check the model name in GEMINI_MODEL.

<sub>Technical detail: Expected double-quoted property name in JSON at position 35 (line 1 column 36)</sub>

### 🔴 A run was cut off before it finished (×1, alert emailed)
*Where:* afternoon run #31

**What happened:** afternoon run #31 was stopped by Vercel at the 5-minute limit. Whatever it had not finished (reading news, checking risk, placing orders) did not happen.

**Why (root cause):** One step ran too long, most often a slow AI response, so the run hit the host's time limit.

**What to do:**
- No action needed for a one-off: the 10-minute scheduler retries the slot while its window is open.
- Open the run on the Activity page: its log shows the last step it reached.
- If it repeats, add more Gemini keys (GEMINI_API_KEYS, comma-separated, from different Google projects) so news batches are read in parallel.

<sub>Technical detail: Run timed out: stopped by the host (FUNCTION_INVOCATION_TIMEOUT) before it finished</sub>
