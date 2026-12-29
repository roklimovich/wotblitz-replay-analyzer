"""Regional Wargaming hosts shared by account lookup and tank import."""
import os

REGIONS = {"EU": "eu", "NA": "com", "ASIA": "asia"}


def enabled_regions():
    result = []
    for value in (os.getenv("WG_REGION") or "EU,NA,ASIA").split(","):
        code = value.strip().upper()
        if code == "COM":
            code = "NA"
        if code in REGIONS and code not in result:
            result.append(code)
    return result or list(REGIONS)


def endpoint(region, path):
    return f"https://api.wotblitz.{REGIONS[region]}/wotb/{path}/"
