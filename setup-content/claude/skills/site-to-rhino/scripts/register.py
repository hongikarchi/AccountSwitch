"""Building heights from the building register (건축물대장, 표제부) of the public data portal, matched to the map's buildings.

The topographic map holds storeys only. The register holds a height in metres for many buildings, and is found by
lot: region code, main and sub number, the digits of the PNU. site_model.py uses this with --heights; the matching
needs no network and no Rhino, so selftest.py runs it on made-up answers.

    look_up(buildings, near, cache, max_calls)   everything below in order -> Found
    Book                      the register's rows, few calls: a whole neighbourhood in pages of 100 when that is fewer
                              than its lots, and nothing that is in the cache
    match(buildings, rows)    which row is which building, or why none is

A building that stands on several lots is registered under one of them, the representative lot (대표 지번), so the lot
under its centre may have no row. Then it is looked for, in this order, by something that says it is the same building:
the register's own list of attached lots (부속지번), the road-name address the map and the register both hold, and the
name. The storeys and the footprint must fit as well, and exactly one row must do so.

The key is DATA_GO_KR_KEY from AccountSwitch's 키 tab, read from the environment (secret-store's `secret.mjs run`).
The user applies for the service once, 국토교통부_건축HUB_건축물대장정보 서비스, with that key's account:
https://www.data.go.kr/data/15134735/openapi.do (free, approved at once, no limits on use; read 2026-12-14).
"""
import datetime
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://apis.data.go.kr/1613000/BldRgstHubService/"
TITLE, ATTACHED = "getBrTitleInfo", "getBrAtchJibunInfo"   # one row a building; one row an attached lot of a building
PAGE = 100                                               # the service's largest page
KEEP_DAYS = 30                                           # the register is published monthly
FIELDS = ("mgmBldrgstPk", "platGbCd", "bun", "ji", "bldNm", "dongNm", "mainAtchGbCd", "heit", "grndFlrCnt",
          "archArea", "useAprDay", "bylotCnt", "naRoadCd", "naUgrndCd", "naMainBun", "naSubBun")
AREA_FIT = 1.5                                           # footprint of one against the other, at most this many times
NAME_FIT = 1.25                                          # the same where only the name says which building it is
STOREY_M = (2.0, 10.0)                                   # metres a storey a stated height may come to
FAR_M = 3.0                                              # an unused stated height this far from the estimate is shown
TRIES, PAUSE_S = 3, 2.0                                  # the service answers 503 now and then
NONE, OTHER, EMPTY = "대장 없음", "면적이나 층수가 대장과 다름", "대장에 높이가 비어 있음"
ODD, TWO = "대장 높이가 층수와 맞지 않음", "비슷한 대장이 둘 이상"


class Stop(Exception):
    """A message for the user. Never holds a request address: the key is in it."""


# --- the API ------------------------------------------------------------------------------------------------------
def ask(what, **params):
    """One request -> (rows, total count)."""
    key = os.environ.get("DATA_GO_KR_KEY", "").strip()
    if not key:
        raise Stop("DATA_GO_KR_KEY is not set. Run this through secret-store's `secret.mjs run DATA_GO_KR_KEY -- ...`; "
                   "the user enters the key in AccountSwitch's 키 tab.")
    plain = urllib.parse.unquote(key)                    # the portal shows the key in two spellings; either works
    url = API + what + "?" + urllib.parse.urlencode(dict(params, _type="json", numOfRows=PAGE, serviceKey=plain))
    for n in range(1, TRIES + 1):
        failed, text, busy = "", "", False
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                text = r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            failed, busy = "HTTP %d" % e.code, e.code >= 500
            text = e.read().decode("utf-8", "replace") if e.fp else ""
        except OSError as e:
            failed, busy = type(e).__name__, True
        if not busy:
            break
        if n < TRIES:
            time.sleep(PAUSE_S * n)
    try:
        answer = json.loads(text)["response"]
        head, body = answer["header"], answer.get("body") or {}
        if str(head.get("resultCode")) in ("00", "0"):
            items = (body.get("items") or {}) if isinstance(body.get("items"), dict) else {}
            rows = items.get("item") or []
            return (rows if isinstance(rows, list) else [rows]), int(body.get("totalCount") or 0)
        failed = "%s %s" % (head.get("resultCode"), head.get("resultMsg"))
    except (ValueError, KeyError, TypeError):
        said = re.search(r"[A-Z]+(?:_[A-Z]+)+", text)    # the gateway's own errors come in another shape
        failed = (failed + " " + said.group(0)).strip() if said else failed or "an answer that is not the register's"
    for secret in (key, plain):
        failed = failed.replace(secret, "***")
    raise Stop("the building register did not answer: %s. %s" % (failed, (
        "The service itself is busy or down (tried %d times): run the same command again later, what was received is "
        "kept" % TRIES) if busy else
        "SERVICE_KEY or ACCESS errors: the key's account has not applied for 건축물대장정보 서비스 at data.go.kr, or it "
        "was approved minutes ago"))


class Full(Stop):
    """The run's limit of calls is reached."""


class Book:
    """The register's rows of some lots. cache is a file that is read first and written by save()."""

    def __init__(self, cache=None, max_calls=100, today=None):
        self.cache, self.max_calls, self.calls = cache, max_calls, 0
        self.today = today or datetime.date.today()
        self.kept = {}
        if cache and os.path.exists(cache):
            with open(cache, encoding="utf-8") as f:
                self.kept = {k: v for k, v in json.load(f).items() if self.fresh(v)}

    def fresh(self, entry):
        """Young enough, and not from a version of this file that kept fewer fields."""
        return (self.today - datetime.date.fromisoformat(entry["asked"])).days <= KEEP_DAYS and (
            "lots" in entry or all(f in r for r in entry["rows"] for f in FIELDS))

    def save(self):
        if self.cache and self.calls:
            with open(self.cache, "w", encoding="utf-8") as f:
                json.dump(self.kept, f, ensure_ascii=False)

    def call(self, what, **q):
        if self.calls >= self.max_calls:
            raise Full("more than %d calls to the building register would be needed: a smaller --around, or a larger "
                       "--max-calls (the portal counts calls per day)" % self.max_calls)
        self.calls += 1
        return ask(what, **q)

    @staticmethod
    def where(pnu):
        q = dict(sigunguCd=pnu[:5], bjdongCd=pnu[5:10], platGbCd=str(int(pnu[10]) - 1))
        return dict(q, bun=pnu[11:15], ji=pnu[15:]) if len(pnu) == 19 else q

    def pages(self, what, pnu, first=None):
        """Every row of one lot, or of one neighbourhood. first: the first page, when it is there already."""
        rows, total = first or self.call(what, pageNo=1, **self.where(pnu))
        for n in range(2, int(math.ceil(total / float(PAGE))) + 1):
            rows = rows + self.call(what, pageNo=n, **self.where(pnu))[0]
        return rows

    def rows(self, pnus):
        """-> {pnu: [row, ...]}. One neighbourhood is asked for as a whole when its pages are fewer than the lots
        wanted in it."""
        groups, out = {}, {}
        for p in dict.fromkeys(pnus):
            if re.fullmatch(r"\d{10}[12]\d{8}", p):      # digit 11: 1 land, 2 forest; others are not in the register
                groups.setdefault(p[:11], []).append(p)

        def put(place, rows):
            self.kept[place] = dict(asked=self.today.isoformat(), rows=[{k: r.get(k) for k in FIELDS} for r in rows])

        for area, lots in groups.items():
            left = [p for p in lots if area not in self.kept and p not in self.kept]
            if len(left) > 1:
                first = self.call(TITLE, pageNo=1, **self.where(area))
                if int(math.ceil(first[1] / float(PAGE))) <= len(left):
                    put(area, self.pages(TITLE, area, first))
            for p in left if area not in self.kept else []:
                put(p, self.pages(TITLE, p))
        known = self.known()
        for p in (p for lots in groups.values() for p in lots):
            out[p] = known.get(p, [])
        return out

    def known(self):
        """Every row that was received, by its own lot: a whole neighbourhood's too."""
        out, seen = {}, set()
        for place, entry in self.kept.items():
            for r in entry.get("rows", []):
                if r["mgmBldrgstPk"] not in seen:
                    seen.add(r["mgmBldrgstPk"])
                    out.setdefault("%s%s%s" % (place[:11], r["bun"], r["ji"]), []).append(r)
        return out

    def attached(self, mains):
        """The lots attached to the buildings of these representative lots. -> ({pnu: {row key}}, lots not asked).

        Never stops the run: what is over the limit of calls is left out and counted."""
        out, missed = {}, 0
        for p in mains:
            at = "attached " + p
            if at not in self.kept:
                try:
                    rows = self.pages(ATTACHED, p)
                except Full:
                    missed += 1
                    continue
                self.kept[at] = dict(asked=self.today.isoformat(), lots=sorted({(
                    "%s%s%d%s%s" % (r.get("atchSigunguCd"), r.get("atchBjdongCd"), int(number(r.get("atchPlatGbCd"))) + 1,
                                    r.get("atchBun"), r.get("atchJi")), str(r.get("mgmBldrgstPk"))) for r in rows}))
            for lot, pk in self.kept[at]["lots"]:
                out.setdefault(lot, set()).add(pk)
        return out, missed


# --- matching -------------------------------------------------------------------------------------------------------
def number(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def cost(b, row, alone, sure=False):
    """How badly a building and a row disagree; None when they cannot be the same building.

    alone: the only building and the only row of its lots. Nothing else is there to confuse it with, so one of the
    two measures may be missing.
    sure: the row stands on another lot. Both measures must be there, and the storeys the same (a tenth for a tall
    building, which is counted with or without its roof floors)."""
    area, floors = number(row["archArea"]), int(number(row["grndFlrCnt"]))
    c, known = 0.0, 0
    if area > 0 and b["area"] > 0:
        ratio = max(area, b["area"]) / min(area, b["area"])
        if ratio > AREA_FIT:
            return None
        c, known = c + math.log(ratio), known + 1
    if floors > 0 and b["floors"] > 0:
        off = abs(floors - b["floors"])
        if off > (int(0.1 * floors) if sure else max(1, round(0.1 * floors))):
            return None
        c, known = c + 0.3 * off, known + 1
    if sure and known < 2:
        return None
    if known == 0 or (known == 1 and not alone and not (area > 0 and c < math.log(1.25))):
        return None
    return c + (0.4 if known == 1 else 0.0)


def match(buildings, rows, used=None, sure=False):
    """buildings: [dict(key, pnus, area, floors)], rows: {pnu: [row]} -> {key: (row or None, reason)}.

    Each row goes to one building; used collects the keys of the rows that are gone. Where two rows fit almost equally
    and state different heights, none is taken: a wrong measured height is worse than an estimate that says so.
    sure: for rows that do not stand on the building's own lot (see cost). No other row may fit at all unless it states
    the same height, and no other building may fit the row."""
    used = set() if used is None else used
    result, pairs, options, claims = {}, [], {}, {}
    on_lot = {}
    for b in buildings:
        for p in b["pnus"]:
            on_lot[p] = on_lot.get(p, 0) + 1
    for b in buildings:
        cands = {str(r["mgmBldrgstPk"]): r for p in b["pnus"] for r in rows.get(p, [])}
        cands = {pk: r for pk, r in cands.items() if pk not in used}
        if not cands:
            result[b["key"]] = (None, NONE)
            continue
        alone = len(cands) == 1 and all(on_lot[p] == 1 for p in b["pnus"])
        fit = [(c, pk, r) for pk, r in cands.items() for c in [cost(b, r, alone, sure)] if c is not None]
        options[b["key"]] = sorted(fit, key=lambda t: t[:2])
        pairs += [(c, b["key"], pk, r) for c, pk, r in fit]
        for _, pk, _ in fit:
            claims[pk] = claims.get(pk, 0) + 1
        result[b["key"]] = (None, OTHER)
    done = set()
    for c, key, pk, r in sorted(pairs, key=lambda t: (t[0], str(t[1]), t[2])):
        if key in done or pk in used:
            continue
        rivals = [o for oc, opk, o in options[key] if opk != pk and opk not in used and (sure or oc - c < 0.1)]
        if any(abs(number(o["heit"]) - number(r["heit"])) > 1.0 for o in rivals) or (sure and claims[pk] > 1):
            done.add(key)
            result[key] = (None, TWO)
            continue
        done.add(key)
        used.add(pk)
        result[key] = (r, "") if stated(r) else (None, EMPTY if number(r["heit"]) <= 0 else ODD)
    return result


def stated(row):
    """The height in metres, 0 when there is none or it cannot be."""
    h, floors = number(row["heit"]), int(number(row["grndFlrCnt"]))
    return h if h > 0 and (floors <= 0 or STOREY_M[0] <= h / floors <= STOREY_M[1]) else 0.0


def road_of(row):
    """The road-name address as the map writes it: 12 digits of the road, main and sub number. None: without one."""
    code, main = str(row["naRoadCd"] or "").strip(), int(number(row["naMainBun"]))
    if len(code) != 12 or main <= 0 or str(row["naUgrndCd"] or "0").strip() not in ("", "0"):
        return None
    return code, main, int(number(row["naSubBun"]))


def plain_name(text):
    return re.sub(r"주식회사|\(주\)|[\W_]", "", str(text or "")).lower()


class Found:
    """What look_up found. rows: {key: row}, how: {key: which way}, why: {key: reason} of the others,
    unused: {key: [row]} rows that belong to the building's lots or address, state a height, and went to no building."""

    def __init__(self):
        self.rows, self.how, self.why, self.unused, self.calls, self.missed = {}, {}, {}, {}, 0, 0


def look_up(buildings, near=(), cache=None, max_calls=100, today=None):
    """buildings: [dict(key, pnus, area, floors, road, names, wall_less)], near: the PNUs of every parcel around.

    road: (12 digits, main, sub) or None. A wall-less building takes a row of its own lot only: a canopy shares its
    address with the building beside it."""
    book, f, used = Book(cache, max_calls, today), Found(), set()
    try:
        on_lot = book.rows([p for b in buildings for p in b["pnus"]])
        result = {k: (row, why, "필지") for k, (row, why) in match(buildings, on_lot, used).items()}
        known = book.known()

        def left():
            return [b for b in buildings if not b["wall_less"] and result[b["key"]][1] not in ("", EMPTY, ODD)]

        def again(how, rows_for):
            """Another way to say which rows may be the building's, for the buildings that have none yet."""
            todo = [dict(b, pnus=[b["key"]]) for b in left()]
            rows = {b["key"]: rows_for(b) for b in left()}
            for k, (row, why) in match(todo, rows, used, sure=True).items():
                if row or result[k][1] == NONE or why in (EMPTY, ODD):
                    result[k] = (row, why, how)

        near = set(near)
        mains = [p for p, rs in known.items() if p in near and any(
            number(r["bylotCnt"]) > 0 and str(r["mgmBldrgstPk"]) not in used and cost(b, r, False, True) is not None
            for r in rs for b in left())]
        attached, f.missed = book.attached(mains)
        by_pk = {str(r["mgmBldrgstPk"]): r for rs in known.values() for r in rs}
        by_road = {}
        for r in by_pk.values():
            by_road.setdefault(road_of(r), []).append(r)
        on_attached = {b["key"]: [by_pk[pk] for p in b["pnus"] for pk in sorted(attached.get(p, ())) if pk in by_pk]
                       for b in buildings}
        at_address = {b["key"]: by_road.get(b["road"], []) if b["road"] else [] for b in buildings}
        again("부속지번", lambda b: on_attached[b["key"]])
        again("도로명주소", lambda b: at_address[b["key"]])

        def by_name(b):
            names = {plain_name(n) for n in b["names"]} - {""}
            return [r for r in by_pk.values() if plain_name(r["bldNm"]) in names and int(number(r["grndFlrCnt"])) == b["floors"]
                    and b["area"] / NAME_FIT <= number(r["archArea"]) <= b["area"] * NAME_FIT]

        again("이름", by_name)
    finally:                                             # what was paid for with calls is kept, also after a stop
        book.save()
    f.calls = book.calls
    for b in buildings:
        k = b["key"]
        row, why, how = result[k]
        if row:
            f.rows[k], f.how[k] = row, how
            continue
        f.why[k] = why
        mine = {str(r["mgmBldrgstPk"]): r for r in [r for p in b["pnus"] for r in on_lot.get(p, [])]
                + on_attached[k] + at_address[k]}
        f.unused[k] = [r for pk, r in mine.items() if pk not in used and stated(r)]
    return f


def to_look_at(buildings, unused, estimates, map_year=None):
    """The register's rows that no building took although they state a height far from what the model shows.

    One entry a row, with the largest building it may belong to. A row that comes near the estimate of one of its
    buildings is no news. These heights are shown, never used: which building they mean is not certain."""
    at = {}
    for b in buildings:
        for r in unused.get(b["key"], []) if not b["wall_less"] else []:
            at.setdefault(str(r["mgmBldrgstPk"]), (r, []))[1].append(b)
    out = []
    for r, bs in at.values():
        if any(abs(stated(r) - estimates[b["key"]]) <= FAR_M for b in bs):
            continue
        b = max(bs, key=lambda b: b["area"])
        day = str(r["useAprDay"] or "").strip()
        out.append(dict(key=b["key"], register_m=stated(r), model_m=estimates[b["key"]],
                        register_storeys=int(number(r["grndFlrCnt"])), map_storeys=b["floors"], approved=day,
                        newer_than_map=bool(map_year and day[:4].isdigit() and int(day[:4]) > map_year)))
    return sorted(out, key=lambda d: -abs(d["register_m"] - d["model_m"]))
