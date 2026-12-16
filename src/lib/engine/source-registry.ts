// Candidate news sources the discovery job may add. Only feeds that were checked by hand before they are listed here
// (the URL returned items, from an official publisher). The job never adds a feed that is not on this list.
// Each one starts on probation: it is read and measured but cannot trigger a trade until established sources confirm its stories.

export type CandidateSource = {
  key: string;
  name: string;
  kind: "filing" | "press_release" | "newswire" | "macro";
  feedUrl: string;
  /** Who publishes it and why it is trusted. */
  basis: string;
  /** Date the URL was last checked by hand (YYYY-MM-DD). */
  checkedOn: string;
};

export const CANDIDATE_SOURCES: CandidateSource[] = [
  {
    key: "sec_press",
    name: "SEC press releases",
    kind: "filing",
    feedUrl: "https://www.sec.gov/news/pressreleases.rss",
    basis: "U.S. Securities and Exchange Commission, official press releases.",
    checkedOn: "2026-12-16",
  },
  {
    key: "fda_press",
    name: "FDA press announcements",
    kind: "press_release",
    feedUrl: "https://www.fda.gov/about-fda/contact-fda/stay-informed/rss-feeds/press-releases/rss.xml",
    basis: "U.S. Food and Drug Administration, official press announcements (drug and device decisions).",
    checkedOn: "2026-12-16",
  },
];
