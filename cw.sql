CREATE TABLE IF NOT EXISTS cw_links (
    uid text PRIMARY KEY, account bigint UNIQUE NOT NULL CHECK(account > 0)
);
CREATE TABLE IF NOT EXISTS cw_codes (
    code text PRIMARY KEY, uid text NOT NULL, expires bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS cw_requests (
    id text PRIMARY KEY, uid text NOT NULL, tag text NOT NULL, availability text NOT NULL,
    level text NOT NULL, format text NOT NULL, notes text NOT NULL,
    created bigint NOT NULL, expires bigint NOT NULL, closed boolean NOT NULL DEFAULT false,
    ping boolean NOT NULL
);
CREATE TABLE IF NOT EXISTS cw_interest (
    request_id text REFERENCES cw_requests, uid text NOT NULL, tag text NOT NULL,
    PRIMARY KEY(request_id, uid), UNIQUE(request_id,tag)
);
CREATE TABLE IF NOT EXISTS cw_events (
    id bigserial PRIMARY KEY, event text NOT NULL, payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cw_pending (
    token text PRIMARY KEY, uid text NOT NULL, expires bigint NOT NULL,
    arena text NOT NULL, duration real, result jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS cw_expiry ON cw_pending(expires);
CREATE TABLE IF NOT EXISTS cw_matches (
    id text PRIMARY KEY, uid text NOT NULL, request_id text REFERENCES cw_requests,
    a text NOT NULL, b text NOT NULL, wins int NOT NULL, losses int NOT NULL,
    played bigint NOT NULL, created bigint NOT NULL, withdrawn boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS cw_recent ON cw_matches(played DESC);
CREATE TABLE IF NOT EXISTS cw_games (
    arena text PRIMARY KEY, match_id text NOT NULL REFERENCES cw_matches,
    played bigint NOT NULL, map_id int, duration real, side_a int NOT NULL,
    winner int NOT NULL, result jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS cw_series ON cw_games(match_id);

ALTER TABLE cw_links ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT 'EU';
CREATE TABLE IF NOT EXISTS cw_claims (
    uid text PRIMARY KEY, account bigint NOT NULL, region text NOT NULL, nickname text NOT NULL
);
CREATE TABLE IF NOT EXISTS cw_squads (
    code text PRIMARY KEY, captain text NOT NULL REFERENCES cw_links(uid),
    name text NOT NULL, region text NOT NULL, level text NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','verified','rejected','inactive')),
    revision int NOT NULL DEFAULT 1, reason text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS cw_members (
    squad text REFERENCES cw_squads(code), account bigint NOT NULL, position int NOT NULL,
    confirmed boolean NOT NULL DEFAULT false, PRIMARY KEY(squad,account), UNIQUE(squad,position)
);
ALTER TABLE cw_members ADD COLUMN IF NOT EXISTS trial boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS cw_member_lookup ON cw_members(account);
ALTER TABLE cw_requests ADD COLUMN IF NOT EXISTS starts bigint,
    ADD COLUMN IF NOT EXISTS ends bigint, ADD COLUMN IF NOT EXISTS games int,
    ADD COLUMN IF NOT EXISTS opponent text, ADD COLUMN IF NOT EXISTS opponent_uid text,
    ADD COLUMN IF NOT EXISTS lineups jsonb, ADD COLUMN IF NOT EXISTS reminded boolean DEFAULT false;
ALTER TABLE cw_matches ADD COLUMN IF NOT EXISTS rated boolean DEFAULT true,
    ADD COLUMN IF NOT EXISTS review text DEFAULT '';
CREATE INDEX IF NOT EXISTS cw_schedule ON cw_requests(starts) WHERE NOT closed;


ALTER TABLE cw_requests ADD COLUMN IF NOT EXISTS proposal jsonb,
    ADD COLUMN IF NOT EXISTS room_id text, ADD COLUMN IF NOT EXISTS server_id text,
    ADD COLUMN IF NOT EXISTS room_final boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS cw_trials (
    request_id text REFERENCES cw_requests, squad text NOT NULL,
    uid text REFERENCES cw_links(uid), confirmed boolean NOT NULL DEFAULT false,
    PRIMARY KEY(request_id, uid)
);
CREATE INDEX IF NOT EXISTS cw_trials_user ON cw_trials(uid);
ALTER TABLE cw_events ADD COLUMN IF NOT EXISTS retry_after bigint NOT NULL DEFAULT 0;

-- Only the backend database owner accesses these tables. Never expose them
-- through Supabase Data API roles, including on an existing installation.
DO $cw$
DECLARE
    tbl text;
    api_role text;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'cw_links','cw_codes','cw_requests','cw_interest','cw_events','cw_pending',
        'cw_matches','cw_games','cw_claims','cw_squads','cw_members','cw_trials'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
        EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', tbl);
        FOR api_role IN SELECT rolname FROM pg_roles
                        WHERE rolname IN ('anon','authenticated','service_role') LOOP
            EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', tbl, api_role);
            IF tbl = 'cw_events' THEN
                EXECUTE format('REVOKE ALL ON SEQUENCE cw_events_id_seq FROM %I', api_role);
            END IF;
        END LOOP;
    END LOOP;
END
$cw$;
