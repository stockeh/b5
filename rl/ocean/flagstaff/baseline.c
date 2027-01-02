/* baseline.c - Runs the scripted driver or a random policy without PufferLib.
 *
 *   baseline [--policy scripted|random] [--train N] [--seed K] [--trace FILE]
 *            [--course FILE] [--set key=value]... [--alat A] [--abrake A] [--vmax V]
 *
 * Default: one evaluation run on the default segment. --train N runs N training episodes.
 * --trace writes the first episode as a ghost trajectory (JSON, version 1).
 */
#include <time.h>
#include "fs_driver.h"

static int set_field(FseConfig *cfg, const char *kv) {
    const char *eq = strchr(kv, '=');
    if (!eq) return 0;
    size_t len = (size_t)(eq - kv);
    double val = atof(eq + 1);
#define FSE_SET(T, n, d) if (strlen(#n) == len && !strncmp(kv, #n, len)) { cfg->n = (T)val; return 1; }
    FS_CONFIG_FIELDS(FSE_SET)
#undef FSE_SET
    return 0;
}

static void random_act(FseEnv *e, unsigned int *rng, int *act) {
    static const int sizes[FSE_NUM_HEADS] = FSE_HEAD_SIZES;
    unsigned char m[FSE_NUM_CLASSES];
    fse_mask(e, m);
    int off = 0;
    for (int h = 0; h < FSE_NUM_HEADS; h++) {
        int legal[4], n = 0;
        for (int i = 0; i < sizes[h]; i++) if (m[off + i]) legal[n++] = i;
        *rng = *rng * 1664525u + 1013904223u;
        act[h] = legal[(*rng >> 8) % n];
        off += sizes[h];
    }
}

int main(int argc, char **argv) {
    FseConfig cfg = fse_default_config();
    cfg.eval_mode = 1;
    int episodes = 1, random_policy = 0;
    unsigned int seed = 0;
    const char *trace = NULL, *course = NULL;
    double alat = FSD_A_LAT, abrake = FSD_A_BRAKE, vmax = FSD_VMAX;
    for (int i = 1; i < argc; i++) {
        const char *k = argv[i], *v = i + 1 < argc ? argv[i + 1] : NULL;
        if (!v) { fprintf(stderr, "missing value for %s\n", k); return 2; }
        i++;
        if (!strcmp(k, "--policy")) random_policy = !strcmp(v, "random");
        else if (!strcmp(k, "--train")) { cfg.eval_mode = 0; episodes = atoi(v); }
        else if (!strcmp(k, "--episodes")) episodes = atoi(v);
        else if (!strcmp(k, "--seed")) seed = (unsigned)atoi(v);
        else if (!strcmp(k, "--trace")) trace = v;
        else if (!strcmp(k, "--course")) course = v;
        else if (!strcmp(k, "--alat")) alat = atof(v);
        else if (!strcmp(k, "--abrake")) abrake = atof(v);
        else if (!strcmp(k, "--vmax")) vmax = atof(v);
        else if (!strcmp(k, "--set") && set_field(&cfg, v)) {}
        else { fprintf(stderr, "bad argument %s %s\n", k, v); return 2; }
    }
    FseTrack *t = fse_track_load(course);
    if (!t) return 1;
    FseEnv *e = (FseEnv *)calloc(1, sizeof(FseEnv));
    fse_init(e, t, &cfg, seed);
    FseDriver d = fse_driver_new(t, alat, abrake, vmax);
    unsigned int rng = seed * 7919u + 17u;
    float obs[FS_OBS_SIZE];

    double sum_ret = 0, sum_score = 0, sum_dist = 0, sum_t = 0, sum_shifts = 0, sum_lim = 0;
    double rmin = 1e9, rmax = -1e9, dmin = 1e9, dmax = -1e9;
    int counts[8] = {0};
    long steps = 0;
    clock_t c0 = clock();
    for (int ep = 0; ep < episodes; ep++) {
        fse_reset(e);
        fse_observe(e, obs);
        FILE *f = NULL;
        FseTrace tr = {0};
        if (trace && ep == 0) {
            f = fopen(trace, "w");
            if (!f) { perror(trace); return 1; }
            fse_trace_begin(&tr, f, e);
        }
        while (e->outcome == FSE_RUNNING) {
            int act[FSE_NUM_HEADS];
            if (random_policy) random_act(e, &rng, act);
            else fse_driver_act(&d, e, act);
            fse_trace_frame(&tr, e, fse_keys(e, act));
            float r = fse_step(e, act);
            fse_observe(e, obs);
            steps++;
            if (r < rmin) rmin = r;
            if (r > rmax) rmax = r;
            if (e->outcome == FSE_RUNNING) {
                if (r < dmin) dmin = r;
                if (r > dmax) dmax = r;
            }
        }
        if (f) { fse_trace_end(&tr, e); fclose(f); }
        double tm = e->tick * e->dt;
        counts[e->outcome]++;
        sum_ret += e->episode_return; sum_score += fse_score(e); sum_dist += e->s_prev - e->s0; sum_t += tm;
        sum_shifts += e->shifts; sum_lim += e->limiter_ticks;
        if (episodes <= 5)
            printf("episode %d: %s at s=%.1f t=%.1fs dist=%.1fm avg=%.2fm/s score=%.2f episode_return=%.2f (progress %.2f penalty %.2f terminal %.2f) shifts=%d\n",
                   ep, fse_outcome_names[e->outcome], e->s_prev, tm, e->s_prev - e->s0,
                   (e->s_prev - e->s0) / tm, fse_score(e), e->episode_return, e->r_progress, e->r_penalty, e->r_terminal, e->shifts);
    }
    double wall = (double)(clock() - c0) / CLOCKS_PER_SEC, n = episodes;
    printf("{\"policy\":\"%s\",\"episodes\":%d,\"score\":%.3f,\"episode_return\":%.3f,\"distance_m\":%.1f,\"time_s\":%.2f,"
           "\"shifts_per_min\":%.2f,\"limiter_frac\":%.4f,\"reward_min\":%.4f,\"reward_max\":%.4f,\"dense_reward_min\":%.4f,\"dense_reward_max\":%.4f,\"steps_per_s\":%.0f",
           random_policy ? "random" : "scripted", episodes, sum_score / n, sum_ret / n, sum_dist / n, sum_t / n,
           sum_shifts * 60 / sum_t, sum_lim / steps, rmin, rmax, dmin, dmax, steps / fmax(wall, 1e-9));
    for (int i = 1; i < 8; i++) printf(",\"%s\":%d", fse_outcome_names[i], counts[i]);
    printf("}\n");
    fse_driver_free(&d);
    free(e);
    fse_track_free(t);
    return 0;
}
