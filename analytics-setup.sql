-- Run as postgres in the nitefall database. Additive, safe to run again.
BEGIN;
CREATE TABLE IF NOT EXISTS nitefall.analytics_daily (
 day DATE PRIMARY KEY,
 peak_online INTEGER NOT NULL DEFAULT 0 CHECK (peak_online >= 0),
 matched_searches BIGINT NOT NULL DEFAULT 0,
 abandoned_searches BIGINT NOT NULL DEFAULT 0,
 wait_ms BIGINT NOT NULL DEFAULT 0,
 matches BIGINT NOT NULL DEFAULT 0,
 ended_matches BIGINT NOT NULL DEFAULT 0,
 match_ms BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS nitefall.analytics_presence (
 day DATE NOT NULL,
 session_id UUID NOT NULL,
 device TEXT NOT NULL CHECK (device IN ('mobile','desktop','unknown')),
 PRIMARY KEY (day,session_id)
);
CREATE INDEX IF NOT EXISTS analytics_presence_session_day ON nitefall.analytics_presence(session_id,day);
CREATE TABLE IF NOT EXISTS nitefall.analytics_regions (
 day DATE NOT NULL,
 region TEXT NOT NULL CHECK (char_length(region) BETWEEN 1 AND 60),
 searches BIGINT NOT NULL CHECK (searches >= 0),
 PRIMARY KEY(day,region)
);
REVOKE ALL ON nitefall.analytics_daily,nitefall.analytics_presence,nitefall.analytics_regions FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON nitefall.analytics_daily,nitefall.analytics_presence,nitefall.analytics_regions TO nitefall_app;
GRANT SELECT ON nitefall.analytics_daily,nitefall.analytics_presence,nitefall.analytics_regions TO nitefall_moderator;
COMMIT;
