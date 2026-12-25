-- CI-only baseline: the initial sessions setup was originally done manually
-- in pgAdmin. Use only in a freshly provisioned, disposable CI database.
BEGIN;
CREATE ROLE nitefall_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA nitefall AUTHORIZATION postgres;
GRANT CONNECT ON DATABASE nitefall TO nitefall_app;
GRANT USAGE ON SCHEMA nitefall TO nitefall_app;
CREATE TABLE nitefall.sessions (
    id UUID PRIMARY KEY,
    token_hash BYTEA NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    CHECK (octet_length(token_hash) = 32),
    CHECK (expires_at > created_at)
);
CREATE INDEX idx_sessions_expiry ON nitefall.sessions (expires_at);
GRANT SELECT, INSERT ON nitefall.sessions TO nitefall_app;
GRANT UPDATE (last_seen_at, revoked_at) ON nitefall.sessions TO nitefall_app;
COMMIT;
