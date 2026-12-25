-- Execute in the nitefall database as postgres, using pgAdmin Query Tool.
BEGIN;
CREATE TABLE IF NOT EXISTS nitefall.blocks (
    blocker_session_id UUID NOT NULL REFERENCES nitefall.sessions(id) ON DELETE CASCADE,
    blocked_session_id UUID NOT NULL REFERENCES nitefall.sessions(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (blocker_session_id, blocked_session_id),
    CHECK (blocker_session_id <> blocked_session_id)
);
CREATE INDEX IF NOT EXISTS idx_blocks_blocked_session ON nitefall.blocks(blocked_session_id);
GRANT SELECT (blocker_session_id, blocked_session_id),
      INSERT (blocker_session_id, blocked_session_id)
ON nitefall.blocks TO nitefall_app;
COMMIT;
