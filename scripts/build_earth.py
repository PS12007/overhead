"""Build docs/data/earth.bin: the particle Earth.

Points sit on a Fibonacci sphere (evenly spaced); we keep the ones that fall on
land (Natural Earth 50m land polygons, public domain) and attach a brightness
sampled from NASA's VIIRS Black Marble night-lights (public domain), so cities
glow brighter than empty land.

Format (little-endian): uint32 count, then per point int16 lat*100, int16 lon*100,
uint8 light (0-255), uint8 coast flag.

Usage: python scripts/build_earth.py LAND.geojson NIGHT.jpg [N]
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np
from matplotlib.path import Path as MPath
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

OUT = Path(__file__).resolve().parent.parent / "docs" / "data" / "earth.bin"


def main(land_path: str, night_path: str, n: int = 160_000) -> None:
    i = np.arange(n) + 0.5
    lat = np.degrees(np.arcsin(1 - 2 * i / n))
    lon = (np.degrees(np.pi * (1 + 5 ** 0.5) * i) + 180) % 360 - 180

    gj = json.load(open(land_path, encoding="utf-8"))
    on_land = np.zeros(n, bool)
    pts = np.column_stack([lon, lat])
    for feat in gj["features"]:
        g = feat["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        for poly in polys:
            ring = np.asarray(poly[0])
            lo, hi = ring.min(0), ring.max(0)
            box = (~on_land) & (pts[:, 0] >= lo[0]) & (pts[:, 0] <= hi[0]) & (pts[:, 1] >= lo[1]) & (pts[:, 1] <= hi[1])
            if box.any():
                idx = np.flatnonzero(box)
                inside = MPath(ring).contains_points(pts[idx])
                for hole in poly[1:]:
                    inside &= ~MPath(np.asarray(hole)).contains_points(pts[idx])
                on_land[idx[inside]] = True

    # coast flag: a land point with ocean within ~1 degree (sample 6 neighbours)
    def land_at(la, lo):
        out = np.zeros(len(la), bool)
        p = np.column_stack([lo, la])
        for feat in gj["features"]:
            g = feat["geometry"]
            for poly in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]):
                ring = np.asarray(poly[0])
                lo_, hi_ = ring.min(0), ring.max(0)
                box = (~out) & (p[:, 0] >= lo_[0]) & (p[:, 0] <= hi_[0]) & (p[:, 1] >= lo_[1]) & (p[:, 1] <= hi_[1])
                if box.any():
                    idx = np.flatnonzero(box)
                    out[idx[MPath(ring).contains_points(p[idx])]] = True
        return out

    lat_l, lon_l = lat[on_land], lon[on_land]
    coast = np.zeros(len(lat_l), bool)
    for ang in np.linspace(0, 2 * np.pi, 6, endpoint=False):
        d = 0.9
        la2 = np.clip(lat_l + d * np.sin(ang), -89.9, 89.9)
        lo2 = (lon_l + d * np.cos(ang) / np.maximum(np.cos(np.radians(lat_l)), 0.2) + 180) % 360 - 180
        coast |= ~land_at(la2, lo2)

    rgb = np.asarray(Image.open(night_path).convert("RGB"), dtype=np.float32)
    # city lights are yellow-white; the Black Marble land backdrop is blue-grey,
    # so "warmth" (R+G)/2 - B isolates artificial light
    img = np.maximum(0, (rgb[..., 0] + rgb[..., 1]) / 2 - rgb[..., 2])
    h, w = img.shape
    # max-pool a small window so tiny towns still register
    px = ((lon_l + 180) / 360 * w).astype(int).clip(0, w - 1)
    py = ((90 - lat_l) / 180 * h).astype(int).clip(0, h - 1)
    light = np.zeros(len(px), np.float32)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            light = np.maximum(light, img[(py + dy).clip(0, h - 1), (px + dx) % w])
    light = np.clip((light - 3) / 40, 0, 1) ** 0.6 * 255

    m = len(lat_l)
    buf = bytearray(struct.pack("<I", m))
    arr = np.zeros(m, dtype=[("la", "<i2"), ("lo", "<i2"), ("li", "u1"), ("co", "u1")])
    arr["la"] = np.round(lat_l * 100)
    arr["lo"] = np.round(lon_l * 100)
    arr["li"] = light.astype(np.uint8)
    arr["co"] = coast
    buf += arr.tobytes()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(buf)
    print(f"{m} land points ({coast.sum()} coast, {(light > 60).sum()} lit) -> {OUT} {len(buf)/1e3:.0f} kB")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 160_000)
