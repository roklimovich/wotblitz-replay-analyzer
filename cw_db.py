"""Shared PostgreSQL options and safe diagnostics for Flask and the CLI."""
import psycopg


def connect(dsn, **kwargs):
    params = psycopg.conninfo.conninfo_to_dict(dsn)
    host = params.get("host") or ""
    if host.endswith((".supabase.com", ".supabase.co")):
        if params.get("sslmode") not in ("verify-ca", "verify-full"):
            kwargs["sslmode"] = "require"
    return psycopg.connect(dsn, connect_timeout=6, **kwargs)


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
