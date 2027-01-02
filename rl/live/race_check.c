/* race_check.c - Native checks of the racing loop in race.h.
 *
 *   race_check COURSE MODEL [SEEDS]
 *
 * 1. On an empty road, tick-by-tick stepping equals fs_pair_step.
 * 2. Beside a scripted car, the opponent inputs and the contact response
 *    equal what training computes.
 * 3. Races against the scripted driver, and recoveries from forced failures. */
#define FSE_RACE
#include "live.c"
#include "../ocean/flagstaff/fs_driver.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "check failed, line %d: %s\n", __LINE__, #x); exit(1); } } while (0)

static void *slurp(const char *path, int *size) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(1); }
    fseek(f, 0, SEEK_END);
    *size = (int)ftell(f);
    rewind(f);
    void *p = malloc(*size);
    if (fread(p, 1, *size, f) != (size_t)*size) exit(1);
    fclose(f);
    return p;
}

static void feed(const FsCar *c) {
    double v[OTHER_FIELDS] = {c->x, c->y, c->z, c->vx, c->vz, c->yaw, c->yaw_rate};
    memcpy(race_io, v, sizeof v);
}
static void take(FsCar *c) {
    c->x = race_io[OTHER_X]; c->z = race_io[OTHER_Z];
    c->vx = race_io[OTHER_VX]; c->vz = race_io[OTHER_VZ]; c->yaw_rate = race_io[OTHER_YAW_RATE];
}

static FseEnv other;
static void other_spawn(double s, double lateral, double speed) {
    fse_init(&other, live_track, &live_cfg, 1);
    FsSpawn sp = fs_spawn_default(s);
    sp.park = 0; sp.lateral = lateral; sp.speed = speed;
    fse_reset_at(&other, &sp, RACE_FOREVER);
}

static void same_as_training(void) {
    static FseEnv ref;
    static FsCar a, b;
    /* Empty road. */
    race_set_recover(0);
    race_set_present(0);
    live_reset(3, -1);
    ref = live_env;
    for (int i = 0; i < 600; i++) {
        live_step();
        int act[FSE_NUM_HEADS];
        for (int k = 0; k < FSE_NUM_HEADS; k++) act[k] = (int)live_actions[k];
        unsigned keys = fse_keys(&ref, act);
        double v = ref.car.speed; int g = ref.car.gear;
        FsPairHit h;
        fs_pair_step(&ref.car, keys, &b, 0, FS_PAIR_SOLO, 12, &h);
        ref.hit_pen = fse_hit_penalty(&ref, &h, 0);
        fse_after_step(&ref, keys, v, g);
        CHECK(!memcmp(&ref.car, &live_env.car, sizeof(FsCar)));
    }

    /* Opponent inputs and contact, with the other car drifting across. */
    other_spawn(live_env.seg0, FS_LANE_OFFSET, 0);
    feed(&other.car);
    race_set_present(1);
    live_reset(3, -1);
    ref = live_env;
    b = other.car;
    ref.opp = &b;
    float obs[FS_OBS_SIZE];
    fse_observe(&ref, obs);
    CHECK(obs[FSO_OPP_PRESENT] == 1 && !memcmp(obs, live_obs, sizeof obs));
    for (int i = 0; i < 100; i++) { feed(&other.car); race_tick(); }
    /* Put the other car against the driver's flank, closing sideways. */
    FsCar *c = &live_env.car;
    double sn = sin(c->yaw), cs = cos(c->yaw);
    b = *c;
    b.x += 1.6 * cs + .5 * sn; b.z += 1.6 * sn - .5 * cs;
    b.vx -= 2 * cs; b.vz -= 2 * sn;
    feed(&b);
    a = *c;
    unsigned k = race_keys;
    fs_vehicle_step(&a, !!(k & FS_KEY_W), !!(k & FS_KEY_S), !!(k & FS_KEY_D) - !!(k & FS_KEY_A), !!(k & FS_KEY_SPACE));
    FsPairHit h;
    fs_pair_collide(&a, &b, 0, &h);
    fs_pair_tick(&a);
    CHECK(h.touching && h.impact > 0);
    CHECK(race_tick() == h.impact);
    CHECK(!memcmp(&a, c, sizeof a));
    CHECK(race_io[OTHER_X] == b.x && race_io[OTHER_VX] == b.vx && race_io[OTHER_YAW_RATE] == b.yaw_rate);
    race_set_recover(1);
    printf("tick loop matches training\n");
}

static void recovery(void) {
    race_set_present(1);
    other_spawn(800, FS_LANE_OFFSET, 0);
    feed(&other.car);
    live_reset(5, 800);
    CHECK(live_env.car.lateral < -1.5);
    /* Spin the driver around while the player sits alongside. */
    live_env.car.yaw += 3;
    live_step();
    CHECK(race_resets == 1 && race_last_fail == FSE_WRONG_WAY && live_env.outcome == FSE_RUNNING);
    CHECK(other.car.s - live_env.car.s >= RACE_CLEAR - .1);
    CHECK(hypot(live_env.car.x - other.car.x, live_env.car.z - other.car.z) > 6);
    /* A repeat failure backs off further. */
    double s = live_env.car.s;
    live_env.car.damage = 1;
    live_step();
    CHECK(race_resets == 2 && race_last_fail == FSE_CRASH && live_env.car.s < s - 5 && live_env.car.damage == 0);
    /* Held in place, it counts as stuck. */
    for (int i = 0; i < 20 * 6 && race_resets == 2; i++) {
        FsCar held = live_env.car;
        for (int t = 0; t < 12; t++) {
            live_env.car.x = held.x; live_env.car.z = held.z; live_env.car.vx = live_env.car.vz = 0;
            race_tick();
        }
    }
    CHECK(race_resets == 3 && race_last_fail == FSE_STALL);
    /* At the start line it takes the free lane. */
    other_spawn(live_env.seg0, -FS_LANE_OFFSET, 0);
    feed(&other.car);
    live_reset(5, -1);
    live_env.car.damage = 1;
    live_step();
    CHECK(race_resets == 1 && live_env.car.lateral > 1.5);
    for (int i = 0; i < 200; i++) live_step();
    CHECK(live_env.car.s > live_env.seg0 + 50);
    printf("recovery works\n");
}

int main(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "usage: race_check COURSE MODEL [SEEDS]\n"); return 2; }
    strcpy(live_key(), "seg_end_pct"); live_set(25);
    int cs, ms, seeds = argc > 3 ? atoi(argv[3]) : 5;
    void *course = slurp(argv[1], &cs), *model = slurp(argv[2], &ms);
    CHECK(!live_init(course, cs, model, ms, 128, 3));
    same_as_training();
    recovery();

    FseDriver driver = fse_driver_default(live_track);
    double total = 0; int hits = 0, resets = 0;
    for (int seed = 0; seed < seeds; seed++) {
        other_spawn(live_env.seg0, FS_LANE_OFFSET, 0);
        feed(&other.car);
        race_set_present(1);
        live_reset(100 + seed, -1);
        while (live_env.outcome == FSE_RUNNING && race_ticks < 400 * FS_HZ) {
            int act[FSE_NUM_HEADS];
            fse_driver_act(&driver, &other, act);
            unsigned keys = fse_keys(&other, act);
            double v = other.car.speed; int g = other.car.gear;
            for (int t = 0; t < 12; t++) {
                FsPairHit h;
                fs_pair_step(&other.car, t ? keys & ~(FS_KEY_LEFT | FS_KEY_RIGHT) : keys, &other.car, 0, FS_PAIR_SOLO, 1, &h);
                feed(&other.car);
                if (race_tick() >= 0) take(&other.car);
            }
            fse_after_step(&other, keys, v, g);
            if (other.outcome != FSE_RUNNING) {
                if (other.outcome == FSE_FINISHED) race_set_present(0);
                else other_spawn(other.s_prev - 20, FS_LANE_OFFSET, 0);
            }
        }
        CHECK(live_env.outcome == FSE_FINISHED);
        printf("seed %d: %.1f s, %d hits, %d resets\n", 100 + seed, race_ticks * FS_DT, race_hits, race_resets);
        total += race_ticks * FS_DT; hits += race_hits; resets += race_resets;
    }
    printf("mean %.1f s, %.2f hits, %.2f resets per race\n", total / seeds, (double)hits / seeds, (double)resets / seeds);
    return 0;
}
