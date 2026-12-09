// Google Alerts as a news source.
// Alerts are delivered either by email (read from the pilot's Gmail over IMAP, read-only: nothing is marked
// seen) or as RSS (GOOGLE_ALERTS_RSS). Only alerts whose query is in GOOGLE_ALERT_QUERIES are used, so other
// alerts on the same Google account are ignored. Google's redirect links are unwrapped so every trade reason
// cites the original article.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { XMLParser } from "fast-xml-parser";
import { decodeEntities, stripHtml } from "./util";
import { extractTickers } from "./tickers";
import type { NewsInput } from "./news";

const DEFAULT_QUERIES = [
  "raises guidance", "raises outlook", "beats estimates", "lowers outlook", "cuts guidance", "fda approval",
  "fda approves", "to acquire", "definitive agreement", "merger agreement", "share repurchase", "buyback program",
  "awarded contract", "wins contract",
];
const LOOKBACK_HOURS = 36;
const SENDER = "googlealerts-noreply@google.com";

export function alertQueries(): string[] {
  const raw = process.env.GOOGLE_ALERT_QUERIES;
  return (raw ? raw.split(",") : DEFAULT_QUERIES).map(s => s.trim().toLowerCase().replace(/^"|"$/g, "")).filter(Boolean);
}

/** "Google Alert - raises guidance" → "raises guidance" (also handles quoted / OR queries). */
export function queryFromSubject(subject: string): string {
  return subject.replace(/^.*?google alert\s*[-–—:]\s*/i, "").trim().toLowerCase().replace(/"/g, "");
}

export function matchesQuery(subject: string, queries = alertQueries()): boolean {
  const q = queryFromSubject(subject);
  return !!q && queries.includes(q); // exact: other alerts on the account (e.g. "education csr") never match
}

/** https://www.google.com/url?rct=j&sa=t&url=https://site/article&ct=ga&... → https://site/article */
export function unwrapGoogleUrl(href: string): string | null {
  try {
    const u = new URL(decodeEntities(href));
    if (/(^|\.)google\.[a-z.]+$/.test(u.hostname) && u.pathname === "/url") {
      const target = u.searchParams.get("url") || u.searchParams.get("q");
      return target && /^https?:\/\//.test(target) ? target : null;
    }
    return /google\./.test(u.hostname) ? null : u.toString();
  } catch {
    return null;
  }
}

/** Extract article links + headlines (+ snippet that follows) from an alert email's HTML. */
export function parseAlertHtml(html: string): { url: string; headline: string; snippet: string }[] {
  const out: { url: string; headline: string; snippet: string }[] = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const anchors = [...html.matchAll(re)];
  anchors.forEach((m, i) => {
    const url = unwrapGoogleUrl(m[1]);
    const headline = stripHtml(m[2]).replace(/\s+/g, " ").trim();
    if (!url || !headline || headline.length < 12 || seen.has(url)) return;
    if (/^(flag as irrelevant|see more results|edit this alert|unsubscribe|rss|view all)/i.test(headline)) return;
    // Snippet: text between this anchor and the next one.
    const start = (m.index ?? 0) + m[0].length;
    const end = anchors[i + 1]?.index ?? Math.min(html.length, start + 1500);
    const snippet = stripHtml(html.slice(start, end)).replace(/\s+/g, " ").trim().slice(0, 400);
    seen.add(url);
    out.push({ url, headline, snippet });
  });
  return out;
}

function toItem(a: { url: string; headline: string; snippet: string }, query: string, published: Date | null, ext: string): NewsInput {
  return {
    source_key: "google_alerts",
    external_id: ext,
    url: a.url,
    headline: a.headline,
    summary: `[Google Alert: "${query}"] ${a.snippet}`.slice(0, 1000),
    symbols: extractTickers(`${a.headline} ${a.snippet}`),
    published_at: published ? published.toISOString() : null,
  };
}

/** Read matching alert emails from the last LOOKBACK_HOURS. Read-only: flags are never changed. */
export async function googleAlertsFromEmail(): Promise<NewsInput[]> {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return [];
  const queries = alertQueries();
  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true, logger: false,
    auth: { user, pass: pass.replace(/\s+/g, "") },
  });
  client.on("error", () => {});
  await client.connect();
  const items: NewsInput[] = [];
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const since = new Date(Date.now() - LOOKBACK_HOURS * 3600_000);
      const found = await client.search({ from: SENDER, since }, { uid: true });
      const uids = Array.isArray(found) ? found : [];
      if (!uids.length) return [];
      const envs = await client.fetchAll(uids, { uid: true, envelope: true }, { uid: true });
      const wanted = envs.filter(e => matchesQuery(e.envelope?.subject || "", queries)).map(e => e.uid).slice(-60);
      if (!wanted.length) return [];
      const msgs = await client.fetchAll(wanted, { uid: true, source: true }, { uid: true });
      for (const m of msgs) {
        if (!m.source) continue;
        const p = await simpleParser(m.source);
        const query = queryFromSubject(p.subject || "");
        const html = typeof p.html === "string" ? p.html : "";
        for (const a of parseAlertHtml(html)) items.push(toItem(a, query, p.date ?? null, `ga-mail-${m.uid}`));
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
  return items;
}

/** RSS delivery: comma-separated feed URLs in GOOGLE_ALERTS_RSS (Atom format). */
export async function googleAlertsFromRss(fetchText: (url: string) => Promise<string>): Promise<NewsInput[]> {
  const urls = (process.env.GOOGLE_ALERTS_RSS || "").split(",").map(s => s.trim()).filter(Boolean);
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", trimValues: true });
  const items: NewsInput[] = [];
  for (const feedUrl of urls) {
    const xml = parser.parse(await fetchText(feedUrl));
    const feed = xml.feed || {};
    const query = queryFromSubject(String(feed.title?.["#text"] ?? feed.title ?? ""));
    const entries = Array.isArray(feed.entry) ? feed.entry : feed.entry ? [feed.entry] : [];
    for (const e of entries) {
      const href = e.link?.["@_href"] ?? "";
      const url = unwrapGoogleUrl(href);
      const headline = stripHtml(decodeEntities(String(e.title?.["#text"] ?? e.title ?? ""))).trim();
      if (!url || !headline) continue;
      const snippet = stripHtml(decodeEntities(String(e.content?.["#text"] ?? e.content ?? ""))).slice(0, 400);
      const published = e.published ? new Date(e.published) : null;
      items.push(toItem({ url, headline, snippet }, query, published, String(e.id ?? url)));
    }
  }
  return items;
}
