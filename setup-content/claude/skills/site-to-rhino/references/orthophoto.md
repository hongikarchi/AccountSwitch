# A picture on the terrain: where it may come from, and how it is placed

Checked on **2026-12-10** from the official pages named below. Terms change: before a project relies on a
source, open its page again. "Not verified" means no official text was found, not that it is allowed.

## The short answer

- This skill **fetches nothing from a map service**. `scripts/ortho.py` only reads a picture file the user
  already has the right to use, and writes a cut-out of it with six numbers that place it.
- Two kinds of picture work: one **with coordinates** (a GeoTIFF, or a picture with a world file), and one
  **without** (placed by its map sheet's number, or by points picked in the picture and in the model).
- The picture a person can download freely today, the institute's 25 cm orthophoto, **has no coordinates**.
  The one with coordinates is restricted. Tiles of map services may not be saved. So the usual path for an
  office is: its own drone orthomosaic, bought imagery, or the public picture placed by points, used inside
  the office.
- Never take a screen capture of a map service, never fetch its tiles by script, and never use a key that is
  not the user's own.

## Sources

| Source | How to get it | Resolution, form | In a model inside the office | In a published image | Saving, passing on |
|---|---|---|---|---|---|
| 국토지리정보원 정사영상, public | 국토정보플랫폼, after login: 국토정보맵 > 통합지도검색 > 정사영상. Free, at most 18 sheets a request, through the site's transfer program | 25 cm, TIFF per 1:5,000 sheet, **no coordinates** | Yes | With the source named. Whether the file carries the open-licence mark was not verified | Download is the intended use. Passing on: not verified |
| 국토지리정보원 정사영상, with coordinates | An official letter from a public body, or a security review for a company; paid | 25 cm, TIFF | Under the security terms of the grant | Not verified | Restricted data |
| V-World picture tiles (WMTS, `Satellite`) | Tile service with the user's own key. **Sign-up is suspended since 2026-11-25**, no end date given | Levels 6 to 19, about 0.24 m a pixel at Seoul's latitude, EPSG:3857, JPEG | Looking at them, yes. **Saving needs the operator's consent** | Needs prior consent, and a mark that it was made with the platform | "무단으로 저장하지 못합니다" (terms, article 19) |
| 국토지리정보원 open API, 영상지도 (WMTS) | Tile service with a key of the platform | EPSG:5179, resolution not verified | Not stated | A mark of the source is required | Not stated |
| Google Maps and Earth | — | — | No: no storing, no bulk download of tiles, no terrain or 3D models from the content | Personal or non-commercial print only, with credit | Forbidden |
| Kakao map | — | — | No: pictures made through the API may not be downloaded or kept | Under its attribution guide (not read) | Forbidden |
| Bing maps | — | — | No: no copying, storing or archiving of content | Not verified | Forbidden |
| Naver map, Mapbox | — | — | Not verified | Not verified | Not verified |
| Esri World Imagery, static maps | Its own export | — | Yes: personal use, internal business use, a presentation or report for a client | Brochures and academic publications; other uses need permission; attribution required | Tile export rules not checked |
| Sentinel-2, Landsat | Free download | 10 m and 30 m: too coarse for a site | Yes | Yes, with the notice each asks for | Yes |
| 국토위성 (CAS500-1) | 국토정보플랫폼, after login, with an application form | 0.5 m black-and-white, 2 m colour | Not verified | Not verified | Not verified |
| The office's own drone orthomosaic, bought imagery | The office's own | Whatever was flown or bought, usually with coordinates | By the office's own rights or the seller's licence | The same | The same |

Where each line comes from:

- 국토지리정보원 정사영상: `https://www.data.go.kr/data/15059919/fileData.do` (free, login, TIFF, range of use
  "제한 없음"); the request guide attached to the notice of 2026-12-03,
  `https://map.ngii.go.kr/ic/notice/noticeView.do?notice_id=1712`: "공개자료는 25CM급 영상 자료만 제공하며
  좌표값은 미제공", and "정사영상(좌표값존재)는 공개제한 자료로 국가기관이나 공공기관에서 공문을 보내거나
  일반업체인 경우는 보안심사 확인 후 유상으로 제공". The institute's copyright policy:
  `https://www.ngii.go.kr/kor/content.do?sq=261` (the source must be named; data whose release another law
  limits follows that law).
- The security rule behind it: 국토지리정보원 국가공간정보 보안관리규정, table 1,
  `https://www.law.go.kr/LSW/flDownload.do?flSeq=144914683`. Aerial pictures finer than 30 m **with
  two-dimensional coordinates** are restricted; the public grade carries "(인터넷·내비게이션·휴대폰에는 좌표
  표시 불가)".
- V-World: the tile guide `https://www.vworld.kr/dev/v4dv_wmtsguide_s001.do`, the terms (in force since
  2026-10-30) `https://www.vworld.kr/v4po_prcint_a001.do`, articles 13, 19 and 20, the questions page
  `https://www.vworld.kr/v4po_brdfaq_s001.do`, and the notice of the suspended sign-up
  `https://www.vworld.kr/v4po_brdnotice_s002.do?brdIde=35377`.
- 국토지리정보원 open API: `https://map.ngii.go.kr/mi/openKey/openKeyInfo.do`,
  `https://map.ngii.go.kr/mi/emapApi/mapApiGuid.do`.
- Google: `https://cloud.google.com/maps-platform/terms` (3.2.3) and
  `https://about.google/brand-resource-center/products-and-services/geo-guidelines/`.
  Kakao: `https://devtalk.kakao.com/t/api-saas/152207`. Bing: `https://www.bingmapsportal.com/terms`.
  Esri: `https://doc.esri.com/en/arcgis-online/latest/reference/static-maps.html`.
- Sentinel: `https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice`. Landsat:
  `https://www.usgs.gov/faqs/are-there-any-restrictions-use-or-redistribution-landsat-data`.
  국토위성: `https://map.ngii.go.kr/ms/satellite/nlipCASIntro.do`.
- Not checked: the aerial picture services of cities (Seoul's host did not answer on that day).

## What follows for this skill

1. **No tiles.** The one tile service with public terms for Korea forbids saving without consent, and the
   others forbid it outright. `ortho.py` has no command that calls a map service, and none is to be added
   without the operator's written consent for that use.
2. **The public 25 cm picture may be placed, by points or by its sheet number, for a model that stays inside
   the project** (item 3). The user this skill was made for decided so on 2026-12-14, for their own projects.
   It is not settled officially: the picture is given out without coordinates on purpose, the security rule
   restricts fine pictures that carry coordinates, and no official text was found that says whether a person
   may put coordinates back for their own model. At the first use in a project tell the user this in one line,
   with the institute as the one who can answer it (its general number is on `ngii.go.kr`), and go on with
   `fit` or `sheet`; stop only when the user says so.
3. **Whatever the source: `ortho.json` and the cut-out stay inside the project.** `ortho.json` holds the
   anchor in real coordinates and the six numbers, so the two files together are a picture with coordinates.
   They do not go into a public repository, a web page or a shared link. A rendered image of the model shows
   no coordinates and is another matter: for that, the source's line on published images applies, with its
   credit.
   **Abroad is a question of its own**, a private place included: `references/download.md`, the section on taking maps
   out of the country, has what to ask the user, once for a project.
4. **The credit travels with the picture.** Give `--credit "<source line>"`; it is kept in `ortho.json`. For
   the institute's picture the line names 국토지리정보원 and the year.
5. **Heights are restricted too.** The 1:5,000 contours and spot heights the terrain is built from are public
   data, but the same rule keeps coordinates with heights off the internet, and 1:1,000 heights are
   restricted. The terrain mesh in real coordinates stays inside the project like the picture.

## If a tile service is ever allowed for a project

Only with the operator's consent to save, in writing, and the user's own key. Then:

- **The key never goes into a file, a chat line or a log.** The user enters it in AccountSwitch's 키 tab and a
  tool gets it through the `secret-store` skill. Do not write a request address into a log: a tile address
  carries the key in its path.
- The picture that comes out is then used like any picture with coordinates (`crop`), with the mark the
  operator asks for.

## How the picture is placed

The picture is never warped into the model's CRS. `ortho.py` cuts out the part over the site and writes, next
to it, how model coordinates map into it:

```
u = a*x + b*y + c        x, y: metres from the importer's anchor, in the importer's CRS
v = d*x + e*y + f        u, v: 0..1 across the cut-out, v upward
```

`4_terrain.py` gives every mesh vertex its (u, v) from it and refuses a file made for another anchor or CRS.

### The sidecar: `ortho.json`

It lies beside `ortho.jpg` and is all another program needs to lay the picture again. Format
`site-to-rhino/ortho`, version 1, UTF-8 JSON:

| Key | Value | For |
|---|---|---|
| `format`, `version` | `"site-to-rhino/ortho"`, `1` | A reader refuses what it does not know |
| `image` | file name of the picture, relative to the sidecar (`"ortho.jpg"`) | The texture |
| `width`, `height` | the picture's size in pixels | |
| `layer` | `"site-to-rhino::terrain"`: the Rhino layer `4_terrain.py` bakes the mesh on | Which object gets the picture |
| `units` | `"m"`: every length below is in metres, in the model's frame (from the anchor). Model units divided by the importer's unit factor (1000 in a millimetre document) | |
| `uv` | `{a, b, c, d, e, f}`: `u = a*x + b*y + c`, `v = d*x + e*y + f`, v = 0 at the picture's lower edge | **The placement.** A flat projection along Z |
| `corners` | where the picture's four corners lie, `[x, y]` each, in the order lower left, lower right, upper right, upper left | The same placement as a quadrilateral |
| `extent` | `[xmin, ymin, xmax, ymax]`: the box around the corners | A quick look; exact on its own only when `turn_deg` is 0 |
| `turn_deg` | degrees the picture's lower edge is turned from model X, counter-clockwise | |
| `model` | `{crs, anchor: [E, N]}`: what the numbers are valid for | Refusing a picture made for another model |
| `pixel_size_m`, `max_residual_m` | metres a pixel; the largest error of the straight-line fit over the extent | The check of step 8 |
| `source`, `source_crs`, `credit` | where the picture came from, and the line to print with it | The terms travel with the picture |
| `fit` | only after `fit`: the pairs, their errors, the turn | |
| `sheet` | only after `sheet`: the sheet's number, pixel size, margin; with `--check` points their errors, the move they have in common (`common_shift_m`, east and north), what is left after it, and whether it was made (`shifted`: then `uv` holds it already) | |

A reader should use `uv` (or `corners`), not `extent`: the made-up picture of the tests is turned by 0.3°, and
its box alone would put it 1.3 m off at the corners of a 245 m cut-out, more than two pixels
(`selftest.py` measures this).

Why a straight-line fit is enough: between two Korean plane systems the picture is turned by about 0.3°
(traps F2) and scaled by a hair; over a site of a few hundred metres what a straight-line map cannot follow is
far below a pixel. `max_residual_m` says how far, each time. Over several kilometres, or from a web map's
projection (EPSG:3857, whose scale is about 1.26 at Seoul's latitude and changes with latitude), it grows:
keep the extent to the site and its surroundings.

### With coordinates: `crop`

Reads GeoTIFF tags (pixel scale and tie point, or the transformation matrix, and the EPSG code in the keys) or
a world file beside the picture (`.tfw`, `.jgw`, `.pgw`, `.wld`); the world file wins when both are there, as
in GIS programs. A world file never names the CRS: give `--crs`. Known CRSs: EPSG 5179, 5185 to 5188, 3857,
4326. Old Bessel systems are refused.

### Without coordinates: `fit`

Two or more point pairs give one scale, one turn and one move. With three or more, each pair's error is
printed and a pair off by more than `--tolerance` (2 m) stops the run: a wrong pick, or a picture that is not
seen straight down. Pick points on the ground (a road crossing, a kerb corner, the foot of a wall), not on
roofs: in an aerial picture a tall building's roof leans away from its footprint. Pick them far apart, around
the site. The points' model coordinates come from the topographic map in Rhino: the point's coordinates divided
by the unit factor of the importer's `info`.

### Without coordinates, one whole map sheet: `sheet`

For the institute's orthophoto (what to tell the user first: above, point 2). Its metadata XML names the CRS, the
metres per pixel and the 1:5,000 sheet, but no corner. The sheet's number says where its centre lies, by the
annex to article 5(2) of the digital map rules (`https://www.law.go.kr/LSW/flDownload.do?flSeq=94366661`,
read 2026-12-14), and `sheet` puts the picture's centre there, squared to the grid of that CRS.

```
uv run --no-project --with pillow python -X utf8 "S/scripts/ortho.py" sheet "<picture>" ^
    --model-crs <importer epsg> --anchor <E N> --extent <the four numbers> --out "W/site-to-rhino/ortho" ^
    --credit "<source line>" --check <col>,<row>=<x>,<y> --check ... [--shift]
```

- The XML beside the picture is read by its values more than by its tag names, because its schema is not published where
  it could be checked. A real one (2026-12-14) has the belt alone in `투영원점` (`동부`), and `Easting` and `Northing`
  with the projection's false origin, not a corner. An XML that names Bessel or a false northing of 500000 is refused.
  What is missing or doubtful is asked for: `--sheet`, `--crs`, `--gsd`.
- **The margin.** The picture is larger than its sheet. `sheet` takes the margin as equal on opposite sides, and
  refuses a picture that is smaller than its sheet or over a quarter larger: a wrong number, pixel size or CRS, or a
  picture that was cut or shrunk. A site over the sheet's edge gets a note with the neighbour's number.
- **How good it is: about a metre by the number alone.** Measured on one real sheet (2026-12-14) against four points
  read from a 1:1,000 drawing: 0.86 to 1.23 m off, nearly all of it one common move of 1.00 m. The picture's centre is
  not quite its sheet's centre, and nothing in the files says by how much. An earlier note here said 0.05 m; that was
  measured with a centre taken from the download site's search screen, not from the sheet's number, and did not show what
  this command does.
- **`--check` and `--shift`.** Give two or more points each time. The move they have in common is printed. `--shift`
  makes it: on that sheet 0.14 to 0.26 m were left, one pixel. The errors before and after are kept in `ortho.json`
  (`sheet`). Over 0.5 m there is a warning; over `--tolerance` (2 m) the run stops, and `fit` with those points is the way.

`ortho.py sheets` with the same `--model-crs`, `--anchor` and `--extent` prints the sheets an extent lies on: what to
download.

## Limits and sizes

| What | Number | Meaning |
|---|---|---|
| Sharpest public picture | 25 cm a pixel | A car is about 8 by 18 pixels. Enough for a site plan and a bird's-eye view, not for a close view |
| One 1:5,000 sheet at 25 cm | about 9,000 by 11,000 pixels (arithmetic from the sheet's size, not an official number) | The whole sheet is read into memory once: about 300 MB as an open picture. A TIFF with unusual compression or more than 8 bits a channel may not open in Pillow: convert it in a GIS or picture program first |
| A cut-out for a site with 150 m around it | about 1,600 to 2,400 pixels a side | A JPEG of 1 to 3 MB |
| `--max-px` (default 8192) | the cut-out's longest side | Above it the cut-out is made smaller and `pixel_size_m` grows. Rhino and most renderers show 8192 without trouble; 16384 is the usual upper limit of a graphics card |
| The terrain under it | contours every 5 m on a 1:5,000 map, few spot heights | The picture is far finer than the ground it lies on: kerbs, walls and cuts are flat in the mesh (traps F4) |
| Buildings in the picture | lie flat on the terrain | Roofs of tall buildings are drawn beside the masses, by their lean in the picture |
| A site across two sheets | not joined by this tool | Join the sheets first in a GIS or picture program, or make two cut-outs and two terrains |

Made-up picture of the checks: 488 by 468 pixels at 0.5 m, 60 KB.

## Into Blender

SKILL.md, Into Blender, says what must hold. In short: a path that carries texture coordinates (OBJ, FBX,
glTF, USD) keeps the picture as it is; a path that carries only vertices and faces keeps it too when the
model's coordinates stay and the material is built from the sidecar. `picture_material()` in
`scripts/blender_check.py` is that material, about thirty lines: the object's own coordinates, two dot
products with `(a, b, 0)` and `(d, e, 0)`, `c` and `f` added, into the image texture set to clip. The script
builds both ways and compares the two renders.
