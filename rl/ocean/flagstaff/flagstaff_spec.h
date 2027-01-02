/* flagstaff_spec.h - State, actions, reward and episodes of the Flagstaff env.
 *
 * This file is the single definition of the RL interface. The env runs the
 * code below. Every setting can be overridden as --env.<name>=<value> or in
 * an [env] section of config/flagstaff.ini.
 *
 *   1. Settings
 *   2. Actions and masks
 *   3. State (observation vector)
 *   4. Termination
 *   5. Reward and score
 *   6. Resets and stepping
 *
 * Task: drive one car through a segment of Flagstaff Road as fast as possible.
 * `s` is distance in metres along the centerline. Right is positive for
 * offsets, angles and curvature. Track loading and stepping live in fs_env.h.
 */
#ifndef FLAGSTAFF_SPEC_H
#define FLAGSTAFF_SPEC_H

#include "../../env/flagstaff/fs_physics.h"

/* ======================= 1. Settings =======================
 * X(type, name, default) */

/* Episode */
#define FS_EPISODE_SETTINGS(X) \
    X(int, action_repeat, 12)        /* physics ticks (1/240 s) per action: 12 = 20 Hz */ \
    X(double, seg_start_pct, 0)      /* segment start, percent of the 11,828 m course */ \
    X(double, seg_end_pct, 11)       /* segment finish, percent of the course; 100 = end */ \
    X(int, eval_mode, 0)             /* 1 = start at rest at the segment start */ \
    X(double, limit_base_s, 20)      /* time limit = limit_base_s + distance / limit_speed */ \
    X(double, limit_speed, 8)        /* m/s */ \
    X(double, max_episode_s, 0)      /* cap training episodes near this many seconds; 0 = off */ \
    X(double, start_prob, 0.2)       /* share of training resets at the segment start, at rest */ \
    X(double, rest_prob, 0.2)        /* share of random resets that start at rest */ \
    X(double, spawn_speed_min, 0.3)  /* rolling start speed / reference speed, lower bound */ \
    X(double, spawn_speed_max, 0.8)  /* upper bound */ \
    X(double, spawn_lateral, 1.8)    /* max |lateral offset| at spawn, m */ \
    X(double, spawn_yaw, 0.1)        /* max |heading offset| at spawn, rad */ \
    X(double, spawn_end_margin, 200) /* keep random spawns this far before the finish, m */

/* Action masks (section 2) */
#define FS_ACTION_SETTINGS(X) \
    X(double, brake_min_speed, 5)      /* brake needs this forward speed, m/s; 0 = always */ \
    X(int, handbrake_mode, 1)          /* 0 never, 1 near tight corners, 2 always */ \
    X(double, shift_cooldown, 0.5)     /* min seconds between shifts */ \
    X(double, shift_up_min_rpm, 4000)  /* upshift needs this road rpm in the current gear */ \
    X(double, shift_down_max_rpm, 6500) /* downshift may not exceed this road rpm */ \
    X(int, allow_reverse, 0)           /* 1 = allow shifting into reverse */ \
    X(int, auto_shift, 0)              /* 1 = scripted gearbox, for debugging */

/* Termination (section 4) */
#define FS_TERMINATION_SETTINGS(X) \
    X(double, offroad_grace, 1.0) /* seconds allowed with no wheel on the road */ \
    X(double, max_lateral, 6.55)  /* failure beyond this |lateral offset|, m */ \
    X(double, max_heading, 1.745) /* failure beyond this |heading error|, rad (100 deg) */ \
    X(double, stall_time, 8)      /* failure without stall_dist of new progress in this time, s */ \
    X(double, stall_dist, 5)      /* m */

/* Reward (section 5). Penalties are given as positive magnitudes. */
#define FS_REWARD_SETTINGS(X) \
    X(double, w_progress, 0.02)  /* dense: reward per metre of signed progress */ \
    X(double, w_shift, 0.01)     /* dense: penalty per shift */ \
    X(double, w_offroad, 0.4)    /* dense: penalty per second, all wheels off the road */ \
    X(double, w_fail, 1.0)       /* terminal: penalty for any failure */ \
    X(double, perf_speed, 25)    /* score in m/s that maps to perf = 1 */

/* Racing against one other car. Only built into the flagstaff_race env. */
#ifdef FSE_RACE
#define FS_RACE_SETTINGS(X) \
    X(double, w_hit, 0.5)          /* penalty per at-fault contact with the other car */ \
    X(double, w_hit_speed, 0.5)    /* extra at-fault penalty, full at 10 m/s closing speed */ \
    X(double, opp_easy, 0.25)      /* opponent mix weights: easy checkpoint */ \
    X(double, opp_hard, 0.2)       /* hard checkpoint */ \
    X(double, opp_pool, 0.25)      /* other saved solo checkpoints */ \
    X(double, opp_replay, 0.15)    /* recorded drives, replayed as immovable cars */ \
    X(double, opp_self, 0.15)      /* recent snapshot of the policy being trained */ \
    X(double, opp_none, 0.1)       /* no opponent */ \
    X(double, opp_scripted, 0)     /* scripted driver at varied, slower pace */ \
    X(double, w_pass, 0)           /* reward per metre gained on the other car, lost when dropping back */ \
    X(double, race_behind, 0.5)    /* share of mid-course starts with the opponent ahead */ \
    X(double, race_far, 0)         /* share of mid-course starts with the opponent 40-200 m ahead */ \
    X(double, race_start_prob, 0.3) /* share of resets side by side at the start line */ \
    X(double, race_gap, 25)        /* other resets put the opponent up to this far ahead or behind, m */
#else
#define FS_RACE_SETTINGS(X)
#endif

#define FS_CONFIG_FIELDS(X) \
    FS_EPISODE_SETTINGS(X) FS_ACTION_SETTINGS(X) \
    FS_TERMINATION_SETTINGS(X) FS_REWARD_SETTINGS(X) FS_RACE_SETTINGS(X)

typedef struct {
#define FSE_FIELD(T, n, d) T n;
    FS_CONFIG_FIELDS(FSE_FIELD)
#undef FSE_FIELD
} FseConfig;

static inline FseConfig fse_default_config(void) {
    FseConfig c;
#define FSE_DEF(T, n, d) c.n = (T)(d);
    FS_CONFIG_FIELDS(FSE_DEF)
#undef FSE_DEF
    return c;
}

/* Reference speed: fastest safe speed at each point of the road, from its
 * curvature, grade and grip. Only sets the speed of rolling training starts. */
#define FSE_VREF_A_LAT 8.5   /* cornering, m/s^2 on dry asphalt */
#define FSE_VREF_A_BRAKE 7.0 /* braking, m/s^2 */
#define FSE_VREF_MAX 60      /* m/s */

/* ======================= 2. Actions and masks =======================
 * Four independent discrete heads. Each step picks one choice per head, so
 * keys from different heads combine. Choice 0 presses nothing and is always
 * allowed. Keys are held for the whole step; a shift is one press at its start. */

#define FSE_NUM_HEADS 4
#define FSE_HEAD_SIZES {3, 3, 2, 3}
#define FSE_NUM_CLASSES 11

enum { FSE_STEER = 0, FSE_PEDAL = 1, FSE_HANDBRAKE = 2, FSE_SHIFT = 3 };
enum { FSE_NONE = 0 };
enum { FSE_LEFT = 1, FSE_RIGHT = 2 }; /* steer: A, D */
enum { FSE_GAS = 1, FSE_BRAKE = 2 };  /* pedal: W, S */
enum { FSE_PULL = 1 };                /* handbrake: Space */
enum { FSE_UP = 1, FSE_DOWN = 2 };    /* shift: right arrow, left arrow */

/* The mask is one byte per choice, heads concatenated in order. */
#define FSE_MASK_PEDAL 3
#define FSE_MASK_HANDBRAKE 6
#define FSE_MASK_SHIFT 8

/* handbrake_mode 1: allowed inside this speed band near a tight corner. */
#define FSE_HB_MIN_SPEED 5   /* m/s */
#define FSE_HB_MAX_SPEED 25  /* m/s */
#define FSE_HB_RADIUS 25     /* corner radius, m */
#define FSE_HB_LOOKAHEAD 30  /* m */

/* How an episode ends. FSE_CRASH and later are failures. */
enum { FSE_RUNNING = 0, FSE_FINISHED, FSE_TIMEOUT, FSE_CRASH, FSE_OFFROAD, FSE_WRONG_WAY, FSE_STALL, FSE_INVALID };
static const char *const fse_outcome_names[] = {"running", "finished", "timeout", "crash", "offroad", "wrong_way", "stall", "invalid"};

/* Track table, episode struct and helpers used by the rules below. */
#include "fs_env.h"

/* Decides which masked choices are legal for the next step. */
static inline void fse_update_gates(FseEnv *e) {
    const FsCar *c = &e->car;
    const FseConfig *k = &e->cfg;
    int g = c->gear;

    /* Shifts: gearbox accepts it, none in progress, cooldown over, sensible rpm. */
    e->can_up = e->can_down = 0;
    if (!k->auto_shift && e->cooldown <= 1e-9 && !c->shifting) {
        if (g < FS_MAX_GEAR && fs_car_can_shift(c, 1))
            e->can_up = g < 0 || c->limiter || fs_car_rpm_in_gear(c, g) >= k->shift_up_min_rpm;
        if (fs_car_can_shift(c, -1))
            e->can_down = g > 1 ? fs_car_rpm_in_gear(c, g - 1) <= k->shift_down_max_rpm : k->allow_reverse;
    }

    /* Brake: off near standstill, or random pedalling never gets up the hill. */
    e->can_brake = k->brake_min_speed <= 0 || c->v_forward >= k->brake_min_speed;

    /* Handbrake: by default only near tight corners, or while already held. */
    if (k->handbrake_mode == 0) e->can_handbrake = 0;
    else if (k->handbrake_mode >= 2) e->can_handbrake = 1;
    else e->can_handbrake = e->prev_handbrake ||
        (c->v_forward >= FSE_HB_MIN_SPEED && c->v_forward <= FSE_HB_MAX_SPEED &&
         e->track->tight[fse_idx(e->track, c->s)] > 1.0 / FSE_HB_RADIUS);
}

static inline void fse_mask(const FseEnv *e, unsigned char *m) {
    if (!m) return;
    memset(m, 1, FSE_NUM_CLASSES);
    m[FSE_MASK_PEDAL + FSE_BRAKE] = (unsigned char)e->can_brake;
    m[FSE_MASK_HANDBRAKE + FSE_PULL] = (unsigned char)e->can_handbrake;
    m[FSE_MASK_SHIFT + FSE_UP] = (unsigned char)e->can_up;
    m[FSE_MASK_SHIFT + FSE_DOWN] = (unsigned char)e->can_down;
}

/* Decodes an action into the FS_KEY_* bitmask, dropping masked choices. */
static inline unsigned fse_keys(const FseEnv *e, const int *act) {
    const FsCar *c = &e->car;
    unsigned keys = 0;
    int gas = act[FSE_PEDAL] == FSE_GAS, brk = act[FSE_PEDAL] == FSE_BRAKE && e->can_brake;
    int hb = act[FSE_HANDBRAKE] == FSE_PULL && e->can_handbrake;
    int shift = 0;
    if (e->cfg.auto_shift) {
        if (e->cooldown <= 1e-9 && !c->shifting && !hb) shift = fse_auto_shift(c, gas, brk);
    } else if (act[FSE_SHIFT] == FSE_UP && e->can_up) shift = 1;
    else if (act[FSE_SHIFT] == FSE_DOWN && e->can_down) shift = -1;
    if (act[FSE_STEER] == FSE_LEFT) keys |= FS_KEY_A;
    if (act[FSE_STEER] == FSE_RIGHT) keys |= FS_KEY_D;
    if (gas) keys |= FS_KEY_W;
    if (brk) keys |= FS_KEY_S;
    if (hb) keys |= FS_KEY_SPACE;
    if (shift > 0) keys |= FS_KEY_RIGHT;
    if (shift < 0) keys |= FS_KEY_LEFT;
    return keys;
}

/* ======================= 3. State =======================
 * 46 float32 values. Each is clamp((x - bias) / scale, lo, hi).
 * Everything describes the car now or the road geometry within 160 m ahead.
 * There is no absolute position on the course and no precomputed speed advice. */

/*  NAME              idx n   bias   scale  lo  hi */
#define FS_STATE(X) \
    /* Motion, body frame */ \
    X(V_FORWARD,        0,  1,  0,     30,    -3, 3)  /* forward velocity, m/s */ \
    X(V_LATERAL,        1,  1,  0,     5,     -3, 3)  /* lateral velocity, m/s */ \
    X(A_FORWARD,        2,  1,  0,     10,    -3, 3)  /* forward acceleration over the last step, m/s^2 */ \
    X(A_LATERAL,        3,  1,  0,     10,    -3, 3)  /* lateral acceleration over the last step, m/s^2 */ \
    X(YAW_RATE,         4,  1,  0,     1,     -3, 3)  /* yaw rate, rad/s */ \
    X(PITCH,            5,  1,  0,     0.15,  -3, 3)  /* pitch, nose up positive, rad */ \
    X(ROLL,             6,  1,  0,     0.1,   -3, 3)  /* roll, right side down positive, rad */ \
    /* Controls */ \
    X(STEER,            7,  1,  0,     1,     -1, 1)  /* steering rack position, -1..1 */ \
    X(THROTTLE,         8,  1,  0,     1,     0,  1)  /* effective throttle after shifts and limiter */ \
    X(BRAKE,            9,  1,  0,     1,     0,  1)  /* brake pedal */ \
    X(HANDBRAKE,        10, 1,  0,     1,     0,  1)  /* handbrake cable */ \
    /* Tires */ \
    X(SLIP_RATIO_FRONT, 11, 1,  0,     0.2,   -3, 3)  /* front axle slip ratio (faded in from 1 to 4 m/s) */ \
    X(SLIP_RATIO_REAR,  12, 1,  0,     0.2,   -3, 3)  /* rear axle slip ratio (faded in from 1 to 4 m/s) */ \
    X(GRIP,             13, 1,  1.0,   0.2,   -3, 3)  /* mean peak friction coefficient of the four tires */ \
    X(OFFROAD_LEFT,     14, 1,  0,     2,     0,  1)  /* left wheels off the road, 0..2 */ \
    X(OFFROAD_RIGHT,    15, 1,  0,     2,     0,  1)  /* right wheels off the road, 0..2 */ \
    /* Drivetrain */ \
    X(GEAR,             16, 1,  3,     2,     -2, 1.5)/* gear: -1 reverse, 1..6 */ \
    X(RPM,              17, 1,  4000,  3000,  -3, 3)  /* engine rpm */ \
    X(BOOST,            18, 1,  0,     1.5,   0,  2)  /* turbo boost, bar */ \
    /* Position on the road */ \
    X(LATERAL,          19, 1,  0,     3.55,  -3, 3)  /* offset from the centerline, m */ \
    X(HEADING_ERR,      20, 1,  0,     0.6,   -3, 3)  /* heading minus road heading, rad */ \
    X(V_ACROSS,         21, 1,  0,     5,     -3, 3)  /* velocity across the road, m/s */ \
    /* Upcoming road: 6 samples, each [fwd, right, curv, grade] */ \
    X(AHEAD,            22, 24, 0,     1,     -3, 3)  /* see FSE_AHEAD_* below */
#define FS_SOLO_OBS 46

/* Racing appends 8 inputs about the other car, in this car's frame.
 * All are 0 when there is no other car or it is farther than FSE_OPP_RANGE. */
#define FS_RACE_STATE(X) \
    X(OPP_PRESENT,      46, 1,  0,     1,      0, 1)  /* 1 if another car is in range */ \
    X(OPP_FWD,          47, 1,  0,     20,    -3, 3)  /* its position ahead, m */ \
    X(OPP_RIGHT,        48, 1,  0,     5,     -3, 3)  /* its position to the right, m */ \
    X(OPP_DIST,         49, 1,  0,     20,     0, 3)  /* distance between centers, m */ \
    X(OPP_V_FWD,        50, 1,  0,     10,    -3, 3)  /* its velocity minus ours, forward, m/s */ \
    X(OPP_V_RIGHT,      51, 1,  0,     5,     -3, 3)  /* its velocity minus ours, right, m/s */ \
    X(OPP_HEADING,      52, 1,  0,     0.5,   -3, 3)  /* its heading minus ours, rad */ \
    X(OPP_GAP,          53, 1,  0,     20,    -3, 3)  /* its lead along the road, m */
#define FSE_OPP_RANGE 60 /* m */
#ifndef FSE_RACE
#define FS_OBS_SIZE 46
#define FS_ALL_STATE(X) FS_STATE(X)
#else
#define FS_OBS_SIZE 54
#define FS_ALL_STATE(X) FS_STATE(X) FS_RACE_STATE(X)
#endif

/* Upcoming road. Sample j fills indices 22 + 4j .. 25 + 4j with the four
 * values below. fwd and right locate the centerline point in the car frame
 * and are divided by the sample distance d. curv and grade are means over
 * the stretch since the previous sample. All are clamped to [-3, 3]. */
#define FS_NUM_LOOKAHEAD 6
#define FS_LOOKAHEAD_FEATS 4
static const float fs_lookahead_d[FS_NUM_LOOKAHEAD] = {10, 20, 40, 70, 110, 160};
enum { FSE_AHEAD_FWD = 0, FSE_AHEAD_RIGHT = 1, FSE_AHEAD_CURV = 2, FSE_AHEAD_GRADE = 3 };
#define FSE_AHEAD_CURV_SCALE 0.05 /* 1/m */
#define FSE_AHEAD_GRADE_SCALE 0.1 /* rise/run */

enum {
#define FSO_ENUM(name, i, n, b, s, lo, hi) FSO_##name = i,
    FS_ALL_STATE(FSO_ENUM)
#undef FSO_ENUM
};

/* Writes raw value x into slot `slot` of a state entry. */
#define FSO_PUT(name, slot, x) (o[FSO_##name + (slot)] = fse_o(FSO_N_##name(x)))
#define FSO_SET(name, x) FSO_PUT(name, 0, x)
#define FSO_NORM(name, i, n, b, s, lo, hi) \
    static inline double FSO_N_##name(double x) { return fse_clamp((x - (b)) / (s), lo, hi); }
FS_ALL_STATE(FSO_NORM)
#undef FSO_NORM

static inline void fse_observe(const FseEnv *e, float *o) {
    const FsCar *c = &e->car;
    const FseTrack *t = e->track;
    const FsWheel *w = c->wheels;
    double fade = fse_clamp((c->speed - 1) / 3, 0, 1);

    FSO_SET(V_FORWARD, c->v_forward);
    FSO_SET(V_LATERAL, c->v_lateral);
    FSO_SET(A_FORWARD, c->a_forward);
    FSO_SET(A_LATERAL, c->a_lateral);
    FSO_SET(YAW_RATE, c->yaw_rate);
    FSO_SET(PITCH, c->pitch);
    FSO_SET(ROLL, c->roll);

    FSO_SET(STEER, c->steer);
    FSO_SET(THROTTLE, c->throttle);
    FSO_SET(BRAKE, c->brake);
    FSO_SET(HANDBRAKE, c->handbrake);

    FSO_SET(SLIP_RATIO_FRONT, fade * 0.5 * (w[0].slip_ratio + w[1].slip_ratio));
    FSO_SET(SLIP_RATIO_REAR, fade * 0.5 * (w[2].slip_ratio + w[3].slip_ratio));
    FSO_SET(GRIP, 0.25 * (w[0].grip + w[1].grip + w[2].grip + w[3].grip));
    FSO_SET(OFFROAD_LEFT, (!w[0].on_road) + (!w[2].on_road));
    FSO_SET(OFFROAD_RIGHT, (!w[1].on_road) + (!w[3].on_road));

    FSO_SET(GEAR, c->gear);
    FSO_SET(RPM, c->rpm);
    FSO_SET(BOOST, c->boost);

    FSO_SET(LATERAL, c->lateral);
    FSO_SET(HEADING_ERR, c->heading_error);
    FSO_SET(V_ACROSS, -c->vx * c->road.dz + c->vz * c->road.dx);

    double sn = sin(c->yaw), cs = cos(c->yaw);
    int a = fse_idx(t, c->s);
    for (int j = 0; j < FS_NUM_LOOKAHEAD; j++) {
        double d = fs_lookahead_d[j];
        double u = fse_clamp((c->s + d) / FSE_GRID, 0, t->n - 1.001);
        int b = (int)u;
        double f = u - b;
        double px = t->x[b] + (t->x[b + 1] - t->x[b]) * f - c->x;
        double pz = t->z[b] + (t->z[b + 1] - t->z[b]) * f - c->z;
        int end = fse_idx(t, c->s + d);
        if (end <= a) end = a + 1 < t->n ? a + 1 : a;
        double len = (end - a) * FSE_GRID;
        int k = j * FS_LOOKAHEAD_FEATS;
        FSO_PUT(AHEAD, k + FSE_AHEAD_FWD, (px * sn - pz * cs) / d);
        FSO_PUT(AHEAD, k + FSE_AHEAD_RIGHT, (px * cs + pz * sn) / d);
        FSO_PUT(AHEAD, k + FSE_AHEAD_CURV, len > 0 ? (t->heading[end] - t->heading[a]) / len / FSE_AHEAD_CURV_SCALE : 0);
        FSO_PUT(AHEAD, k + FSE_AHEAD_GRADE, len > 0 ? (t->y[end] - t->y[a]) / len / FSE_AHEAD_GRADE_SCALE : 0);
        a = end;
    }
#ifdef FSE_RACE
    const FsCar *q = e->opp;
    memset(o + FS_SOLO_OBS, 0, (FS_OBS_SIZE - FS_SOLO_OBS) * sizeof(float));
    if (q) {
        double dx = q->x - c->x, dz = q->z - c->z, dist = sqrt(dx * dx + dz * dz);
        double ux = q->vx - c->vx, uz = q->vz - c->vz;
        if (dist <= FSE_OPP_RANGE) {
            FSO_SET(OPP_PRESENT, 1);
            FSO_SET(OPP_FWD, dx * sn - dz * cs);
            FSO_SET(OPP_RIGHT, dx * cs + dz * sn);
            FSO_SET(OPP_DIST, dist);
            FSO_SET(OPP_V_FWD, ux * sn - uz * cs);
            FSO_SET(OPP_V_RIGHT, ux * cs + uz * sn);
            FSO_SET(OPP_HEADING, fse_wrap(q->yaw - c->yaw));
            FSO_SET(OPP_GAP, q->s - c->s);
        }
    }
#endif
}

/* ======================= 4. Termination =======================
 * Checked after every step, first match wins. Also corrects *ds, the
 * progress made this step. */

static inline int fse_failed(int outcome) { return outcome >= FSE_CRASH; }

static inline double fse_time_limit(const FseEnv *e, double s) {
    return e->cfg.limit_base_s + (e->seg1 - s) / fmax(0.5, e->cfg.limit_speed);
}

static inline int fse_outcome(FseEnv *e, double v_pre, double *ds) {
    const FseConfig *k = &e->cfg;
    const FsCar *c = &e->car;
    if (!isfinite(c->x) || !isfinite(c->z) || !isfinite(c->s) || !isfinite(c->yaw) || !isfinite(c->speed)) {
        *ds = 0;
        return FSE_INVALID;
    }
    if (fabs(*ds) > 2.5 * fmax(v_pre, c->speed) * e->dt + 4) { /* jumped to another leg of a hairpin */
        *ds = 0;
        return FSE_OFFROAD;
    }
    if (c->s > e->seg1) *ds = fmax(0, e->seg1 - e->s_prev);
    e->s_prev = fmin(c->s, e->seg1);
    if (c->s >= e->s_mark + k->stall_dist) { e->s_mark = c->s; e->mark_tick = e->tick; }

    if (c->s >= e->seg1) return FSE_FINISHED;
    if (c->impact >= FS_HARD_IMPACT || c->damage >= 0.5) return FSE_CRASH; /* 3.5 m/s, or a bent wheel */
    if (c->lost || c->crashed || fabs(c->lateral) > k->max_lateral ||
        (c->road_wheels == 0 && c->offroad_time >= k->offroad_grace)) return FSE_OFFROAD;
    if (fabs(c->heading_error) > k->max_heading) return FSE_WRONG_WAY;
    if ((e->tick - e->mark_tick) * e->dt >= k->stall_time) return FSE_STALL;
    if (e->tick >= e->max_ticks) return FSE_TIMEOUT;
    return FSE_RUNNING;
}

/* ======================= 5. Reward and score =======================
 * reward (per step) = w_progress * metres driven
 *                   - w_shift * shifted
 *                   - w_offroad * dt * (share of wheels off the road)
 *                   - w_fail * failed,
 * clamped to [-1, 1]. Weights are in section 1. Finishing and timing out pay nothing.
 * episode_return = sum of reward over an episode.
 *
 * With the defaults at 20 Hz:
 *   reward, non-terminal step  -0.11 .. +0.08   (+0.02 cruising at 20 m/s)
 *   reward, failure            about -1
 *   episode_return             about -1 .. w_progress * length
 *                              (26.0 on the default 1,301 m segment)
 * There is no time term: discounting rewards speed. */

#define FSE_MAX_PROGRESS_SPEED 80 /* m/s, caps progress per step */
#define FSE_REWARD_LIMIT 1        /* PufferLib clamps every reward to [-1, 1] */

#ifdef FSE_RACE
/* Car-to-car contact never ends an episode. A new contact (none in the last
 * FSE_HIT_GAP s) is this car's fault when it was behind the other car along
 * the road, or alongside and moving sideways toward it faster than the other
 * was moving toward this car. Returns the penalty for this step. */
#define FSE_HIT_GAP 1.0      /* s */
#define FSE_HIT_BEHIND 1.5   /* m */
#define FSE_HIT_SPEED 10     /* m/s */

static inline int fse_at_fault(const FsCar *me, const FsCar *other) {
    double gap = other->s - me->s;
    if (gap > FSE_HIT_BEHIND) return 1;
    if (gap < -FSE_HIT_BEHIND) return 0;
    double side = other->lateral > me->lateral ? 1 : -1;
    double mine = side * (-me->vx * me->road.dz + me->vz * me->road.dx);
    double theirs = -side * (-other->vx * other->road.dz + other->vz * other->road.dx);
    return mine > theirs;
}

/* Passing reward after GT Sophy: paid for metres gained on the other car and
 * charged for metres lost, while the lead is within [-FSE_PASS_BACK, FSE_PASS_AHEAD].
 * It sums to w_pass * (final lead - initial lead), so it cannot be farmed. */
#define FSE_PASS_BACK 40  /* m */
#define FSE_PASS_AHEAD 20 /* m */

static inline double fse_pass_reward(const FseEnv *e, double lead0, double lead1) {
    return e->cfg.w_pass * (fse_clamp(lead1, -FSE_PASS_BACK, FSE_PASS_AHEAD)
                          - fse_clamp(lead0, -FSE_PASS_BACK, FSE_PASS_AHEAD));
}

static inline double fse_hit_penalty(FseEnv *e, const FsPairHit *h, int fault) {
    if (!h->touching) { e->clear += e->dt; return 0; }
    int fresh = e->clear >= FSE_HIT_GAP;
    e->clear = 0;
    if (!fresh) return 0;
    e->hits++;
    if (!fault) return 0;
    e->faults++;
    return e->cfg.w_hit + e->cfg.w_hit_speed * fmin(1, h->closing / FSE_HIT_SPEED);
}
#endif

static inline double fse_reward(FseEnv *e, int out, double ds, int shifted) {
    const FseConfig *k = &e->cfg;
    double lim = FSE_MAX_PROGRESS_SPEED * e->dt;
    double rp = k->w_progress * fse_clamp(ds, -lim, lim);
    double off = out != FSE_INVALID ? (4 - e->car.road_wheels) / 4.0 : 0;
    double pen = (shifted ? k->w_shift : 0) + k->w_offroad * e->dt * off;
    double rt = fse_failed(out) ? -k->w_fail : 0;
#ifdef FSE_RACE
    pen += e->hit_pen;
    e->hit_pen = 0;
    rp += e->pass_rew;
    e->pass_rew = 0;
#endif

    double r = fse_clamp(rp - pen + rt, -FSE_REWARD_LIMIT, FSE_REWARD_LIMIT);
    e->episode_return += r;
    e->r_progress += rp;
    e->r_penalty -= pen;
    e->r_terminal += rt;
    return r;
}

/* Score: effective progress speed in m/s, independent of the reward weights.
 * Failures are charged the full time limit. On the default segment from rest,
 * random play scores 0.2, the scripted driver 18.3 (71.1 s), and a trained
 * policy about 24.4 (53.3 s) or better. */
static inline double fse_score(const FseEnv *e) {
    double dist = fmax(0, e->s_prev - e->s0), t = e->tick * e->dt;
    if (fse_failed(e->outcome)) t = e->max_ticks * e->dt;
    return t > 0 ? dist / t : 0;
}

/* perf: score scaled to [0, 1], reaching 1 at perf_speed. */
static inline double fse_perf(const FseEnv *e, double score) {
    return fse_clamp(score / fmax(1e-6, e->cfg.perf_speed), 0, 1);
}

/* ======================= 6. Resets and stepping =======================
 * Evaluation starts at rest in the game's spawn lane. Training mixes that
 * start with random, mostly rolling, starts along the segment. */

static inline void fse_reset(FseEnv *e) {
    const FseConfig *k = &e->cfg;
    FsSpawn sp = fs_spawn_default(e->seg0);
    sp.park = 0;
    if (k->eval_mode) { fse_reset_at(e, &sp, fse_time_limit(e, sp.s)); return; }
    if (fse_rand(e) >= k->start_prob) {
        sp.s = fse_uniform(e, e->seg0, fmax(e->seg0, e->seg1 - k->spawn_end_margin));
        sp.lateral = fse_uniform(e, -k->spawn_lateral, k->spawn_lateral);
        sp.yaw_offset = fse_uniform(e, -k->spawn_yaw, k->spawn_yaw);
        sp.speed = fse_rand(e) < k->rest_prob ? 0 :
            fse_uniform(e, k->spawn_speed_min, k->spawn_speed_max) * fse_lerp(e->track, e->track->vref, sp.s);
    }
    double seconds = fse_time_limit(e, sp.s);
    if (k->max_episode_s > 0) seconds = fmin(seconds, fse_uniform(e, 0.75, 1.25) * k->max_episode_s);
    fse_reset_at(e, &sp, seconds);
}

static inline float fse_after_step(FseEnv *e, unsigned keys, double v_pre, int g0);

/* Advances one control step. Returns the reward; e->outcome != FSE_RUNNING
 * ends the episode. */
static inline float fse_step(FseEnv *e, const int *act) {
    FsCar *c = &e->car;
    unsigned keys = fse_keys(e, act);
    double v_pre = c->speed;
    int g0 = c->gear;

    fs_car_step(c, keys, e->cfg.action_repeat);
    return fse_after_step(e, keys, v_pre, g0);
}

/* Bookkeeping, termination and reward once the car has moved. */
static inline float fse_after_step(FseEnv *e, unsigned keys, double v_pre, int g0) {
    FsCar *c = &e->car;
    int hb = !!(keys & FS_KEY_SPACE);
    e->keys = keys;
    e->tick++;
    e->prev_handbrake = hb;

    int shifted = c->gear != g0;
    e->cooldown = shifted ? e->cfg.shift_cooldown : fmax(0, e->cooldown - e->dt);
    e->shifts += shifted;

    double ds = c->s - e->s_prev;
    int out = fse_outcome(e, v_pre, &ds);
    if (out != FSE_INVALID) {
        e->limiter_ticks += c->limiter != 0;
        e->offroad_ticks += c->road_wheels < 4;
        e->handbrake_ticks += hb;
    }
    double r = fse_reward(e, out, ds, shifted);
    e->outcome = out;
    if (out != FSE_INVALID) fse_update_gates(e);
    return (float)r;
}

#endif
