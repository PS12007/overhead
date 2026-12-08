"""Build docs/data/sats.json: every tracked satellite, classified, with sensor metadata.

Sources (all public):
  * CelesTrak GP element sets (https://celestrak.org) - unclassified catalog
  * Mike McCants' amateur-observer element sets for classified satellites
    (https://www.mmccants.org/tles/) - positions of e.g. NRO reconnaissance
    satellites, derived by hobbyist observers, NOT official data.

Run:  python scripts/build_catalog.py      (stdlib only)
CelesTrak serves each group at most once per 2 hours per client; if a fetch is
refused we fall back to the cached copy in scripts/.cache/.
"""
from __future__ import annotations

import io
import json
import re
import sys
import time
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "scripts" / ".cache"
OUT = ROOT / "docs" / "data" / "sats.json"
UA = "overhead-catalog/1.0 (+https://github.com/PS12007/overhead)"

CELESTRAK = "https://celestrak.org/NORAD/elements/gp.php?GROUP={g}&FORMAT=json"
# order = priority when a satellite appears in several groups
GROUPS = [
    ("stations", "station"),
    ("military", "military"),
    ("resource", "imaging"),
    ("planet", "imaging"),
    ("weather", "weather"),
    ("goes", "weather"),
    ("spire", "weather"),
    ("gnss", "navigation"),
    ("starlink", "starlink"),
    ("oneweb", "comms"),
    ("kuiper", "comms"),
    ("geo", "comms"),
    ("iridium-NEXT", "comms"),
    ("science", "science"),
    ("active", "other"),
    # debris clouds from the big fragmentation events
    ("fengyun-1c-debris", "debris"),   # 2007 Chinese anti-satellite test
    ("cosmos-2251-debris", "debris"),  # 2009 collision with Iridium 33
    ("iridium-33-debris", "debris"),
    ("cosmos-1408-debris", "debris"),  # 2021 Russian anti-satellite test
]
MCCANTS = "https://www.mmccants.org/tles/classfd.zip"


def fetch(url: str, name: str, validate) -> bytes:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        if not validate(data):
            raise ValueError(data[:120].decode("latin-1", "replace"))
        path.write_bytes(data)
        return data
    except Exception as e:  # noqa: BLE001
        if path.exists():
            print(f"  ! {name}: {e!s:.90} -> using cache", file=sys.stderr)
            return path.read_bytes()
        raise


def is_tle(b: bytes) -> bool:
    return b.count(b"\n1 ") > 0


def is_json(b: bytes) -> bool:
    return b.lstrip()[:1] == b"["


def alpha5(field: str) -> int:
    """NORAD ids past 99999 are written 'A0178' in TLEs (A=10, B=11, ... skipping I,O)."""
    field = field.strip()
    if field[0].isalpha():
        letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
        return (letters.index(field[0].upper()) + 10) * 10000 + int(field[1:])
    return int(field)


def tle_exp(f: str) -> float:
    """TLE implied-decimal exponent field like ' 12345-3' -> 0.12345e-3."""
    f = f.strip()
    if not f or set(f) <= {"0", "-", "+"}:
        return 0.0
    sign = -1 if f[0] == "-" else 1
    f = f.lstrip("+-")
    mant, exp = f[:-2], f[-2:]
    return sign * float("0." + mant) * 10 ** int(exp)


def tle_to_omm(name: str, l1: str, l2: str) -> dict:
    """Mean elements in CCSDS OMM field names, as satellite.js json2satrec expects."""
    return dict(
        OBJECT_NAME=name, OBJECT_ID="", NORAD_CAT_ID=alpha5(l1[2:7]),
        EPOCH=tle_epoch(l1).strftime("%Y-%m-%dT%H:%M:%S.%f"),
        MEAN_MOTION=float(l2[52:63]), ECCENTRICITY=float("0." + l2[26:33].strip()),
        INCLINATION=float(l2[8:16]), RA_OF_ASC_NODE=float(l2[17:25]),
        ARG_OF_PERICENTER=float(l2[34:42]), MEAN_ANOMALY=float(l2[43:51]),
        BSTAR=tle_exp(l1[53:61]), MEAN_MOTION_DOT=float(l1[33:43]),
        MEAN_MOTION_DDOT=tle_exp(l1[44:52]),
    )


def load_group(group: str) -> list[dict]:
    """OMM records for a CelesTrak group: live JSON, else cached JSON, else legacy cached TLE."""
    try:
        return json.loads(fetch(CELESTRAK.format(g=group), f"{group}.json", is_json))
    except Exception as e:  # noqa: BLE001
        legacy = CACHE / f"{group}.tle"
        if legacy.exists():
            print(f"  ! {group}: {e!s:.80} -> legacy TLE cache", file=sys.stderr)
            return [tle_to_omm(*t) for t in parse_tle(legacy.read_text("latin-1"))]
        raise


def parse_tle(text: str):
    lines = [l.rstrip() for l in text.splitlines() if l.strip()]
    i = 0
    while i + 2 < len(lines):
        n, l1, l2 = lines[i], lines[i + 1], lines[i + 2]
        if l1.startswith("1 ") and l2.startswith("2 "):
            yield n.strip(), l1, l2
            i += 3
        else:
            i += 1


def tle_epoch(l1: str) -> datetime:
    yy = int(l1[18:20])
    doy = float(l1[20:32])
    year = 2000 + yy if yy < 57 else 1900 + yy
    return datetime(year, 1, 1, tzinfo=timezone.utc) + timedelta(days=doy - 1)


# ---------------------------------------------------------------------------
# Sensor knowledge base. gsd = ground sample distance in metres (best band),
# swath = km imaged in one pass, regard = max off-nadir pointing in degrees
# (how far sideways an agile satellite can look). Values from operator spec
# sheets / ESA eoPortal; "est" marks public estimates for classified systems.
# imagery = which real public archive the app can pull for this satellite.
SENSORS = [
    # pattern, label, kind, gsd, swath, regard, imagery, operator, note
    (r"^SENTINEL-2", "Sentinel-2 MSI", "optical", 10, 290, 10.3, "sentinel-2", "ESA / Copernicus", "Free and open: the app shows its real latest photo of you."),
    (r"^LANDSAT [89]", "Landsat OLI", "optical", 15, 185, 7.5, "landsat", "NASA / USGS", "Free and open: the app shows its real latest photo of you."),
    (r"^SENTINEL-1", "Sentinel-1 C-band radar", "radar", 5, 250, 25, "sentinel-1", "ESA / Copernicus", "Radar: sees through clouds and at night. The app shows its real latest radar image of you."),
    (r"^SENTINEL-3", "Sentinel-3 OLCI", "optical", 300, 1270, 34, None, "ESA / EUMETSAT", "Ocean and land colour."),
    (r"^SENTINEL-5P", "Sentinel-5P TROPOMI", "atmosphere", 5500, 2600, 55, None, "ESA", "Maps air pollution, not pictures."),
    (r"^(AQUA|TERRA)\b", "MODIS", "optical", 250, 2330, 55, "modis", "NASA", "Photographs the whole planet every day."),
    (r"^(SUOMI NPP|NOAA 2[01]|JPSS)", "VIIRS", "optical", 375, 3060, 56, "viirs", "NASA / NOAA", "Photographs the whole planet every day, and at night."),
    (r"^WORLDVIEW-3", "WorldView-3", "optical", 0.31, 13.1, 40, None, "Maxar (Vantor)", "Can see a car's windscreen and road markings."),
    (r"^WORLDVIEW-2", "WorldView-2", "optical", 0.46, 16.4, 40, None, "Maxar (Vantor)", "Can make out individual cars."),
    (r"^WORLDVIEW-1", "WorldView-1", "optical", 0.5, 17.6, 40, None, "Maxar (Vantor)", "Black-and-white, sub-metre."),
    (r"^(WORLDVIEW LEGION|LEGION)", "WorldView Legion", "optical", 0.34, 9, 45, None, "Maxar (Vantor)", "Revisits busy places up to 15 times a day."),
    (r"^GEOEYE", "GeoEye-1", "optical", 0.41, 15.2, 40, None, "Maxar (Vantor)", "Can make out individual cars."),
    (r"^PLEIADES NEO", "Pleiades Neo", "optical", 0.3, 14, 45, None, "Airbus", "30 cm: road markings, people as dots."),
    (r"^PLEIADES", "Pleiades", "optical", 0.5, 20, 45, None, "CNES / Airbus", "Can make out cars."),
    (r"^SPOT", "SPOT 6/7", "optical", 1.5, 60, 30, None, "Airbus", "Buildings and roads."),
    (r"^SKYSAT", "SkySat", "optical", 0.5, 6, 30, None, "Planet", "Can also shoot 30-second video from orbit."),
    (r"^FLOCK|^DOVE", "PlanetScope Dove", "optical", 3.7, 24, 2, None, "Planet", "Part of a flock that photographs all land every day."),
    (r"^PELICAN", "Pelican", "optical", 0.5, 10, 35, None, "Planet", "Next-generation high-res Planet satellite."),
    (r"^CARTOSAT-3", "Cartosat-3", "optical", 0.25, 16, 45, None, "ISRO", "25 cm: one of the sharpest civilian cameras."),
    (r"^CARTOSAT", "Cartosat-2", "optical", 0.65, 10, 45, None, "ISRO", "Sub-metre mapping."),
    (r"^KOMPSAT-3A|^ARIRANG-3A", "KOMPSAT-3A", "optical", 0.55, 12, 45, None, "KARI", "Sub-metre, also thermal infrared."),
    (r"^(KOMPSAT-3|ARIRANG-3)\b", "KOMPSAT-3", "optical", 0.7, 16, 45, None, "KARI", "Sub-metre."),
    (r"^GAOFEN-2", "Gaofen-2", "optical", 0.8, 45, 35, None, "CNSA", "Sub-metre."),
    (r"^GAOFEN-(1|6)\b", "Gaofen wide", "optical", 2, 60, 35, None, "CNSA", "Wide-area mapping."),
    (r"^JILIN", "Jilin-1", "optical", 0.75, 11, 45, None, "Chang Guang", "Huge Chinese constellation, can shoot video."),
    (r"^SUPERVIEW|^GAOJING", "SuperView", "optical", 0.5, 12, 45, None, "Siwei", "Half-metre."),
    (r"^(TERRASAR-X|TANDEM-X)", "TerraSAR-X radar", "radar", 1, 10, 45, None, "DLR / Airbus", "Radar: sees through clouds and at night."),
    (r"^(COSMO-SKYMED|CSG-)", "COSMO-SkyMed radar", "radar", 1, 10, 50, None, "ASI", "Radar: sees through clouds and at night."),
    (r"^ICEYE", "ICEYE radar", "radar", 0.5, 5, 30, None, "ICEYE", "Radar microsatellite: day, night, cloud."),
    (r"^CAPELLA", "Capella radar", "radar", 0.5, 5, 45, None, "Capella Space", "Radar microsatellite: day, night, cloud."),
    (r"^UMBRA", "Umbra radar", "radar", 0.25, 5, 45, None, "Umbra", "25 cm radar, sees at night."),
    (r"^RADARSAT", "RADARSAT", "radar", 3, 100, 45, None, "CSA / MDA", "Radar."),
    (r"^ALOS", "ALOS PALSAR radar", "radar", 3, 50, 45, None, "JAXA", "Radar."),
    (r"^YAOGAN", "Yaogan (military)", "military", 1, 20, 40, None, "PLA (China)", "Chinese military reconnaissance; capabilities not public."),
    (r"^RESURS-P", "Resurs-P", "optical", 0.7, 38, 45, None, "Roscosmos", "Sub-metre."),
    (r"^ISS \(ZARYA\)", "Crew cameras", "crew", 2, 0, 0, None, "NASA / Roscosmos / ESA / JAXA / CSA", "Astronauts photograph Earth by hand with telephoto lenses."),
    (r"^CSS \(TIANHE\)", "Crew cameras", "crew", 2, 0, 0, None, "CMSA", "China's space station."),
    (r"^GOES", "GOES ABI", "geo-weather", 500, 0, 0, "goes", "NOAA", "Watches a whole hemisphere every 10 minutes."),
    (r"^HIMAWARI", "Himawari AHI", "geo-weather", 500, 0, 0, "himawari", "JMA", "Watches Asia-Pacific every 10 minutes."),
    (r"^METEOSAT|^MTG", "Meteosat", "geo-weather", 1000, 0, 0, None, "EUMETSAT", "Watches Europe and Africa every 10-15 minutes."),
]

# Classified NRO satellites amateur observers associate with the KH-11
# "Keyhole / CRYSTAL" optical reconnaissance family. Not officially acknowledged.
KH11 = {"USA 186", "USA 224", "USA 245", "USA 290", "USA 314", "USA 338"}


DISPLAY_NAMES = {"HST": "HUBBLE SPACE TELESCOPE (HST)"}


def classify_sensor(name: str):
    for pat, label, kind, gsd, swath, regard, imagery, op, note in SENSORS:
        if re.search(pat, name):
            return dict(sensor=label, kind=kind, gsd=gsd, swath=swath, regard=regard,
                        imagery=imagery, operator=op, note=note)
    return None


def main() -> None:
    now = datetime.now(timezone.utc)
    sats: dict[int, dict] = {}
    for group, cat in GROUPS:
        try:
            omms = load_group(group)
        except Exception as e:  # noqa: BLE001 - a missing group should not kill the build
            print(f"  ! skipping {group}: {e!s:.90}", file=sys.stderr)
            continue
        n = 0
        for o in omms:
            nid = int(o["NORAD_CAT_ID"])
            # station modules are catalogued separately but fly as one object
            if re.match(r"^(ISS \((?!ZARYA)|CSS \((?!TIANHE))", o["OBJECT_NAME"]):
                continue
            if nid in sats:
                continue
            # the stations group also lists docked capsules and cubesats: only the
            # two crewed stations get the "station" category
            if cat == "station" and not re.match(r"^(ISS|CSS) \(", o["OBJECT_NAME"]):
                continue
            name = DISPLAY_NAMES.get(o["OBJECT_NAME"].strip(), o["OBJECT_NAME"].strip())
            sats[nid] = dict(id=nid, name=name, cat=cat, omm=o, src="celestrak")
            n += 1
        print(f"{group:14s} +{n:6d}  total {len(sats)}")
        time.sleep(0.5)

    # flag anything launched in the last 30 days (Starlink trains, new constellations)
    try:
        fresh = {int(o["NORAD_CAT_ID"]): o.get("OBJECT_ID", "") for o in load_group("last-30-days")}
    except Exception as e:  # noqa: BLE001
        print(f"  ! no last-30-days: {e!s:.80}", file=sys.stderr)
        fresh = {}
    n_fresh = 0
    for nid in fresh:
        if nid in sats:
            sats[nid]["fresh"] = True
            n_fresh += 1
    print(f"fresh          {n_fresh} launched in the last 30 days")

    # classified objects observed by amateurs
    z = fetch(MCCANTS, "classfd.zip", lambda b: b[:2] == b"PK")
    text = zipfile.ZipFile(io.BytesIO(z)).read("classfd.tle").decode("latin-1")
    n_spy = 0
    for name, l1, l2 in parse_tle(text):
        nid = alpha5(l1[2:7])
        age = (now - tle_epoch(l1)).days
        if age > 120:  # too old to place on the sky with any confidence
            continue
        rec = dict(id=nid, name=name, cat="spy" if name in KH11 else "classified",
                   omm=tle_to_omm(name, l1, l2), src="amateur", age=age)
        if name in KH11:
            rec.update(sensor="KH-11 class (est.)", kind="spy", gsd=0.1, swath=3, regard=50,
                       imagery=None, operator="US National Reconnaissance Office",
                       note="Classified. Amateur observers track it by eye and telescope; "
                            "resolution is a public estimate (about 10 cm).")
            n_spy += 1
        sats[nid] = rec  # amateur elements are the only ones for classified sats
    print(f"amateur        spy={n_spy} total {len(sats)}")

    for s in sats.values():
        if "sensor" in s:
            continue
        meta = classify_sensor(s["name"])
        if meta:
            s.update(meta)
            if s["cat"] in ("other", "science", "comms", "military") and meta["kind"] in ("optical", "radar"):
                s["cat"] = "imaging"
            if meta["kind"] == "military":
                s["cat"] = "military"
            if meta["kind"] == "geo-weather":
                s["cat"] = "weather"

    # compact: elements as a fixed-order array (the browser rebuilds the OMM)
    for s in sats.values():
        o = s.pop("omm")
        s["el"] = [o["EPOCH"][:23], o["MEAN_MOTION"], o["ECCENTRICITY"], o["INCLINATION"],
                   o["RA_OF_ASC_NODE"], o["ARG_OF_PERICENTER"], o["MEAN_ANOMALY"],
                   o["BSTAR"], o["MEAN_MOTION_DOT"], o["MEAN_MOTION_DDOT"]]
        if o.get("OBJECT_ID"):
            s["cospar"] = o["OBJECT_ID"]
        epoch = datetime.fromisoformat(o["EPOCH"]).replace(tzinfo=timezone.utc)
        s["age"] = round((now - epoch).total_seconds() / 86400, 1)
        if s.get("src") == "celestrak":
            del s["src"]  # the default; saves ~20 bytes x 20k objects

    out = dict(generated=now.isoformat(timespec="seconds"),
               el_fields=["EPOCH", "MEAN_MOTION", "ECCENTRICITY", "INCLINATION", "RA_OF_ASC_NODE", "ARG_OF_PERICENTER", "MEAN_ANOMALY", "BSTAR", "MEAN_MOTION_DOT", "MEAN_MOTION_DDOT"],
               sources=["CelesTrak GP data (celestrak.org)",
                        "Classified satellites: amateur observer elements, Mike McCants (mmccants.org)"],
               sats=sorted(sats.values(), key=lambda s: s["id"]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    from collections import Counter
    print(Counter(s["cat"] for s in sats.values()))
    print(f"wrote {OUT} ({OUT.stat().st_size/1e6:.1f} MB)")


if __name__ == "__main__":
    main()
