/* fs_env.h - Plumbing for the Flagstaff Road environment: track table,
 * episode struct, scripted gearbox and trajectory output.
 * The RL interface itself is in flagstaff_spec.h. */
#ifndef FS_ENV_H
#define FS_ENV_H

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../../env/flagstaff/fs_physics.h"

#define FS_PI 3.14159265358979323846

/* ---- Shared, read-only track table ---- */
#define FSE_GRID 2.0

typedef struct {
    FsCourse *course;
    int n;
    double *x, *y, *z, *dx, *dz;
    double *heading;   /* unwrapped */
    float *curv, *grade, *grip, *vref;
    float *tight;      /* max |curv| over the next FSE_HB_LOOKAHEAD m */
} FseTrack;

static inline double fse_clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }
static inline double fse_wrap(double a) {
    a = fmod(a + FS_PI, 2 * FS_PI);
    if (a < 0) a += 2 * FS_PI;
    return a - FS_PI;
}
static inline int fse_idx(const FseTrack *t, double s) {
    int i = (int)floor(s / FSE_GRID + 0.5);
    return i < 0 ? 0 : i >= t->n ? t->n - 1 : i;
}
static inline double fse_lerp(const FseTrack *t, const float *a, double s) {
    double u = fse_clamp(s / FSE_GRID, 0, t->n - 1.001);
    int i = (int)u;
    double f = u - i;
    return a[i] + (a[i + 1] - a[i]) * f;
}

/* Nominal dry peak friction, as in friction() of dynamics.ts. */
static inline double fse_nominal_grip(double snow, double gravel) {
    double p = 0.5 * snow, q = 0.5 * (1 - snow) * gravel;
    return 1.08 * (1 - p - q) + 0.33 * p + 0.56 * q;
}

/* Fastest safe speed at each grid point: corner limit plus a backward braking pass. */
static inline void fse_speed_profile(const FseTrack *t, double a_lat, double a_brake, double vmax, float *out) {
    for (int i = 0; i < t->n; i++) {
        double f = t->grip[i] / 1.08, k = fabs(t->curv[i]);
        out[i] = (float)fmin(vmax, sqrt(a_lat * f / fmax(k, 1e-4)));
    }
    for (int i = t->n - 2; i >= 0; i--) {
        double f = t->grip[i] / 1.08;
        double a = fmax(1.0, a_brake * f + 9.81 * t->grade[i]);
        double v = sqrt((double)out[i + 1] * out[i + 1] + 2 * a * FSE_GRID);
        if (v < out[i]) out[i] = (float)v;
    }
}

static inline FseTrack *fse_track_new(FsCourse *course) {
    FseTrack *t = (FseTrack *)calloc(1, sizeof(FseTrack));
    t->course = course;
    int n = t->n = (int)(fs_course_length(course) / FSE_GRID) + 1;
    double **ds[] = {&t->x, &t->y, &t->z, &t->dx, &t->dz, &t->heading};
    float **fs[] = {&t->curv, &t->grade, &t->grip, &t->vref, &t->tight};
    for (int k = 0; k < 6; k++) *ds[k] = (double *)calloc(n, sizeof(double));
    for (int k = 0; k < 5; k++) *fs[k] = (float *)calloc(n, sizeof(float));
    for (int i = 0; i < n; i++) {
        FsRoadSample r;
        fs_course_sample(course, i * FSE_GRID, &r);
        t->x[i] = r.x; t->y[i] = r.y; t->z[i] = r.z; t->dx[i] = r.dx; t->dz[i] = r.dz;
        double h = atan2(r.dx, -r.dz);
        t->heading[i] = i ? t->heading[i - 1] + fse_wrap(h - t->heading[i - 1]) : h;
        t->grip[i] = (float)fse_nominal_grip(r.snow, r.gravel);
    }
    for (int i = 0; i < n; i++) {
        int a = i < 3 ? 0 : i - 3, b = i + 3 >= n ? n - 1 : i + 3;
        double len = (b - a) * FSE_GRID;
        t->curv[i] = (float)((t->heading[b] - t->heading[a]) / len);
        t->grade[i] = (float)((t->y[b] - t->y[a]) / len);
    }
    for (int i = 0; i < n; i++) {
        float m = 0;
        for (int j = i; j <= i + FSE_HB_LOOKAHEAD / FSE_GRID && j < n; j++) if (fabsf(t->curv[j]) > m) m = fabsf(t->curv[j]);
        t->tight[i] = m;
    }
    fse_speed_profile(t, FSE_VREF_A_LAT, FSE_VREF_A_BRAKE, FSE_VREF_MAX, t->vref);
    return t;
}

static inline void fse_track_free(FseTrack *t) {
    if (!t) return;
    free(t->x); free(t->y); free(t->z); free(t->dx); free(t->dz); free(t->heading);
    free(t->curv); free(t->grade); free(t->grip); free(t->vref); free(t->tight);
    fs_course_free(t->course);
    free(t);
}

/* Finds course.bin: explicit path, $FLAGSTAFF_COURSE, then the usual places. */
static inline FseTrack *fse_track_load(const char *path) {
    const char *tries[] = {path, getenv("FLAGSTAFF_COURSE"), "course.bin",
        "env/flagstaff/course.bin", "rl/env/flagstaff/course.bin",
        "ocean/flagstaff/course.bin", "resources/flagstaff/course.bin"};
    for (unsigned i = 0; i < sizeof(tries) / sizeof(tries[0]); i++) {
        if (!tries[i] || !tries[i][0]) continue;
        FILE *f = fopen(tries[i], "rb");
        if (!f) continue;
        fclose(f);
        FsCourse *c = fs_course_load(tries[i]);
        if (c) return fse_track_new(c);
        fprintf(stderr, "flagstaff: could not load course %s\n", tries[i]);
        return NULL;
    }
    fprintf(stderr, "flagstaff: course.bin not found; set FLAGSTAFF_COURSE\n");
    return NULL;
}
/* ---- Episode state ---- */
typedef struct {
    const FseTrack *track;
    FseConfig cfg;
    FsCar car;
    unsigned int rng;
    double dt;
    double seg0, seg1;  /* segment bounds, chainage in m */
    int tick, max_ticks, outcome;
    double s0, s_prev, s_mark;
    int mark_tick;
    double cooldown;
    int prev_handbrake;
    int can_up, can_down, can_handbrake, can_brake;
    unsigned keys;
    /* episode accumulators */
    double episode_return, r_progress, r_penalty, r_terminal;
    int shifts, limiter_ticks, offroad_ticks, handbrake_ticks;
#ifdef FSE_RACE
    const FsCar *opp;   /* other car, or NULL */
    double clear, hit_pen, pass_rew;
    int hits, faults;
#endif
} FseEnv;

static inline double fse_rand(FseEnv *e) { /* xorshift32, [0, 1) */
    unsigned int x = e->rng;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    e->rng = x;
    return (x >> 8) / 16777216.0;
}
static inline double fse_uniform(FseEnv *e, double a, double b) { return a + (b - a) * fse_rand(e); }

static inline void fse_init(FseEnv *e, const FseTrack *t, const FseConfig *cfg, unsigned int seed) {
    memset(e, 0, sizeof(*e));
    e->track = t;
    e->cfg = *cfg;
    if (e->cfg.action_repeat < 1) e->cfg.action_repeat = 1;
    e->dt = e->cfg.action_repeat / (double)FS_HZ;
    double len = FS_END_S - FS_START_S;
    e->seg0 = FS_START_S + len * fse_clamp(cfg->seg_start_pct, 0, 99.9) / 100;
    e->seg1 = FS_START_S + len * fse_clamp(cfg->seg_end_pct, 0, 100) / 100;
    if (e->seg1 < e->seg0 + 50) e->seg1 = fmin(FS_END_S, e->seg0 + 50);
    if (e->seg0 > e->seg1 - 50) e->seg0 = e->seg1 - 50;
    e->rng = (seed + 1u) * 2654435761u;
    if (!e->rng) e->rng = 1;
    for (int i = 0; i < 4; i++) fse_rand(e);
}

/* ---- Gearbox ---- */
static const double fse_upshift_rpm[7] = {0, 6870, 6410, 5950, 5840, 5800, 1e9};

/* The game's automatic schedule (powertrain.ts). Returns +1, -1 or 0. */
static inline int fse_auto_shift(const FsCar *c, int gas, int braking) {
    int g = c->gear;
    if (g < 0) return fs_car_can_shift(c, 1) ? 1 : 0;
    double cur = fs_car_rpm_in_gear(c, g);
    if (g > 1) {
        double lower = fs_car_rpm_in_gear(c, g - 1);
        int kick = gas && lower < fse_upshift_rpm[g - 1] - 850;
        int slow = cur < (braking ? 2900 : 1900);
        if ((slow || kick) && lower < 6100) return -1;
    }
    if (g < FS_MAX_GEAR && !braking && (c->rpm > 6950 ? cur * 1.08 : cur) >= fse_upshift_rpm[g]) return 1;
    return 0;
}


static inline void fse_update_gates(FseEnv *e);

/* ---- Observation ---- */
static inline float fse_o(double v) {
    if (!(v == v) || v > 1e30 || v < -1e30) return 0;
    return (float)fse_clamp(v, -3, 3);
}

/* ---- Reset ---- */
static inline void fse_reset_at(FseEnv *e, const FsSpawn *sp, double seconds) {
    fs_car_reset(&e->car, e->track->course, sp);
    e->tick = 0;
    e->max_ticks = (int)(seconds / e->dt + 0.5);
    if (e->max_ticks < 1) e->max_ticks = 1;
    e->outcome = FSE_RUNNING;
    e->s0 = e->s_prev = e->s_mark = e->car.s;
    e->mark_tick = 0;
    e->cooldown = 0;
    e->prev_handbrake = 0;
    e->keys = 0;
    e->episode_return = e->r_progress = e->r_penalty = e->r_terminal = 0;
    e->shifts = e->limiter_ticks = e->offroad_ticks = e->handbrake_ticks = 0;
#ifdef FSE_RACE
    e->clear = 1e9; e->hit_pen = e->pass_rew = 0; e->hits = e->faults = 0;
#endif
    fse_update_gates(e);
}


/* ---- Ghost trajectory (JSON, version 1) ----
 * The document is kept closed after every write by rewinding over the
 * footer, so the file is valid whenever the caller stops. */
typedef struct { FILE *fp; long end; int frames, done; } FseTrace;

static inline void fse_trace_close(FseTrace *tr) {
    tr->end = ftell(tr->fp);
    if (tr->end >= 0) fputs("\n]}\n", tr->fp);
}
static inline void fse_trace_begin(FseTrace *tr, FILE *fp, const FseEnv *e) {
    tr->fp = fp; tr->frames = 0; tr->done = 0;
    fprintf(fp, "{\"version\":1,\"meta\":{\"seg_start_s\":%.3f,\"seg_end_s\":%.3f,\"dt\":%.5f},"
            "\"fields\":[\"t\",\"x\",\"y\",\"z\",\"yaw\",\"pitch\",\"roll\",\"speed\",\"gear\",\"rpm\",\"s\",\"keys\"],\"frames\":[",
            e->seg0, e->seg1, e->dt);
    fse_trace_close(tr);
}
static inline void fse_trace_frame(FseTrace *tr, const FseEnv *e, unsigned keys) {
    const FsCar *c = &e->car;
    if (!tr->fp || tr->done || e->outcome == FSE_INVALID) return;
    if (tr->end >= 0) fseek(tr->fp, tr->end, SEEK_SET);
    fprintf(tr->fp, "%s[%.4f,%.3f,%.3f,%.3f,%.4f,%.4f,%.4f,%.2f,%d,%.0f,%.2f,%u]",
            tr->frames ? ",\n" : "\n", e->tick * e->dt, (double)c->x, (double)c->y, (double)c->z,
            (double)c->yaw, (double)c->pitch, (double)c->roll, (double)c->speed, c->gear,
            (double)c->rpm, (double)c->s, keys);
    tr->frames++;
    fse_trace_close(tr);
}
static inline void fse_trace_end(FseTrace *tr, const FseEnv *e) {
    if (!tr->fp || tr->done) return;
    fse_trace_frame(tr, e, 0);
    if (tr->end < 0) fputs("\n]}\n", tr->fp);
    fflush(tr->fp);
    tr->done = 1;
}

#endif
