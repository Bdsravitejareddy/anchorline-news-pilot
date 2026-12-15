// Operator diagnostics (protected by CRON_SECRET): database and broker state in one JSON response.
// Personal mail from non-authorized senders is omitted (only pilot-relevant emails are listed).
import { NextResponse } from "next/server";
import { authorized } from "@/lib/runs";
import { q } from "@/lib/db";
import { alpaca } from "@/lib/alpaca";
import { getRules, env, tradingLive, nyDate } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const safe = <T,>(p: Promise<T>) => p.catch(e => ({ error: String((e as Error)?.message || e) }));
  const [rules, emails, decisions, trades, news, runs, aiCost, account, positions, openOrders, clock] = await Promise.all([
    safe(getRules()),
    safe(q(`SELECT id, direction, from_addr, to_addr, subject, authenticated, classification, left(action_taken, 300) AS action_taken, received_at
            FROM emails WHERE direction = 'out' OR classification NOT IN ('ignored') ORDER BY id DESC LIMIT 25`)),
    safe(q(`SELECT run_id, symbol, round(conviction::numeric,2) AS conviction, round(source_trust::numeric,2) AS trust,
                   round(score::numeric,2) AS score, action, skip_reason, left(reason, 200) AS reason, created_at
            FROM decisions ORDER BY id DESC LIMIT 40`)),
    safe(q(`SELECT id, symbol, status, qty, entry_price, exit_price, entry_at, exit_at, deadline_date, exit_reason,
                   round(return_pct::numeric,2) AS return_pct, round(alpha_pct::numeric,2) AS alpha_pct, left(catalyst, 160) AS catalyst
            FROM trades ORDER BY id DESC LIMIT 40`)),
    safe(q(`SELECT source_key, count(*)::int AS total,
                   count(*) FILTER (WHERE COALESCE(published_at, fetched_at) > now() - interval '24 hours')::int AS last_24h,
                   count(*) FILTER (WHERE NOT analyzed)::int AS unanalyzed, max(COALESCE(published_at, fetched_at)) AS newest
            FROM news_items GROUP BY source_key ORDER BY source_key`)),
    safe(q(`SELECT id, kind, status, dry_run, started_at, finished_at, left(error, 200) AS error FROM runs ORDER BY id DESC LIMIT 20`)),
    safe(q(`SELECT * FROM ai_usage ORDER BY 1 DESC LIMIT 5`)),
    safe(alpaca.account()), safe(alpaca.positions()), safe(alpaca.orders("open")), safe(alpaca.clock()),
  ]);
  return NextResponse.json({
    now: new Date().toISOString(), nyDate: nyDate(), tradingLive: tradingLive(),
    config: { reportTo: env.reportTo(), authorizedSenders: env.authorizedSenders(), pilotStart: env.pilotStart(), pilotEnd: env.pilotEnd(),
      appUrl: env.appUrl(), gmailUser: process.env.GMAIL_USER || null,
      set: Object.fromEntries(["DATABASE_URL", "ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "GEMINI_API_KEY", "GEMINI_API_KEYS", "GMAIL_USER",
        "GMAIL_APP_PASSWORD", "CRON_SECRET", "ADMIN_PASSWORD", "APP_URL", "SEC_USER_AGENT", "FORCE_TRADING"].map(k => [k, !!process.env[k]])) },
    clock, account, positions, openOrders, rules, runs, news, decisions, trades, emails, aiCost,
  });
}
