CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, started_ms INTEGER, ended_ms INTEGER, mode TEXT CHECK(mode IN ('full','windows','live')),
  feed_lag_ms INTEGER, tick_interval_ms INTEGER, bet_delay_ms INTEGER, skew_ms INTEGER, git_commit TEXT, notes TEXT);
CREATE TABLE IF NOT EXISTS matches (id INTEGER PRIMARY KEY, statsbomb_id INTEGER, home TEXT, away TEXT, kickoff_ms INTEGER,
  pre_home INTEGER, pre_draw INTEGER, pre_away INTEGER, source TEXT, status TEXT,
  run_id TEXT, is_guided INTEGER DEFAULT 0, label TEXT, feed_lag_ms INTEGER, mode TEXT);
CREATE TABLE IF NOT EXISTS plays (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, match_id INTEGER, seq INTEGER, kind TEXT, team INTEGER,
  home_goals INTEGER, away_goals INTEGER, minute INTEGER, open INTEGER, true_ms INTEGER, intended_post_ms INTEGER,
  sent_ms INTEGER, feed_tx TEXT, feed_block INTEGER, feed_block_ms INTEGER, source_ref TEXT, status TEXT, publisher_ms INTEGER,
  UNIQUE(match_id, seq));
CREATE TABLE IF NOT EXISTS ticks (feed_tx TEXT PRIMARY KEY, run_id TEXT, publisher_ms INTEGER, sent_ms INTEGER, feed_block INTEGER,
  feed_block_ms INTEGER, match_count INTEGER, entries TEXT);
CREATE TABLE IF NOT EXISTS hops (id INTEGER PRIMARY KEY AUTOINCREMENT, origin_tx TEXT, kind TEXT CHECK(kind IN ('play','tick')),
  hop TEXT CHECK(hop IN ('feed','reactive','relay_base','relay_unichain')), chain_id INTEGER, tx TEXT, block INTEGER,
  block_ms INTEGER, seen_ms INTEGER, UNIQUE(origin_tx, hop));
CREATE TABLE IF NOT EXISTS bets (chain_id INTEGER, market TEXT, bet_id INTEGER, kind TEXT CHECK(kind IN ('book','exchange_take')),
  is_control INTEGER, bettor TEXT, bot_tag TEXT, match_id INTEGER, outcome INTEGER, stake INTEGER, odds INTEGER, seq INTEGER,
  queued_ms INTEGER, due_ms INTEGER, state TEXT, void_reason TEXT, matched_ms INTEGER, clearing_tick_ms INTEGER,
  settled_ms INTEGER, payout INTEGER, queue_tx TEXT, final_tx TEXT, PRIMARY KEY(chain_id, market, bet_id));
CREATE TABLE IF NOT EXISTS offers (chain_id INTEGER, offer_id INTEGER, maker TEXT, bot_tag TEXT, match_id INTEGER, outcome INTEGER,
  side TEXT, odds INTEGER, size INTEGER, persistence TEXT, seq_posted INTEGER, state TEXT, lapsed_seq INTEGER,
  post_tx TEXT, PRIMARY KEY(chain_id, offer_id));
CREATE TABLE IF NOT EXISTS snipes (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT, match_id INTEGER, play_seq INTEGER, true_ms INTEGER,
  sent_ms INTEGER, chain_id INTEGER, market TEXT, is_control INTEGER, bet_id INTEGER, result TEXT, pnl INTEGER);
CREATE TABLE IF NOT EXISTS misses (id INTEGER PRIMARY KEY AUTOINCREMENT, origin_tx TEXT, chain_id INTEGER, kind TEXT, detail TEXT, at_ms INTEGER);
CREATE TABLE IF NOT EXISTS health (at_ms INTEGER, target TEXT, chain_id INTEGER, reserves TEXT, debt TEXT, balance TEXT, heartbeat_age_ms INTEGER);
CREATE INDEX IF NOT EXISTS idx_hops_origin ON hops(origin_tx);
-- Recorder scan position per chain; the bots refunder reads updated_ms to tell whether the recorder is current.
CREATE TABLE IF NOT EXISTS recorder_cursors (chain_id INTEGER PRIMARY KEY, block INTEGER NOT NULL, updated_ms INTEGER NOT NULL);
-- Newest-first transaction listing (GET /v1/transactions) walks this index instead of sorting every hop.
CREATE INDEX IF NOT EXISTS idx_hops_recent ON hops(COALESCE(block_ms, 0), tx);
CREATE INDEX IF NOT EXISTS idx_bets_match ON bets(match_id, state);
CREATE INDEX IF NOT EXISTS idx_snipes_run ON snipes(run_id);
-- Guided run: one button on the site that plays the real loop end to end (owner direction 0.1).
CREATE TABLE IF NOT EXISTS guided_runs (id TEXT PRIMARY KEY, run_id TEXT, match_id INTEGER, requested_ms INTEGER, started_ms INTEGER,
  ended_ms INTEGER, status TEXT CHECK(status IN ('queued','running','done','failed')), step TEXT, detail TEXT);
CREATE TABLE IF NOT EXISTS guided_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, guided_id TEXT, at_ms INTEGER, step TEXT,
  chain_id INTEGER, tx TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS idx_guided_steps ON guided_steps(guided_id);
CREATE INDEX IF NOT EXISTS idx_plays_run ON plays(run_id);
CREATE INDEX IF NOT EXISTS idx_matches_run ON matches(run_id);
CREATE INDEX IF NOT EXISTS idx_ticks_run ON ticks(run_id);
