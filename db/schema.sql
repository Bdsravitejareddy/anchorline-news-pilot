-- Anchorline News-Driven Pilot schema (idempotent)
CREATE TABLE IF NOT EXISTS rules (
  id INT PRIMARY KEY DEFAULT 1,
  params JSONB NOT NULL,                -- see RuleParams in src/lib/config.ts
  extra_instructions TEXT[] NOT NULL DEFAULT '{}',  -- free-text conditions from Karthik, injected into prompts
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rule_changes (
  id SERIAL PRIMARY KEY,
  email_id INT,
  summary TEXT NOT NULL,
  before JSONB, after JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sources (
  key TEXT PRIMARY KEY,                 -- e.g. 'alpaca_news', 'sec_8k', 'globenewswire', 'fed'
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                   -- filing | press_release | newswire | macro
  trust REAL NOT NULL DEFAULT 1,        -- 0..2, learned; every source starts at 1 (no track record)
  trades INT NOT NULL DEFAULT 0,
  wins INT NOT NULL DEFAULT 0,
  cum_alpha REAL NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trust_history (
  id SERIAL PRIMARY KEY, source_key TEXT NOT NULL, trade_id INT, old_trust REAL, new_trust REAL,
  alpha REAL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS news_items (
  id SERIAL PRIMARY KEY,
  source_key TEXT NOT NULL REFERENCES sources(key),
  external_id TEXT,
  url TEXT NOT NULL UNIQUE,
  headline TEXT NOT NULL,
  summary TEXT,
  symbols TEXT[] NOT NULL DEFAULT '{}',
  published_at TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  analyzed BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS news_items_pub ON news_items(published_at DESC);
CREATE TABLE IF NOT EXISTS runs (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL,                   -- morning | midday | exit | inbox | report
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running', -- running | ok | error
  dry_run BOOLEAN NOT NULL DEFAULT false,
  log JSONB NOT NULL DEFAULT '[]',
  error TEXT
);
CREATE TABLE IF NOT EXISTS decisions (    -- every candidate the AI considered, taken or not
  id SERIAL PRIMARY KEY, run_id INT REFERENCES runs(id), symbol TEXT NOT NULL,
  conviction REAL, source_trust REAL, score REAL, action TEXT NOT NULL, -- buy | skip
  reason TEXT, skip_reason TEXT, news_ids INT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trades (
  id SERIAL PRIMARY KEY,
  symbol TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | open | closed | cancelled
  qty REAL NOT NULL,
  entry_order_id TEXT, exit_order_id TEXT,
  entry_price REAL, exit_price REAL,
  entry_at TIMESTAMPTZ, exit_at TIMESTAMPTZ,
  deadline_date DATE,                   -- last trading day the position may be held
  stop_price REAL, take_profit_price REAL,
  catalyst TEXT NOT NULL,               -- the specific news event
  reason TEXT NOT NULL,                 -- written, checkable rationale
  news_ids INT[] NOT NULL DEFAULT '{}',
  source_key TEXT REFERENCES sources(key),
  conviction REAL, source_trust REAL,
  exit_reason TEXT,                     -- deadline | stop_loss | take_profit | news | rule_change | pilot_end
  pnl REAL, return_pct REAL, spy_return_pct REAL, alpha_pct REAL,
  lesson TEXT,                          -- post-mortem written by the AI after close
  run_id INT REFERENCES runs(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS equity_snapshots (
  id SERIAL PRIMARY KEY, taken_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  equity REAL NOT NULL, cash REAL NOT NULL, positions_value REAL NOT NULL, spy_price REAL
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id SERIAL PRIMARY KEY, run_id INT, purpose TEXT NOT NULL, model TEXT NOT NULL,
  input_tokens INT NOT NULL DEFAULT 0, output_tokens INT NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS emails (
  id SERIAL PRIMARY KEY,
  direction TEXT NOT NULL,              -- in | out
  message_id TEXT UNIQUE,
  from_addr TEXT, to_addr TEXT, subject TEXT, body TEXT,
  authenticated BOOLEAN,                -- in: sender authorized + DKIM/SPF pass
  classification TEXT,                  -- rule_change | question | other | unauthorized | report | ack
  action_taken TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS families (
  id INT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL, share_pct REAL NOT NULL
);

INSERT INTO rules (id, params) VALUES (1, '{
  "maxPositionPct": 10, "targetPositionPct": 7, "minCashPct": 10, "maxOpenPositions": 30,
  "maxHoldTradingDays": 3, "stopLossPct": 4, "takeProfitPct": 8, "minScore": 0.55,
  "maxNewTradesPerRun": 20, "allowShort": false, "minPrice": 5, "blockedSymbols": [], "blockedSectors": [],
  "tradingPaused": false
}') ON CONFLICT (id) DO NOTHING;

INSERT INTO sources (key, name, kind, trust) VALUES
 ('alpaca_news','Alpaca / Benzinga news feed','newswire',1),
 ('sec_8k','SEC EDGAR 8-K filings','filing',1),
 ('globenewswire','GlobeNewswire press releases','press_release',1),
 ('prnewswire','PR Newswire press releases','press_release',1),
 ('businesswire','Business Wire press releases','press_release',1),
 ('fed','Federal Reserve press releases','macro',1),
 ('google_alerts','Google Alerts (curated event queries)','newswire',1),
 ('google_news','Google News (broad market queries)','newswire',1)
ON CONFLICT (key) DO NOTHING;

INSERT INTO families (id, name, contact, share_pct) VALUES
 (1,'Ramasamy Family','Point of contact: S. Ramasamy',11.0),(2,'Krishnan Family','Point of contact: V. Krishnan',9.5),
 (3,'Subramaniam Family','Point of contact: R. Subramaniam',8.5),(4,'Natarajan Family','Point of contact: K. Natarajan',8.0),
 (5,'Palaniswamy Family','Point of contact: M. Palaniswamy',7.5),(6,'Venkatesh Family','Point of contact: A. Venkatesh',7.5),
 (7,'Gounder Family','Point of contact: P. Gounder',7.0),(8,'Sundaram Family','Point of contact: L. Sundaram',7.0),
 (9,'Balasubramanian Family','Point of contact: G. Balasubramanian',6.5),(10,'Chettiar Family','Point of contact: N. Chettiar',6.5),
 (11,'Raghavan Family','Point of contact: D. Raghavan',6.0),(12,'Murugesan Family','Point of contact: T. Murugesan',5.5),
 (13,'Elango Family','Point of contact: J. Elango',5.0),(14,'Arumugam Family','Point of contact: B. Arumugam',4.5)
ON CONFLICT (id) DO NOTHING;

-- Strategy page: manual source weights and the public intervention log (idempotent, additive).
-- Effective trust used by the engine = clamp(learned trust × manual_weight, 0, 1); weight 0 mutes the source.
ALTER TABLE sources ADD COLUMN IF NOT EXISTS manual_weight REAL NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS interventions (
  id SERIAL PRIMARY KEY,
  action TEXT NOT NULL,                 -- pause | resume | source_weight | params | block | unblock | add_instruction | remove_instruction | close_position | run_analysis
  detail JSONB NOT NULL DEFAULT '{}',
  actor TEXT NOT NULL DEFAULT 'dashboard',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interventions_created ON interventions(created_at DESC);
-- Which source drove each decision's score, and its learned trust / manual weight at that moment.
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS source_key TEXT;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS learned_trust REAL;
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS manual_weight REAL;
-- Pre-open entries are plain market buys; their stop/take-profit (an OCO sell) is placed from the actual fill price.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS protect_order_id TEXT;
-- The reasoning behind a trade, kept as fields so the trade email can explain it properly.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS thesis TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS expected_move_pct REAL;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS horizon_days INT;
-- Incidents: every error explained in plain language (what happened, root cause, next steps); see src/lib/incidents.ts.
CREATE TABLE IF NOT EXISTS incidents (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL, where_ TEXT NOT NULL, severity TEXT NOT NULL,   -- critical | warning
  title TEXT NOT NULL, what TEXT NOT NULL, root_cause TEXT NOT NULL, next_steps TEXT[] NOT NULL DEFAULT '{}',
  detail TEXT, run_id INT, count INT NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), notified_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS incidents_last_seen ON incidents(last_seen DESC);

-- Source trust on a 0..2 scale: every source starts at 1 (no track record), learning moves it between 0 and 2, and the
-- position size grows with it ($100 at trust 1, x10 per +0.5). The buy decision rests on the news: AI conviction x
-- min(trust, 1) must reach minScore 0.55. One-time switch for existing databases, guarded by sources.trust_scale.
ALTER TABLE sources ALTER COLUMN trust SET DEFAULT 1;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS trust_scale INT NOT NULL DEFAULT 1;
INSERT INTO interventions (action, detail, actor)
  SELECT 'params', jsonb_build_object(
      'summary', 'Buy rule rests on the news (AI conviction x min(source trust, 1) >= 0.55). Source trust reset to 1.0 on a 0-2 scale. Position size grows with source trust: $100 at 1.0, x10 per +0.5, within the 10% cap.',
      'minScore', jsonb_build_object('from', (SELECT params->'minScore' FROM rules WHERE id = 1), 'to', 0.55),
      'baseStakeUsd', 100, 'stakeTenfoldPerTrust', 0.5, 'trustResetTo', 1),
    'system (approved by the operator)'
  WHERE EXISTS (SELECT 1 FROM sources WHERE trust_scale = 1);
UPDATE rules SET params = params || '{"minScore": 0.55, "baseStakeUsd": 100, "stakeTenfoldPerTrust": 0.5}'::jsonb, updated_at = now()
  WHERE id = 1 AND EXISTS (SELECT 1 FROM sources WHERE trust_scale = 1);
UPDATE sources SET trust = 1, trust_scale = 2, updated_at = now() WHERE trust_scale = 1;
ALTER TABLE sources ALTER COLUMN trust_scale SET DEFAULT 2;

-- With $100 starting stakes, the per-run and open-position limits no longer protect the account (the 10% cap, cash floor,
-- stop-losses and loss halt do). One-time raise for existing databases, approved by the operator, guarded by rules.limits_rev.
ALTER TABLE rules ADD COLUMN IF NOT EXISTS limits_rev INT NOT NULL DEFAULT 0;
INSERT INTO interventions (action, detail, actor)
  SELECT 'params', jsonb_build_object(
      'summary', 'Max new trades per run raised to 20 and max open positions to 30: with $100 starting stakes these limits no longer protect the account, so good news is no longer left unbought.',
      'maxNewTradesPerRun', jsonb_build_object('from', params->'maxNewTradesPerRun', 'to', 20),
      'maxOpenPositions', jsonb_build_object('from', params->'maxOpenPositions', 'to', 30)),
    'system (approved by the operator)'
  FROM rules WHERE id = 1 AND limits_rev < 1;
UPDATE rules SET params = params || '{"maxNewTradesPerRun": 20, "maxOpenPositions": 30}'::jsonb, limits_rev = 1, updated_at = now()
  WHERE id = 1 AND limits_rev < 1;

-- Discovered news sources. status: 'active' (trusted, used for trades) | 'probation' (found by discovery: read and
-- measured, never used to buy until established sources confirm its stories) | 'retired' (stopped being read).
-- Guarded by sources.status so existing databases get the columns on first use.
ALTER TABLE sources ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE sources ADD COLUMN IF NOT EXISTS feed_url TEXT;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS proposed_at TIMESTAMPTZ;
ALTER TABLE sources ADD COLUMN IF NOT EXISTS status_at TIMESTAMPTZ;
-- Trials: each probation story that names a stock is recorded with the price then, and measured TRIAL_DAYS later
-- against SPY. hit = the stock beat SPY over that window. Used to promote or retire probation sources. No orders.
CREATE TABLE IF NOT EXISTS source_trials (
  news_id INT NOT NULL,
  symbol TEXT NOT NULL,
  source_key TEXT NOT NULL,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  stock_seen REAL NOT NULL,
  spy_seen REAL NOT NULL,
  resolved_at TIMESTAMPTZ,
  stock_later REAL,
  spy_later REAL,
  hit BOOLEAN,
  PRIMARY KEY (news_id, symbol)
);
CREATE INDEX IF NOT EXISTS source_trials_source ON source_trials(source_key, resolved_at);
-- Rule changes that were not clear enough to apply: kept until he confirms them (or corrects / cancels), 48 hours at most.
CREATE TABLE IF NOT EXISTS pending_rule_changes (
  id SERIAL PRIMARY KEY,
  email_id INT,
  from_addr TEXT NOT NULL,
  cls JSONB NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | asked | confirmed | cancelled | superseded
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
-- Buy score: 0.5 × trust + 0.5 × conviction, buy when at least 0.75 (replaces conviction × trust >= 0.55 and the
-- separate conviction floor). One-time change for existing databases, guarded by rules.score_rev.
ALTER TABLE rules ADD COLUMN IF NOT EXISTS score_rev INT NOT NULL DEFAULT 0;
INSERT INTO interventions (action, detail, actor)
  SELECT 'params', jsonb_build_object(
      'summary', 'Buy score is now 0.5 x source trust + 0.5 x AI conviction, and an idea must score at least 0.75. The separate conviction floor is removed.',
      'minScore', jsonb_build_object('from', params->'minScore', 'to', 0.75),
      'trustWeight', jsonb_build_object('from', params->'trustWeight', 'to', 0.5)),
    'system (approved by the operator)'
  FROM rules WHERE id = 1 AND score_rev < 1;
UPDATE rules SET params = params || '{"minScore": 0.75, "trustWeight": 0.5}'::jsonb, score_rev = 1, updated_at = now()
  WHERE id = 1 AND score_rev < 1;

-- Family fund withdrawal ledger: allows any client family to withdraw funds from their share of the pilot portfolio.
CREATE TABLE IF NOT EXISTS family_withdrawals (
  id SERIAL PRIMARY KEY,
  family_id INT NOT NULL REFERENCES families(id),
  amount REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  equity_at_request REAL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS family_withdrawals_fam ON family_withdrawals(family_id, created_at DESC);
