/* Course loading, centerline queries and ground sampling.
 * Port of survey.ts, ground.ts, road.ts (ribbon), terrain-grade.ts. */
#ifndef FS_COURSE_IMPL_H
#define FS_COURSE_IMPL_H
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#define FS_FN static inline
#define FS_PI 3.14159265358979323846

FS_FN double fs_min(double a, double b) { return a < b ? a : b; }
FS_FN double fs_max(double a, double b) { return a > b ? a : b; }
FS_FN double fs_clamp(double x, double lo, double hi) { return fs_max(lo, fs_min(x, hi)); }
FS_FN double fs_unit(double x) { return fs_max(0, fs_min(1, x)); }
FS_FN double fs_sign(double x) { return x > 0 ? 1.0 : x < 0 ? -1.0 : 0.0; }
FS_FN double fs_sq(double x) { return x * x; }
FS_FN double fs_hyp(double x, double y) { return sqrt(x * x + y * y); }
FS_FN double fs_hyp3(double x, double y, double z) { return sqrt(x * x + y * y + z * z); }
FS_FN double fs_smooth(double x, double lo, double hi) {
    if (x <= lo) return 0;
    if (x >= hi) return 1;
    x = (x - lo) / (hi - lo);
    return x * x * (3 - 2 * x);
}
FS_FN double fs_lerp(double x, double y, double t) { return (1 - t) * x + t * y; }
FS_FN int fs_ifloor(double x) { return (int)floor(x); }

FS_API fs_real fs_wrap_angle(fs_real a) {
    if (a >= -FS_PI && a <= FS_PI) return a;
    a = fmod(a + FS_PI, 2 * FS_PI);
    if (a < 0) a += 2 * FS_PI;
    return a - FS_PI;
}

/* ---------- spatial hash of integer cells, CSR layout ---------- */
typedef struct { int x0, z0, w, h; int *start; int *items; } FsBins;

FS_FN int fs_bin_id(const FsBins *b, int i, int j) {
    i -= b->x0; j -= b->z0;
    return (i < 0 || j < 0 || i >= b->w || j >= b->h) ? -1 : j * b->w + i;
}
FS_FN void fs_bins_init(FsBins *b, int x0, int z0, int x1, int z1) {
    b->x0 = x0; b->z0 = z0; b->w = x1 - x0 + 1; b->h = z1 - z0 + 1;
    b->start = (int *)calloc((size_t)b->w * b->h + 1, sizeof(int));
    b->items = NULL;
}
FS_FN void fs_bins_alloc(FsBins *b) {
    int n = b->w * b->h, sum = 0;
    for (int i = 0; i < n; i++) { int c = b->start[i]; b->start[i] = sum; sum += c; }
    b->start[n] = sum;
    b->items = (int *)malloc(sizeof(int) * (sum + 1));
}
/* After filling with fs_bins_put, shift starts back. */
FS_FN void fs_bins_put(FsBins *b, int i, int j, int v) { b->items[b->start[fs_bin_id(b, i, j)]++] = v; }
FS_FN void fs_bins_done(FsBins *b) {
    for (int i = b->w * b->h; i > 0; i--) b->start[i] = b->start[i - 1];
    b->start[0] = 0;
}
FS_FN void fs_bins_free(FsBins *b) { free(b->start); free(b->items); }

typedef struct { double x, y, z, s, dx, dz, grade, ex, ez, inv, curv, head; } FsStation;
typedef struct { float x, y, z, u, v, f; } FsVert;
typedef struct { double x, z, step, scale, offset; int w, h, tw, th; const int32_t *index; uint16_t *data; } FsGrid;
typedef struct { int x0, z0, n; int *index; FsVert *verts; } FsTile;
typedef struct { double x, y, z, dx, dy, dz, radius, height, friction; } FsObstacle;

#define FS_STRIDE 29

struct FsCourse {
    void *blob;
    int n_route, n_bank, n_strips, rows, n_grids, n_tiles, n_obs, tile;
    double length, span, trailhead;
    FsStation *route;
    int *seek;               /* segment index at each whole metre of s */
    const float *bank;
    FsVert *ribbon;          /* (n_strips*rows+1) * FS_STRIDE */
    FsGrid *grids;
    FsTile *tiles;
    int *tile_map; int tm_x0, tm_z0, tm_w, tm_h;
    const FsObstacle *obs;
    FsBins seg_bins, obs_bins;
    float *lane_snow, *lane_gravel; /* per metre of s */
    int n_lane;
};

static const double fs_offsets[FS_STRIDE] = {
    -4.6, -4.42, -4.25, -4.08, -3.8, -3.62, -3.53, -3.42, -3.18, -2.65, -2.4, -1.6, -0.8, -0.16,
    0, 0.16, 0.8, 1.6, 2.4, 2.65, 3.18, 3.42, 3.53, 3.62, 3.8, 4.08, 4.25, 4.42, 4.6};

/* ---------- centerline ---------- */
typedef struct { double x, y, z, dx, dz, grade, s; int i; double t; } FsPt;

FS_FN void fs_sample(const FsCourse *c, double s, FsPt *o) {
    const FsStation *r = c->route;
    if (s <= 0 || s >= c->length) {
        int i = s <= 0 ? 0 : c->n_route - 1;
        o->x = r[i].x; o->y = r[i].y; o->z = r[i].z; o->dx = r[i].dx; o->dz = r[i].dz;
        o->grade = r[i].grade; o->s = r[i].s; o->i = i; o->t = 0;
        return;
    }
    int lo = c->seek[(int)s];
    while (r[lo + 1].s <= s) lo++;
    const FsStation *a = r + lo, *b = a + 1;
    double t = (s - a->s) / (b->s - a->s);
    double dx = a->dx + (b->dx - a->dx) * t, dz = a->dz + (b->dz - a->dz) * t;
    double n = fs_hyp(dx, dz);
    o->x = a->x + (b->x - a->x) * t; o->y = a->y + (b->y - a->y) * t; o->z = a->z + (b->z - a->z) * t;
    o->dx = dx / n; o->dz = dz / n;
    o->grade = a->grade + (b->grade - a->grade) * t;
    o->s = s; o->i = lo; o->t = t;
}

typedef struct { double s, y, distance, lateral; int seg; } FsNear;

FS_FN int fs_nearest(const FsCourse *c, double x, double z, FsNear *o) {
    o->seg = -1;
    if (!(fabs(x) < 1e6 && fabs(z) < 1e6)) return 0;
    int id = fs_bin_id(&c->seg_bins, fs_ifloor(x / 8), fs_ifloor(z / 8));
    if (id < 0) return 0;
    double min = 625, ratio = 0;
    int winner = -1;
    for (int k = c->seg_bins.start[id]; k < c->seg_bins.start[id + 1]; k++) {
        int i = c->seg_bins.items[k];
        const FsStation *a = c->route + i;
        double px = x - a->x, pz = z - a->z;
        double t = fs_max(0, fs_min(1, (px * a->ex + pz * a->ez) * a->inv));
        double d2 = fs_sq(px - a->ex * t) + fs_sq(pz - a->ez * t);
        if (d2 < min) { min = d2; winner = i; ratio = t; }
    }
    if (winner < 0) return 0;
    const FsStation *a = c->route + winner, *b = a + 1;
    double side = (z - a->z) * a->ex - (x - a->x) * a->ez;
    o->s = a->s + ratio * (b->s - a->s);
    o->y = a->y + ratio * (b->y - a->y);
    o->distance = sqrt(min);
    o->lateral = side < 0 ? -o->distance : o->distance;
    o->seg = winner;
    return 1;
}

FS_FN double fs_bank(const FsCourse *c, double s) {
    double at = fs_max(0, fs_min(c->length, s));
    int i = (int)at;
    double a = c->bank[i], b = c->bank[i + 1];
    return a + (b - a) * (at - i);
}

/* ---------- terrain ---------- */
FS_FN double fs_dem(const FsCourse *c, const FsGrid *g, int i, int j) {
    int t = g->index[(j >> 4) * g->tw + (i >> 4)];
    return t < 0 ? -1 : g->data[t * 256 + (j & 15) * 16 + (i & 15)];
}
FS_FN double fs_height(const FsCourse *c, double x, double z) {
    for (int n = 0; n < c->n_grids; n++) {
        const FsGrid *g = c->grids + n;
        double fx = (x - g->x) / g->step, fz = (z - g->z) / g->step;
        if (!(fx >= 0 && fz >= 0 && fx <= g->w - 1 && fz <= g->h - 1)) continue;
        int i = (int)fx, j = (int)fz;
        if (i > g->w - 2) i = g->w - 2;
        if (j > g->h - 2) j = g->h - 2;
        double a = fs_dem(c, g, i, j), b = fs_dem(c, g, i + 1, j);
        double d = fs_dem(c, g, i, j + 1), e = fs_dem(c, g, i + 1, j + 1);
        if (a < 0 || b < 0 || d < 0 || e < 0) continue;
        double north = a + (b - a) * (fx - i), south = d + (e - d) * (fx - i);
        return g->offset + g->scale * (north + (south - north) * (fz - j));
    }
    return 0;
}

FS_FN double fs_grade_road(const FsCourse *c, double x, double z) {
    FsNear r;
    if (!fs_nearest(c, x, z, &r) || r.distance >= 9.4) return fs_height(c, x, z);
    double base = r.y - 0.18 + fs_bank(c, r.s) * r.lateral;
    if (r.distance <= 4.4) return base;
    double y = fs_height(c, x, z);
    double run = fs_max(0, r.distance - 4.4);
    double span = y > base ? .5 * (5 + run) : 1.6;
    double t = fs_min(1, run / span);
    return base + (y - base) * t * t * (3 - 2 * t);
}

/* Small per-car cache of graded terrain vertices. */
#define FS_TCACHE 64

FS_FN double fs_tvert(const FsCourse *c, FsTCache *tc, int i, int j) {
    if (!tc) return fs_grade_road(c, i * 0.5, j * 0.5);
    FsTCache *e = tc + ((i & 7) | ((j & 7) << 3));
    if (e->i != i || e->j != j) { e->i = i; e->j = j; e->h = fs_grade_road(c, i * 0.5, j * 0.5); }
    return e->h;
}

FS_FN double fs_terrain(const FsCourse *c, FsTCache *tc, double x, double z, double *sx, double *sz) {
    double fi = floor(x * 2), fj = floor(z * 2);
    int i = (int)fi, j = (int)fj;
    double u = (x - fi / 2) * 2, v = (z - fj / 2) * 2;
    double ne = fs_tvert(c, tc, i + 1, j), sw = fs_tvert(c, tc, i, j + 1);
    if (u + v < 1) {
        double nw = fs_tvert(c, tc, i, j);
        *sx = 2 * (ne - nw); *sz = 2 * (sw - nw);
        return (1 - u - v) * nw + u * ne + v * sw;
    }
    double se = fs_tvert(c, tc, i + 1, j + 1);
    *sx = 2 * (se - sw); *sz = 2 * (se - ne);
    return (u + v - 1) * se + (1 - v) * ne + (1 - u) * sw;
}

FS_FN double fs_snow_cover(const FsCourse *c, double x, double y, double z) {
    double rise = fs_height(c, x, z + 5) - fs_height(c, x, z - 5);
    double east = fs_height(c, x - 5, z) - fs_height(c, x + 5, z);
    double exposure = (rise - 0.33 * east) / sqrt(100 + rise * rise + east * east);
    double altitude = fs_unit((y - 1730) / 520);
    double crest = fs_unit((z - 3260) / 360) * altitude;
    double descent = fs_unit((z - 5140) / 320);
    double pasture = fs_unit((z - 6030) / 980);
    double foothill = fs_max(0, 1 - altitude * 7);
    double lower = 0.095 + 0.47 * altitude + exposure * 1.34 - foothill * .14;
    double upper = lower + crest * (0.72 + 0.91 * exposure - lower);
    double walker = fs_unit((z - 6980) / 245);
    double cover = upper + descent * (0.385 - 0.09 * pasture + exposure * 0.64 - upper);
    cover -= walker * (.16 + .38 * fs_max(0, exposure));
    if (x < -3860 && x > -4108 && z > 7370 && z < 7535) {
        double p = fs_sq((x + 3919) / 10) + fs_sq((z - 7426) / 8);
        p = fs_min(p, fs_sq((x + 3911) / 9) + fs_sq((z - 7406) / 6));
        p = fs_min(p, fs_sq((x + 3883) / 8) + fs_sq((z - 7393) / 6));
        p = fs_min(p, fs_sq((x + 4021) / 7) + fs_sq((z - 7430) / 17));
        p = fs_min(p, fs_sq((x + 4086) / 12) + fs_sq((z - 7501) / 9));
        cover = fs_max(cover, .91 - .32 * p);
    }
    if (x < -3825 && x > -3857 && z > 7198 && z < 7255) {
        double bank = .862 * (x + 3842.3) + .507 * (z - 7225.1);
        cover = fs_max(cover, .91 - .53 * bank * bank - .34 * fs_sq(fs_sq((z - 7225) / 20)));
    }
    if (z > 7330 && z < 7353 && x > -3836 && x < -3819) {
        double lb = fs_sq((x + 3827.5) / 4.15) + fs_sq((z - 7335.5) / 2.35);
        double bank = fs_sq((x + 3828) / 4) + fs_sq((z - 7344) / 4.5);
        cover = fs_max(cover, .9 - .39 * fs_min(bank, lb));
    }
    if (z > 1735 && z < 1865 && x > -245 && x < -110) {
        double dx = x + 178, dz = z - 1800.5;
        double along = fabs(.906 * dx + .423 * dz), side = fabs(.906 * dz - .423 * dx);
        double drift = fs_max(0, fs_min(1, fs_min((66 - along) / 30, (25 - side) / 14)));
        cover = fs_max(cover, drift * (.84 + .14 * exposure));
    }
    return fs_min(0.93, fs_max(0, cover));
}

FS_FN double fs_road_snow(double s, double lateral) {
    double d = fabs(lateral);
    if (s > 1690 && s < 1790) {
        double shelf = fs_smooth(s, 1690, 1721) * (1 - fs_smooth(s, 1754, 1790));
        return shelf * fs_smooth(d, 3.19, 3.62) * (1 - fs_smooth(d, 4.16, 4.42));
    }
    if (s > 11945) {
        double drift = fs_smooth(s, 11956, 11987) * (1 - fs_smooth(s, 12026, 12068));
        return fs_smooth(s, 11945, 11961) * fs_max(0.79 * fs_smooth(d, 2.45, 3.67), 0.95 * drift);
    }
    if (s <= 6660 || s >= 9450) return 0;
    double bison = fs_smooth(s, 7570, 7750) * (1 - fs_smooth(s, 7830, 8050));
    double zone = fs_smooth(s, 6660, 6770) * (1 - fs_smooth(s, 9330, 9450)) *
        (1 - 0.79 * bison) * (1 - fs_smooth(d, 3.65, 4.38));
    double summit = fs_smooth(s, 8460, 8760) * (1 - fs_smooth(s, 9180, 9350));
    double grove = fs_smooth(s, 8020, 8150) * (1 - fs_smooth(s, 8300, 8510)) *
        (0.19 + 0.81 * fs_smooth(lateral, -1.08, 0.02));
    double lane = fabs(d - 1.61);
    double tracks = 1 - fs_smooth(fabs(lane - 0.795), 0.04, 0.49);
    double ridge = 1 - fs_smooth(lane, 0, 0.54);
    double verge = fs_smooth(d, 2.66, 3.28);
    double center = 1 - fs_smooth(d, 0.25, 0.75);
    double crust = 0.24 - 0.15 * tracks + 0.21 * summit + 0.47 * ridge + 0.56 * verge;
    return zone * fs_min(1, crust + grove * (0.16 + 0.45 * center + 0.17 * ridge));
}

/* ---------- road mesh ---------- */
typedef struct { double height, sx, sz, f, lat, s; } FsHit;

FS_FN int fs_tri(const FsVert *a, const FsVert *b, const FsVert *c, double x, double z, FsHit *h) {
    double ax = a->x, az = a->z;
    double bx = b->x - ax, bz = b->z - az, cx = c->x - ax, cz = c->z - az;
    double det = bx * cz - bz * cx;
    double u = ((x - ax) * cz - (z - az) * cx) / det;
    if (u < -1e-7) return 0;
    double v = (bx * (z - az) - bz * (x - ax)) / det;
    double w = 1 - u - v;
    if (v < -1e-7 || w < -1e-7) return 0;
    double ay = a->y, by = b->y - ay, cy = c->y - ay;
    h->f = w * a->f + u * b->f + v * c->f;
    h->lat = w * a->u + u * b->u + v * c->u;
    h->s = w * a->v + u * b->v + v * c->v;
    h->height = ay + u * by + v * cy;
    h->sx = (by * cz - bz * cy) / det;
    h->sz = (bx * cy - by * cx) / det;
    return 1;
}

FS_FN int fs_ribbon(const FsCourse *c, double x, double z, double s, double lateral, FsHit *h) {
    int row = fs_ifloor((s / c->span) * c->rows), col = 0, top = FS_STRIDE - 2;
    while (col < top) { /* last column whose left edge is below `lateral` */
        int mid = (col + top + 1) / 2;
        if (fs_offsets[mid] < lateral) col = mid; else top = mid - 1;
    }
    int total = c->rows * c->n_strips;
    static const int d[3] = {0, -1, 1};
    for (int m = 0; m < 3; m++) {
        int i = row + d[m];
        if (i < 0 || i >= total) continue;
        for (int n = 0; n < 3; n++) {
            int j = col + d[n];
            if (j < 0 || j + 1 >= FS_STRIDE) continue;
            const FsVert *a = c->ribbon + i * FS_STRIDE + j, *b = a + FS_STRIDE;
            if (fs_tri(a, a + 1, b, x, z, h) || fs_tri(b, a + 1, b + 1, x, z, h)) return 1;
        }
    }
    return 0;
}

FS_FN int fs_junction(const FsCourse *c, double x, double z, FsHit *h) {
    if (!c->n_tiles) return 0;
    int ti = fs_ifloor(x / 24) - c->tm_x0, tj = fs_ifloor(z / 24) - c->tm_z0;
    if (ti < 0 || tj < 0 || ti >= c->tm_w || tj >= c->tm_h) return 0;
    int id = c->tile_map[tj * c->tm_w + ti];
    if (id < 0) return 0;
    const FsTile *t = c->tiles + id;
    int n = t->n;
    double step = 24.0 / n;
    int k = fs_ifloor((z - t->z0) / step) * (n + 1) + fs_ifloor((x - t->x0) / step);
    int sw = t->index[k + n + 1], ne = t->index[k + 1], se = t->index[k + n + 2];
    if (sw < 0 || ne < 0 || se < 0) return 0;
    const FsVert *v = t->verts;
    if (fs_tri(v + sw, v + se, v + ne, x, z, h)) return 1;
    int nw = t->index[k];
    return nw >= 0 && fs_tri(v + sw, v + ne, v + nw, x, z, h);
}

FS_FN void fs_ground(const FsCourse *c, FsTCache *tc, double x, double z, FsGround *g) {
    if (!(fabs(x) < 1e6 && fabs(z) < 1e6)) { memset(g, 0, sizeof *g); g->surface = FS_DIRT; return; }
    FsNear r;
    int found = fs_nearest(c, x, z, &r);
    double dist = found ? r.distance : INFINITY;
    FsHit m, sd;
    int has_m = found && dist < 4.7 && fs_ribbon(c, x, z, r.s, r.lateral, &m);
    int has_s = (!has_m || dist > 3.25) && fs_junction(c, x, z, &sd);
    int use_s = has_s && (!has_m || sd.height > m.height);
    const FsHit *top = use_s ? &sd : has_m ? &m : NULL;
    double sx = 0, sz = 0;
    double bed = (!has_m || dist > 3.9) ? fs_terrain(c, tc, x, z, &sx, &sz) : -INFINITY;
    if (top && top->height >= bed) {
        double snow = use_s ? 0 : fs_road_snow(top->s, top->lat);
        double shoulder = fs_smooth(fabs(top->lat), 3.44, 3.66), gravel = shoulder;
        if (!use_s) {
            gravel = fs_lerp(shoulder, top->f < 0 ? 1 : 0, fabs(top->f));
            if (top->s > 11910 && top->s < 11933)
                gravel *= 1 - fs_smooth(top->s, 11910, 11914) * (1 - fs_smooth(top->s, 11922, 11933)) *
                    (1 - fs_smooth(dist, 3.19, 4.26));
        } else if (top->f > 1.5) gravel = fs_clamp(top->f - 2, 0, 1);
        g->height = top->height; g->slope_x = top->sx; g->slope_z = top->sz;
        g->snow = snow; g->gravel = gravel;
        g->surface = snow > 0.5 ? FS_SNOW : gravel > 0.5 ? FS_GRAVEL : FS_ASPHALT;
        g->on_road = gravel <= 0.5 || (!use_s && dist <= FS_ROAD_HALF_WIDTH);
        return;
    }
    double verge = 1 - fs_smooth(dist, 4.4, 5.9), snow = 0;
    if (dist > 4.53) {
        double up = 1 / fs_hyp3(1, sx, sz);
        double bedrock = 1 - fs_smooth(up, 0.59, 0.88);
        double ret = fs_snow_cover(c, x, bed, z) - 0.13 * verge - 0.48 * bedrock;
        snow = fs_smooth(dist, 4.53, 4.95) * fs_smooth(ret, 0.36, 0.62);
    }
    g->height = bed; g->slope_x = sx; g->slope_z = sz;
    g->snow = snow; g->gravel = verge; g->surface = FS_DIRT; g->on_road = 0;
}

FS_FN double fs_hash(int32_t n) {
    uint32_t u = (uint32_t)n;
    u = (u ^ (u >> 16)) * 0x85ebca6bu;
    u = (u ^ (u >> 13)) * 0xc2b2ae35u;
    return u / 4294967296.0 - 0.5;
}
FS_FN double fs_lip(double s, int side) {
    double x = s * 0.69 + side * 3911, i = floor(x);
    return 0.15 * fs_lerp(fs_hash((int32_t)i), fs_hash((int32_t)i + 1), fs_smooth(x - i, 0, 1));
}

FS_FN void fs_build_ribbon(FsCourse *c, int n_spur, const int32_t *si, const double *sv,
                           int n_uv, const int32_t *ui, const float *uv) {
    int total = c->rows * c->n_strips;
    c->ribbon = (FsVert *)malloc(sizeof(FsVert) * (size_t)(total + 1) * FS_STRIDE);
    double drop[FS_STRIDE], lip[FS_STRIDE], edge[FS_STRIDE], plow[FS_STRIDE];
    for (int j = 0; j < FS_STRIDE; j++) {
        double d = fabs(fs_offsets[j]), crown = 0.018 * fs_min(d, 3.55);
        drop[j] = crown + 0.04 * fs_smooth(d, 3.5, 3.65) + 0.06 * fs_max(d - 3.65, 0) + 1.25 * fs_sq(fs_max(d - 4.25, 0));
        drop[j] += (d == 0.8 || d == 2.4) ? 0.004 : 0;
        lip[j] = crown + fs_sq(fs_max(d - 4.27, 0));
        edge[j] = fs_smooth(d, 3.18, 3.53) * (1 - fs_smooth(d, 3.62, 4.08));
        plow[j] = fs_smooth(d, 3.42, 3.8) * (1 - fs_smooth(d, 4.08, 4.42));
    }
    int ks = 0, ku = 0;
    double th = c->trailhead;
    for (int row = 0; row <= total; row++) {
        int r = row / c->rows, i = row % c->rows;
        if (r == c->n_strips) { r--; i = c->rows; }
        double start = c->span * r, end = c->span * (r + 1);
        double s = start + ((end - start) * i) / c->rows;
        FsPt p; fs_sample(c, s, &p);
        double bank = fs_bank(c, s);
        double turnout = fs_smooth(s, th - 17, th - 12) * (1 - fs_smooth(s, th + 13, th + 18));
        double gravel = fs_smooth(s, th + 6, th + 12);
        double ll = fs_lip(s, 0), rl = fs_lip(s, 1);
        double hollow = fs_smooth(s, 1710, 1727) * (1 - fs_smooth(s, 1754, 1774));
        double lb = hollow * (0.11 + ll + 0.33 * rl), rb = hollow * (0.2 + rl - 0.56 * ll);
        double heave = 0.1 * fs_lip(s * 0.23, 2) + 0.04 * fs_lip(s * 0.6, 3);
        double repair = 1 - fs_smooth(fs_min(fabs(s - 2500), fabs(s - 7740)), 60, 184);
        for (int j = 0; j < FS_STRIDE; j++) {
            int id = row * FS_STRIDE + j;
            FsVert *v = c->ribbon + id;
            double d = fs_offsets[j];
            double width = d + edge[j] * (d < 0 ? ll : rl) * (1 - turnout) * (1 - gravel);
            v->x = (float)(p.x - width * p.dz);
            v->z = (float)(p.z + width * p.dx);
            double spur = 0;
            if (ks < n_spur && si[ks] == id) spur = sv[ks++];
            double ridge = plow[j] * (d < 0 ? lb : rb) * (1 - fabs(spur));
            double rut = fs_lip(s, j + 4) * (0.045 + 0.044 * repair + 0.09 * fs_max(plow[j], gravel));
            double tex = (heave + rut) * (1 - fs_smooth(fabs(d), 3.8, 4.4));
            v->y = (float)(p.y + bank * width + ridge + tex - fs_lerp(drop[j], lip[j], fs_max(fabs(spur), turnout)));
            v->f = (float)(floor((spur * (1 - gravel) - gravel) * 32767 + 0.5) / 32767);
            v->u = (float)d;
            if (ku < n_uv && ui[ku] == id) v->u = uv[ku++];
            v->v = (float)s;
        }
    }
}

/* ---------- loading ---------- */
typedef struct { const char *p, *end; int bad; } FsReader;
FS_FN const void *fs_take(FsReader *r, size_t n) {
    size_t padded = (n + 7) & ~(size_t)7;
    if (r->bad || (size_t)(r->end - r->p) < padded) { r->bad = 1; return NULL; }
    const void *q = r->p; r->p += padded; return q;
}

FS_API void fs_course_free(FsCourse *c) {
    if (!c) return;
    for (int i = 0; i < c->n_grids; i++) free(c->grids[i].data);
    for (int i = 0; i < c->n_tiles; i++) { free(c->tiles[i].index); free(c->tiles[i].verts); }
    free(c->grids); free(c->tiles); free(c->tile_map); free(c->route); free(c->seek); free(c->ribbon);
    free(c->lane_snow); free(c->lane_gravel);
    fs_bins_free(&c->seg_bins); fs_bins_free(&c->obs_bins);
    free(c->blob); free(c);
}

FS_FN void fs_build_route(FsCourse *c, const double *pts) {
    int n = c->n_route;
    double length = 0, x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    c->route = (FsStation *)calloc(n, sizeof(FsStation));
    for (int i = 0; i < n; i++) {
        const double *p = pts + 3 * i, *a = pts + 3 * (i > 0 ? i - 1 : 0), *b = pts + 3 * (i < n - 1 ? i + 1 : n - 1);
        length += fs_hyp3(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
        double run = fs_hyp(b[0] - a[0], b[2] - a[2]);
        FsStation *r = c->route + i;
        r->x = p[0]; r->y = p[1]; r->z = p[2]; r->s = length;
        r->dx = (b[0] - a[0]) / run; r->dz = (b[2] - a[2]) / run; r->grade = (b[1] - a[1]) / run;
        x0 = fs_min(x0, r->x); x1 = fs_max(x1, r->x); z0 = fs_min(z0, r->z); z1 = fs_max(z1, r->z);
    }
    c->length = length;
    c->seek = (int *)malloc(sizeof(int) * ((int)length + 2));
    for (int m = 0, i = 0; m <= (int)length + 1; m++) {
        while (i < n - 2 && c->route[i + 1].s <= m) i++;
        c->seek[m] = i;
    }
    for (int i = 0; i < n; i++) {
        FsStation *r = c->route + i;
        r->head = atan2(r->dx, -r->dz);
        if (i + 1 < n) { r->ex = r[1].x - r->x; r->ez = r[1].z - r->z; r->inv = 1 / (r->ex * r->ex + r->ez * r->ez); }
        int lo = i > 4 ? i - 4 : 0, hi = i + 4 < n ? i + 4 : n - 1;
        const FsStation *a = c->route + lo, *b = c->route + hi;
        double turn = fs_wrap_angle(atan2(b->dx, -b->dz) - atan2(a->dx, -a->dz));
        r->curv = b->s > a->s ? turn / (b->s - a->s) : 0;
    }
    FsBins *B = &c->seg_bins;
    fs_bins_init(B, fs_ifloor((x0 - 25) / 8), fs_ifloor((z0 - 25) / 8), fs_ifloor((x1 + 25) / 8), fs_ifloor((z1 + 25) / 8));
    for (int pass = 0; pass < 2; pass++) {
        for (int i = 0; i + 1 < n; i++) {
            const FsStation *a = c->route + i, *b = a + 1;
            int i0 = fs_ifloor((fs_min(a->x, b->x) - 25) / 8), i1 = fs_ifloor((fs_max(a->x, b->x) + 25) / 8);
            int j0 = fs_ifloor((fs_min(a->z, b->z) - 25) / 8), j1 = fs_ifloor((fs_max(a->z, b->z) + 25) / 8);
            for (int u = i0; u <= i1; u++) for (int v = j0; v <= j1; v++) {
                double cx = (u + .5) * 8, cz = (v + .5) * 8;
                double t = fs_clamp(((cx - a->x) * a->ex + (cz - a->z) * a->ez) * a->inv, 0, 1);
                if (fs_hyp(cx - a->x - t * a->ex, cz - a->z - t * a->ez) > 25 + 5.66) continue;
                if (pass) fs_bins_put(B, u, v, i); else B->start[fs_bin_id(B, u, v)]++;
            }
        }
        if (pass) fs_bins_done(B); else fs_bins_alloc(B);
    }
}

/* Prune each cell to segments that can win somewhere inside it. */
FS_FN void fs_prune_route(FsCourse *c) {
    FsBins *B = &c->seg_bins;
    int out = 0, cells = B->w * B->h;
    for (int id = 0; id < cells; id++) {
        int k0 = B->start[id], k1 = B->start[id + 1];
        B->start[id] = out;
        if (k0 == k1) continue;
        double cx = (B->x0 + id % B->w + .5) * 8, cz = (B->z0 + id / B->w + .5) * 8;
        double best = 1e30, qx = cx, qz = cz;
        for (int k = k0; k < k1; k++) {
            const FsStation *a = c->route + B->items[k];
            double t = fs_clamp(((cx - a->x) * a->ex + (cz - a->z) * a->ez) * a->inv, 0, 1);
            double d2 = fs_sq(cx - a->x - t * a->ex) + fs_sq(cz - a->z - t * a->ez);
            if (d2 < best) { best = d2; qx = a->x + t * a->ex; qz = a->z + t * a->ez; }
        }
        for (int k = k0; k < k1; k++) {
            const FsStation *a = c->route + B->items[k];
            double t = fs_clamp(((cx - a->x) * a->ex + (cz - a->z) * a->ez) * a->inv, 0, 1);
            double d2 = fs_sq(cx - a->x - t * a->ex) + fs_sq(cz - a->z - t * a->ez);
            double reach = fs_max(fabs(a->x - qx) + fabs(a->z - qz), fabs(a[1].x - qx) + fabs(a[1].z - qz));
            if (d2 <= best + 8 * reach + 1e-8) B->items[out++] = B->items[k];
        }
    }
    B->start[cells] = out;
}

#define FS_OBS_CELL 12.0
#define FS_REACH 2.7

FS_FN void fs_build_obs(FsCourse *c) {
    double x0 = 0, z0 = 0, x1 = 0, z1 = 0;
    for (int i = 0; i < c->n_obs; i++) {
        const FsObstacle *o = c->obs + i;
        double r = o->radius + FS_REACH;
        double ax = fs_min(o->x, o->x + o->dx) - r, bx = fs_max(o->x, o->x + o->dx) + r;
        double az = fs_min(o->z, o->z + o->dz) - r, bz = fs_max(o->z, o->z + o->dz) + r;
        if (!i) { x0 = ax; x1 = bx; z0 = az; z1 = bz; }
        x0 = fs_min(x0, ax); x1 = fs_max(x1, bx); z0 = fs_min(z0, az); z1 = fs_max(z1, bz);
    }
    FsBins *B = &c->obs_bins;
    fs_bins_init(B, fs_ifloor(x0 / FS_OBS_CELL), fs_ifloor(z0 / FS_OBS_CELL), fs_ifloor(x1 / FS_OBS_CELL), fs_ifloor(z1 / FS_OBS_CELL));
    /* Each obstacle is listed in every cell from which it can be reached,
     * so a query reads a single cell and needs no de-duplication. */
    for (int pass = 0; pass < 2; pass++) {
        for (int i = 0; i < c->n_obs; i++) {
            const FsObstacle *o = c->obs + i;
            double r = o->radius + FS_REACH;
            int i0 = fs_ifloor((fs_min(o->x, o->x + o->dx) - r) / FS_OBS_CELL), i1 = fs_ifloor((fs_max(o->x, o->x + o->dx) + r) / FS_OBS_CELL);
            int j0 = fs_ifloor((fs_min(o->z, o->z + o->dz) - r) / FS_OBS_CELL), j1 = fs_ifloor((fs_max(o->z, o->z + o->dz) + r) / FS_OBS_CELL);
            for (int u = i0; u <= i1; u++) for (int v = j0; v <= j1; v++) {
                if (pass) fs_bins_put(B, u, v, i); else B->start[fs_bin_id(B, u, v)]++;
            }
        }
        if (pass) fs_bins_done(B); else fs_bins_alloc(B);
    }
}

FS_FN FsCourse *fs_course_parse(void *blob, size_t size) {
    FsCourse *c = (FsCourse *)calloc(1, sizeof(FsCourse));
    c->blob = blob;
    FsReader R = {(const char *)blob, (const char *)blob + size, 0};
    const char *magic = (const char *)fs_take(&R, 8);
    const int32_t *H = (const int32_t *)fs_take(&R, 64);
    const double *D = (const double *)fs_take(&R, 64);
    if (R.bad || memcmp(magic, "FSCRS001", 8) || H[0] < 2 || H[10] != 16) { fs_course_free(c); return NULL; }
    c->n_route = H[0]; c->n_bank = H[1]; c->n_strips = H[2]; c->rows = H[3]; c->tile = 16;
    c->span = D[1]; c->trailhead = D[2];
    const double *pts = (const double *)fs_take(&R, 24 * (size_t)H[0]);
    c->bank = (const float *)fs_take(&R, 4 * (size_t)H[1]);
    const int32_t *si = (const int32_t *)fs_take(&R, 4 * (size_t)H[4]);
    const double *sv = (const double *)fs_take(&R, 8 * (size_t)H[4]);
    const int32_t *ui = (const int32_t *)fs_take(&R, 4 * (size_t)H[5]);
    const float *uv = (const float *)fs_take(&R, 4 * (size_t)H[5]);
    if (R.bad) { fs_course_free(c); return NULL; }
    c->grids = (FsGrid *)calloc(H[6] + 1, sizeof(FsGrid));
    for (int i = 0; i < H[6]; i++) {
        const double *g = (const double *)fs_take(&R, 40);
        const int32_t *m = (const int32_t *)fs_take(&R, 24);
        if (R.bad) break;
        FsGrid *G = c->grids + i;
        G->x = g[0]; G->z = g[1]; G->step = g[2]; G->scale = g[3]; G->offset = g[4];
        G->w = m[0]; G->h = m[1]; G->tw = m[2]; G->th = m[3];
        G->index = (const int32_t *)fs_take(&R, 4 * (size_t)m[2] * m[3]);
        size_t cnt = 256 * (size_t)m[4];
        uint16_t *d = (uint16_t *)fs_take(&R, 2 * cnt);
        if (R.bad) break;
        G->data = (uint16_t *)malloc(2 * cnt + 2);
        for (size_t k = 0; k < cnt; k++) G->data[k] = (uint16_t)(d[k] + ((k & 15) ? G->data[k - 1] : 0));
        c->n_grids++;
    }
    const int32_t *jm = (const int32_t *)fs_take(&R, 20 * (size_t)H[7]);
    const int32_t *jk = (const int32_t *)fs_take(&R, 4 * (size_t)H[8]);
    const float *jv = (const float *)fs_take(&R, 16 * (size_t)H[8]);
    c->obs = (const FsObstacle *)fs_take(&R, 72 * (size_t)H[9]);
    if (R.bad) { fs_course_free(c); return NULL; }
    c->n_obs = H[9];
    c->tiles = (FsTile *)calloc(H[7] + 1, sizeof(FsTile));
    int tx0 = 1 << 30, tz0 = 1 << 30, tx1 = -(1 << 30), tz1 = -(1 << 30);
    for (int i = 0; i < H[7]; i++) {
        const int32_t *m = jm + 5 * i;
        FsTile *t = c->tiles + i;
        t->x0 = m[0]; t->z0 = m[1]; t->n = m[2];
        int n1 = m[2] + 1;
        t->index = (int *)malloc(sizeof(int) * n1 * n1);
        memset(t->index, 0xff, sizeof(int) * n1 * n1);
        t->verts = (FsVert *)malloc(sizeof(FsVert) * (m[4] + 1));
        double step = 24.0 / m[2];
        for (int k = 0; k < m[4]; k++) {
            int idx = jk[m[3] + k];
            const float *q = jv + 4 * (m[3] + k);
            FsVert *v = t->verts + k;
            t->index[idx] = k;
            v->x = (float)(m[0] + (idx % n1) * step); v->z = (float)(m[1] + (idx / n1) * step);
            v->y = q[0]; v->u = q[1]; v->v = q[2]; v->f = q[3];
        }
        int a = m[0] / 24, b = m[1] / 24;
        tx0 = a < tx0 ? a : tx0; tx1 = a > tx1 ? a : tx1; tz0 = b < tz0 ? b : tz0; tz1 = b > tz1 ? b : tz1;
        c->n_tiles++;
    }
    if (c->n_tiles) {
        c->tm_x0 = tx0; c->tm_z0 = tz0; c->tm_w = tx1 - tx0 + 1; c->tm_h = tz1 - tz0 + 1;
        size_t n = (size_t)c->tm_w * c->tm_h;
        c->tile_map = (int *)malloc(sizeof(int) * n);
        memset(c->tile_map, 0xff, sizeof(int) * n);
        for (int i = 0; i < c->n_tiles; i++)
            c->tile_map[(c->tiles[i].z0 / 24 - tz0) * c->tm_w + c->tiles[i].x0 / 24 - tx0] = i;
    }
    fs_build_route(c, pts);
    fs_prune_route(c);
    fs_build_ribbon(c, H[4], si, sv, H[5], ui, uv);
    fs_build_obs(c);
    c->n_lane = (int)c->length + 2;
    c->lane_snow = (float *)calloc(c->n_lane, sizeof(float));
    c->lane_gravel = (float *)calloc(c->n_lane, sizeof(float));
    for (int i = 0; i < c->n_lane; i++) {
        /* Mean over the two wheel tracks of the right lane. */
        FsPt p; FsGround g;
        fs_sample(c, i, &p);
        for (int k = -1; k <= 1; k += 2) {
            double d = FS_LANE_OFFSET + k * 0.75;
            fs_ground(c, NULL, p.x - p.dz * d, p.z + p.dx * d, &g);
            c->lane_snow[i] += (float)(g.snow / 2); c->lane_gravel[i] += (float)(g.gravel / 2);
        }
    }
    return c;
}

FS_API FsCourse *fs_course_from_memory(const void *data, unsigned long size) {
    void *blob = malloc(size + 8);
    if (!blob) return NULL;
    memcpy(blob, data, size);
    return fs_course_parse(blob, size);
}

FS_API FsCourse *fs_course_load(const char *path) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    fseek(f, 0, SEEK_SET);
    void *blob = size > 0 ? malloc(size) : NULL;
    if (!blob || fread(blob, 1, size, f) != (size_t)size) { free(blob); fclose(f); return NULL; }
    fclose(f);
    return fs_course_parse(blob, size);
}

/* ---------- public queries ---------- */
FS_API fs_real fs_course_length(const FsCourse *c) { return c->length; }
FS_API fs_real fs_course_progress(fs_real s) { return fs_unit((s - FS_START_S) / (FS_END_S - FS_START_S)); }

FS_API void fs_course_sample(const FsCourse *c, fs_real s, FsRoadSample *o) {
    if (!(s > 0)) s = 0;
    FsPt p; fs_sample(c, s, &p);
    o->s = p.s; o->x = p.x; o->y = p.y; o->z = p.z; o->dx = p.dx; o->dz = p.dz;
    const FsStation *a = c->route + p.i;
    o->heading = p.t > 0 ? fs_wrap_angle(a->head + fs_wrap_angle(a[1].head - a->head) * p.t) : a->head;
    o->grade = p.grade;
    o->curvature = p.t > 0 ? a->curv + (a[1].curv - a->curv) * p.t : a->curv;
    o->half_width = FS_ROAD_HALF_WIDTH; o->width = 2 * FS_ROAD_HALF_WIDTH;
    int i = (int)p.s; double t = p.s - i;
    o->snow = c->lane_snow[i] + (c->lane_snow[i + 1] - c->lane_snow[i]) * t;
    o->gravel = c->lane_gravel[i] + (c->lane_gravel[i + 1] - c->lane_gravel[i]) * t;
}
FS_API void fs_course_lookahead(const FsCourse *c, fs_real s, const fs_real *off, int n, FsRoadSample *out) {
    for (int i = 0; i < n; i++) fs_course_sample(c, s + off[i], out + i);
}
FS_API int fs_course_project(const FsCourse *c, fs_real x, fs_real z, FsProjection *o) {
    FsNear r;
    memset(o, 0, sizeof *o);
    if (!fs_nearest(c, x, z, &r)) return 0;
    o->found = 1; o->s = r.s; o->y = r.y; o->distance = r.distance; o->lateral = r.lateral;
    return 1;
}
FS_API void fs_course_ground(const FsCourse *c, fs_real x, fs_real z, FsGround *o) { fs_ground(c, NULL, x, z, o); }
#endif
