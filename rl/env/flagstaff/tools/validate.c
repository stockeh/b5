/* Replay traces recorded from the TypeScript physics (tools/record.mjs).
 * validate course.bin traces.bin [errors.csv] */
#include "../fs_physics.h"

static double *slurp(const char *p) {
    FILE *f = fopen(p, "rb");
    if (!f) { perror(p); exit(2); }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    double *d = (double *)malloc(n);
    if (fread(d, 1, n, f) != (size_t)n) exit(2);
    fclose(f); return d;
}

int main(int argc, char **argv) {
    FsCourse *C = fs_course_load(argc > 1 ? argv[1] : "course.bin");
    if (!C) { fprintf(stderr, "cannot load course\n"); return 2; }
    double *d = slurp(argc > 2 ? argv[2] : "tools/traces.bin");
    FILE *csv = argc > 3 ? fopen(argv[3], "w") : NULL;
    if (csv) fprintf(csv, "case,t,pos_err,speed_ts,speed_c,rpm_ts,rpm_c\n");
    int nc = (int)d[0], np = (int)d[1], fail = 0;
    double *q = d + 2;
    double worst_clean = 0, sum_clean = 0; int n_clean = 0;
    printf("%-14s %5s %10s %10s %10s %10s %9s %9s %5s %5s\n", "case", "sec", "pos@5s", "pos_max", "pos_end", "yaw_max", "v_max", "rpm_max", "gear!", "crsh!");
    for (int c = 0; c < nc; c++) {
        char name[17] = {0}; memcpy(name, q, 16);
        FsSpawn sp = fs_spawn_default(q[2]);
        sp.speed = q[3]; sp.wetness = q[4]; sp.park = q[3] == 0;
        int n = (int)q[5]; q += 6;
        FsCar car; fs_car_reset(&car, C, &sp);
        double pm = 0, pe = 0, p5 = 0, ym = 0, vm = 0, rm = 0; int gm = 0, cm = 0, hit = 0; double p30 = 0;
        for (int i = 0; i < n; i++, q += 11) {
            fs_car_step(&car, (unsigned)q[0], 12);
            pe = hypot(car.x - q[1], car.z - q[3]);
            if (i == 99 || (n < 100 && i == n - 1)) p5 = pe;
            if (i < 600) p30 = fmax(p30, pe);
            pm = fmax(pm, pe); ym = fmax(ym, fabs(fs_wrap_angle(car.yaw - q[4])));
            vm = fmax(vm, fabs(car.speed - q[5])); rm = fmax(rm, fabs(car.rpm - q[6]));
            gm += car.gear != (int)q[7]; cm += car.crashed != (int)q[10];
            if (q[9] > 0 || q[10] > 0) hit = 1;
            if (csv) fprintf(csv, "%s,%.2f,%.3e,%.4f,%.4f,%.1f,%.1f\n", name, (i + 1) * 0.05, pe, q[5], car.speed, q[6], car.rpm);
        }
        printf("%-14s %5.1f %10.2e %10.2e %10.2e %10.2e %9.2e %9.2e %5d %5d%s\n", name, n * 0.05, p5, pm, pe, ym, vm, rm, gm, cm, hit ? "  (contact/offroad)" : "");
        /* Open-loop replays are chaotic over long horizons, so gate on 30 s. */
        if (!hit) {
            worst_clean = fmax(worst_clean, p30); sum_clean += p30; n_clean++;
            if (p30 > 0.05 || (gm && n <= 600)) fail = 1;
        } else if (cm > 2 || p5 > 1.0) fail = 1;
        if (n > 600) {
            /* Sensitivity of the model itself to a 0.1 micron nudge of the spawn. */
            FsCar a, b; fs_car_reset(&a, C, &sp); fs_car_reset(&b, C, &sp); b.x += 1e-7;
            double m = 0;
            for (int i = 0; i < n; i++) {
                unsigned k = (unsigned)q[(i - n) * 11];
                fs_car_step(&a, k, 12); fs_car_step(&b, k, 12);
                m = fmax(m, hypot(a.x - b.x, a.z - b.z));
            }
            printf("  (same C model, spawn nudged 0.1 micron: max divergence %.2e m)\n", m);
        }
    }
    printf("clean cases: %d, worst position error in first 30 s %.3g m, mean of per-case maxima %.3g m\n", n_clean, worst_clean, sum_clean / (n_clean ? n_clean : 1));
    double hm = 0, sm = 0, cm = 0, rm = 0; int bad = 0, miss = 0;
    for (int i = 0; i < np; i++, q += 11) {
        FsGround g; FsProjection r;
        fs_course_ground(C, q[0], q[1], &g);
        fs_course_project(C, q[0], q[1], &r);
        double e = fabs(g.height - q[2]);
        if (e > 1e-3) miss++;
        hm = fmax(hm, e);
        sm = fmax(sm, fmax(fabs(g.slope_x - q[3]), fabs(g.slope_z - q[4])));
        cm = fmax(cm, fmax(fabs(g.snow - q[5]), fabs(g.gravel - q[6])));
        bad += g.on_road != (int)q[7] || g.surface != (int)q[8];
        if (r.found != (q[9] >= 0)) bad++;
        else if (r.found) rm = fmax(rm, fmax(fabs(r.s - q[9]), fabs(r.lateral - q[10])));
    }
    printf("ground probes: %d, height err max %.3g m (%d > 1 mm), slope %.3g, cover %.3g, projection %.3g m, class mismatches %d\n", np, hm, miss, sm, cm, rm, bad);
    if (miss > np / 1000 || bad > np / 1000) fail = 1;
    if (csv) fclose(csv);
    fs_course_free(C); free(d);
    puts(fail ? "FAIL" : "PASS");
    return fail;
}
