import type { NewsLink } from "../lib/metrics";
import { timeBoth } from "./format";

export default function NewsLinks({ news }: { news: NewsLink[] }) {
  if (!news.length) return null;
  return (
    <ul className="news-list">
      {news.map(n => (
        <li key={n.id}>
          <a href={n.url} target="_blank" rel="noopener noreferrer">{n.headline}</a>{" "}
          <span className="muted">({n.source_key}{n.published_at ? `, ${timeBoth(n.published_at)}` : ""})</span>
        </li>
      ))}
    </ul>
  );
}
