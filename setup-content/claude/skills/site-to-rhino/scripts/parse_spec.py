r"""The institute's specification, as text  ->  the dictionary data/ngii_spec.json is made of.

The source is "연속수치지형도 데이터 설명서 Ver 5.1.1" of the National Geographic Information Institute (153 pages,
dated 2014-12-30; SKILL.md says where it is published and on what terms it is used). Take the PDF's text out first,
one marker line per page:

    uv run --no-project --with pypdf python -X utf8 parse_spec.py --pdf <설명서.pdf> --text <work>/spec.txt
    python -X utf8 parse_spec.py --text <work>/spec.txt --out <work>/ngii_spec.json
    python -X utf8 build.py --spec <work>/ngii_spec.json --out <work>

The document: pages 3 to 10 list the 107 layers, pages 11 on give each layer's fields and code values.
Two traps of this text are handled below (references/traps.md D2 and D3): \b does not work after Korean, and the
last code of a group swallows the next item's name.
"""
# The extracted text glues Korean and Latin together without a space, and Korean counts as \w, so \b is no
# boundary between them. Code tokens are cut with re.split instead.
import argparse
import json
import os
import re
import sys

CATS = "교통|건물|시설|식생|수계|지형|경계|주기"
# Noise that flows in from tables and page headers: a value is cut where one of these starts.
STOP = re.compile(r"(통합코드|제작정보|기본도|각각의|항목설명|지형지물|연번|데이터베이스|"
                  r"프로젝트명|버전|작업명|작성자|국토지리정보원|구성 레이어|분류그룹|"
                  r"단계명|상세설계|활동명|문서번호|작성일|를 나타내는|의 종류|의 구분|"
                  r"을 구분|를 구분|여부를)")


def take(tail):
    """Only the Korean label that follows a code token."""
    m = re.match(r"\s*((?:\([^)]*\))?[가-힣][가-힣0-9()·․ㆍ/,.\-\s]*)", tail)
    if not m:
        return ""
    v = m.group(1)
    v = STOP.split(v)[0]
    v = re.split(r"\s*1\s*/\s*[0-9]", v)[0]      # drop a scale heading such as "1/1,000"
    v = re.sub(r"\s+", " ", v).strip(" .,-")
    return v


def harvest(body, token_re, fieldnames=()):
    """The LAST code of a group is followed by the next item's name and description
       (CSU002 -> '무일방통행일방통행 또는 ...'). The value is cut where a known Korean item name starts
       after its first character."""
    out = {}
    parts = re.split("(" + token_re + ")", body)
    for i in range(1, len(parts) - 1, 2):
        code, val = parts[i], take(parts[i + 1])
        if not val:
            continue
        cut = min([val.find(fn) for fn in fieldnames
                   if len(fn) >= 2 and val.find(fn) > 0] or [len(val)])
        val = val[:cut].strip(" .,-")
        if not val:
            continue
        # A code is repeated per scale: the shortest, cleanest reading wins.
        if code not in out or len(val) < len(out[code]):
            out[code] = val
    return out


def parse(txt):
    pages = re.split(r"<<<PAGE (\d+)>>>", txt)
    P = {int(pages[i]): pages[i + 1] for i in range(1, len(pages), 2)}

    # ---------- 1) the layer list (pages 3 to 10) ------------------------------------------------------------
    layers = {}
    listing = "".join(P[p] for p in range(3, 11))
    rows = re.findall(
        r"(\d{1,3})\s*(" + CATS + r")\s*([^\dN]*?(?:\([^)]*\))?[^\dN]*?)(?=N[134][PLA]_)"
        r"((?:\s*(?:N[134][PLA]_[A-H]\d{7}|-)\s*[면선점]?)+)", listing)
    for _num, cat, name, codes in rows:
        name = name.strip().rstrip("-").strip()
        if not name:
            continue
        for scale, g, code in re.findall(r"N([134])([PLA])_([A-H]\d{7})", codes):
            e = layers.setdefault(code, {"cat": cat, "name": name, "geom": "", "scales": ""})
            if g not in e["geom"]:
                e["geom"] = "".join(sorted(e["geom"] + g))
            if scale not in e["scales"]:
                e["scales"] = "".join(sorted(e["scales"] + scale))
            if len(name) > len(e["name"]):
                e["name"] = name

    # ---------- 2) attribute item id -> Korean item name (pages 11 on) ---------------------------------------
    body = "".join(P[p] for p in range(11, max(P) + 1))
    fields = {}
    for fid, nm in re.findall(
            r"\d{1,2}\s*([A-Z]{4})\s*([가-힣][가-힣A-Za-z0-9()·/․ㆍ\s,.\-]*?)\s*"
            r"(?:VARCHAR2|NUMBER|DATE|CHAR)\s*\(", body):
        nm = re.sub(r"\s+", " ", nm).strip().strip("-").strip()
        if nm and (fid not in fields or len(nm) < len(fields[fid])):
            fields[fid] = nm
    fields["UFID"] = "고유식별자(UFID)"
    fields["FMTA"] = fields.get("FMTA", "제작정보")
    fields["SCLS"] = fields.get("SCLS", "통합코드")
    fields["GID"] = "일련번호(GIS 내부 ID)"
    fields.setdefault("GIDN", "집단가옥 여부")

    # ---------- 3) code values -------------------------------------------------------------------------------
    # Item names hold ․, ㆍ or · ("분리대 유․무") that the body sometimes leaves out: compare without them too.
    def variants(nm):
        bare = nm.replace("․", "").replace("ㆍ", "").replace("·", "")
        return {nm, bare, bare.replace(" ", "")}

    names = sorted({v for nm in fields.values() for v in variants(nm) if v}, key=len, reverse=True)
    codes = harvest(body, r"[A-Z]{3}\d{3}", names)       # BDK004, RDD001 ...
    scls = harvest(body, r"[A-H]\d{7}", names)           # unified codes A0013110 ...
    return {"layers": layers, "fields": fields, "codes": codes, "scls": scls}


def pdf_to_text(pdf, out):
    import pypdf
    reader = pypdf.PdfReader(pdf)
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join("<<<PAGE %d>>>\n%s" % (i + 1, page.extract_text() or "")
                          for i, page in enumerate(reader.pages)))
    return len(reader.pages)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--pdf", help="the specification PDF: writes its text to --text (needs pypdf) and stops")
    ap.add_argument("--text", required=True, help="the text file, one '<<<PAGE n>>>' line before each page")
    ap.add_argument("--out", help="where to write the dictionary")
    a = ap.parse_args(argv)
    skill = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for path in (a.text if a.pdf else None, a.out):
        if path and os.path.abspath(path).startswith(skill + os.sep):
            ap.error("results go outside the skill folder: %s" % path)
    if a.pdf:
        print("pages %d -> %s" % (pdf_to_text(a.pdf, a.text), a.text))
        return 0
    if not a.out:
        ap.error("--out is needed")
    with open(a.text, "r", encoding="utf-8") as f:
        out = parse(f.read())
    with open(a.out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("layers %d | fields %d | codes %d | unified codes %d"
          % (len(out["layers"]), len(out["fields"]), len(out["codes"]), len(out["scls"])))
    # A reading of the whole document gives 107 / 66 / 503 / 423. Far fewer means the text extraction changed.
    for kind, key in (("layers", "B0010000"), ("codes", "BDK005"), ("codes", "CSU002"), ("scls", "A0013110")):
        print("  %-7s %-9s %s" % (kind, key, out[kind].get(key, "?? not found")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
