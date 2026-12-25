-- Run only as postgres on the indicated fresh/approved environment.
-- Idempotent. Never relabel an existing environment.
BEGIN;
DO $$
BEGIN
 IF current_database()<>'nitefall' OR inet_server_port() IS DISTINCT FROM 5432 OR current_user<>'postgres' THEN
   RAISE EXCEPTION 'Wrong Nitefall database, port or role for development';
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS nitefall.environment_identity (
 singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
 environment TEXT NOT NULL CHECK (environment IN ('development','production'))
);
INSERT INTO nitefall.environment_identity(singleton,environment) VALUES(TRUE,'development')
 ON CONFLICT (singleton) DO NOTHING;
DO $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM nitefall.environment_identity WHERE singleton AND environment='development') THEN
   RAISE EXCEPTION 'Existing environment identity cannot be relabeled';
 END IF;
END $$;
ALTER TABLE nitefall.environment_identity OWNER TO postgres;
REVOKE ALL ON nitefall.environment_identity FROM PUBLIC,nitefall_app,nitefall_moderator,nitefall_backup;
GRANT SELECT ON nitefall.environment_identity TO nitefall_app,nitefall_moderator,nitefall_backup;
COMMIT;
