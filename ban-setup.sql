-- Run in the nitefall database using pgAdmin as postgres, NOT PowerShell.
BEGIN;
CREATE TABLE IF NOT EXISTS nitefall.bans (
    session_id UUID PRIMARY KEY REFERENCES nitefall.sessions(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('rule_violation', 'safety', 'test', 'other')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    lifted_at TIMESTAMPTZ,
    CHECK (expires_at IS NULL OR expires_at > created_at)
);
GRANT SELECT (session_id, expires_at, lifted_at) ON nitefall.bans TO nitefall_app;
COMMIT;
