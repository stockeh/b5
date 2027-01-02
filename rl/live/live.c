/* live.c - Runs one Flagstaff episode with a trained policy, for the browser.
 *
 * Built to WebAssembly by build.py. The environment, physics and network are
 * the same sources `rl.py infer` compiles. The same file also builds natively
 * for parity checks (parity.c). With -DFSE_RACE it builds the racing driver,
 * which steps one physics tick at a time beside the player's car.
 */
#include <assert.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef __wasm__
#define LIVE_API(name) __attribute__((export_name(#name)))
#else
#define LIVE_API(name)
#endif

/* glibc's rand(), so a seed draws the same numbers as `rl.py infer --seed=N`
 * on Linux, whatever libc the module is linked with. */
static uint32_t live_rng[34];
static int live_rng_at;

static uint32_t live_rng_next(void) {
    int i = live_rng_at;
    uint32_t v = live_rng[(i + 34 - 31) % 34] + live_rng[(i + 34 - 3) % 34];
    live_rng[i] = v;
    live_rng_at = (i + 1) % 34;
    return v;
}

static void live_srand(uint32_t seed) {
    if (!seed) seed = 1;
    live_rng[0] = seed;
    for (int i = 1; i < 31; i++) {
        int64_t v = (16807 * (int64_t)(int32_t)live_rng[i - 1]) % 2147483647;
        if (v < 0) v += 2147483647;
        live_rng[i] = (uint32_t)v;
    }
    for (int i = 31; i < 34; i++) live_rng[i] = live_rng[i - 31];
    live_rng_at = 0;
    for (int i = 34; i < 344; i++) live_rng_next();
}

static int live_rand(void) { return (int)(live_rng_next() >> 1); }

#define rand live_rand
#undef RAND_MAX
#define RAND_MAX 2147483647
#define PUFFERCPU_NO_MAIN
#include "../src/puffercpu.c"
#undef rand
#include "../ocean/flagstaff/flagstaff_spec.h"

/* Layout of live_state(). Keep in step with components/flagstaff/live-ghost.ts. */
enum {
    LIVE_T, LIVE_X, LIVE_Y, LIVE_Z, LIVE_YAW, LIVE_PITCH, LIVE_ROLL,
    LIVE_SPEED, LIVE_GEAR, LIVE_RPM, LIVE_S, LIVE_KEYS,
    LIVE_OUTCOME, LIVE_RETURN, LIVE_SCORE, LIVE_SEG0, LIVE_SEG1, LIVE_DT,
    LIVE_HITS, LIVE_RESETS, LIVE_LAST_FAIL, LIVE_HIT_SIDE,
    LIVE_FIELDS
};

static int live_sizes[FSE_NUM_HEADS] = FSE_HEAD_SIZES;
static FseConfig live_cfg;
static int live_configured;
static FseTrack *live_track;
static FseEnv live_env;
static PufferNet *live_net;
static float live_obs[FS_OBS_SIZE];
static float live_actions[FSE_NUM_HEADS];
static unsigned char live_mask_buf[FSE_NUM_CLASSES];
static double live_out[LIVE_FIELDS];
static char live_name[64];

LIVE_API(live_alloc) void *live_alloc(int size) { return malloc(size > 0 ? size : 1); }
LIVE_API(live_free) void live_free(void *p) { free(p); }
LIVE_API(live_obs_size) int live_obs_size(void) { return FS_OBS_SIZE; }
LIVE_API(live_logits_size) int live_logits_size(void) { return FSE_NUM_CLASSES + 1; }
LIVE_API(live_state) double *live_state(void) { return live_out; }
LIVE_API(live_observation) float *live_observation(void) { return live_obs; }
LIVE_API(live_mask) unsigned char *live_mask(void) { return live_mask_buf; }
LIVE_API(live_action) float *live_action(void) { return live_actions; }
LIVE_API(live_logits) float *live_logits(void) { return live_net->decoder->output; }

/* Sets the env setting named by the NUL-terminated string in live_key(). */
LIVE_API(live_key) char *live_key(void) { return live_name; }
static void live_defaults(void) {
    if (live_configured) return;
    live_cfg = fse_default_config();
    live_configured = 1;
}
LIVE_API(live_set) int live_set(double value) {
    live_defaults();
    live_name[sizeof live_name - 1] = 0;
#define LIVE_SET(T, n, d) if (!strcmp(live_name, #n)) { live_cfg.n = (T)value; return 1; }
    FS_CONFIG_FIELDS(LIVE_SET)
#undef LIVE_SET
    return 0;
}

static int live_align8(int n) { return (n + 7) & ~7; }

/* Returns 0 on success. The inputs may be freed afterwards. */
LIVE_API(live_init) int live_init(const void *course, int course_size, const void *model, int model_size,
                                  int hidden, int layers) {
    live_defaults();
    live_cfg.eval_mode = 1;
    int need = live_align8(hidden * FS_OBS_SIZE) + live_align8((FSE_NUM_CLASSES + 1) * hidden);
    for (int l = 0; l < layers; l++) need += live_align8(3 * hidden * hidden);
    int have = model_size / (int)sizeof(float);
    if (hidden <= 0 || layers <= 0 || need - have > 7 || have > need) return 1;

    FsCourse *c = fs_course_from_memory(course, (unsigned long)course_size);
    if (!c) return 2;
    live_track = fse_track_new(c);

    Weights *w = (Weights *)calloc(1, sizeof(Weights) + (need + 7) * sizeof(float));
    w->data = (float *)(w + 1);
    memcpy(w->data, model, (size_t)have * sizeof(float));
    w->size = need + 7;
    live_net = make_puffernet(w, 1, FS_OBS_SIZE, hidden, layers, live_sizes, FSE_NUM_HEADS);
    return 0;
}

static void live_publish(void) {
    const FseEnv *e = &live_env;
    const FsCar *c = &e->car;
    live_out[LIVE_T] = e->tick * e->dt;
    live_out[LIVE_OUTCOME] = e->outcome;
    live_out[LIVE_RETURN] = e->episode_return;
    live_out[LIVE_SCORE] = fse_score(e);
    live_out[LIVE_SEG0] = e->seg0;
    live_out[LIVE_SEG1] = e->seg1;
    live_out[LIVE_DT] = e->dt;
    live_out[LIVE_KEYS] = e->keys;
    if (e->outcome == FSE_INVALID) return; /* keep the last good pose */
    live_out[LIVE_X] = c->x; live_out[LIVE_Y] = c->y; live_out[LIVE_Z] = c->z;
    live_out[LIVE_YAW] = c->yaw; live_out[LIVE_PITCH] = c->pitch; live_out[LIVE_ROLL] = c->roll;
    live_out[LIVE_SPEED] = c->speed; live_out[LIVE_GEAR] = c->gear; live_out[LIVE_RPM] = c->rpm;
    live_out[LIVE_S] = c->s;
    if (e->outcome == FSE_RUNNING) {
        fse_observe(e, live_obs);
        fse_mask(e, live_mask_buf);
    }
}

/* Chooses the next action from live_observation(). */
LIVE_API(live_infer) void live_infer(void) {
    float running = 0;
    forward_puffernet(live_net, live_obs, live_actions, live_mask_buf, &running);
}

#ifndef FSE_RACE
/* Starts an episode at rest. s < 0, or a station outside the segment, means
 * the segment start, exactly as in evaluation. */
LIVE_API(live_reset) void live_reset(uint32_t seed, double s) {
    live_srand(seed);
    fse_init(&live_env, live_track, &live_cfg, seed);
    float done = 1;
    mingru_zero_term(live_net->mingru, &done);
    if (s > live_env.seg0 && s < live_env.seg1) {
        FsSpawn sp = fs_spawn_default(s);
        sp.park = 0;
        fse_reset_at(&live_env, &sp, fse_time_limit(&live_env, sp.s));
    } else fse_reset(&live_env);
    live_publish();
}

/* Applies live_action() for one control step. Returns the FSE_* outcome. */
LIVE_API(live_advance) int live_advance(void) {
    if (live_env.outcome != FSE_RUNNING) return live_env.outcome;
    int act[FSE_NUM_HEADS];
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)live_actions[i];
    fse_step(&live_env, act);
    live_publish();
    return live_env.outcome;
}

LIVE_API(live_step) int live_step(void) {
    if (live_env.outcome != FSE_RUNNING) return live_env.outcome;
    live_infer();
    return live_advance();
}

#else
#include "race.h"
#endif

/* Benchmark only: runs `ticks` physics ticks on a copy of the car. */
LIVE_API(live_bench_physics) double live_bench_physics(int ticks) {
    static FsCar copy;
    copy = live_env.car;
    for (int i = 0; i < ticks; i++) fs_car_step(&copy, live_env.keys, 1);
    return copy.s;
}
