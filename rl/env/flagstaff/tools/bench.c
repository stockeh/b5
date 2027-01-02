/* Single-core throughput: replays the recorded traces at 20 Hz control.
 * bench course.bin traces.bin [seconds] */
#include "../fs_physics.h"
#include <time.h>

static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec * 1e-9; }

int main(int argc, char **argv) {
    double t0 = now();
    FsCourse *C = fs_course_load(argc > 1 ? argv[1] : "course.bin");
    if (!C) { fprintf(stderr, "cannot load course\n"); return 2; }
    double load = now() - t0;
    FILE *f = fopen(argc > 2 ? argv[2] : "tools/traces.bin", "rb");
    if (!f) { perror("traces"); return 2; }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    double *d = (double *)malloc(n);
    if (fread(d, 1, n, f) != (size_t)n) return 2;
    fclose(f);
    double budget = argc > 3 ? atof(argv[3]) : 3;
    static const double off[10] = {5, 10, 15, 20, 30, 40, 60, 85, 120, 170};
    printf("course load %.0f ms, sizeof(FsCar) %zu bytes\n", load * 1e3, sizeof(FsCar));
    double sink = 0;
    for (int mode = 0; mode < 2; mode++) {
        long steps = 0; FsCar car; FsLookahead la[10];
        t0 = now();
        while (now() - t0 < budget) {
            double *q = d + 2;
            for (int c = 0; c < (int)d[0]; c++) {
                FsSpawn sp = fs_spawn_default(q[2]);
                sp.speed = q[3]; sp.wetness = q[4]; sp.park = 0;
                int m = (int)q[5]; q += 6;
                fs_car_reset(&car, C, &sp);
                for (int i = 0; i < m; i++, q += 11) {
                    fs_car_step(&car, (unsigned)q[0], 12);
                    if (mode) { fs_car_lookahead(&car, off, 10, la); sink += la[9].forward; }
                    steps++;
                }
                sink += car.x;
            }
        }
        double el = now() - t0;
        printf("%-28s %9.0f control steps/s (20 Hz)  %10.0f physics ticks/s  %6.0fx real time\n",
               mode ? "physics + 10 lookaheads" : "physics only", steps / el, steps * 12 / el, steps / el / 20);
    }
    fs_course_free(C); free(d);
    return sink == 12345.678;
}
