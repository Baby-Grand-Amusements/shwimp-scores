-- The bests this one replaced, oldest first, so that hiding a fake score can bring the real one back.
ALTER TABLE bests ADD COLUMN earlier TEXT NOT NULL DEFAULT '[]';

-- A copy of people.blocked, so that ranks can be counted from one index.
ALTER TABLE bests ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
UPDATE bests SET blocked = 1 WHERE person_id IN (SELECT id FROM people WHERE blocked = 1);
DROP INDEX bests_rank;
CREATE INDEX bests_rank ON bests (board_key, period, sort_value, achieved_at) WHERE hidden = 0 AND blocked = 0;
