// Source discovery with strict trust. A vetted candidate (source-registry.ts) is added on probation when its feed works
// and names companies we can trade. A probation source is read and measured, but its stories cannot trigger a trade
// (risk.ts rejects them) until it earns promotion: at least 3 weeks of company stories, and most of them confirmed by an
// established source reporting the same company within 48 hours. It is retired if its stories are mostly unconfirmed.
import { q, one } from "../db";
import { CANDIDATE_SOURCES } from "./source-registry";
import type { NewsInput } from "./news";
import type { Run } from "../runs";

export const DISCOVERY = {
  adoptMinItems: 5,          // fresh items the feed must return when it is checked
  adoptMinCompanyItems: 3,   // of those, items that name a company in the trading universe
  probationDays: 21,         // minimum time on probation before promotion
  promoteMinItems: 20,       // company-linked stories read while on probation
  promoteMinConfirmed: 0.6,  // share of those confirmed by an established active source
  retireMinItems: 30,
  retireBelowConfirmed: 0.2,
  confirmWindowHours: 48,
};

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

/** Promotes or retires probation sources on their track record. Returns the changes made. */
export async function reviewProbation(run: Run): Promise<{ key: string; to: string }[]> {
  const changes: { key: string; to: string }[] = [];
  const rows = await q<{ key: string; name: string; proposed_at: string; read: number; confirmed: number; oldest: string | null }>(
    `WITH mine AS (
       SELECT n.id, n.symbols, COALESCE(n.published_at, n.fetched_at) AS at, s.key, s.proposed_at
         FROM news_items n JOIN sources s ON s.key = n.source_key
        WHERE s.status = 'probation' AND cardinality(n.symbols) > 0 AND n.fetched_at >= s.proposed_at)
     SELECT s.key, s.name, s.proposed_at,
            (SELECT count(*)::int FROM mine m WHERE m.key = s.key) AS read,
            (SELECT count(*)::int FROM mine m WHERE m.key = s.key AND EXISTS (
               SELECT 1 FROM news_items o JOIN sources os ON os.key = o.source_key
                WHERE os.status = 'active' AND o.symbols && m.symbols
                  AND abs(extract(epoch FROM (COALESCE(o.published_at, o.fetched_at) - m.at))) <= $1 * 3600)) AS confirmed,
            (SELECT min(at)::text FROM mine m WHERE m.key = s.key) AS oldest
       FROM sources s WHERE s.status = 'probation'`, [DISCOVERY.confirmWindowHours]);

  for (const r of rows) {
    const read = Number(r.read), confirmed = Number(r.confirmed);
    const share = read ? confirmed / read : 0;
    const ageDays = r.proposed_at ? (Date.now() - new Date(r.proposed_at).getTime()) / 864e5 : 0;
    let to: "active" | "retired" | null = null;
    if (ageDays >= DISCOVERY.probationDays && read >= DISCOVERY.promoteMinItems && share >= DISCOVERY.promoteMinConfirmed) to = "active";
    else if (read >= DISCOVERY.retireMinItems && share < DISCOVERY.retireBelowConfirmed) to = "retired";
    if (!to) continue;
    await q("UPDATE sources SET status = $2, status_at = now(), updated_at = now() WHERE key = $1", [r.key, to]);
    await q("INSERT INTO interventions (action, detail, actor) VALUES ($1, $2, 'discovery')",
      [to === "active" ? "source_promoted" : "source_retired",
        JSON.stringify({ source: r.key, name: r.name, storiesRead: read, confirmed, confirmedShare: Number(share.toFixed(2)), ageDays: Math.floor(ageDays) })]);
    run.note(`source ${r.name} ${to === "active" ? "promoted to active" : "retired"} (${confirmed} of ${read} stories confirmed)`);
    changes.push({ key: r.key, to });
  }
  return changes;
}
