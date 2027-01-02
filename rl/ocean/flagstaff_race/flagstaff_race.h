/* flagstaff_race.h - One learner racing one other car, with collisions.
 * State, actions and reward are in ../flagstaff/flagstaff_spec.h.
 * The learner starts in the left lane and the opponent in the right lane,
 * where the player spawns. Opponents are loaded from `opponents`:
 *   easy.bin, hard.bin, pool*.bin   46- or 54-input checkpoints (128 x 3)
 *   *.rep                           recorded drives (see tools.py) */
#ifndef FLAGSTAFF_RACE_H
#define FLAGSTAFF_RACE_H

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
typedef float obs_t;
#include "pufferenv.h"
#define FSE_RACE
#include "../flagstaff/flagstaff_spec.h"
#include "../flagstaff/fs_driver.h"

#define OBS_SIZE FS_OBS_SIZE
#define NUM_ATNS FSE_NUM_HEADS
#define ACT_SIZES FSE_HEAD_SIZES
#define ACT_SUM FSE_NUM_CLASSES
#define PUF_HAS_TRACE
#define PUF_HAS_SNAPSHOT

#define FSR_LOG_FIELDS(X) \
    X(perf) X(score) X(episode_return) X(episode_length) X(distance_m) X(time_s) \
    X(completed) X(survived) X(crash_rate) X(offroad_rate) X(stall_rate) \
    X(hits) X(faults) X(clean) X(ahead) X(gain_m) X(opp_failed) X(shifts_per_min) X(passes) X(passed)

struct Log {
#define FSR_DECL(n) float n;
    FSR_LOG_FIELDS(FSR_DECL)
#undef FSR_DECL
    float n;
};

/* ---- Opponent policy: same network as src/puffercpu.c ---- */
#define FSR_H 128
#define FSR_L 3
#define FSR_OUT (FSE_NUM_CLASSES + 1)
typedef struct { int in; float *w; } FsrNet;

static inline int fsr_align(int n) { return (n + 7) & ~7; }
static inline long fsr_count(int in) {
    return fsr_align(FSR_H * in) + fsr_align(FSR_OUT * FSR_H) + FSR_L * 3 * FSR_H * FSR_H;
}

static inline void fsr_matvec(const float *w, const float *x, float *y, int in, int out) {
    for (int o = 0; o < out; o++) {
        const float *r = w + o * in;
        float acc[8] = {0};
        int i = 0;
        for (; i + 8 <= in; i += 8)
            for (int k = 0; k < 8; k++) acc[k] += r[i + k] * x[i + k];
        float s = 0;
        for (int k = 0; k < 8; k++) s += acc[k];
        for (; i < in; i++) s += r[i] * x[i];
        y[o] = s;
    }
}
static inline float fsr_sig(float x) { return 1.0f / (1.0f + expf(-x)); }

static inline void fsr_forward(const FsrNet *net, const float *obs, float *state, float *out) {
    float x[FSR_H], g[3 * FSR_H];
    const float *w = net->w;
    fsr_matvec(w, obs, x, net->in, FSR_H);
    const float *dec = w + fsr_align(FSR_H * net->in);
    const float *gru = dec + fsr_align(FSR_OUT * FSR_H);
    for (int l = 0; l < FSR_L; l++) {
        fsr_matvec(gru + l * 3 * FSR_H * FSR_H, x, g, FSR_H, 3 * FSR_H);
        float *s = state + l * FSR_H;
        for (int h = 0; h < FSR_H; h++) {
            float c = g[h] >= 0 ? g[h] + 0.5f : fsr_sig(g[h]);
            s[h] += fsr_sig(g[FSR_H + h]) * (c - s[h]);
            x[h] += fsr_sig(g[2 * FSR_H + h]) * (s[h] - x[h]);
        }
    }
    fsr_matvec(dec, x, out, FSR_H, FSR_OUT);
}

static inline void fsr_act(const FsrNet *net, FseEnv *e, float *state, int *act) {
    static const int sizes[FSE_NUM_HEADS] = FSE_HEAD_SIZES;
    float obs[FS_OBS_SIZE], out[FSR_OUT];
    unsigned char m[FSE_NUM_CLASSES];
    fse_observe(e, obs);
    fse_mask(e, m);
    fsr_forward(net, obs, state, out);
    int off = 0;
    for (int h = 0; h < FSE_NUM_HEADS; off += sizes[h++]) {
        float mx = -1e30f, p[3], sum = 0;
        for (int k = 0; k < sizes[h]; k++) if (m[off + k] && out[off + k] > mx) mx = out[off + k];
        for (int k = 0; k < sizes[h]; k++) sum += p[k] = m[off + k] ? expf(out[off + k] - mx) : 0;
        float u = (float)fse_rand(e) * sum;
        act[h] = 0;
        for (int k = 0; k < sizes[h]; k++) {
            if (p[k] <= 0) continue;
            act[h] = k;
            if ((u -= p[k]) < 0) break;
        }
    }
}

/* ---- Opponent library, shared by all envs ---- */
enum { FSR_NONE, FSR_EASY, FSR_HARD, FSR_POOL, FSR_REPLAY, FSR_SELF, FSR_BOT, FSR_KINDS };
#define FSR_MAX 64
#define FSR_BOTS 6 /* scripted paces, from gentle to the default baseline */
#define FSR_REC 7 /* x y z yaw pitch roll s */
typedef struct { float *f; int n; } FsrReplay;
static struct {
    FseTrack *track;
    FsrNet net[FSR_KINDS][FSR_MAX];
    int count[FSR_KINDS];
    FsrReplay rep[FSR_MAX];
    FseDriver bot[FSR_BOTS];
} fsr_lib;

static void *fsr_read(const char *path, long *bytes) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END); *bytes = ftell(f); rewind(f);
    void *d = malloc(*bytes);
    if (fread(d, 1, *bytes, f) != (size_t)*bytes) { free(d); d = NULL; }
    fclose(f);
    return d;
}

static int fsr_cmp(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void fsr_load(const char *dir) {
    DIR *d = opendir(dir);
    if (!d) { fprintf(stderr, "flagstaff_race: no opponents in %s (run ocean/flagstaff_race/tools.py)\n", dir); exit(1); }
    char *names[256]; int n = 0;
    struct dirent *ent;
    while ((ent = readdir(d)) && n < 256) names[n++] = strdup(ent->d_name);
    closedir(d);
    qsort(names, n, sizeof(char *), fsr_cmp);
    for (int i = 0; i < n; i++) {
        char path[1024]; long bytes = 0;
        snprintf(path, sizeof path, "%s/%s", dir, names[i]);
        const char *ext = strrchr(names[i], '.');
        if (ext && !strcmp(ext, ".rep") && fsr_lib.count[FSR_REPLAY] < FSR_MAX) {
            FsrReplay *r = &fsr_lib.rep[fsr_lib.count[FSR_REPLAY]++];
            r->f = (float *)fsr_read(path, &bytes);
            r->n = (int)(bytes / (FSR_REC * sizeof(float)));
        } else if (ext && !strcmp(ext, ".bin")) {
            int k = !strcmp(names[i], "easy.bin") ? FSR_EASY : !strcmp(names[i], "hard.bin") ? FSR_HARD : FSR_POOL;
            if (fsr_lib.count[k] < FSR_MAX) {
                FsrNet net;
                net.w = (float *)fsr_read(path, &bytes);
                net.in = bytes / 4 >= fsr_count(FS_OBS_SIZE) - 7 ? FS_OBS_SIZE : FS_SOLO_OBS;
                if (labs(bytes / 4 - fsr_count(net.in)) > 7) { fprintf(stderr, "bad checkpoint %s\n", path); exit(1); }
                fsr_lib.net[k][fsr_lib.count[k]++] = net;
            }
        }
        free(names[i]);
    }
    for (int i = 0; i < FSR_BOTS; i++) {
        double f = 0.55 + 0.45 * i / (FSR_BOTS - 1);
        fsr_lib.bot[i] = fse_driver_new(fsr_lib.track, FSD_A_LAT * f, FSD_A_BRAKE * f, FSD_VMAX * (0.4 + 0.6 * f));
    }
    fsr_lib.count[FSR_BOT] = FSR_BOTS;
}

/* The trainer hands over its current weights between rollouts. */
void puf_snapshot(const float *w, long n) {
    FsrNet *net = &fsr_lib.net[FSR_SELF][0];
    if (labs(n - fsr_count(FS_OBS_SIZE)) > 7) return;
    if (!net->w) net->w = (float *)calloc(fsr_count(FS_OBS_SIZE), sizeof(float));
    memcpy(net->w, w, n * sizeof(float));
    net->in = FS_OBS_SIZE;
    fsr_lib.count[FSR_SELF] = 1;
}

/* ---- Env ---- */
typedef struct {
    FseEnv opp;
    float state[FSR_L * FSR_H];
    FsrNet net;
    const FsrReplay *rep;
    int frame, kind, alive;
    double gap0, gap;
    FseDriver bot;
    int side, passes, passed; /* side: +1 clearly ahead, -1 clearly behind */
} FsrRace;

struct Env {
    Log log;
    Agent agents[1];
    int num_agents, tag, boundary_reached;
    unsigned int rng;
    FseEnv sim;
    FsrRace *race;
    FseTrace trace;
};

static void fsr_publish(Env *env) {
    env->sim.opp = env->race->alive ? &env->race->opp.car : NULL;
    fse_observe(&env->sim, env->agents[0].observations);
    fse_mask(&env->sim, env->agents[0].action_mask);
}

void puf_init(Env *env, Dict *kwargs) {
    if (!fsr_lib.track) {
        fsr_lib.track = fse_track_load(dict_get_str(kwargs, "course_path"));
        if (!fsr_lib.track) exit(1);
        fsr_load(dict_get_str(kwargs, "opponents"));
    }
    FseConfig cfg = fse_default_config();
#define FSR_READ(T, n, d) { DictItem *it = dict_find(kwargs, #n); if (it) cfg.n = (T)it->value; }
    FS_CONFIG_FIELDS(FSR_READ)
#undef FSR_READ
    env->num_agents = 1;
    fse_init(&env->sim, fsr_lib.track, &cfg, env->rng);
    env->race = (FsrRace *)calloc(1, sizeof(FsrRace));
    fse_init(&env->race->opp, fsr_lib.track, &cfg, env->rng + 1000003u);
}

void puf_env_defaults(Dict *kwargs) {
#define FSR_REGISTER(T, n, d) dict_set(kwargs, #n, (double)(d));
    FS_CONFIG_FIELDS(FSR_REGISTER)
#undef FSR_REGISTER
}

/* Places the replayed car at fractional frame t. */
static void fsr_replay_pose(FsrRace *r, double t) {
    const FsrReplay *p = r->rep;
    FsCar *c = &r->opp.car;
    int i = (int)t;
    if (i >= p->n - 1) { r->alive = 0; return; }
    const float *a = p->f + i * FSR_REC, *b = a + FSR_REC;
    c->x = a[0]; c->y = a[1]; c->z = a[2]; c->yaw = a[3]; c->pitch = a[4]; c->roll = a[5]; c->s = a[6];
    c->vx = (b[0] - a[0]) / r->opp.dt; c->vz = (b[2] - a[2]) / r->opp.dt;
    c->yaw_rate = 0;
    c->speed = hypot(c->vx, c->vz);
    fs_course_sample(r->opp.track->course, c->s, &c->road);
    c->lateral = -(c->x - c->road.x) * c->road.dz + (c->z - c->road.z) * c->road.dx;
}

void puf_reset(Env *env) {
    FseEnv *e = &env->sim;
    FsrRace *r = env->race;
    const FseConfig *k = &e->cfg;
    double mix[FSR_KINDS] = {k->opp_none, k->opp_easy, k->opp_hard, k->opp_pool, k->opp_replay, k->opp_self, k->opp_scripted};
    double total = 0;
    for (int i = 1; i < FSR_KINDS; i++) if (!fsr_lib.count[i]) mix[i] = 0;
    for (int i = 0; i < FSR_KINDS; i++) total += mix[i];
    double u = fse_rand(e) * total;
    r->kind = FSR_NONE;
    for (int i = 0; i < FSR_KINDS; i++) {
        if (mix[i] <= 0) continue;
        r->kind = i;
        if ((u -= mix[i]) < 0) break;
    }

    /* Learner on the left, opponent on the right. */
    FsSpawn me = fs_spawn_default(e->seg0), op = me;
    me.park = op.park = 0;
    me.lateral = -FS_LANE_OFFSET;
    int grid = k->eval_mode || fse_rand(e) < k->race_start_prob;
    if (!grid) {
        me.s = fse_uniform(e, e->seg0 + 30, e->seg1 - k->spawn_end_margin);
        me.lateral = fse_uniform(e, -2.0, -0.8);
        op.s = me.s + fse_uniform(e, -k->race_gap, k->race_gap);
        if (k->race_behind != 0.5)
            op.s = me.s + (fse_rand(e) < k->race_behind ? 1 : -1) * fse_uniform(e, 5, k->race_gap);
        /* Far ahead, so the learner sees cars on the next leg of a hairpin. */
        if (k->race_far > 0 && fse_rand(e) < k->race_far)
            op.s = fmin(me.s + fse_uniform(e, 40, 200), e->seg1 - 50);
        op.lateral = fse_uniform(e, 0.8, 2.0);
        double v = fse_rand(e) < k->rest_prob ? 0 : fse_uniform(e, k->spawn_speed_min, k->spawn_speed_max);
        me.speed = v * fse_lerp(e->track, e->track->vref, me.s);
        op.speed = v * fse_uniform(e, 0.9, 1.1) * fse_lerp(e->track, e->track->vref, op.s);
    }
    double seconds = fse_time_limit(e, me.s);
    if (!k->eval_mode && k->max_episode_s > 0) seconds = fmin(seconds, fse_uniform(e, 0.75, 1.25) * k->max_episode_s);

    r->alive = r->kind != FSR_NONE;
    r->rep = NULL;
    memset(r->state, 0, sizeof r->state);
    if (r->kind == FSR_REPLAY) {
        r->rep = &fsr_lib.rep[(int)(fse_rand(e) * fsr_lib.count[FSR_REPLAY])];
        r->frame = 0;
        if (!grid) {
            while (r->frame < r->rep->n - 2 && r->rep->f[r->frame * FSR_REC + 6] < op.s) r->frame++;
            /* Start at the replay's speed, clear of its line. */
            fsr_replay_pose(r, r->frame);
            me.speed = r->opp.car.speed;
            me.lateral = r->opp.car.lateral > 0 ? -1.8 : 1.8;
        }
        fsr_replay_pose(r, r->frame);
    } else if (r->kind == FSR_BOT) {
        /* Evaluation uses the default baseline on the centerline. */
        r->bot = fsr_lib.bot[k->eval_mode ? FSR_BOTS - 1 : (int)(fse_rand(e) * FSR_BOTS)];
        if (!k->eval_mode) r->bot.lane = fse_uniform(e, 0, FS_LANE_OFFSET);
        fse_reset_at(&r->opp, &op, 1e6);
    } else if (r->alive) {
        r->net = fsr_lib.net[r->kind][(int)(fse_rand(e) * fsr_lib.count[r->kind])];
        fse_reset_at(&r->opp, &op, 1e6);
        r->opp.opp = &e->car;
    }
    fse_reset_at(e, &me, seconds);
    r->gap0 = r->gap = r->alive ? e->car.s - r->opp.car.s : 0;
    r->side = r->gap > 3 ? 1 : r->gap < -3 ? -1 : 0;
    r->passes = r->passed = 0;
    fsr_publish(env);
}

static void fsr_trace_frame(Env *env, unsigned keys) {
    FseTrace *tr = &env->trace;
    const FsCar *c = &env->sim.car, *o = &env->race->opp.car;
    if (!tr->fp || tr->done) return;
    fseek(tr->fp, tr->end, SEEK_SET);
    fprintf(tr->fp, "%s[%.4f,%.3f,%.3f,%.3f,%.4f,%.4f,%.4f,%.2f,%d,%.0f,%.2f,%u,%.3f,%.3f,%.3f,%.4f,%.4f,%.4f,%.2f,%.2f,%d]",
        tr->frames ? ",\n" : "\n", env->sim.tick * env->sim.dt, c->x, c->y, c->z, c->yaw, c->pitch, c->roll,
        c->speed, c->gear, c->rpm, c->s, keys, o->x, o->y, o->z, o->yaw, o->pitch, o->roll, o->speed, o->s,
        env->sim.hits);
    tr->frames++;
    fse_trace_close(tr);
}

static void fsr_log(Env *env) {
    const FseEnv *e = &env->sim;
    const FsrRace *r = env->race;
    Log *l = &env->log;
    double t = e->tick * e->dt, score = fse_score(e);
    l->perf += (float)fse_perf(e, score);
    l->score += (float)score;
    l->episode_return += (float)e->episode_return;
    l->episode_length += e->tick;
    l->distance_m += (float)(e->s_prev - e->s0);
    l->time_s += (float)t;
    l->completed += e->outcome == FSE_FINISHED;
    l->survived += !fse_failed(e->outcome);
    l->crash_rate += e->outcome == FSE_CRASH;
    l->offroad_rate += e->outcome == FSE_OFFROAD || e->outcome == FSE_WRONG_WAY;
    l->stall_rate += e->outcome == FSE_STALL;
    l->hits += e->hits;
    l->faults += e->faults;
    l->clean += e->hits == 0;
    l->ahead += r->kind != FSR_NONE && !fse_failed(e->outcome) && r->gap > 0;
    l->gain_m += (float)(r->gap - r->gap0);
    l->opp_failed += r->kind != FSR_NONE && !r->rep && fse_failed(r->opp.outcome);
    l->shifts_per_min += (float)(e->shifts * 60 / t);
    l->passes += r->passes;
    l->passed += r->passed;
    l->n += 1;
}

void puf_step(Env *env) {
    Agent *a = &env->agents[0];
    FseEnv *e = &env->sim;
    FsrRace *r = env->race;
    int act[FSE_NUM_HEADS], oact[FSE_NUM_HEADS];
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)a->actions[i];
    unsigned keys = fse_keys(e, act), okeys = 0;
    int mode = FS_PAIR_SOLO, fault = 0;
    double v_pre = e->car.speed, ov = 0;
    int g0 = e->car.gear, og = 0;
    if (r->alive) {
        fault = fse_at_fault(&e->car, &r->opp.car);
        mode = r->rep ? FS_PAIR_KINEMATIC : FS_PAIR_BOTH;
        if (!r->rep) {
            if (r->kind == FSR_BOT) fse_driver_act(&r->bot, &r->opp, oact);
            else fsr_act(&r->net, &r->opp, r->state, oact);
            okeys = fse_keys(&r->opp, oact);
            ov = r->opp.car.speed; og = r->opp.car.gear;
        }
    }
    FsPairHit hit;
    fs_pair_step(&e->car, keys, &r->opp.car, okeys, mode, e->cfg.action_repeat, &hit);
    e->hit_pen = fse_hit_penalty(e, &hit, fault);
    if (r->alive) {
        double lead = e->car.s - r->opp.car.s;
        if (isfinite(lead)) {
            e->pass_rew = fse_pass_reward(e, r->gap, lead);
            r->gap = lead;
        }
        /* A pass counts once the lead exceeds 3 m after having trailed by 3 m. */
        int side = r->gap > 3 ? 1 : r->gap < -3 ? -1 : r->side;
        if (side != r->side && r->side) { if (side > 0) r->passes++; else r->passed++; }
        r->side = side;
        /* A beaten or crashed opponent leaves the road. */
        if (r->rep) fsr_replay_pose(r, ++r->frame);
        else {
            fse_after_step(&r->opp, okeys, ov, og);
            if (r->opp.outcome != FSE_RUNNING) r->alive = 0;
        }
        if (!r->alive && r->opp.outcome != FSE_FINISHED && !r->rep) r->gap = fmax(r->gap, 1);
    }
    a->rewards[0] = fse_after_step(e, keys, v_pre, g0);
    a->terminals[0] = 0;
    if (e->outcome != FSE_RUNNING) {
        a->terminals[0] = 1;
        if (env->trace.fp && !env->trace.done) { fsr_trace_frame(env, 0); env->trace.done = 1; }
        fsr_log(env);
        puf_reset(env);
        return;
    }
    fsr_publish(env);
}

/* Ghost JSON for the learner, with the opponent in opp_* columns. */
void puf_trace(Env *env, FILE *fp, int step) {
    if (step < 0) {
        env->trace.fp = fp; env->trace.frames = 0; env->trace.done = 0;
        fprintf(fp, "{\"version\":1,\"meta\":{\"seg_start_s\":%.3f,\"seg_end_s\":%.3f,\"dt\":%.5f},"
            "\"fields\":[\"t\",\"x\",\"y\",\"z\",\"yaw\",\"pitch\",\"roll\",\"speed\",\"gear\",\"rpm\",\"s\",\"keys\","
            "\"opp_x\",\"opp_y\",\"opp_z\",\"opp_yaw\",\"opp_pitch\",\"opp_roll\",\"opp_speed\",\"opp_s\",\"hits\"],\"frames\":[",
            env->sim.seg0, env->sim.seg1, env->sim.dt);
        fse_trace_close(&env->trace);
        return;
    }
    int act[FSE_NUM_HEADS];
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)env->agents[0].actions[i];
    fsr_trace_frame(env, fse_keys(&env->sim, act));
}

void puf_log(Log *log, Dict *out) {
#define FSR_OUTF(n) dict_set(out, #n, log->n);
    FSR_LOG_FIELDS(FSR_OUTF)
#undef FSR_OUTF
    dict_set(out, "n", log->n);
}

void puf_close(Env *env) { free(env->race); env->race = NULL; }

#endif
