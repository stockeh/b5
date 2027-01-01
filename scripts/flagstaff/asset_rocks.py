# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.4", "numpy==1.26.4", "scipy==1.17.1"]
# ///
"""Sculpt, simplify and bake the four outcrop meshes.

    uv run scripts/flagstaff/asset_rocks.py

Each block keeps the joint planes and broad erosion of the original
generator in blender.py, then gains firmer arrises, spalled corners, slipped
fractures and irregular bedding on an 80k triangle surface. That surface is
reduced with quadric simplification and given normals and occlusion
transferred from the dense one. Bounding boxes match the earlier library
exactly, so collision capsules do not move.
"""
import argparse
import json
import struct
from pathlib import Path

import bpy  # noqa: F401  (registers mathutils)
import numpy as np
from mathutils import Vector, noise
from mathutils.bvhtree import BVHTree
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "build/flagstaff/assets"
OUT = ROOT / "public/flagstaff/rocks.glb"

# glTF bounds (x, y up, z) of the earlier library.
BOUNDS = [((-0.5, -0.2572999894618988, -0.46000000834465027), (0.5, 0.572700023651123, 0.46000000834465027)),
          ((-0.5, -0.3409999907016754, -0.3499999940395355), (0.5, 0.7590000033378601, 0.3499999940395355)),
          ((-0.5, -0.1890999972820282, -0.550000011920929), (0.5, 0.42089998722076416, 0.550000011920929)),
          ((-0.5, -0.28519999980926514, -0.41999998688697815), (0.5, 0.6348000168800354, 0.41999998688697815))]
OLD_MEAN_AO = [.858, .902, .794, .882]

# sharpness of arrises, fracture count, bedding strength, weathering
STYLE = [(24, 3, .7, 1.), (30, 3, .5, 1.), (26, 2, 1.3, 1.), (26, 3, .8, 1.)]
# Enclosed volume of the earlier library, so landmarks keep their bulk.
OLD_VOLUME = [.332, .340, .330, .374]


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


def fbm(P, freq, octaves, seed):
    out = np.zeros(len(P))
    off = Vector((seed * 7.1, seed * 3.3, 1.7))
    amp = 1.
    for o in range(octaves):
        out += amp * np.array([noise.noise(Vector(p) * freq + off) for p in P])
        freq *= 2.13
        amp *= .5
    return out


def sculpt(i):
    """Rebuild the massing of blender.rock() and weather it at higher detail."""
    import bmesh
    from math import pi
    sharp, cracks, bedding, wear = STYLE[i]
    rng = np.random.default_rng(5831 + i)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=7, radius=1)
    D = np.array([v.co[:] for v in bm.verts])
    bm.verts.index_update()
    F = np.array([[v.index for v in f.verts] for f in bm.faces], "i4")
    bm.free()
    # Same joint planes as the original generator, in Blender axes.
    angles = np.arange(9) * 2 * pi / 9 + rng.uniform(-0.26, 0.26, 9)
    normal = np.column_stack((np.cos(angles), np.sin(angles), rng.uniform(-0.48, 0.48, 9)))
    normal = np.vstack((normal, ((0.15, -0.09, 1), (0.08, 0.2, -1)), rng.normal(size=(13, 3))))
    normal = unit(normal)
    widths = rng.uniform(0.79, 1.1, len(normal))
    widths[9:11] = (0.69, 0.77)
    widths[11:] *= 1.10
    extra = np.random.default_rng(77 + i)
    # Smaller spall facets knock off corners.
    chips = unit(extra.normal(size=(10, 3)))
    reach = 1 / np.maximum((chips @ (normal / widths[:, None]).T).max(1), 1e-3)
    planes = np.vstack([normal / widths[:, None], chips / (reach * extra.uniform(.9, .97, 10))[:, None]])
    facets = D @ planes.T
    top = facets.max(1, keepdims=True)
    r = 1 / (top[:, 0] + np.log(np.exp((facets - top) * sharp).sum(1)) / sharp)
    X = D * r[:, None]

    # The original broad erosion keeps each landmark's silhouette familiar.
    pattern = np.array([i * 11, .33, -2.1])
    broad = np.array([noise.noise(Vector(p) * 1.7) for p in X + pattern])
    mid = np.array([noise.noise(Vector(p) * 5.3) for p in X + pattern])
    disp = wear * (.103 * broad + .03 * mid)

    # Irregular bedding: a few thick beds, each with its own setback.
    # Features stay wide enough to survive simplification.
    dip = unit([.24, .15, 1])
    h = X @ dip + .12 * broad + .03 * mid
    edges = np.cumsum(extra.uniform(.3, .6, 14)) - 2.5
    bed = np.searchsorted(edges, h)
    lo_e, hi_e = edges[bed - 1], edges[bed]
    t = (h - lo_e) / (hi_e - lo_e)
    setback = extra.uniform(-1, 1, 16)[bed]
    patch = np.clip(.6 + 1.6 * fbm(X, 1.1, 1, i + 31), 0, 1)
    # Each bed overhangs slightly, like a harder ledge over a softer one.
    ledge = (.5 - t) * np.clip((1 - t) / .12, 0, 1) * np.clip(t / .12, 0, 1) + .6 * setback
    groove = np.exp(-(np.minimum(t, 1 - t) * (hi_e - lo_e) / .07) ** 2)
    disp += bedding * patch * (.07 * ledge - .05 * groove)

    # Fracture blocks: the mass is split into a few cells, each shifted
    # and tilted, leaving steps and wide, shallow seams where they meet.
    seeds = unit(extra.normal(size=(cracks + 3, 3))) * .8
    Q = X + .08 * broad[:, None] * unit([1, .5, .3])
    dist = np.linalg.norm(Q[:, None] - seeds[None], axis=2)
    order = np.argsort(dist, 1)
    c0, c1 = order[:, 0], order[:, 1]
    d0, d1 = np.take_along_axis(dist, order[:, :2], 1).T
    shift = extra.uniform(-.06, .05, len(seeds))
    tilt = np.clip(extra.normal(0, .12, (len(seeds), 3)), -.2, .2)
    cell = lambda c: np.clip(shift[c] + np.einsum("ij,ij->i", tilt[c], X - seeds[c]), -.09, .07)
    e = d1 - d0
    blend = np.clip(e / .1, 0, 1) * .5 + .5
    disp += blend * cell(c0) + (1 - blend) * cell(c1)
    open_seam = (extra.uniform(size=(len(seeds), len(seeds))) < .45)
    seam = open_seam[np.minimum(c0, c1), np.maximum(c0, c1)]
    disp -= .06 * seam * np.clip(1 - e / .2, 0, 1) ** 1.5
    V = D * (r * (1 + disp))[:, None]
    # Blender -> glTF axes.
    V = np.stack([V[:, 0], V[:, 2], -V[:, 1]], 1)
    return V, F


def vnormals(v, f):
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n = np.zeros_like(v)
    for k in range(3):
        np.add.at(n, f[:, k], fn)
    return unit(n + 1e-12)


def volume(v, f):
    a, b, c = v[f[:, 0]], v[f[:, 1]], v[f[:, 2]]
    return np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6


def fill(v, f, i):
    """Swell or slim the body inside its fixed bounds to the earlier volume."""
    lo, hi = np.array(BOUNDS[i])
    c, e = (lo + hi) / 2, (hi - lo) / 2
    q = (v - c) / e
    r = np.linalg.norm(q, axis=1, keepdims=True)
    g = 1.
    for _ in range(12):
        w = fit(c + e * q * r ** (g - 1), i)
        g *= (volume(w, f) / OLD_VOLUME[i]) ** 1.5
    return w


def fit(v, i):
    lo, hi = np.array(BOUNDS[i])
    return (v - v.min(0)) / (v.max(0) - v.min(0)) * (hi - lo) + lo


def hemisphere(n):
    k = np.arange(n) + .5
    r = np.sqrt(k / n)
    phi = k * 2.399963
    return np.stack([r * np.cos(phi), r * np.sin(phi), np.sqrt(1 - r * r)], 1)


def occlusion(bvh, pts, nrm, samples=96, reach=.7):
    """Cosine-weighted visibility and bent normal against the dense mesh."""
    H = hemisphere(samples)
    vis, bent = np.zeros(len(pts)), np.zeros_like(pts)
    for j, (p, n) in enumerate(zip(pts, nrm)):
        t = unit(np.cross(n, [0, 1, 0] if abs(n[1]) < .9 else [1, 0, 0]))
        b = np.cross(n, t)
        D = H @ np.stack([t, b, n])
        o = Vector(p + n * .006)
        acc, w = np.zeros(3), 0.
        for d in D:
            hit = bvh.ray_cast(o, Vector(d), reach)
            free = 1. if hit[0] is None else (hit[3] / reach) ** .7
            w += free
            acc += d * free
        vis[j] = w / samples
        bent[j] = acc / max(np.linalg.norm(acc), 1e-9) if w > 0 else n
    return vis, bent


def decimate(v, f, target):
    me = bpy.data.meshes.new("d")
    me.from_pydata(v.tolist(), [], f.tolist())
    ob = bpy.data.objects.new("d", me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new("d", "DECIMATE")
    mod.ratio = target / len(f)
    mod.use_collapse_triangulate = True
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    out = ev.to_mesh()
    out.calc_loop_triangles()
    lv = np.array([p.co[:] for p in out.vertices])
    lf = np.array([p.vertices[:] for p in out.loop_triangles], "i4")
    ev.to_mesh_clear()
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    return lv, lf


def smooth(v, f, it=6):
    from scipy.sparse import coo_matrix
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    e = np.concatenate([e, e[:, ::-1]])
    A = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (len(v), len(v))).tocsr()
    A.data[:] = 1
    deg = np.asarray(A.sum(1))
    for _ in range(it):
        for lam in (.5, -.53):
            v = v + lam * (A @ v / deg - v)
    return v


def split_normals(v, f, angle=55):
    """Split vertices along hard arrises. Returns source vertex, normal, faces."""
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    fu = unit(fn + 1e-12)
    around = [[] for _ in v]
    for k, tri in enumerate(f):
        for j in tri:
            around[j].append(k)
    limit = np.cos(np.radians(angle))
    src, nrm, out = [], [], np.zeros_like(f)
    for j, faces in enumerate(around):
        faces = sorted(faces, key=lambda k: -np.linalg.norm(fn[k]))
        groups = []
        for k in faces:
            for g in groups:
                if fu[k] @ fu[g[0]] > limit:
                    g.append(k)
                    break
            else:
                groups.append([k])
        for g in groups:
            for k in g:
                out[k][f[k] == j] = len(src)
            src.append(j)
            nrm.append(unit(fn[g].sum(0) + 1e-12))
    return np.array(src), np.array(nrm), out


def subset_lod(v, f, src, n, target):
    """Index-only LOD: collapse edges onto surviving vertices."""
    lv, lf = decimate(v, f, target)
    # Snap each collapsed vertex to the nearest original.
    m = cKDTree(v).query(lv)[1][lf]
    m = m[(m[:, 0] != m[:, 1]) & (m[:, 1] != m[:, 2]) & (m[:, 2] != m[:, 0])]
    fu = unit(np.cross(v[m[:, 1]] - v[m[:, 0]], v[m[:, 2]] - v[m[:, 0]]) + 1e-12)
    copies = {}
    for k, j in enumerate(src):
        copies.setdefault(j, []).append(k)
    return np.array([[max(copies[j], key=lambda k: n[k] @ d) for j in tri] for tri, d in zip(m, fu)], "i4")


def build(i, tris, lod):
    hv, hf = sculpt(i)
    hv = fill(fit(hv, i), hf, i)
    sv = smooth(hv, hf, 2)
    v, f = decimate(sv, hf, tris)
    # Pin the extremes so the bounds, and with them collision, are exact.
    v = fit(v, i)
    hn = vnormals(sv, hf)
    tree = cKDTree(sv)
    ln = vnormals(v, f)
    src, sn, sf = split_normals(v, f)
    # Transfer the dense surface's normal over each vertex's footprint.
    dist, idx = tree.query(v[src], 64)
    w = np.exp(-(dist / .04) ** 2) * np.clip(np.einsum("ij,ikj->ik", sn, hn[idx]) - .5, 0, 1)
    n = unit((hn[idx] * w[..., None]).sum(1) + 2 * sn)
    bvh = BVHTree.FromPolygons(sv.tolist(), hf.tolist(), all_triangles=True)
    # Sample around each vertex to avoid single-point speckle.
    near = tree.query(v, 24)[1][:, ::4]
    vis, bent = occlusion(bvh, sv[near].reshape(-1, 3), hn[near].reshape(-1, 3), 48)
    vis = vis.reshape(-1, 6).mean(1)
    bent = unit(bent.reshape(-1, 6, 3).sum(1))
    lo, hi = np.array(BOUNDS[i])
    h = (v[:, 1] - lo[1]) / (hi[1] - lo[1])
    ao = vis * (1 - .25 * np.clip(-ln[:, 1], 0, 1)) * (.86 + .14 * np.clip(h / .5, 0, 1))
    # Match the mean level the rock shader was tuned for.
    g = 1.
    for _ in range(30):
        cur = np.clip(ao, .05, 1) ** g
        g *= np.log(OLD_MEAN_AO[i]) / np.log(cur.mean())
    ao = np.clip(np.clip(ao, .05, 1) ** g, .3, 1)
    # Lean shading normals a little toward open sky inside crevices.
    n = unit(n + .25 * (1 - vis[src])[:, None] * bent[src])
    lf = subset_lod(v, f, src, n, lod)
    np.savez(WORK / f"rock{i}.npz", hv=hv, hf=hf)
    print(f"Rock{i}: dense {len(hf)} -> {len(f)} tris, {len(src)} verts, lod {len(lf)}, ao mean {ao.mean():.3f} min {ao.min():.2f}", flush=True)
    return v[src], n, ao[src], sf, lf


def write_glb(path, rocks):
    blob, views, accs, meshes, nodes = bytearray(), [], [], [], []

    def acc(arr, ctype, kind, target, norm=False, bounds=False):
        while len(blob) % 4:
            blob.append(0)
        data = arr.tobytes()
        views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": len(data), "target": target})
        blob.extend(data)
        a = {"bufferView": len(views) - 1, "componentType": ctype, "count": len(arr), "type": kind}
        if norm:
            a["normalized"] = True
        if bounds:
            a["min"], a["max"] = arr.min(0).tolist(), arr.max(0).tolist()
        accs.append(a)
        return len(accs) - 1

    for i, (v, n, ao, f, lf) in enumerate(rocks):
        col = np.repeat((ao * 65535 + .5).astype("<u2")[:, None], 4, 1)
        col[:, 3] = 65535
        attrs = {"POSITION": acc(v.astype("<f4"), 5126, "VEC3", 34962, bounds=True),
                 "NORMAL": acc(n.astype("<f4"), 5126, "VEC3", 34962),
                 "COLOR_0": acc(col, 5123, "VEC4", 34962, norm=True)}
        meshes.append({"name": f"Rock{i}", "primitives": [{"attributes": attrs, "indices": acc(f.astype("<u2").ravel(), 5123, "SCALAR", 34963)}]})
        nodes.append({"name": f"Rock{i}", "mesh": i, "extras": {"lod": lf.ravel().tolist()}})
    doc = {"asset": {"version": "2.0", "generator": "asset_rocks.py"}, "scene": 0,
           "scenes": [{"nodes": list(range(len(nodes)))}], "nodes": nodes, "meshes": meshes,
           "accessors": accs, "bufferViews": views, "buffers": [{"byteLength": len(blob)}]}
    js = json.dumps(doc, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    blob.extend(b"\0" * (-len(blob) % 4))
    path.write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(js) + len(blob)) +
                     struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(blob), 0x004E4942) + blob)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--tris", type=int, default=700)
    ap.add_argument("--lod", type=int, default=180)
    ap.add_argument("--out", type=Path, default=OUT)
    a = ap.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    write_glb(a.out, [build(i, a.tris, a.lod) for i in range(4)])
