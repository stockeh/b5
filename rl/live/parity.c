/* parity.c - Native reference for parity.mjs.
 *
 *   parity COURSE MODEL HIDDEN LAYERS SEED OUT [key=value]... [from=S] [steps=N]
 *     Records one episode. Per step: the 12 state values after the step
 *     (float64), 46 obs, 12 logits, 4 actions (float32), then 16 mask bytes.
 *   parity --compare FULL TRIMMED END_S
 *     Checks that a trimmed course answers like the full one up to END_S.
 */
#include "live.c"
#include <time.h>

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

static double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

static int compare(FsCourse *a, FsCourse *b, double end) {
    FseTrack *ta = fse_track_new(a), *tb = fse_track_new(b);
    long bad = 0, n = 0;
    for (int i = 0; i * FSE_GRID <= end + 200; i++)
        bad += ta->x[i] != tb->x[i] || ta->y[i] != tb->y[i] || ta->z[i] != tb->z[i] ||
               ta->heading[i] != tb->heading[i] || ta->tight[i] != tb->tight[i];
    for (double s = 0; s <= end + 10; s += 1.7) {
        FsRoadSample r;
        fs_course_sample(a, s, &r);
        for (double d = -12; d <= 12; d += 0.37) {
            double x = r.x - r.dz * d, z = r.z + r.dx * d;
            FsGround ga, gb;
            FsProjection pa, pb;
            fs_course_ground(a, x, z, &ga); fs_course_ground(b, x, z, &gb);
            fs_course_project(a, x, z, &pa); fs_course_project(b, x, z, &pb);
            bad += memcmp(&ga, &gb, sizeof ga) != 0 || pa.found != pb.found || pa.s != pb.s || pa.lateral != pb.lateral;
            n++;
        }
    }
    /* Every obstacle within reach of the driven stretch must survive. */
    long missing = 0;
    for (int i = 0, j = 0; i < a->n_obs; i++) {
        const FsObstacle *o = a->obs + i;
        if (j < b->n_obs && !memcmp(o, b->obs + j, sizeof *o)) { j++; continue; }
        for (int k = 0; k <= 10; k++) {
            FsProjection p;
            if (fs_course_project(a, o->x + o->dx * k / 10, o->z + o->dz * k / 10, &p) &&
                p.s <= end + 10 && p.distance - o->radius < 13) { missing++; break; }
        }
    }
    printf("trim check: %ld of %ld ground samples differ, %ld obstacles missing\n", bad, n, missing);
    return bad || missing;
}

int main(int argc, char **argv) {
    if (argc == 5 && !strcmp(argv[1], "--compare"))
        return compare(fs_course_load(argv[2]), fs_course_load(argv[3]), atof(argv[4]));
    if (argc < 7) { fprintf(stderr, "usage: parity COURSE MODEL HIDDEN LAYERS SEED OUT [key=value]...\n"); return 2; }
    double from = -1;
    int limit = 1 << 30;
    for (int i = 7; i < argc; i++) {
        char *eq = strchr(argv[i], '=');
        if (!eq) return 2;
        *eq = 0;
        if (!strcmp(argv[i], "from")) { from = atof(eq + 1); continue; }
        if (!strcmp(argv[i], "steps")) { limit = atoi(eq + 1); continue; }
        snprintf(live_key(), 64, "%s", argv[i]);
        if (!live_set(atof(eq + 1))) { fprintf(stderr, "unknown setting %s\n", argv[i]); return 2; }
    }
    int cs, ms;
    void *course = slurp(argv[1], &cs), *model = slurp(argv[2], &ms);
    if (live_init(course, cs, model, ms, atoi(argv[3]), atoi(argv[4]))) { fprintf(stderr, "init failed\n"); return 1; }
    live_reset((uint32_t)strtoul(argv[5], NULL, 10), from);
    FILE *out = fopen(argv[6], "wb");
    double infer = 0, step = 0, phys = 0;
    long ticks = 0;
    int out_code;
    do {
        unsigned char mask[16] = {0};
        memcpy(mask, live_mask(), FSE_NUM_CLASSES);
        float obs[FS_OBS_SIZE];
        memcpy(obs, live_obs, sizeof obs);
        double t0 = now_ms();
        live_infer();
        double t1 = now_ms();
        out_code = live_advance();
        double t2 = now_ms();
        infer += t1 - t0; step += t2 - t1;
        if (live_env.tick % 20 == 0) {
            t0 = now_ms();
            live_bench_physics(240);
            phys += now_ms() - t0;
            ticks += 240;
        }
        fwrite(live_out, 8, 12, out);
        fwrite(obs, 4, FS_OBS_SIZE, out);
        fwrite(live_logits(), 4, FSE_NUM_CLASSES + 1, out);
        fwrite(live_actions, 4, FSE_NUM_HEADS, out);
        fwrite(mask, 1, 16, out);
    } while (out_code == FSE_RUNNING && live_env.tick < limit);
    fclose(out);
    int n = live_env.tick;
    printf("{\"outcome\":\"%s\",\"time_s\":%.2f,\"episode_return\":%.4f,\"score\":%.4f,"
           "\"infer_ms\":%.4f,\"step_ms\":%.4f,\"physics_ms\":%.5f}\n",
           fse_outcome_names[out_code], live_out[LIVE_T], live_out[LIVE_RETURN], live_out[LIVE_SCORE],
           infer / n, step / n, ticks ? phys / ticks : 0);
    return 0;
}
