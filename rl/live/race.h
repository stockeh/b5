/* race.h - The racing driver against the player's car. Included by live.c.
 *
 * The loop mirrors fs_pair_step and puf_step in flagstaff_race.h, except that
 * the game advances one physics tick at a time and the other car is the
 * player's, copied in and out through race_other(). A failed driver is put
 * back on the road. */

#define RACE_FOREVER 1e6
#define RACE_STUCK 5.0     /* s without stall_dist of progress before a reset */
#define RACE_CLEAR 12.0    /* m kept from the player along the road on a reset */
#define RACE_LOOK 1.5      /* s of the player's approach also kept clear */
#define RACE_BACKOFF 10.0  /* m further back after each quick repeat failure */
#define RACE_REPEAT 10.0   /* s */
#define RACE_REACT 0.5     /* s the driver waits at the start line */
#define RACE_EASE 4.0      /* s over which its throttle then opens fully */
#define RACE_EASE_FROM 0.8 /* throttle cap as it sets off; much less bogs the launch */

/* Layout of race_other(). Keep in step with components/flagstaff/race-ghost.ts. */
enum { OTHER_X, OTHER_Y, OTHER_Z, OTHER_VX, OTHER_VZ, OTHER_YAW, OTHER_YAW_RATE, OTHER_FIELDS };
static double race_io[OTHER_FIELDS];
static FsCar race_opp;
static int race_present;
static int race_sub, race_g0, race_fault, race_recover = 1;
static unsigned race_keys;
static double race_v0[3], race_vpre;
static FsPairHit race_hit;
static long race_ticks;
static int race_hits, race_resets, race_streak, race_last_fail;
static double race_reset_at;
static int race_slow, race_launch;

LIVE_API(race_other) double *race_other(void) { return race_io; }
/* 0 turns recovery and the time limit back to training rules, for parity checks. */
LIVE_API(race_set_recover) void race_set_recover(int on) { race_recover = on; }
/* 1 softens the launch from the start line. Off by default, which keeps
 * the loop identical to training. */
LIVE_API(race_set_slow_start) void race_set_slow_start(int on) { race_slow = on; }
LIVE_API(race_set_present) void race_set_present(int on) {
    race_present = on;
    live_env.opp = on ? &race_opp : NULL;
}

static void race_read(void) {
    race_opp.x = race_io[OTHER_X]; race_opp.y = race_io[OTHER_Y]; race_opp.z = race_io[OTHER_Z];
    race_opp.vx = race_io[OTHER_VX]; race_opp.vz = race_io[OTHER_VZ];
    race_opp.yaw = race_io[OTHER_YAW]; race_opp.yaw_rate = race_io[OTHER_YAW_RATE];
}

/* Road position of the player, once per control step. */
static void race_locate(void) {
    FsProjection p;
    if (fs_course_project(live_track->course, race_opp.x, race_opp.z, &p)) {
        race_opp.s = p.s;
        race_opp.lateral = p.lateral;
    }
    fs_course_sample(live_track->course, race_opp.s, &race_opp.road);
    race_opp.speed = hypot(race_opp.vx, race_opp.vz);
}

static void race_publish(void) {
    live_publish();
    live_out[LIVE_T] = race_ticks * FS_DT;
    live_out[LIVE_HITS] = race_hits;
    live_out[LIVE_RESETS] = race_resets;
    live_out[LIVE_LAST_FAIL] = race_last_fail;
}

static void race_spawn(double s, double lateral) {
    FsSpawn sp = fs_spawn_default(s);
    sp.park = 0;
    sp.lateral = lateral;
    fse_reset_at(&live_env, &sp, race_recover ? RACE_FOREVER : fse_time_limit(&live_env, s));
    live_env.opp = race_present ? &race_opp : NULL;
    float done = 1;
    mingru_zero_term(live_net->mingru, &done);
    race_sub = 0;
    race_launch = 0;
}

/* Starts a race in the left lane at station s, or at the segment start. */
LIVE_API(live_reset) void live_reset(uint32_t seed, double s) {
    live_srand(seed);
    fse_init(&live_env, live_track, &live_cfg, seed);
    if (race_recover) live_env.cfg.stall_time = fmin(live_env.cfg.stall_time, RACE_STUCK);
    if (!(s > live_env.seg0 && s < live_env.seg1)) s = live_env.seg0;
    race_ticks = 0;
    race_hits = race_resets = race_streak = race_last_fail = 0;
    race_reset_at = -1e9;
    live_out[LIVE_HIT_SIDE] = 0;
    memset(&race_opp, 0, sizeof race_opp);
    race_read();
    race_opp.s = s;
    race_opp.lateral = FS_LANE_OFFSET;
    race_locate();
    race_spawn(s, -FS_LANE_OFFSET);
    race_launch = race_slow && s == live_env.seg0;
    race_publish();
}

/* Back on the road near where the driver failed, clear of the player. */
static void race_respawn(void) {
    FseEnv *e = &live_env;
    double now = race_ticks * FS_DT;
    race_streak = now - race_reset_at < RACE_REPEAT ? race_streak + 1 : 0;
    race_reset_at = now;
    double s = e->s_prev - RACE_BACKOFF * (race_streak < 5 ? race_streak : 5);
    double lateral = -FS_LANE_OFFSET;
    if (race_present) {
        double along = race_opp.vx * race_opp.road.dx + race_opp.vz * race_opp.road.dz;
        double ahead = RACE_CLEAR + RACE_LOOK * fmax(0, along);
        double behind = RACE_CLEAR + RACE_LOOK * fmax(0, -along);
        double gap = s - race_opp.s;
        if (gap < ahead && gap > -behind) {
            /* Give way: rejoin behind the player. */
            s = race_opp.s - behind;
            lateral = race_opp.lateral > 0 ? -FS_LANE_OFFSET : FS_LANE_OFFSET;
            if (s < e->seg0 && race_opp.s - RACE_CLEAR / 2 < e->seg0) {
                /* No room behind at the start line: use the free lane. */
                s = e->seg0;
            }
        }
    }
    s = fse_clamp(s, e->seg0, e->seg1 - 1);
    race_last_fail = e->outcome;
    race_resets++;
    race_spawn(s, lateral);
}

static void race_begin(void) {
    FsCar *c = &live_env.car;
    if (race_present) race_locate();
    fse_observe(&live_env, live_obs);
    fse_mask(&live_env, live_mask_buf);
    live_infer();
    int act[FSE_NUM_HEADS];
    for (int i = 0; i < FSE_NUM_HEADS; i++) act[i] = (int)live_actions[i];
    race_keys = fse_keys(&live_env, act);
    race_vpre = c->speed;
    race_g0 = c->gear;
    race_fault = race_present ? fse_at_fault(c, &race_opp) : 0;
    memset(&race_hit, 0, sizeof race_hit);

    c->shift_result = 0;
    int dir = !!(race_keys & FS_KEY_RIGHT) - !!(race_keys & FS_KEY_LEFT);
    if (dir) fs_car_shift(c, dir);
    race_v0[0] = c->vx; race_v0[1] = c->vz; race_v0[2] = c->s;
    c->impact = c->ds = c->a_forward = c->a_lateral = 0;
    c->parked = 0;
}

static void race_end(void) {
    FseEnv *e = &live_env;
    FsCar *c = &e->car;
    e->hit_pen = fse_hit_penalty(e, &race_hit, race_fault);
    if (e->hits) { race_hits += e->hits; e->hits = 0; }
    fs_derive(c);
    c->ds = c->s - race_v0[2];
    double inv = 1 / (e->cfg.action_repeat * FS_DT), ax = (c->vx - race_v0[0]) * inv, az = (c->vz - race_v0[1]) * inv;
    double s = sin(c->yaw), co = cos(c->yaw);
    c->a_forward = ax * s - az * co; c->a_lateral = ax * co + az * s;
    fse_after_step(e, race_keys, race_vpre, race_g0);
    if (race_recover && fse_failed(e->outcome)) {
        if (race_present) race_locate();
        race_respawn();
    }
}

/* Throttle cap for this tick, or -1 while the driver has yet to react. */
static double race_launch_cap(const FsCar *c) {
    if (!race_launch) return 1;
    double t = race_ticks * FS_DT - RACE_REACT;
    if (t < 0) {
        /* A player closing in ends the wait, so contact is still resolved. */
        if (!race_present || hypot(race_opp.x - c->x, race_opp.z - c->z) > 2.5) return -1;
    } else if (t < RACE_EASE) return RACE_EASE_FROM + (1 - RACE_EASE_FROM) * t / RACE_EASE;
    race_launch = 0;
    return 1;
}

/* Advances one physics tick. Returns -1 without contact, else the impact in
 * m/s, after writing the player's corrected state to race_other(). */
LIVE_API(race_tick) double race_tick(void) {
    FseEnv *e = &live_env;
    FsCar *c = &e->car;
    if (e->outcome != FSE_RUNNING) return -1;
    if (race_present) race_read();
    double cap = race_launch_cap(c);
    if (cap < 0) {
        live_out[LIVE_T] = ++race_ticks * FS_DT;
        return -1;
    }
    if (!race_sub) race_begin();
    unsigned k = race_keys;
    fs_vehicle_step(c, (k & FS_KEY_W) ? cap : 0, !!(k & FS_KEY_S), !!(k & FS_KEY_D) - !!(k & FS_KEY_A), !!(k & FS_KEY_SPACE));
    double impact = -1;
    if (race_present) {
        FsPairHit h;
        fs_pair_collide(c, &race_opp, 0, &h);
        if (h.touching) {
            if (!race_hit.touching || h.impact > race_hit.impact) race_hit = h;
            impact = h.impact;
            race_io[OTHER_X] = race_opp.x; race_io[OTHER_Z] = race_opp.z;
            race_io[OTHER_VX] = race_opp.vx; race_io[OTHER_VZ] = race_opp.vz;
            race_io[OTHER_YAW_RATE] = race_opp.yaw_rate;
            /* Side of the player's car that was struck: -1 left, 1 right. */
            live_out[LIVE_HIT_SIDE] = -(h.nx * cos(race_opp.yaw) + h.nz * sin(race_opp.yaw));
        }
    }
    fs_pair_tick(c);
    race_ticks++;
    if (++race_sub == e->cfg.action_repeat) {
        race_sub = 0;
        race_end();
        race_publish();
    } else {
        live_out[LIVE_T] = race_ticks * FS_DT;
        live_out[LIVE_X] = c->x; live_out[LIVE_Y] = c->y; live_out[LIVE_Z] = c->z;
        live_out[LIVE_YAW] = c->yaw; live_out[LIVE_PITCH] = c->pitch; live_out[LIVE_ROLL] = c->roll;
    }
    return impact;
}

/* Whole control steps, for checks. */
LIVE_API(live_advance) int live_advance(void) {
    for (int i = 0; i < live_env.cfg.action_repeat; i++) race_tick();
    return live_env.outcome;
}
LIVE_API(live_step) int live_step(void) { return live_advance(); }
