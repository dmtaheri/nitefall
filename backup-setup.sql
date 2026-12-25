-- Run in the nitefall database as postgres in pgAdmin.
-- No password is stored in this file. Set the role password separately.
BEGIN;
DO $$
BEGIN
    IF current_database() <> 'nitefall' THEN
        RAISE EXCEPTION 'Open the nitefall database first';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nitefall_backup') THEN
        CREATE ROLE nitefall_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
    END IF;
END $$;
GRANT CONNECT ON DATABASE nitefall TO nitefall_backup;
GRANT USAGE ON SCHEMA nitefall TO nitefall_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA nitefall TO nitefall_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA nitefall TO nitefall_backup;
-- Future objects created by the executing owner (postgres).
ALTER DEFAULT PRIVILEGES IN SCHEMA nitefall GRANT SELECT ON TABLES TO nitefall_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA nitefall GRANT SELECT ON SEQUENCES TO nitefall_backup;
ALTER ROLE nitefall_backup IN DATABASE nitefall SET default_transaction_read_only = on;
COMMIT;
