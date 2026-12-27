-- One row per player. conn is the keyed connection hash they first arrived from, cleared after 30 days.
CREATE TABLE people (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  fold TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  conn TEXT,
  created_at INTEGER NOT NULL,
  flagged INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX people_fold ON people (fold);
CREATE INDEX people_conn ON people (conn, created_at);

-- Which player each browser plays as. Only a hash of the browser's key is kept.
CREATE TABLE browsers (
  key_hash TEXT PRIMARY KEY,
  person_id TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX browsers_person ON browsers (person_id);

CREATE TABLE connections (
  conn TEXT NOT NULL,
  person_id TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (conn, person_id)
) WITHOUT ROWID;
CREATE INDEX connections_person ON connections (person_id);

-- Each player's best per board and period. A lower sort_value is always better.
CREATE TABLE bests (
  board_key TEXT NOT NULL,
  period TEXT NOT NULL,
  person_id TEXT NOT NULL,
  value INTEGER NOT NULL,
  sort_value INTEGER NOT NULL,
  achieved_at INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (board_key, period, person_id)
) WITHOUT ROWID;
CREATE INDEX bests_rank ON bests (board_key, period, sort_value, achieved_at);
CREATE INDEX bests_person ON bests (person_id);

-- Recent runs, so a ticket works once and a retry gets its first answer.
-- person_id, scores and result are cleared when a player asks to be forgotten.
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  person_id TEXT,
  game TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  scores TEXT,
  result TEXT
) WITHOUT ROWID;
CREATE INDEX runs_created ON runs (created_at);
CREATE INDEX runs_person ON runs (person_id);
