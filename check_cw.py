"""Read-only checks for local Clan Wars credentials. Never print secrets or request URLs."""
import socket
import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

import requests
from dotenv import dotenv_values

from wg_regions import REGIONS, endpoint

ROOT = Path(__file__).resolve().parent
web = dotenv_values(ROOT / ".env")
bot = dotenv_values(ROOT / "bot" / ".env")


def check(ok, reason):
    if not ok:
        raise AssertionError(reason)


def config():
    check(web.get("CW_DISCORD_CLIENT_ID") and web["CW_DISCORD_CLIENT_ID"] == bot.get("CLIENT_ID"),
          "Client IDs missing or different")
    check(web.get("CW_BOT_SECRET") and web["CW_BOT_SECRET"] == bot.get("CW_BOT_SECRET")
          and len(web["CW_BOT_SECRET"]) >= 32, "Shared secret missing, different or too short")
    check(web.get("CW_DISCORD_REDIRECT_URI")==bot["SITE_URL"].rstrip("/")+"/api/clan-wars/discord/callback",
          "Redirect URL mismatch")
    check(web.get("CW_ADMIN_IDS") and web.get("CW_DISCORD_CLIENT_SECRET"), "Missing admin or OAuth setting")


def connection_issue(error):
    # libpq messages may contain credentials, hostnames or account identifiers.
    message = str(error).lower()
    for patterns, hint in [
        (("password authentication failed", "invalid password"), "AUTH: check database password and URI encoding"),
        (("tenant or user not found", "role does not exist"), "USER: check pooler username and project"),
        (("does not exist",), "DATABASE: check database name or role"),
        (("resolve", "translate host", "getaddrinfo"), "DNS: database host not resolved"),
        (("timeout", "timed out"), "TIMEOUT: check network, database status and IP restrictions"),
        (("refused",), "REFUSED: check database status and port"),
        (("unreachable", "10051", "10065"), "NETWORK: no route to database"),
        (("certificate", "ssl", "tls"), "TLS: check SSL settings and certificate"),
        (("too many clients", "max client"), "LIMIT: database connection limit reached"),
    ]:
        if any(pattern in message for pattern in patterns):
            return hint
    return "Connection failed (details hidden)"


def postgres():
    import psycopg
    dsn = web.get("CW_DATABASE_URL")
    check(dsn, "Missing CW_DATABASE_URL")
    try:
        params = psycopg.conninfo.conninfo_to_dict(dsn)
        host = params.get("host")
        port = int(params.get("port", 5432))
        check(host and 0 < port < 65536, "Invalid database host or port")
    except (psycopg.Error, ValueError):
        raise AssertionError("Invalid database URI. Check special characters in the password.") from None
    direct = host.startswith("db.") and host.endswith(".supabase.co")
    hint = " Try Supabase Connect > Session pooler (IPv4, port 5432)." if direct else ""
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise AssertionError("DNS: database host not resolved." + hint) from None
    ipv6_only = all(addr[0] == socket.AF_INET6 for addr in addresses)
    try:
        connection = psycopg.connect(dsn, connect_timeout=6, sslmode=params.get("sslmode")
                                     if params.get("sslmode") in ("verify-ca", "verify-full") else "require")
    except psycopg.OperationalError as error:
        issue = connection_issue(error)
        if ipv6_only and issue.startswith(("NETWORK", "TIMEOUT", "Connection failed")):
            issue += ". Only IPv6 addresses returned." + hint
        raise AssertionError(issue) from None
    with connection as conn:
        conn.execute("SET TRANSACTION READ ONLY")
        check(conn.execute("SELECT 1").fetchone()[0]==1, "Connection check failed")
        verify_schema(conn)


def verify_schema(conn):
    tables = ["cw_" + name for name in (
        "links codes requests interest events pending matches games claims squads members trials"
    ).split()]
    secured = conn.execute("""
        SELECT count(*) FROM pg_class c
        WHERE c.relname::text = ANY(%s) AND pg_table_is_visible(c.oid)
          AND c.relkind='r' AND c.relrowsecurity
          AND NOT EXISTS (
              SELECT 1 FROM pg_roles r
              WHERE r.rolname IN ('anon','authenticated','service_role')
                AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          )
    """, (tables,)).fetchone()[0]
    check(secured == len(tables),
          "Connected. Check schema and access controls: python -m flask --app app1 cw init")


def discord():
    def get(path):
        result = requests.get("https://discord.com/api/v10/"+path, timeout=8, allow_redirects=False,
                              headers={"Authorization":"Bot "+bot["TOKEN"]})
        check(result.status_code==200, "Discord returned HTTP "+str(result.status_code))
        return result.json()
    check(get("users/@me")["id"]==bot["CLIENT_ID"], "Bot and application IDs differ")
    guild = None
    for key in ("CW_REQUESTS_CHANNEL_ID","CW_FEED_CHANNEL_ID"):
        channel = get("channels/"+bot[key])
        check(channel["type"] in (0,5), "Expected text channel for "+key)
        check(guild in (None,channel["guild_id"]), "Channels are on different servers")
        guild = channel["guild_id"]
    roles = get("guilds/"+guild+"/roles")
    if bot.get("CW_ROLE_ID"):
        check(any(role["id"]==bot["CW_ROLE_ID"] for role in roles), "Notification role not found")
    assigned = get("guilds/"+guild+"/members/"+bot["CLIENT_ID"])["roles"]
    mask = 0
    for role in roles:
        if role["id"] in assigned or role["id"]==guild:
            mask |= int(role["permissions"])
    if not mask & (1<<3):
        for bit,name in [(4,"Manage Channels"),(28,"Manage Roles")]:
            check(mask & (1<<bit), "Missing server permission: "+name)


def wg(region):
    response = requests.get(endpoint(region,"account/list"), timeout=8,
                            params=dict(application_id=web["WG_APP_ID"],search="Player",limit=1))
    check(response.status_code==200 and response.json().get("status")=="ok",
          "API lookup failed. Check application ID and region")


def run(item):
    name,fn = item
    try:
        fn()
        print("PASS",name)
        return True
    except AssertionError as error:
        print("CHECK",name,str(error))
    except ModuleNotFoundError:
        print("CHECK",name,"Install requirements.txt")
    except Exception as error:
        print("CHECK",name,type(error).__name__,"Verify credentials, network and DNS")
    return False


if __name__=="__main__":
    checks = {"Settings":config,"PostgreSQL":postgres,"Discord":discord}
    checks.update({"WG "+region:lambda r=region:wg(r) for region in REGIONS})
    if sys.argv[1:] == ["--postgres"]:
        checks = {"PostgreSQL": postgres}
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(run,checks.items()))
    sys.exit(0 if all(results) else 1)
