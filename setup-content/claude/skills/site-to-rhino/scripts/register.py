"""Building heights from the building register (건축물대장, 표제부) of the public data portal, matched to the map's buildings.

The topographic map holds storeys only. The register holds a height in metres for many buildings, and is found by
lot: region code, main and sub number, the digits of the PNU. site_model.py uses this with --heights; the matching
needs no network and no Rhino, so selftest.py runs it on made-up answers.

    ask_rows(pnus, cache, max_calls)    the register's rows for these lots, few calls: a whole neighbourhood in pages
                                        of 100 when that is fewer than its lots, and nothing that is in the cache
    match(buildings, rows)              which row is which building, or why none is

The key is DATA_GO_KR_KEY from AccountSwitch's 키 tab, read from the environment (secret-store's `secret.mjs run`).
The user applies for the service once, 국토교통부_건축HUB_건축물대장정보 서비스, with that key's account:
https://www.data.go.kr/data/15134735/openapi.do (free, approved at once, no limits on use; read 2026-12-14).
"""
import datetime
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request

API = "https://apis.data.go.kr/1613000/BldRgstHubService/getBrTitleInfo"
PAGE = 100                                               # the service's largest page
KEEP_DAYS = 30                                           # the register is published monthly
FIELDS = ("mgmBldrgstPk", "platGbCd", "bun", "ji", "bldNm", "dongNm", "mainAtchGbCd", "heit", "grndFlrCnt",
          "archArea", "useAprDay")
AREA_FIT = 1.5                                           # footprint of one against the other, at most this many times
STOREY_M = (2.0, 10.0)                                   # metres a storey a stated height may come to


class Stop(Exception):
    """A message for the user. Never holds a request address: the key is in it."""


# --- the API ------------------------------------------------------------------------------------------------------
def ask(**params):
    """One request -> (rows, total count)."""
    key = os.environ.get("DATA_GO_KR_KEY", "").strip()
    if not key:
        raise Stop("DATA_GO_KR_KEY is not set. Run this through secret-store's `secret.mjs run DATA_GO_KR_KEY -- ...`; "
                   "the user enters the key in AccountSwitch's 키 tab.")
    plain = urllib.parse.unquote(key)                    # the portal shows the key in two spellings; either works
    failed, text = "", ""
    try:
        url = API + "?" + urllib.parse.urlencode(dict(params, _type="json", numOfRows=PAGE, serviceKey=plain))
        with urllib.request.urlopen(url, timeout=60) as r:
            text = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        failed = "HTTP %d" % e.code
        text = e.read().decode("utf-8", "replace") if e.fp else ""
    except OSError as e:
        failed = type(e).__name__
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
    raise Stop("the building register did not answer: %s. SERVICE_KEY or ACCESS errors: the key's account has not "
               "applied for 건축물대장정보 서비스 at data.go.kr, or it was approved minutes ago" % failed)


def keep(row):
    return {k: row.get(k) for k in FIELDS}


def ask_rows(pnus, cache=None, max_calls=100, today=None):
    """-> ({pnu: [row, ...]}, number of calls). cache is a file that is read first and written after.

    One neighbourhood is asked for as a whole when its pages are fewer than the lots wanted in it."""
    today = today or datetime.date.today()
    kept = {}
    if cache and os.path.exists(cache):
        with open(cache, encoding="utf-8") as f:
            kept = {k: v for k, v in json.load(f).items()
                    if (today - datetime.date.fromisoformat(v["asked"])).days <= KEEP_DAYS}
    calls = 0

    def call(**q):
        nonlocal calls
        if calls >= max_calls:
            raise Stop("more than %d calls to the building register would be needed: a smaller --around, or a larger "
                       "--max-calls (the portal counts calls per day)" % max_calls)
        calls += 1
        return ask(**q)

    out, groups = {}, {}
    for p in dict.fromkeys(pnus):
        if re.fullmatch(r"\d{10}[12]\d{8}", p):          # digit 11: 1 land, 2 forest; others are not in the register
            groups.setdefault(p[:11], []).append(p)
    try:
        for area, lots in groups.items():
            where = dict(sigunguCd=area[:5], bjdongCd=area[5:10], platGbCd=str(int(area[10]) - 1))
            if area not in kept:
                lots_left = [p for p in lots if p not in kept]
                if len(lots_left) > 1:
                    rows, total = call(pageNo=1, **where)
                    pages = int(math.ceil(total / float(PAGE)))
                    if pages <= len(lots_left):
                        for n in range(2, pages + 1):
                            rows = rows + call(pageNo=n, **where)[0]
                        kept[area] = dict(asked=today.isoformat(), rows=[keep(r) for r in rows])
                if area not in kept:
                    for p in lots_left:
                        rows, n = [], 1
                        while True:
                            got, total = call(pageNo=n, bun=p[11:15], ji=p[15:], **where)
                            rows += got
                            if not got or n * PAGE >= total:
                                break
                            n += 1
                        kept[p] = dict(asked=today.isoformat(), rows=[keep(r) for r in rows])
            for p in lots:
                source = kept[area]["rows"] if area in kept else kept[p]["rows"]
                out[p] = [r for r in source if "%s%s" % (r["bun"], r["ji"]) == p[11:]]
    finally:                                             # what was paid for with calls is kept, also after a stop
        if cache and calls:
            with open(cache, "w", encoding="utf-8") as f:
                json.dump(kept, f, ensure_ascii=False)
    return out, calls


# --- matching -------------------------------------------------------------------------------------------------------
def number(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def cost(b, row, alone):
    """How badly a building and a row disagree; None when they cannot be the same building.

    alone: the only building and the only row of its lots. Nothing else is there to confuse it with, so one of the
    two measures may be missing."""
    area, floors = number(row["archArea"]), int(number(row["grndFlrCnt"]))
    c, known = 0.0, 0
    if area > 0 and b["area"] > 0:
        ratio = max(area, b["area"]) / min(area, b["area"])
        if ratio > AREA_FIT:
            return None
        c, known = c + math.log(ratio), known + 1
    if floors > 0 and b["floors"] > 0:
        off = abs(floors - b["floors"])
        if off > max(1, round(0.1 * floors)):
            return None
        c, known = c + 0.3 * off, known + 1
    if known == 0 or (known == 1 and not alone and not (area > 0 and c < math.log(1.25))):
        return None
    return c + (0.4 if known == 1 else 0.0)


def match(buildings, rows):
    """buildings: [dict(key, pnus, area, floors)], rows: {pnu: [row]} -> {key: (row or None, reason)}.

    Each row goes to one building. Where two rows fit almost equally and state different heights, none is taken:
    a wrong measured height is worse than an estimate that says so."""
    result, pairs, options = {}, [], {}
    on_lot = {}
    for b in buildings:
        for p in b["pnus"]:
            on_lot[p] = on_lot.get(p, 0) + 1
    for b in buildings:
        cands = {str(r["mgmBldrgstPk"]): r for p in b["pnus"] for r in rows.get(p, [])}
        if not cands:
            result[b["key"]] = (None, "대장 없음")
            continue
        alone = len(cands) == 1 and all(on_lot[p] == 1 for p in b["pnus"])
        fit = [(c, pk, r) for pk, r in cands.items() for c in [cost(b, r, alone)] if c is not None]
        options[b["key"]] = sorted(fit, key=lambda t: t[:2])
        pairs += [(c, b["key"], pk, r) for c, pk, r in fit]
        result[b["key"]] = (None, "면적이나 층수가 대장과 다름")
    used, done = set(), set()
    for c, key, pk, r in sorted(pairs, key=lambda t: (t[0], str(t[1]), t[2])):
        if key in done or pk in used:
            continue
        rivals = [o for oc, opk, o in options[key] if opk != pk and opk not in used and oc - c < 0.1]
        if any(abs(number(o["heit"]) - number(r["heit"])) > 1.0 for o in rivals):
            done.add(key)
            result[key] = (None, "비슷한 대장이 둘 이상")
            continue
        done.add(key)
        used.add(pk)
        h, floors = number(r["heit"]), int(number(r["grndFlrCnt"]))
        if h <= 0:
            result[key] = (None, "대장에 높이가 비어 있음")
        elif floors > 0 and not STOREY_M[0] <= h / floors <= STOREY_M[1]:
            result[key] = (None, "대장 높이가 층수와 맞지 않음")
        else:
            result[key] = (r, "")
    return result
