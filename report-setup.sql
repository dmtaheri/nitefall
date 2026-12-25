-- Run as postgres in the nitefall database using pgAdmin Query Tool.
-- Safe to run again if the previously supplied table already exists.
BEGIN;
CREATE TABLE IF NOT EXISTS nitefall.reports (
    id UUID PRIMARY KEY,
    match_id UUID NOT NULL,
    reporter_session_id UUID REFERENCES nitefall.sessions(id) ON DELETE SET NULL,
    reported_session_id UUID REFERENCES nitefall.sessions(id) ON DELETE SET NULL,
    reason TEXT NOT NULL CHECK (reason IN (
        'sexual_content', 'harassment', 'suspected_underage',
        'threats', 'hate_speech', 'spam', 'other'
    )),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'actioned')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ,
    UNIQUE (match_id, reporter_session_id),
    CHECK (reporter_session_id <> reported_session_id)
);
GRANT INSERT (id, match_id, reporter_session_id, reported_session_id, reason)
ON nitefall.reports TO nitefall_app;
COMMIT;
