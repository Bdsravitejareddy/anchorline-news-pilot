// Source discovery with strict trust. A vetted candidate (source-registry.ts) is added when its feed works and names
// listed companies. It starts on probation: its stories are read, and each one that names a stock is recorded as a
// "trial" with the price at the time, but nothing is bought from it (risk.ts). After TRIAL_DAYS the stock's move is
// compared with SPY's over the same window. A story is right if the stock beat SPY. No orders are placed for trials.
import { q, one } from "../db";
import { alpaca } from "../alpaca";
import { CANDIDATE_SOURCES } from "./source-registry";
import type { NewsInput } from "./news";
import type { Run } from "../runs";

export const DISCOVERY = {
  adoptMinItems: 5,          // fresh items the feed must return when it is checked
  adoptMinCompanyItems: 3,   // of those, items that name a company in the trading universe
  trialDays: 7,              // ~5 trading days between a story and its measurement
  trialsPerRun: 200,         // recorded and measured per ingest run (keeps API calls bounded)
  promoteMinTrials: 20,      // resolved trials needed before promotion
  promoteMinHitRate: 0.6,    // 3 out of 5 right is not enough: 60% or better
  retireMinTrials: 30,
  retireBelowHitRate: 0.4,
};
const BENCHMARK = "SPY";

type FeedReader = (key: string, url: string) => Promise<NewsInput[]>;

/** Adds candidates whose feed works and names companies we trade, on probation. Returns the keys added. */
export async function discoverSources(run: Run, read: FeedReader): Promise<string[]> {
  const added: string[] = [];
  for (const c of CANDIDATE_SOURCES) {
    if (await one("SELECT 1 FROM sources WHERE key = $1", [c.key])) continue;
    let items: NewsInput[];
    try {
      items = await read(c.key, c.feedUrl);
    } catch (e) {
      run.problem(`source check ${c.key}`, e);
      continue;
    }
    const company = items.filter(i => i.symbols.length > 0).length;
    if (items.length < DISCOVERY.adoptMinItems || company < DISCOVERY.adoptMinCompanyItems) {
      run.note(`source ${c.name}: not added (${items.length} recent items, ${company} about listed companies)`);
      continue;
    }
    await q(
      `INSERT INTO sources (key, name, kind, trust, feed_url, status, proposed_at, status_at)
       VALUES ($1, $2, $3, 1, $4, 'probation', now(), now()) ON CONFLICT (key) DO NOTHING`,
      [c.key, c.name, c.kind, c.feedUrl]);
    await q("INSERT INTO interventions (action, detail, actor) VALUES ('source_proposed', $1, 'discovery')",
      [JSON.stringify({ source: c.key, name: c.name, feed: c.feedUrl, basis: c.basis, recentItems: items.length, companyItems: company })]);
    run.note(`source ${c.name} added on probation (${items.length} recent items, ${company} about listed companies)`);
    added.push(c.key);
  }
  return added;
}

/** Records a trial for each new probation story that names a stock, at the price seen now. No orders are placed. */
export async function recordTrials(run: Run): Promise<number> {
  const rows = await q<{ news_id: number; source_key: string; symbol: string }>(
    `SELECT n.id AS news_id, n.source_key, sym.symbol
       FROM news_items n
       JOIN sources s ON s.key = n.source_key AND s.status = 'probation'
       CROSS JOIN LATERAL unnest(n.symbols) AS sym(symbol)
      WHERE n.fetched_at > now() - interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM source_trials t WHERE t.news_id = n.id AND t.symbol = sym.symbol)
      ORDER BY n.id LIMIT $1`, [DISCOVERY.trialsPerRun]);
  if (!rows.length) return 0;
  let prices: Record<string, number>;
  try {
    prices = await alpaca.latestTrades([...new Set([...rows.map(r => r.symbol), BENCHMARK])]);
  } catch (e) {
    run.problem("source trials (prices)", e);
    return 0;
  }
  let recorded = 0;
  for (const r of rows) {
    const stock = prices[r.symbol], spy = prices[BENCHMARK];
    if (!stock || !spy) continue;
    await q(
      `INSERT INTO source_trials (news_id, symbol, source_key, stock_seen, spy_seen) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (news_id, symbol) DO NOTHING`, [r.news_id, r.symbol, r.source_key, stock, spy]);
    recorded++;
  }
  return recorded;
}

/** Measures trials older than TRIAL_DAYS: right if the stock's return beat SPY's over the same window. */
export async function resolveTrials(run: Run): Promise<number> {
  const due = await q<{ news_id: number; symbol: string; stock_seen: number; spy_seen: number }>(
    `SELECT news_id, symbol, stock_seen, spy_seen FROM source_trials
      WHERE resolved_at IS NULL AND seen_at <= now() - make_interval(days => $1) LIMIT $2`,
    [DISCOVERY.trialDays, DISCOVERY.trialsPerRun]);
  if (!due.length) return 0;
  let prices: Record<string, number>;
  try {
    prices = await alpaca.latestTrades([...new Set([...due.map(d => d.symbol), BENCHMARK])]);
  } catch (e) {
    run.problem("source trials (measuring)", e);
    return 0;
  }
  const spyNow = prices[BENCHMARK];
  let resolved = 0;
  for (const d of due) {
    const stockNow = prices[d.symbol];
    if (!stockNow || !spyNow) continue;
    const hit = stockNow / d.stock_seen - 1 > spyNow / d.spy_seen - 1;
    await q(
      `UPDATE source_trials SET resolved_at = now(), stock_later = $3, spy_later = $4, hit = $5
        WHERE news_id = $1 AND symbol = $2`, [d.news_id, d.symbol, stockNow, spyNow, hit]);
    resolved++;
  }
  return resolved;
}

/** Promotes or retires probation sources on their measured hit rate. Returns the changes made. */
export async function reviewProbation(run: Run): Promise<{ key: string; to: string }[]> {
  const changes: { key: string; to: string }[] = [];
  const rows = await q<{ key: string; name: string; trials: number; hits: number }>(
    `SELECT s.key, s.name,
            count(t.news_id)::int AS trials,
            count(t.news_id) FILTER (WHERE t.hit)::int AS hits
       FROM sources s LEFT JOIN source_trials t ON t.source_key = s.key AND t.resolved_at IS NOT NULL
      WHERE s.status = 'probation' GROUP BY s.key, s.name`);

  for (const r of rows) {
    const trials = Number(r.trials), hits = Number(r.hits);
    const rate = trials ? hits / trials : 0;
    let to: "active" | "retired" | null = null;
    if (trials >= DISCOVERY.promoteMinTrials && rate >= DISCOVERY.promoteMinHitRate) to = "active";
    else if (trials >= DISCOVERY.retireMinTrials && rate < DISCOVERY.retireBelowHitRate) to = "retired";
    if (!to) continue;
    await q("UPDATE sources SET status = $2, status_at = now(), updated_at = now() WHERE key = $1", [r.key, to]);
    await q("INSERT INTO interventions (action, detail, actor) VALUES ($1, $2, 'discovery')",
      [to === "active" ? "source_promoted" : "source_retired",
        JSON.stringify({ source: r.key, name: r.name, trials, hits, hitRate: Number(rate.toFixed(2)) })]);
    run.note(`source ${r.name} ${to === "active" ? "promoted to active" : "retired"} (${hits} of ${trials} stories beat ${BENCHMARK})`);
    changes.push({ key: r.key, to });
  }
  return changes;
}
