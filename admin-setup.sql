-- Run in the nitefall database as postgres (not nitefall_app).
BEGIN;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nitefall_moderator') THEN
        CREATE ROLE nitefall_moderator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
    END IF;
END $$;
GRANT CONNECT ON DATABASE nitefall TO nitefall_moderator;
GRANT USAGE ON SCHEMA nitefall TO nitefall_moderator;
-- Only pseudonymous metadata, never session token hashes.
GRANT SELECT (id, created_at, last_seen_at, expires_at, revoked_at)
    ON nitefall.sessions TO nitefall_moderator;
GRANT SELECT (id, reporter_session_id, reported_session_id, reason, status, created_at, reviewed_at),
      UPDATE (status, reviewed_at)
    ON nitefall.reports TO nitefall_moderator;
GRANT SELECT (session_id, reason, created_at, expires_at, lifted_at),
      INSERT (session_id, reason, created_at, expires_at, lifted_at),
      UPDATE (reason, created_at, expires_at, lifted_at)
    ON nitefall.bans TO nitefall_moderator;
CREATE TABLE IF NOT EXISTS nitefall.moderation_actions (
    id UUID PRIMARY KEY,
    action TEXT NOT NULL CHECK (action IN ('ban','lift','report-dismissed','report-actioned','report-pending')),
    session_id UUID REFERENCES nitefall.sessions(id) ON DELETE SET NULL,
    report_id UUID REFERENCES nitefall.reports(id) ON DELETE SET NULL,
    reason TEXT,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
GRANT SELECT, INSERT (id, action, session_id, report_id, reason, expires_at)
    ON nitefall.moderation_actions TO nitefall_moderator;
COMMIT;
-- Set the new role's password in pgAdmin Login/Group Roles > Properties > Definition.
