// News ingestion: pull public sources, normalise, upsert into news_items (dedup on url).
// Every source is isolated: a failing/slow feed is noted on the run and skipped.
import { XMLParser } from "fast-xml-parser";
import { q } from "../db";
import { alpaca } from "../alpaca";
import { env } from "../config";
import type { Run } from "../runs";
import { decodeEntities, stripHtml } from "./util";
import { extractTickers, extractUniverseTickers } from "./tickers";
import { googleAlertsFromEmail, googleAlertsFromRss } from "./googleAlerts";
import { fetch8kText, mapLimit } from "./sec8kText";
import { discoverSources, recordTrials, resolveTrials, reviewProbation } from "./discover";

export type NewsInput = {
  source_key: string; external_id: string | null; url: string; headline: string; summary: string | null;
  symbols: string[]; published_at: string | null;
};

const FETCH_TIMEOUT_MS = 20000;
const MAX_AGE_HOURS = 36; // don't store stale items; analysis only looks at the last 24h anyway

// Feed URLs verified with curl on 2026-12-08. GlobeNewswire RSS returned 403 (Akamai bot block) and was dropped;
// the 'globenewswire' source row stays in the DB but receives no items.
const PRNEWSWIRE_FEEDS = [
  "https://www.prnewswire.com/rss/news-releases-list.rss",
  "https://www.prnewswire.com/rss/financial-services-latest-news/earnings-list.rss",
  "https://www.prnewswire.com/rss/financial-services-latest-news/acquisitions-mergers-and-takeovers-list.rss",
];
const BUSINESSWIRE_FEEDS = [
  "https://feed.businesswire.com/rss/home/?rss=G1QFDERJXkJeGVtRWA==", // broad tech/corporate stream (~50 items/day)
  "https://feed.businesswire.com/rss/home/?rss=G1QFDERJXkJeEF9YXA==", // earnings
];
const SEC_8K_ATOM = "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&count=100&output=atom";
// 8-K items that can be price-moving: agreements, M&A, bankruptcy, results, impairments, delisting, restatements,
// change of control, officer changes, Reg FD / other events (usually the press release itself).
const MATERIAL_8K_ITEMS = new Set(["1.01", "1.02", "1.03", "2.01", "2.02", "2.05", "2.06", "3.01", "4.02", "5.01", "5.02", "7.01", "8.01"]);
const SEC_TICKERS = "https://www.sec.gov/files/company_tickers.json";
const FED_FEED = "https://www.federalreserve.gov/feeds/press_all.xml";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", trimValues: true });

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": env.secUserAgent(), Accept: "application/rss+xml, application/atom+xml, application/xml, application/json, */*" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

/** XML node → plain string (handles CDATA/text objects and attributes-only nodes). */
function text(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("#text" in o) return text(o["#text"]);
    if ("@_href" in o) return text(o["@_href"]);
  }
  return "";
}
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function isoOrNull(s: string): string | null {
  if (!s) return null;
  // Business Wire uses "UT" as the zone, which Date can't parse.
  const d = new Date(s.replace(/\bUT$/, "UTC"));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function fresh(iso: string | null, maxAgeHours = MAX_AGE_HOURS): boolean {
  if (!iso) return true; // unknown date: keep (fetched_at is used as fallback)
  return Date.now() - new Date(iso).getTime() < maxAgeHours * 3600_000;
}

/** Generic RSS 2.0 parsing for newswires; tickers come from "(NYSE: XYZ)" style patterns. */
/** Every listed US ticker (from the SEC company list), used to tag headlines that name a stock without its exchange. */
async function tickerUniverse(): Promise<Set<string>> {
  try { return new Set((await cikToTicker()).values()); }
  catch { return new Set(); }
}

// Broad market queries on Google News (free RSS). They cover thousands of companies that have no exchange tag in the headline.
const GOOGLE_NEWS_QUERIES = [
  '(earnings OR guidance OR "raises outlook" OR "cuts outlook" OR "beats estimates") shares stock when:1d',
  '(contract OR partnership OR acquisition OR "agreement to acquire" OR merger) shares stock when:1d',
  '(FDA OR "clinical trial" OR upgrade OR downgrade OR "price target" OR buyback) stock when:1d',
];
async function googleNews(universe: Set<string>): Promise<NewsInput[]> {
  const out: NewsInput[] = [];
  let failures = 0, lastError: unknown = null;
  for (const query of GOOGLE_NEWS_QUERIES) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    try {
      const doc = parser.parse(await fetchText(url));
      for (const it of asArray<any>(doc?.rss?.channel?.item)) {
        const link = text(it.link).trim();
        const full = decodeEntities(text(it.title)).trim();
        if (!link || !full) continue;
        const headline = full.replace(/\s+-\s+[^-]{1,60}$/, ""); // "Headline - Publisher" → "Headline"
        const summary = stripHtml(text(it.description)).slice(0, 800);
        const published_at = isoOrNull(text(it.pubDate));
        if (!fresh(published_at)) continue;
        out.push({
          source_key: "google_news", external_id: text(it.guid) || null, url: link, headline, summary: summary || null,
          symbols: extractUniverseTickers(`${headline} ${summary}`, universe), published_at,
        });
      }
    } catch (e) {
      failures++; lastError = e; // keep the other queries; fail only if every query failed
    }
  }
  if (failures === GOOGLE_NEWS_QUERIES.length) throw lastError;
  return out;
}

async function rssSource(sourceKey: string, urls: string[], run: Run, universe: Set<string> = new Set()): Promise<NewsInput[]> {
  const out: NewsInput[] = [];
  for (const url of urls) {
    try {
      const doc = parser.parse(await fetchText(url));
      for (const it of asArray<any>(doc?.rss?.channel?.item)) {
        const link = text(it.link).trim();
        const headline = decodeEntities(text(it.title)).trim();
        if (!link || !headline) continue;
        const summary = stripHtml(text(it.description)).slice(0, 1200);
        const published_at = isoOrNull(text(it.pubDate));
        if (!fresh(published_at)) continue;
        // Strip tracking query (?feedref=...) so the same release dedups across feeds.
        const cleanUrl = sourceKey === "businesswire" ? link.replace(/\?feedref=.*$/, "") : link;
        out.push({
          source_key: sourceKey, external_id: text(it.guid) || null, url: cleanUrl, headline, summary: summary || null,
          symbols: [...new Set([...extractTickers(`${headline} ${summary}`), ...extractUniverseTickers(`${headline} ${summary}`, universe)])],
          published_at,
        });
      }
    } catch (e) {
      run.problem(`news feed ${sourceKey}`, e);
    }
  }
  return out;
}

async function alpacaNews(): Promise<NewsInput[]> {
  const start = new Date(Date.now() - 18 * 3600_000).toISOString();
  const out: NewsInput[] = [];
  let token: string | undefined;
  for (let page = 0; page < 6; page++) {
    const r = await alpaca.news(start, 50, token);
    for (const a of r.news || []) {
      if (!a.url || !a.headline) continue; // committee rule: we only cite news with a real, fetchable URL
      out.push({
        source_key: "alpaca_news", external_id: String(a.id), url: a.url, headline: a.headline.trim(),
        summary: a.summary ? stripHtml(a.summary).slice(0, 1200) : null,
        symbols: (a.symbols || []).map(s => s.toUpperCase()), published_at: a.created_at || null,
      });
    }
    if (!r.next_page_token) break;
    token = r.next_page_token;
  }
  return out;
}

// CIK → ticker map, cached in module memory for 24h (the file is ~800KB).
let cikMap: { at: number; map: Map<number, string> } | null = null;
async function cikToTicker(): Promise<Map<number, string>> {
  if (cikMap && Date.now() - cikMap.at < 24 * 3600_000) return cikMap.map;
  const raw = JSON.parse(await fetchText(SEC_TICKERS)) as Record<string, { cik_str: number; ticker: string }>;
  const map = new Map<number, string>();
  // The file lists the primary class first, so keep the first ticker seen per CIK.
  for (const v of Object.values(raw)) if (!map.has(v.cik_str)) map.set(v.cik_str, v.ticker.toUpperCase().replace("-", "."));
  cikMap = { at: Date.now(), map };
  return map;
}

async function sec8k(): Promise<NewsInput[]> {
  const [xml, map] = await Promise.all([fetchText(SEC_8K_ATOM), cikToTicker()]);
  const doc = parser.parse(xml);
  const out: NewsInput[] = [];
  for (const e of asArray<any>(doc?.feed?.entry)) {
    const title = decodeEntities(text(e.title)); // "8-K - Company Name (0001234567) (Filer)"
    const m = title.match(/^(\S+)\s+-\s+(.*?)\s+\((\d{6,10})\)/);
    if (!m) continue;
    const ticker = map.get(Number(m[3]));
    if (!ticker) continue; // private/debt-only filers (FHLBs, trusts...) are not tradable for us
    const link = text(asArray<any>(e.link)[0]);
    if (!link) continue;
    // Summary lists the 8-K items (e.g. "Item 2.02: Results of Operations..."), which is the actual event.
    const items = stripHtml(text(e.summary)).replace(/Filed:.*?Size:\s*\S+\s*\S+/i, "").trim();
    const published_at = isoOrNull(text(e.updated));
    // Skip filings that only carry routine items (shareholder votes, exhibits, debt issuance...): no tradable catalyst.
    const itemNos = [...items.matchAll(/Item (\d\.\d\d)/g)].map(x => x[1]);
    if (itemNos.length && !itemNos.some(n => MATERIAL_8K_ITEMS.has(n))) continue;
    if (!fresh(published_at)) continue;
    out.push({
      source_key: "sec_8k", external_id: text(e.id) || null, url: link,
      headline: `${m[1]} filed by ${m[2]} (${ticker})${items ? ` — ${items.slice(0, 160)}` : ""}`,
      summary: items || null, symbols: [ticker], published_at,
    });
  }
  return enrich8k(out);
}

// Which 8-K items are worth opening, most decision-relevant first.
const ENRICH_PRIORITY = ["2.02", "1.01", "2.01", "8.01", "7.01", "1.02", "2.05", "2.06", "4.02", "5.02", "3.01"];
const ENRICH_MAX = 25;

/** Attach the press-release text to new material 8-Ks (skips ones already stored, so each filing is fetched once). */
async function enrich8k(items: NewsInput[]): Promise<NewsInput[]> {
  if (!items.length) return items;
  const known = new Set((await q<{ url: string }>("SELECT url FROM news_items WHERE url = ANY($1)", [items.map(i => i.url)])).map(r => r.url));
  const rank = (i: NewsInput) => {
    const nos = [...(i.summary || "").matchAll(/Item (\d\.\d\d)/g)].map(x => x[1]);
    const r = Math.min(...nos.map(n => { const k = ENRICH_PRIORITY.indexOf(n); return k < 0 ? 99 : k; }), 99);
    return r;
  };
  const todo = items.filter(i => !known.has(i.url)).sort((a, b) => rank(a) - rank(b)).slice(0, ENRICH_MAX);
  await mapLimit(todo, 3, async item => {
    try {
      const text = await fetch8kText(item.url, fetchText);
      if (text) item.summary = `${item.summary ?? ""}${item.summary ? " | " : ""}Filing text: ${text}`;
    } catch {
      /* keep the item with its item-number summary */
    }
  });
  return items;
}

async function fed(): Promise<NewsInput[]> {
  const doc = parser.parse(await fetchText(FED_FEED));
  const out: NewsInput[] = [];
  for (const it of asArray<any>(doc?.rss?.channel?.item)) {
    const link = text(it.link).trim(), headline = decodeEntities(text(it.title)).trim();
    if (!link || !headline) continue;
    const published_at = isoOrNull(text(it.pubDate));
    if (!fresh(published_at, 72)) continue; // Fed releases are rare; keep 3 days of macro context
    const cat = text(it.category);
    out.push({
      source_key: "fed", external_id: text(it.guid) || null, url: link, headline,
      summary: [cat && `[${cat}]`, stripHtml(text(it.description))].filter(Boolean).join(" ").slice(0, 800) || null,
      symbols: [], published_at,
    });
  }
  return out;
}

/** Bulk upsert in one round trip using unnest; returns number of newly inserted rows. */
export async function upsertNews(items: NewsInput[]): Promise<number> {
  const seen = new Set<string>();
  const rows = items.filter(i => i.url.length < 2000 && !seen.has(i.url) && (seen.add(i.url), true));
  if (!rows.length) return 0;
  const inserted = await q<{ id: number }>(
    `INSERT INTO news_items (source_key, external_id, url, headline, summary, symbols, published_at)
     SELECT s, e, u, h, NULLIF(m, ''), CASE WHEN y = '' THEN '{}'::text[] ELSE string_to_array(y, ',') END, p
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::timestamptz[]) AS t(s, e, u, h, m, y, p)
     ON CONFLICT (url) DO NOTHING RETURNING id`,
    [rows.map(r => r.source_key), rows.map(r => r.external_id), rows.map(r => r.url), rows.map(r => r.headline.slice(0, 500)),
     rows.map(r => r.summary ?? ""), rows.map(r => r.symbols.join(",")), rows.map(r => r.published_at)],
  );
  return inserted.length;
}

export async function ingestNews(run: Run): Promise<number> {
  // Sources added after the schema was first applied: make sure their row exists (the schema is not re-run on existing databases).
  await q("INSERT INTO sources (key, name, kind, trust) VALUES ('google_news','Google News (broad market queries)','newswire',1) ON CONFLICT (key) DO NOTHING")
    .catch(() => {});
  const universe = await tickerUniverse();
  // Vetted candidates are checked for a working feed and promoted or retired on their track record (discover.ts).
  await discoverSources(run, (key, url) => rssSource(key, [url], run, universe)).catch(e => run.problem("source discovery", e));
  const probation = await q<{ key: string; feed_url: string }>(
    "SELECT key, feed_url FROM sources WHERE status = 'probation' AND feed_url IS NOT NULL").catch(() => []);
  const sources: [string, () => Promise<NewsInput[]>][] = [
    ...probation.map(p => [p.key, () => rssSource(p.key, [p.feed_url], run, universe)] as [string, () => Promise<NewsInput[]>]),
    ["alpaca_news", alpacaNews],
    ["sec_8k", sec8k],
    ["prnewswire", () => rssSource("prnewswire", PRNEWSWIRE_FEEDS, run, universe)],
    ["businesswire", () => rssSource("businesswire", BUSINESSWIRE_FEEDS, run, universe)],
    ["google_news", () => googleNews(universe)],
    ["fed", fed],
    ["google_alerts", async () => [...await googleAlertsFromEmail(), ...await googleAlertsFromRss(fetchText)]],
  ];
  const results = await Promise.all(sources.map(async ([key, fn]) => {
    try {
      const items = await fn();
      const n = await upsertNews(items);
      return { key, fetched: items.length, inserted: n };
    } catch (e) {
      run.problem(`news source ${key}`, e);
      return { key, fetched: 0, inserted: 0, failed: true };
    }
  }));
  const total = results.reduce((s, r) => s + r.inserted, 0);
  run.note(`news: ingested ${total} new items`, results);
  // Probation sources: record their stories as trials, measure older trials, then promote or retire on the results.
  await recordTrials(run).catch(e => run.problem("source trials", e));
  await resolveTrials(run).catch(e => run.problem("source trials", e));
  await reviewProbation(run).catch(e => run.problem("source review", e));
  return total;
}
