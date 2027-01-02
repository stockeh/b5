/* fs_driver.h - Scripted baseline driver.
 *
 * Pure pursuit on the centerline, a speed target from the track profile and
 * the game's automatic shift schedule. It emits the same discrete actions as
 * a policy and obeys the same masks.
 */
#ifndef FS_DRIVER_H
#define FS_DRIVER_H

#include "flagstaff_spec.h"

typedef struct {
    float *vref;
    double lane;       /* lateral target, m */
    double look_base, look_gain;
    double gain;       /* understeer gradient, rad per m/s^2 */
    double lead;       /* seconds of speed preview */
    double gas_acc, brake_acc;
} FseDriver;

static inline FseDriver fse_driver_new(const FseTrack *t, double a_lat, double a_brake, double vmax) {
    FseDriver d;
    memset(&d, 0, sizeof(d));
    d.vref = (float *)calloc(t->n, sizeof(float));
    fse_speed_profile(t, a_lat, a_brake, vmax, d.vref);
    d.lane = 0.0;
    d.look_base = 3.0;
    d.look_gain = 0.35;
    d.gain = 0.007;
    d.lead = 0.3;
    return d;
}
#define FSD_A_LAT 5.5
#define FSD_A_BRAKE 4.5
#define FSD_VMAX 35
static inline FseDriver fse_driver_default(const FseTrack *t) { return fse_driver_new(t, FSD_A_LAT, FSD_A_BRAKE, FSD_VMAX); }
static inline void fse_driver_free(FseDriver *d) { free(d->vref); d->vref = NULL; }

static inline double fsd_blend(double v) {
    double r = fse_clamp((v - 7) / 6, 0, 1);
    return r * r * (3 - 2 * r);
}

/* Rack position after holding `in` for dt, following dynamics.ts. */
static inline double fsd_rack_after(double rack, double in, double v, double dt) {
    double b = fsd_blend(v);
    for (int i = 0; i < 6; i++) {
        int unwind = in == 0 || in * rack < 0;
        double defl = fabs(rack);
        double slow = unwind ? fmin(3, 2 + 2 * defl) : fmin(2.15, 1 + 2.8 * defl);
        double road = unwind ? (in != 0 ? 7 : 5) : 2.25 + 0.55 * fse_clamp((21 - v) / 7, 0, 1);
        double step = (slow + (road - slow) * b) * dt / 6;
        rack += fse_clamp(in - rack, -step, step);
    }
    return rack;
}

/* Chooses the steering key that brings the rack closest to the target angle. */
static inline int fsd_steer(const FsCar *c, double angle, double dt) {
    double v = c->speed, b = fsd_blend(v);
    double lock = 0.035 + 0.515 / (1 + pow(v / 11, 1.7));
    double target = fse_clamp(angle / lock, -1, 1);
    for (int i = 0; i < 3; i++) {
        double r4 = target * target * target * target;
        target = fse_clamp(angle / (lock * (1 - 0.14 * b * r4)), -1, 1);
    }
    static const double in[3] = {0, -1, 1};
    int best = 0;
    double err = 1e9;
    for (int i = 0; i < 3; i++) {
        double after = fsd_rack_after(c->steer, in[i], v, dt);
        double m = fabs(0.5 * (c->steer + after) - target);
        if (m < err) { err = m; best = i; }
    }
    return best;
}

static inline void fse_driver_act(FseDriver *d, const FseEnv *e, int *act) {
    const FsCar *c = &e->car;
    const FseTrack *t = e->track;
    double v = fmax(0, c->v_forward);

    /* Steering: pure pursuit from the rear axle. */
    double L = d->look_base + d->look_gain * v;
    double u = fse_clamp((c->s + L) / FSE_GRID, 0, t->n - 1.001);
    int i = (int)u;
    double f = u - i;
    double tx = t->x[i] + (t->x[i + 1] - t->x[i]) * f - t->dz[i] * d->lane;
    double tz = t->z[i] + (t->z[i + 1] - t->z[i]) * f + t->dx[i] * d->lane;
    double sn = sin(c->yaw), cs = cos(c->yaw);
    double px = tx - c->x, pz = tz - c->z;
    double fwd = px * sn - pz * cs + 0.6 * FS_WHEELBASE, right = px * cs + pz * sn;
    double kappa = 2 * right / fmax(1, fwd * fwd + right * right);
    double angle = atan(FS_WHEELBASE * kappa) + d->gain * v * v * kappa;
    act[FSE_STEER] = fsd_steer(c, angle, e->dt);

    /* Speed: duty-cycled gas and brake. */
    double target = fmin(fse_lerp(t, d->vref, c->s), fse_lerp(t, d->vref, c->s + d->lead * v));
    double err = target - v;
    double grade = fse_lerp(t, t->grade, c->s);
    double effort = 0.15 + 3.0 * grade + 0.5 * err; /* >0 gas duty, <0 brake duty */
    double slip = 0.25 * (c->wheels[0].slip_ratio + c->wheels[1].slip_ratio + c->wheels[2].slip_ratio + c->wheels[3].slip_ratio);
    if (effort > 0 && slip > 0.15 && v > 3) effort *= 0.3;
    act[FSE_PEDAL] = FSE_NONE;
    if (effort > 0) {
        d->gas_acc += fmin(1, effort);
        d->brake_acc = 0;
        if (d->gas_acc >= 0.5) { d->gas_acc -= 1; act[FSE_PEDAL] = FSE_GAS; }
    } else if (err < -0.5) {
        d->brake_acc += fmin(1, -effort);
        d->gas_acc = 0;
        if (d->brake_acc >= 0.5) { d->brake_acc -= 1; act[FSE_PEDAL] = FSE_BRAKE; }
    }

    act[FSE_HANDBRAKE] = 0;
    int sh = fse_auto_shift(c, err > 0.5, err < -0.5);
    act[FSE_SHIFT] = sh > 0 && e->can_up ? FSE_UP : sh < 0 && e->can_down ? FSE_DOWN : 0;
}

#endif
