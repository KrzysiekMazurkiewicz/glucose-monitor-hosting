-- 044_glucose_stream.sql
-- MongoDB change streams for glucose (GLUCOSE_SOURCE=changestream, N3): one row per orchestrator node (HOST_ID), because every node watches
-- its own Mongo. ADD only: a new table, nothing existing changes. With GLUCOSE_SOURCE=poll (the default) no row is ever written.
--
-- resume_token: `_id` of the last change event that was applied to glucose_snapshots / glucose_readings (or the cursor's post-batch token while
--   nothing relevant happens, so the position does not fall out of the oplog). The stream resumes after it, so a restart loses nothing; an event
--   applied twice is harmless (merge by time, ON CONFLICT DO NOTHING). NULL = no position: the stream starts at "now" and every instance gets a
--   full 24 h fetch first. A token the server rejects (oplog rolled over) is cleared the same way.
-- mode: what feeds the snapshots right now: `stream` (change events, polling only as the hourly check), `poll` (stream not running: no replica set,
--   connection lost) or `idle` (stream open, but no event from any running instance for 10 minutes: polling until events come back;
--   at 5 minutes only a warning, so one CGM uploading a few seconds late does not flip the mode).
-- idle_count / lost_count: how often the heartbeat switched to polling and how often the stream was lost (metric for the alarm-engine heartbeat).
-- No health data: the token holds a database name and a document id, never a reading.
CREATE TABLE IF NOT EXISTS glucose_stream_state (
  host_id        text PRIMARY KEY,
  resume_token   jsonb,
  token_at       timestamptz,
  last_event_at  timestamptz,
  mode           text NOT NULL DEFAULT 'poll' CHECK (mode IN ('stream', 'poll', 'idle')),
  mode_reason    text,
  mode_since     timestamptz,
  idle_count     integer NOT NULL DEFAULT 0,
  lost_count     integer NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- down:
-- DROP TABLE IF EXISTS glucose_stream_state;
