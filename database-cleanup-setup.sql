-- Run as postgres in the nitefall database while Node is stopped.
-- Idempotent migration. Does not delete any rows by itself.
BEGIN;
DO $$
BEGIN
    IF current_database() <> 'nitefall' THEN
        RAISE EXCEPTION 'Open the nitefall database first';
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_reports_reporter_cleanup ON nitefall.reports(reporter_session_id);
CREATE INDEX IF NOT EXISTS idx_reports_reported_cleanup ON nitefall.reports(reported_session_id);
CREATE INDEX IF NOT EXISTS idx_moderation_session_cleanup ON nitefall.moderation_actions(session_id);

-- A narrow operation, no arbitrary table names, SQL, dates or IDs supplied
-- by callers. The normal application role does not receive DELETE on sessions.
CREATE OR REPLACE FUNCTION nitefall.cleanup_expired_sessions()
RETURNS TABLE(sessions_deleted integer, blocks_deleted integer, deleted_session_ids uuid[])
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '1s'
AS $$
BEGIN
    -- Require fresh statement snapshots after acquiring the protective locks.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'Cleanup requires READ COMMITTED';
    END IF;
    -- No concurrent report, ban, moderation or block writes during selection
    -- and FK cascade. If busy, fail immediately and let the scheduler retry.
    LOCK TABLE nitefall.reports, nitefall.bans, nitefall.moderation_actions, nitefall.blocks
        IN SHARE ROW EXCLUSIVE MODE NOWAIT;
    RETURN QUERY
    WITH eligible AS MATERIALIZED (
        SELECT s.id
        FROM nitefall.sessions AS s
        WHERE s.expires_at < now() - interval '30 days'
          AND NOT EXISTS (SELECT 1 FROM nitefall.bans AS b WHERE b.session_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM nitefall.reports AS r WHERE r.reporter_session_id = s.id OR r.reported_session_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM nitefall.moderation_actions AS a WHERE a.session_id = s.id)
        ORDER BY s.expires_at, s.id LIMIT 500
        FOR UPDATE OF s SKIP LOCKED
    ), counted_blocks AS MATERIALIZED (
        SELECT count(*)::integer AS n
        FROM nitefall.blocks AS b
        WHERE EXISTS (SELECT 1 FROM eligible AS e WHERE e.id = b.blocker_session_id OR e.id = b.blocked_session_id)
    ), removed AS (
        DELETE FROM nitefall.sessions AS s USING eligible AS e
        WHERE s.id = e.id
        RETURNING s.id
    )
    SELECT count(*)::integer, (SELECT n FROM counted_blocks),
           coalesce(array_agg(removed.id), ARRAY[]::uuid[])
    FROM removed;
END;
$$;
ALTER FUNCTION nitefall.cleanup_expired_sessions() OWNER TO postgres;
REVOKE ALL ON FUNCTION nitefall.cleanup_expired_sessions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nitefall.cleanup_expired_sessions() TO nitefall_app;
COMMIT;
