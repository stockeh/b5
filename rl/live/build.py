#!/usr/bin/env python3
"""Build a live ghost bundle: WebAssembly, checkpoint and trimmed course.

    python3 live/build.py [CKPT] [--ini=FILE] [--env.KEY=VALUE ...] [--out=FILE]

CKPT is a checkpoint or a run directory (its newest checkpoint is used).
Without one, the newest flagstaff_race checkpoint is built. Settings come from
CKPT.ini beside the checkpoint or from logs/<env>/<run>.ini. A racing
checkpoint goes to public/flagstaff/ghosts/race.bin (?ghost=race) and a solo
one to live.bin (?ghost=live).

The WebAssembly module and course are reused from the previous bundle while
their sources are unchanged. Otherwise the build needs `zig` on PATH, $ZIG,
the `ziglang` Python package, or uv to fetch it.
"""
import argparse
import gzip
import hashlib
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
from array import array
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BUILD = ROOT / "build"
GHOSTS = ROOT.parent / "public/flagstaff/ghosts"
START_S, END_S = 120.152, 11948.146  # fs_physics.h
STRIDE, TILE, JUNCTION = 29, 16, 24
MARGIN = 300.0   # route kept past the finish; the policy looks 160 m ahead
# Reach around the centerline of the driven stretch. An episode ends once the
# car is 6.55 m off it, and snow cover samples terrain 5 m beyond each wheel.
GROUND = 24.0
OBSTACLES = 16.0
WASM_FLAGS = ["-target", "wasm32-wasi", "-mexec-model=reactor", "-O3", "-msimd128", "-s",
              "-Wl,--gc-sections", "-Wl,-z,stack-size=1048576"]


def zig():
    if os.environ.get("ZIG"):
        return [os.environ["ZIG"]]
    if shutil.which("zig"):
        return ["zig"]
    try:
        import ziglang  # noqa: F401
        return [sys.executable, "-m", "ziglang"]
    except ImportError:
        pass
    if shutil.which("uv"):
        return ["uv", "tool", "run", "--from", "ziglang", "python-zig"]
    sys.exit("zig not found. Install zig or uv, set $ZIG, or `pip install ziglang`.")


def digest(*parts):
    h = hashlib.sha256()
    for p in parts:
        h.update(p if isinstance(p, bytes) else str(p).encode())
    return h.hexdigest()[:16]


def wasm_key(race):
    files = [HERE / "live.c", HERE / "race.h", ROOT / "src/puffercpu.c",
             ROOT / "ocean/flagstaff/flagstaff_spec.h", ROOT / "ocean/flagstaff/fs_env.h",
             *sorted((ROOT / "env/flagstaff").glob("*.h"))]
    return digest(race, WASM_FLAGS, *(f.read_bytes() for f in files))


def compile_wasm(race):
    BUILD.mkdir(exist_ok=True)
    out = BUILD / ("race.wasm" if race else "live.wasm")
    subprocess.run([*zig(), "cc", *WASM_FLAGS, *(["-DFSE_RACE"] if race else []),
                    str(HERE / "live.c"), "-o", str(out)], check=True)
    return out.read_bytes()


def unpack(path):
    """Header and parts of an earlier bundle, or empty values."""
    try:
        blob = gzip.decompress(Path(path).read_bytes())
        at = 12 + struct.unpack_from("<I", blob, 8)[0]
        header = json.loads(blob[12:at])
        parts = []
        for n in header["sizes"]:
            parts.append(blob[at:at + n])
            at += n
        return header, parts
    except (OSError, ValueError, KeyError, struct.error, EOFError):
        return {}, [b"", b"", b""]



def read_ini(path):
    out, section = {}, ""
    for line in Path(path).read_text().splitlines():
        line = line.split("#")[0].strip()
        if line.startswith("["):
            section = line.strip("[]")
        elif "=" in line:
            key, value = (s.strip() for s in line.split("=", 1))
            out.setdefault(section, {})[key] = value
    return out


def number(v):
    v = float(str(v).replace("_", ""))
    return int(v) if v.is_integer() else v


# ---- course.bin, layout in env/flagstaff/fs_course_impl.h ----

class Reader:
    def __init__(self, data):
        self.data, self.at = data, 0

    def take(self, n):
        chunk = self.data[self.at:self.at + n]
        self.at += (n + 7) & ~7
        return chunk

    def array(self, code, n):
        a = array(code)
        a.frombytes(self.take(a.itemsize * n))
        return a


class Writer:
    def __init__(self):
        self.parts = []

    def put(self, chunk):
        b = chunk if isinstance(chunk, bytes) else chunk.tobytes()
        self.parts += [b, bytes(-len(b) % 8)]


def trim_course(data, end_s):
    """Drop everything the car cannot reach before end_s. Same file format."""
    r = Reader(data)
    magic, H, D = r.take(8), r.array("i", 16), r.array("d", 8)
    assert magic == b"FSCRS001"
    pts, bank = r.array("d", 3 * H[0]), r.array("f", H[1])
    si, sv = r.array("i", H[4]), r.array("d", H[4])
    ui, uv = r.array("i", H[5]), r.array("f", H[5])
    grids = []
    for _ in range(H[6]):
        g, m = r.array("d", 5), r.array("i", 6)
        grids.append((g, m, r.array("i", m[2] * m[3]), r.take(512 * m[4])))
    jm, jk, jv = r.array("i", 5 * H[7]), r.array("i", H[8]), r.array("f", 4 * H[8])
    obs = r.array("d", 9 * H[9])

    P = [(pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]) for i in range(H[0])]
    S = [0.0]
    for a, b in zip(P, P[1:]):
        S.append(S[-1] + math.dist(a, b))

    # Distance to the driven stretch, bucketed on an 8 m grid.
    driven = [p for p, s in zip(P, S) if s <= end_s + 20]
    grid = {}
    for x, _, z in driven:
        grid.setdefault((math.floor(x / 8), math.floor(z / 8)), []).append((x, z))

    def near(x, z, reach):
        r2 = reach * reach
        for i in range(math.floor((x - reach) / 8), math.floor((x + reach) / 8) + 1):
            for j in range(math.floor((z - reach) / 8), math.floor((z + reach) / 8) + 1):
                for px, pz in grid.get((i, j), ()):
                    if (px - x) ** 2 + (pz - z) ** 2 <= r2:
                        return True
        return False

    def overlaps(x0, z0, x1, z1):
        g = GROUND
        for i in range(math.floor((x0 - g) / 8), math.floor((x1 + g) / 8) + 1):
            for j in range(math.floor((z0 - g) / 8), math.floor((z1 + g) / 8) + 1):
                for px, pz in grid.get((i, j), ()):
                    if x0 - g <= px <= x1 + g and z0 - g <= pz <= z1 + g:
                        return True
        return False

    # Keep the route up to `limit`, extended past any later leg close enough
    # to the driven stretch to change nearest-road queries.
    limit = end_s + MARGIN
    for p, s in zip(P, S):
        if s > limit - 60 and near(p[0], p[2], 50):
            limit = max(limit, s + 60)
    n = next((i + 1 for i, s in enumerate(S) if s > limit), len(P))
    length = S[n - 1]

    span, rows = D[1], H[3]
    strips = min(H[2], math.ceil(length / span))
    verts = (strips * rows + 1) * STRIDE
    n_spur = sum(1 for i in si if i < verts)
    n_uv = sum(1 for i in ui if i < verts)
    n_bank = min(H[1], int(length) + 2)

    kept_grids = []
    for g, m, index, dem in grids:
        w = TILE * g[2]
        new, tiles = array("i", [-1] * len(index)), []
        for k, t in enumerate(index):
            x0, z0 = g[0] + (k % m[2]) * w, g[1] + (k // m[2]) * w
            if t >= 0 and overlaps(x0 - g[2], z0 - g[2], x0 + w + g[2], z0 + w + g[2]):
                new[k] = len(tiles)
                tiles.append(dem[512 * t:512 * (t + 1)])
        if tiles:
            m[4] = len(tiles)
            kept_grids.append((g, m, new, b"".join(tiles)))

    nm, nk, nv = array("i"), array("i"), array("f")
    for i in range(H[7]):
        x0, z0, size, first, count = jm[5 * i:5 * i + 5]
        if overlaps(x0, z0, x0 + JUNCTION, z0 + JUNCTION):
            nm.extend([x0, z0, size, len(nk), count])
            nk.extend(jk[first:first + count])
            nv.extend(jv[4 * first:4 * (first + count)])

    kept = array("d")
    for i in range(H[9]):
        o = obs[9 * i:9 * i + 9]
        steps = math.ceil(math.hypot(o[3], o[5]) / 4) + 1
        if any(near(o[0] + o[3] * k / steps, o[2] + o[5] * k / steps, OBSTACLES + o[6]) for k in range(steps + 1)):
            kept.extend(o)

    head = array("i", H)
    head[0:10] = array("i", [n, n_bank, strips, rows, n_spur, n_uv, len(kept_grids),
                             len(nm) // 5, len(nk), len(kept) // 9])
    D[0] = length
    w = Writer()
    for chunk in (magic, head, D, pts[:3 * n], bank[:n_bank], si[:n_spur], sv[:n_spur],
                  ui[:n_uv], uv[:n_uv]):
        w.put(chunk)
    for grid in kept_grids:
        for chunk in grid:
            w.put(chunk)
    for chunk in (nm, nk, nv, kept):
        w.put(chunk)
    print(f"course: first {length:.0f} m of {S[-1]:.0f} m, {len(kept) // 9}/{H[9]} obstacles")
    return b"".join(w.parts)


def find_checkpoint(arg):
    path = Path(arg) if arg else ROOT / "checkpoints/flagstaff_race"
    if path.is_dir():
        found = sorted(path.rglob("*.bin"), key=lambda p: (p.stat().st_mtime, p.name))
        if not found:
            sys.exit(f"No checkpoint in {path}")
        path = found[-1]
    elif not path.exists():
        sys.exit(f"No checkpoint at {path}")
    return path.resolve()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("checkpoint", nargs="?")
    ap.add_argument("--ini", help="run settings")
    ap.add_argument("--level", choices=["easy", "hard"], help="ghost icon and minimap colour for a racer")
    ap.add_argument("--course", default=ROOT / "env/flagstaff/course.bin")
    ap.add_argument("--full-course", action="store_true", help="skip trimming")
    ap.add_argument("--out")
    args, extra = ap.parse_known_args()

    ckpt = find_checkpoint(args.checkpoint)
    model = ckpt.read_bytes()
    ini = args.ini or next((p for p in (ckpt.with_suffix(".ini"),
                                        ROOT / "logs" / ckpt.parent.parent.name / f"{ckpt.parent.name}.ini")
                            if p.exists()), None)
    saved = read_ini(ini) if ini else {}
    flags = {}
    for flag in extra:
        key, _, value = flag.removeprefix("--").partition("=")
        section, _, name = key.partition(".")
        if not flag.startswith("--") or not name or not value:
            ap.error(f"unknown argument {flag}")
        flags.setdefault(section, {})[name] = value

    def config(env_name):
        cfg = read_ini(ROOT / f"config/{env_name}.ini")
        for layer in (saved, flags):
            for section in ("policy", "env"):
                cfg.setdefault(section, {}).update(layer.get(section, {}))
        return cfg

    spec = (ROOT / "ocean/flagstaff/flagstaff_spec.h").read_text()
    classes = int(re.search(r"#define FSE_NUM_CLASSES (\d+)", spec)[1])
    sizes = [int(n) for n in re.findall(r"#define FS_OBS_SIZE (\d+)", spec)]
    align = lambda n: (n + 7) & ~7
    have = len(model) // 4
    for race, obs in enumerate(sizes):
        cfg = config("flagstaff_race" if race else "flagstaff")
        hidden, layers = number(cfg["policy"]["hidden_size"]), number(cfg["policy"]["num_layers"])
        need = align(hidden * obs) + align((classes + 1) * hidden) + layers * align(3 * hidden * hidden)
        if need - 7 <= have <= need:
            break
    else:
        sys.exit(f"{ckpt.name} has {have} weights, which fits no {hidden} x {layers} policy with {sizes} inputs")
    race = bool(race)

    # Saved run settings also list generic PufferLib keys the env ignores.
    known = set(re.findall(r"X\(\w+, (\w+),", spec))
    unknown = set(flags.get("env", {})) - known
    if unknown:
        sys.exit(f"Unknown env settings: {', '.join(sorted(unknown))}")
    env = {k: number(v) for k, v in cfg.get("env", {}).items() if k in known}
    out = Path(args.out) if args.out else GHOSTS / ("race.bin" if race else "live.bin")
    print(f"{'racing' if race else 'solo'} checkpoint {ckpt}, settings from {ini or 'defaults'}")

    old, (old_wasm, _, old_course) = unpack(out)
    key = wasm_key(race)
    wasm = old_wasm if old.get("wasm_key") == key and old_wasm else compile_wasm(race)

    course = Path(args.course).read_bytes()
    end_pct = 100 if args.full_course else min(100, max(0, env.get("seg_end_pct", 11)))
    course_key = digest(course, end_pct, args.full_course, Path(__file__).read_bytes())
    if old.get("course_key") == course_key and old_course:
        course = old_course
    elif not args.full_course:
        course = trim_course(course, START_S + (END_S - START_S) * end_pct / 100)
    BUILD.mkdir(exist_ok=True)
    (BUILD / "live-course.bin").write_bytes(course)  # for parity.mjs

    header = {"hidden": hidden, "layers": layers, "env": env, "sizes": [len(wasm), len(model), len(course)],
              "wasm_key": key, "course_key": course_key}
    if race:
        named = " ".join([ckpt.stem, ckpt.parent.name, saved.get("base", {}).get("run_id", ""),
                          saved.get("base", {}).get("load_model_path", "")]).lower()
        header["level"] = args.level or ("hard" if "hard" in named else "easy")
    header["license"] = (ROOT / "LICENSE").read_text()  # the module contains PufferLib code
    header = json.dumps(header).encode()
    blob = b"FSLIVE01" + struct.pack("<I", len(header)) + header + wasm + model + course
    packed = gzip.compress(blob, 9, mtime=0)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(packed)
    for name, part in (("wasm", wasm), ("checkpoint", model), ("course", course)):
        print(f"{name}: {len(part)} bytes, {len(gzip.compress(part, 9))} gzipped")
    print(f"wrote {out}: {len(packed)} bytes ({len(blob)} unpacked)")
    print(f"open http://localhost:3000/?ghost={'race' if race else 'live'}")


if __name__ == "__main__":
    main()
