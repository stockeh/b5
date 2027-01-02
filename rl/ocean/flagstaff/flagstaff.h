/* flagstaff.h - PufferLib 5.0 adapter for the Flagstaff Road environment.
 * Lives at ocean/flagstaff/flagstaff.h with config/flagstaff.ini and uses the
 * physics in env/flagstaff/. Compiles as C99 and C++17. */
#ifndef FLAGSTAFF_H
#define FLAGSTAFF_H

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef float obs_t;
#include "pufferenv.h"
#include "flagstaff_spec.h"
#include "fs_driver.h"

#define OBS_SIZE FS_OBS_SIZE
#define NUM_ATNS FSE_NUM_HEADS
#define ACT_SIZES FSE_HEAD_SIZES
#define ACT_SUM FSE_NUM_CLASSES
#define PUF_STEPS_PER_SEC 20
#define PUF_HAS_TRACE

#define FSE_LOG_FIELDS(X) \
    X(perf) X(score) X(episode_return) X(episode_length) X(distance_m) X(time_s) \
    X(avg_speed) X(completed) X(survived) X(crash_rate) X(offroad_rate) \
    X(wrong_way_rate) X(stall_rate) X(shifts_per_min) X(limiter_frac) \
    X(offroad_frac) X(handbrake_frac) X(r_progress) X(r_penalty) X(r_terminal)

struct Log {
#define FSE_LOG_DECL(n) float n;
    FSE_LOG_FIELDS(FSE_LOG_DECL)
#undef FSE_LOG_DECL
    float n;
};

struct Env {
    Log log;
    Agent agents[1];
    int num_agents;
    int tag;
    int boundary_reached;
    unsigned int rng;
    FseEnv sim;
    int scripted;       /* 1 = the scripted driver overrides the policy */
    int last_outcome;   /* FSE_* outcome of the most recent episode */
    FseDriver driver;
    FseTrace trace;
};

static FseTrack *fse_shared_track = NULL;

static void fse_publish(Env *env) {
    fse_observe(&env->sim, env->agents[0].observations);
    fse_mask(&env->sim, env->agents[0].action_mask);
}

/* Registers the settings from flagstaff_spec.h so config and CLI can set them. */
void puf_env_defaults(Dict *kwargs) {
#define FSE_REGISTER(T, n, d) dict_set(kwargs, #n, (double)(d));
    FS_CONFIG_FIELDS(FSE_REGISTER)
#undef FSE_REGISTER
}

void puf_init(Env *env, Dict *kwargs) {
    if (!fse_shared_track) {
        DictItem *p = dict_find(kwargs, "course_path");
        fse_shared_track = fse_track_load(p ? p->str : NULL);
        if (!fse_shared_track) exit(1);
    }
    FseConfig cfg = fse_default_config();
#define FSE_READ(T, n, d) { DictItem *it = dict_find(kwargs, #n); if (it) cfg.n = (T)it->value; }
    FS_CONFIG_FIELDS(FSE_READ)
#undef FSE_READ
    env->num_agents = 1;
    env->agents[0].policy = 0;
    env->agents[0].action_mask = NULL;
    fse_init(&env->sim, fse_shared_track, &cfg, env->rng);
    DictItem *sc = dict_find(kwargs, "scripted");
    env->scripted = sc ? (int)sc->value : 0;
    if (env->scripted) env->driver = fse_driver_default(fse_shared_track);
}

void puf_reset(Env *env) {
    fse_reset(&env->sim);
    fse_publish(env);
}

static void fse_log(Env *env) {
    const FseEnv *e = &env->sim;
    Log *l = &env->log;
    double t = e->tick * e->dt, n = e->tick, dist = e->s_prev - e->s0, score = fse_score(e);
    l->perf += (float)fse_perf(e, score);
    l->score += (float)score;
    l->episode_return += (float)e->episode_return;
    l->episode_length += (float)n;
    l->distance_m += (float)dist;
    l->time_s += (float)t;
    l->avg_speed += (float)(dist / t);
    l->completed += e->outcome == FSE_FINISHED;
    l->survived += !fse_failed(e->outcome);
    l->crash_rate += e->outcome == FSE_CRASH;
    l->offroad_rate += e->outcome == FSE_OFFROAD || e->outcome == FSE_INVALID;
    l->wrong_way_rate += e->outcome == FSE_WRONG_WAY;
    l->stall_rate += e->outcome == FSE_STALL;
    l->shifts_per_min += (float)(e->shifts * 60 / t);
    l->limiter_frac += (float)(e->limiter_ticks / n);
    l->offroad_frac += (float)(e->offroad_ticks / n);
    l->handbrake_frac += (float)(e->handbrake_ticks / n);
    l->r_progress += (float)e->r_progress;
    l->r_penalty += (float)e->r_penalty;
    l->r_terminal += (float)e->r_terminal;
    l->n += 1;
}

static void fse_read_action(Env *env, int *act) {
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)env->agents[0].actions[i];
    if (env->scripted) {
        FseDriver peek = env->driver;
        fse_driver_act(&peek, &env->sim, act);
    }
}

void puf_step(Env *env) {
    Agent *a = &env->agents[0];
    int act[FSE_NUM_HEADS];
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)a->actions[i];
    if (env->scripted) fse_driver_act(&env->driver, &env->sim, act);
    a->rewards[0] = fse_step(&env->sim, act);
    a->terminals[0] = 0;
    if (env->sim.outcome != FSE_RUNNING) {
        a->terminals[0] = 1;
        env->last_outcome = env->sim.outcome;
        fse_trace_end(&env->trace, &env->sim); /* final pose */
        fse_log(env);
        fse_reset(&env->sim);
    }
    fse_publish(env);
}

/* Ghost trajectory. step < 0 opens the document; step >= 0 records the
 * current pose and the keys about to be applied. Only the first episode is
 * recorded. The file holds valid JSON after every call; no footer is needed. */
void puf_trace(Env *env, FILE *fp, int step) {
    if (step < 0) { fse_trace_begin(&env->trace, fp, &env->sim); return; }
    int act[FSE_NUM_HEADS];
    fse_read_action(env, act);
    env->trace.fp = fp;
    fse_trace_frame(&env->trace, &env->sim, fse_keys(&env->sim, act));
}

void puf_log(Log *log, Dict *out) {
#define FSE_LOG_OUT(n) dict_set(out, #n, log->n);
    FSE_LOG_FIELDS(FSE_LOG_OUT)
#undef FSE_LOG_OUT
    dict_set(out, "n", log->n);
}

void puf_render(Env *env) { (void)env; }

void puf_close(Env *env) { fse_driver_free(&env->driver); }

#endif
