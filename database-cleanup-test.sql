-- Execute this ENTIRE file in pgAdmin Query Tool as postgres on nitefall,
-- with Node stopped. Fixtures and ALL effects (including cleanup of existing
-- eligible rows within this transaction) roll back. No changes are committed.
BEGIN ISOLATION LEVEL READ COMMITTED;
DO $$
DECLARE
    obsolete uuid := gen_random_uuid();
    recent uuid := gen_random_uuid();
    active_id uuid := gen_random_uuid();
    reporter uuid := gen_random_uuid();
    reported uuid := gen_random_uuid();
    audit_id uuid := gen_random_uuid();
    active_ban uuid := gen_random_uuid();
    expired_ban uuid := gen_random_uuid();
    reviewed uuid := gen_random_uuid();
    fixture_ids uuid[];
    result record;
BEGIN
    IF current_database() <> 'nitefall' THEN RAISE EXCEPTION 'Wrong database'; END IF;
    fixture_ids := ARRAY[obsolete,recent,active_id,reporter,reported,audit_id,active_ban,expired_ban,reviewed];
    INSERT INTO nitefall.sessions(id,token_hash,created_at,last_seen_at,expires_at)
    SELECT x.id, sha256(convert_to(x.id::text,'UTF8')),
           x.expiry - interval '7 days',x.expiry - interval '1 day',x.expiry
    FROM (
        SELECT unnest(ARRAY[obsolete,reporter,reported,audit_id,active_ban,expired_ban,reviewed]) AS id,
               '2000-01-01 00:00:00+00'::timestamptz AS expiry
        UNION ALL SELECT recent,now()-interval '2 days'
        UNION ALL SELECT active_id,now()+interval '2 days'
    ) AS x;
    INSERT INTO nitefall.blocks(blocker_session_id,blocked_session_id)
    VALUES (obsolete,active_id),(reporter,active_id);
    INSERT INTO nitefall.reports(id,match_id,reporter_session_id,reported_session_id,reason,status,reviewed_at)
    VALUES (gen_random_uuid(),gen_random_uuid(),reporter,reported,'spam','pending',NULL),
           (gen_random_uuid(),gen_random_uuid(),active_id,reviewed,'spam','dismissed',now());
    INSERT INTO nitefall.moderation_actions(id,action,session_id,reason)
    VALUES(gen_random_uuid(),'ban',audit_id,'test');
    INSERT INTO nitefall.bans(session_id,reason,created_at,expires_at,lifted_at)
    VALUES(active_ban,'test',now()-interval '100 days',NULL,NULL),
          (expired_ban,'test',now()-interval '100 days',now()-interval '99 days',NULL);

    SELECT * INTO result FROM nitefall.cleanup_expired_sessions();
    IF result.sessions_deleted < 1 OR result.blocks_deleted < 1
       OR NOT (obsolete=ANY(result.deleted_session_ids)) THEN
        RAISE EXCEPTION 'Expected old unreferenced fixture to be cleaned (batch may be full)';
    END IF;
    IF EXISTS(SELECT 1 FROM nitefall.sessions WHERE id=obsolete)
       OR EXISTS(SELECT 1 FROM nitefall.blocks WHERE blocker_session_id=obsolete) THEN
        RAISE EXCEPTION 'Old session or its obsolete block still exists';
    END IF;
    IF (SELECT count(*) FROM nitefall.sessions WHERE id=ANY(fixture_ids)) <> 8 THEN
        RAISE EXCEPTION 'Protected session was deleted';
    END IF;
    IF (SELECT count(*) FROM nitefall.reports WHERE reporter_session_id=ANY(fixture_ids) AND reported_session_id=ANY(fixture_ids)) <> 2
       OR NOT EXISTS(SELECT 1 FROM nitefall.moderation_actions WHERE session_id=audit_id)
       OR (SELECT count(*) FROM nitefall.bans WHERE session_id IN (active_ban,expired_ban)) <> 2
       OR NOT EXISTS(SELECT 1 FROM nitefall.blocks WHERE blocker_session_id=reporter AND blocked_session_id=active_id) THEN
        RAISE EXCEPTION 'Safety records or their references were changed';
    END IF;
    IF NOT has_function_privilege('nitefall_app','nitefall.cleanup_expired_sessions()','EXECUTE')
       OR has_table_privilege('nitefall_app','nitefall.sessions','DELETE')
       OR has_function_privilege('nitefall_backup','nitefall.cleanup_expired_sessions()','EXECUTE')
       OR has_function_privilege('nitefall_moderator','nitefall.cleanup_expired_sessions()','EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected cleanup privileges';
    END IF;
    RAISE NOTICE 'PASS: old session/block removed; active, recent, report-linked, audited, banned and reviewed sessions preserved; restricted privileges.';
END $$;
ROLLBACK;
