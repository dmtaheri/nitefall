-- Run as postgres in pgAdmin, in the nitefall database, with Node stopped.
-- Deletes only fingerprint data and the fingerprint-review view.
-- Existing sessions, reports, blocks and bans are preserved.
-- No CASCADE: unexpected dependencies cause a rollback.
BEGIN;
DROP VIEW IF EXISTS nitefall.fingerprint_review;
DROP TABLE IF EXISTS nitefall.session_fingerprints;
REVOKE SELECT (created_at) ON nitefall.bans FROM nitefall_app;
COMMIT;
