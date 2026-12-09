// Pull the actual announcement text for 8-K filings.
// The EDGAR "current filings" feed only lists item numbers (e.g. "Item 2.02 Results of Operations"), which tells
// the analyst nothing about whether results beat or guidance rose. For material filings we open the filing's
// directory listing, pick the press-release exhibit (EX-99.x) — or the main 8-K document if there is none —
// and keep the opening ~1,500 characters of plain text, where releases put the headline numbers.

const MAX_DOC_BYTES = 600_000;
export const SEC8K_TEXT_CHARS = 1500;

export type FilingDoc = { type: string; href: string; description: string };

/** Parse the "Document Format Files" table of an EDGAR filing index page. Pure; exported for testing. */
export function parseFilingIndex(html: string): FilingDoc[] {
  const table = html.match(/<table class="tableFile"[^>]*summary="Document Format Files"[\s\S]*?<\/table>/i)?.[0] ?? "";
  const docs: FilingDoc[] = [];
  for (const row of table.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
    if (cells.length < 4) continue;
    const href = cells[2].match(/href="([^"]+)"/i)?.[1]?.replace(/^\/ix\?doc=/, "");
    if (!href || !/\.html?$/i.test(href)) continue;
    docs.push({ href, type: cells[3].replace(/<[^>]+>/g, "").trim().toUpperCase(), description: cells[1].replace(/<[^>]+>/g, "").trim() });
  }
  return docs;
}

/** Press-release exhibit (EX-99.1 first, then other EX-99.x), else the 8-K body itself. Never contracts (EX-10) etc. */
export function pickDocument(docs: FilingDoc[]): FilingDoc | null {
  const ex99 = docs.filter(d => /^EX-99/.test(d.type)).sort((a, b) => a.type.localeCompare(b.type));
  return ex99[0] ?? docs.find(d => /^8-K/.test(d.type)) ?? null;
}

const safeChar = (n: number) => (Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : " ");

/** HTML → readable text: drop scripts/styles/hidden XBRL headers, tags and entities; collapse whitespace. */
export function htmlToPlain(html: string): string {
  return html
    .replace(/<(script|style|ix:header|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<div[^>]*display:\s*none[\s\S]*?<\/div>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xa0;/gi, " ")
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#8217;|&rsquo;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/gi, '"').replace(/&#8212;|&mdash;/gi, "—").replace(/&#8211;|&ndash;/gi, "–")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&[a-z]+;/gi, " ")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Skip the cover-page boilerplate and keep the substantive opening of the release. Pure; exported for testing. */
export function substantiveExcerpt(text: string, max = SEC8K_TEXT_CHARS): string {
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
  const boiler = /^(exhibit\s*99|press release|for immediate release|news release|contacts?:|investor|media|page \d|\(?\d{3}\)?[ -]\d{3}-\d{4}|securities and exchange commission|washington, d\.?c\.?|form 8-k|current report|pursuant to section|commission file|\(exact name|\(state or other|\(i\.?r\.?s\.?|check the appropriate box|☐|indicate by check mark)/i;
  // Start at the first line that reads like a sentence or headline (long enough, not boilerplate).
  let start = lines.findIndex(l => l.length >= 40 && !boiler.test(l));
  if (start < 0) start = 0;
  return lines.slice(start).join(" ").replace(/\s+/g, " ").slice(0, max).trim();
}

/** For the 8-K body: skip the cover page and start at the first "Item X.XX" section. Pure; exported for testing. */
export function itemSection(text: string): string {
  const flat = text.replace(/\s+/g, " ");
  const afterCover = flat.search(/emerging growth company|securities registered pursuant to section 12\(b\)/i);
  const from = afterCover >= 0 ? afterCover : 0;
  const rel = flat.slice(from).search(/Item\s+\d\.\d\d/i);
  return rel >= 0 ? flat.slice(from + rel) : flat;
}

export async function fetch8kText(filingIndexUrl: string, fetchText: (url: string) => Promise<string>): Promise<string | null> {
  const doc = pickDocument(parseFilingIndex(await fetchText(filingIndexUrl)));
  if (!doc) return null;
  const html = (await fetchText(new URL(doc.href, "https://www.sec.gov").toString())).slice(0, MAX_DOC_BYTES);
  const plain = htmlToPlain(html);
  const body = /^8-K/.test(doc.type) ? itemSection(plain) : plain.replace(/^[\s\S]*?for immediate release/i, "");
  const excerpt = substantiveExcerpt(body);
  return excerpt.length >= 80 ? `[${doc.type}] ${excerpt}` : null;
}

/** Run async tasks with limited concurrency (EDGAR asks for ≤10 requests/second). */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  }));
  return out;
}
