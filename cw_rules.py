import json
import re
import zipfile
from collections import Counter, defaultdict

from stats import aggregate_player, make_player_store, calc_stats, bpr_adr_sort


def tag(value):
    clean = value.strip().strip("[]").strip().upper() if isinstance(value, str) else ""
    if not re.fullmatch(r"[A-Z0-9_-]{2,5}", clean):
        raise ValueError("Use 2–5 letters, numbers, - or _ for each clan tag.")
    return clean


def archive_info(path):
    with zipfile.ZipFile(path) as archive:
        if len(archive.infolist()) > 64:
            raise ValueError("Unexpected replay archive.")
        for name, limit in (("meta.json", 65536), ("battle_results.dat", 2_000_000)):
            if archive.namelist().count(name) != 1 or archive.getinfo(name).file_size > limit:
                raise ValueError("Missing or oversized replay data.")
        meta = json.loads(archive.read("meta.json"))
        arena = str(meta["arenaUniqueId"])
        if not re.fullmatch(r"[1-9][0-9]{0,19}", arena):
            raise ValueError("Invalid arena ID.")
        # Blitz encodes the arena as a LONG1 at the start of the results tuple.
        # Compare when present, without deserializing untrusted pickle objects.
        with archive.open("battle_results.dat") as file:
            header = file.read(13)
        if header.startswith(b"\x80\x02\x8a"):
            size = header[3]
            if size > 9 or int.from_bytes(header[4:4+size], "little") != int(arena):
                raise ValueError("Mismatched arena ID.")
        duration = float(meta.get("battleDuration", 0))
        return arena, duration if 0 < duration < 86400 else None


def analyze(rows, account, own, opponent, first_side, now, lineups=None):
    games, issues = [], []
    known = {1: set(lineups[own]), 2: set(lineups[opponent])} if lineups else {1: {account}, 2: set()}
    balance = Counter()
    choice = None

    def issue(code, detail, blocking=True):
        issues.append(dict(code=code, detail=detail, blocking=blocking))

    ordered = sorted(rows, key=lambda x: (x["result"].get("timestamp_secs") or 0, int(x["arena"])))
    for index, row in enumerate(ordered):
        data = row["result"]
        ts, winner = data.get("timestamp_secs"), data.get("winner_team_number")
        if winner not in (1, 2):
            issue("no_winner", "Draw or unfinished game.")
            continue
        if not ts or ts > now + 300 or ts < now - 48 * 3600:
            issue("time", "Games must have a valid battle time within the last 48 hours.")
            continue
        active = {r["info"]["account_id"] for r in data["player_results"]}
        lineup = [p for p in data["players"] if p["account_id"] in active]
        sides = {s: {p["account_id"] for p in lineup if p["info"]["team"] == s}
                 for s in (1, 2)}
        if not all(sides.values()) or sides[1] & sides[2]:
            issue("players", "Incomplete or inconsistent lineups.")
            continue
        diff = sum(len(sides[s] & known[s]) - len(sides[s] & known[3-s]) for s in (1, 2))
        if diff:
            side = 1 if diff > 0 else 2
        elif index == 0:
            counts = Counter(p["info"]["team"] for p in lineup
                             if (p["info"].get("clan_tag") or "").upper() == own)
            side = first_side
            if side not in (1, 2) and max(counts[1], counts[2]) >= 4 and abs(counts[1]-counts[2]) >= 3:
                side = 1 if counts[1] > counts[2] else 2
            if side not in (1, 2):
                choice = {f"team{s}": [p["info"].get("nickname") or str(p["account_id"])
                                       for p in lineup if p["info"]["team"] == s] for s in (1, 2)}
                issue("side_unknown", "Pick your side in the first game.")
                break
        else:
            issue("lineup", "Cannot track the lineup between games. Check your files.")
            break
        known[1].update(sides[side])
        known[2].update(sides[3-side])
        map_id = data.get("mode_map_id")
        if map_id is not None:
            balance[map_id] += 1 if side == 1 else -1
        games.append(dict(arenaId=row["arena"], timestampSecs=ts, sideOfA=side,
                          winner="A" if winner == side else "B", mapId=map_id))
    if games and games[-1]["timestampSecs"] - games[0]["timestampSecs"] > 21600:
        issue("span", "All games must fit within six hours.")
    if any(balance.values()):
        issue("map_unbalanced", "Uneven map sides. Check for missing games.", False)
    wins = sum(g["winner"] == "A" for g in games)
    return dict(teamA={"tag": own}, teamB={"tag": opponent}, sideChoice=choice,
                analysis=dict(games=games, scoreA=wins, scoreB=len(games)-wins, issues=issues),
                ok=bool(games) and not any(i["blocking"] for i in issues))


def player_stats(rows, tanks):
    players = defaultdict(make_player_store)
    for row in rows:
        data = row["result"]
        info = {p["account_id"]: p["info"] for p in data["players"] if p["info"]["team"] == row["side"]}
        for p in data["player_results"]:
            aid = p["info"]["account_id"]
            if aid in info:
                aggregate_player(players[aid], aid, p["info"], info, tanks)
    return bpr_adr_sort(calc_stats(aid, p, tanks) for aid, p in players.items())
