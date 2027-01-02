/* fs_physics.h - Flagstaff Road car physics (realism mode, manual gearbox).
 *
 * Standalone C99 port of components/flagstaff/{dynamics,powertrain,
 * shifting/manual,session,ground,survey,collisions}.ts.
 *
 * Units are SI (m, s, rad, N, N*m). Frame matches the game:
 *   y up. Forward = (sin(yaw), 0, -cos(yaw)). Right = (cos(yaw), 0, sin(yaw)).
 *   Positive yaw, steer, lateral offset and curvature turn/point RIGHT.
 *   Positive pitch raises the nose. Positive roll lowers the right side.
 *   s is chainage in metres along the centerline (the game's own s).
 *
 * Threading: an FsCourse is immutable after loading and may be shared by all
 * threads. Each FsCar is independent. Nothing allocates after fs_course_load.
 */
#ifndef FS_PHYSICS_H
#define FS_PHYSICS_H

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FS_API_VERSION 1

/* Double precision, as in the TypeScript. World coordinates reach 7500 m. */
typedef double fs_real;

/* Header-only by default, so a PufferLib env only has to #include this file.
 * Define FS_PHYSICS_SEPARATE to compile fs_physics.c as its own unit instead. */
#if defined(FS_PHYSICS_SEPARATE)
#define FS_API
#else
#define FS_API static inline
#endif

#define FS_HZ 240                 /* physics rate of the game */
#define FS_DT (1.0 / 240.0)
#define FS_START_S 120.152        /* start line */
#define FS_END_S 11948.146        /* finish line */
#define FS_ROAD_HALF_WIDTH 3.55   /* nominal half width of the main road */
#define FS_LANE_OFFSET 1.61       /* centre of the right lane; game spawn */
#define FS_DEEP_DEPARTURE 6.55    /* game offers a reset beyond this */
#define FS_HARD_IMPACT 3.5        /* m/s; game offers a reset at or above */
#define FS_CORRIDOR 25.0          /* nearest-road search radius */
#define FS_IDLE_RPM 850.0
#define FS_REDLINE_RPM 7000.0
#define FS_MAX_RPM 8200.0
#define FS_MAX_GEAR 6
#define FS_MASS 1705.0
#define FS_WHEELBASE 2.607
#define FS_CAR_HALF_WIDTH 0.86

/* ---- Inputs: bitmask of held keys. Any combination is legal. ---- */
enum {
    FS_KEY_W     = 1 << 0,  /* throttle (also drives backward in reverse) */
    FS_KEY_S     = 1 << 1,  /* brake */
    FS_KEY_A     = 1 << 2,  /* steer left; A+D cancels out */
    FS_KEY_D     = 1 << 3,  /* steer right */
    FS_KEY_SPACE = 1 << 4,  /* handbrake */
    FS_KEY_LEFT  = 1 << 5,  /* shift down one gear */
    FS_KEY_RIGHT = 1 << 6   /* shift up one gear */
};

enum { FS_ASPHALT = 0, FS_GRAVEL = 1, FS_SNOW = 2, FS_DIRT = 3 };

/* ---- Course ---- */
typedef struct FsCourse FsCourse;

typedef struct {
    fs_real s;           /* chainage of this sample (clamped to the survey) */
    fs_real x, y, z;     /* centerline position */
    fs_real dx, dz;      /* horizontal unit tangent */
    fs_real heading;     /* yaw of the tangent, in [-pi, pi] */
    fs_real grade;       /* rise/run along +s */
    fs_real curvature;   /* 1/m, positive = right turn */
    fs_real width;       /* full drivable width of the main road (7.1 m) */
    fs_real half_width;  /* 3.55 m */
    fs_real snow;        /* 0..1 mean snow in the right-lane wheel tracks */
    fs_real gravel;      /* 0..1 mean gravel in the same tracks */
} FsRoadSample;

typedef struct {
    int found;           /* 0 if farther than FS_CORRIDOR from the centerline */
    fs_real s;           /* chainage of the nearest centerline point */
    fs_real y;           /* centerline height there */
    fs_real distance;    /* unsigned horizontal distance */
    fs_real lateral;     /* signed distance, right positive */
} FsProjection;

typedef struct {
    fs_real height, slope_x, slope_z;  /* slope = dy/dx, dy/dz */
    fs_real snow, gravel;              /* 0..1 */
    int surface;                       /* FS_ASPHALT..FS_DIRT */
    int on_road;
} FsGround;

/* Loads the exported course file (course.bin). NULL on failure. */
FS_API FsCourse *fs_course_load(const char *path);
/* Same, from bytes already in memory. The bytes are copied. */
FS_API FsCourse *fs_course_from_memory(const void *data, unsigned long size);
FS_API void fs_course_free(FsCourse *course);

FS_API fs_real fs_course_length(const FsCourse *course);   /* full survey length */
FS_API fs_real fs_course_progress(fs_real s);              /* 0 at start, 1 at finish */
FS_API void fs_course_sample(const FsCourse *course, fs_real s, FsRoadSample *out);
/* Fills out[i] for s + offsets[i]. */
FS_API void fs_course_lookahead(const FsCourse *course, fs_real s,
                         const fs_real *offsets, int n, FsRoadSample *out);
/* Returns out->found. */
FS_API int fs_course_project(const FsCourse *course, fs_real x, fs_real z, FsProjection *out);
FS_API void fs_course_ground(const FsCourse *course, fs_real x, fs_real z, FsGround *out);
/* Signed smallest difference a - b, in [-pi, pi]. */
FS_API fs_real fs_wrap_angle(fs_real a);

/* ---- Car ---- */
typedef struct {
    fs_real steer;        /* rad */
    fs_real omega;        /* rad/s, positive rolling forward */
    fs_real spin;         /* accumulated rad */
    fs_real travel;       /* suspension compression, m */
    fs_real load;         /* N */
    fs_real fx, fy;       /* tire force in wheel axes, forward and right */
    fs_real slip_ratio, slip_angle;
    fs_real grip;         /* peak friction coefficient */
    fs_real snow, gravel;
    int surface;
    int on_road;
} FsWheel;

/* Private solver state. */
typedef struct {
    double hub, hub_speed, x, z, height, road_speed, susp, vert, relief, stx, sty;
    double sliding, rolling, loose, peak_x, peak_y, lat_grip, bent, tu, tv;
    FsGround g;
} FsCorner;
typedef struct { double x, y, z, nx, nz, width, energy, depth, start, target, time, dur; int side; } FsDent;
typedef struct { int i, j; double h; } FsTCache;
typedef struct {
    double rack, counter, shift, free_omega, cut, limiting;
    int down, forced, grace;
    FsCorner c[4];
    double clock;
    int n_dents;
    FsDent dents[10];
    FsTCache tc[64];
} FsPrivate;

typedef struct {
    /* Pose and velocity, world frame. */
    fs_real x, y, z;
    fs_real vx, vy, vz;
    fs_real yaw;          /* continuous, not wrapped */
    fs_real pitch, roll;
    fs_real yaw_rate, pitch_rate, roll_rate;

    /* Derived, body frame. */
    fs_real speed;        /* horizontal speed */
    fs_real v_forward;    /* signed */
    fs_real v_lateral;    /* right positive */
    fs_real a_forward, a_lateral;  /* mean over the last fs_car_step call */
    fs_real slip;         /* body slip angle atan2(v_lateral, |v_forward|) */

    /* Drivetrain and controls. */
    int gear;             /* -1 reverse, 1..6 */
    int prev_gear;
    int shifting;         /* 1 while a shift is in progress */
    int limiter;          /* on the rev limiter or over-revving */
    int shift_result;     /* last call: 0 none, 1 accepted, -1 refused */
    fs_real rpm, boost;   /* boost in bar */
    fs_real shift_progress;
    fs_real throttle;     /* effective throttle after shifts and limiter */
    fs_real clutch_torque;
    fs_real brake;        /* pedal 0..1 (ramped) */
    fs_real handbrake;    /* cable 0..1 (ramped) */
    fs_real steer;        /* ramped key input -1..1 */
    fs_real steer_angle;  /* rad */

    FsWheel wheels[4];    /* FL, FR, RL, RR */

    /* Position on the course. */
    fs_real s;            /* keeps its last value when lost */
    fs_real progress;     /* 0..1 between start and finish */
    fs_real ds;           /* change in s over the last call */
    fs_real lateral;      /* right positive */
    fs_real heading_error;/* wrap(yaw - road heading), right positive */
    int road_wheels;      /* 0..4 */
    int lost;             /* farther than FS_CORRIDOR from the centerline */
    FsRoadSample road;    /* centerline sample at s */

    /* Events. */
    fs_real impact;       /* largest collision impulse/mass in the last call, m/s */
    fs_real offroad_time; /* continuous seconds with no wheel on the road */
    int crashed;          /* game's "offer reset" rule; sticky until reset */
    int parked;           /* held at spawn until the first input */
    long ticks;           /* physics ticks since reset */

    fs_real damage;       /* worst wheel damage 0..1; >= 0.5 counts as a crash */

    /* Private solver state. Do not touch; copy the whole struct to snapshot. */
    const FsCourse *course;
    fs_real wetness;
    FsPrivate priv;
} FsCar;

typedef struct {
    fs_real s;            /* clamped to [FS_START_S, FS_END_S] */
    fs_real lateral;      /* FS_LANE_OFFSET for the game spawn */
    fs_real yaw_offset;   /* added to the road heading */
    fs_real speed;        /* initial forward speed; gear is chosen to suit */
    fs_real wetness;      /* 0 dry (game default) .. 1 */
    int gear;             /* 0 = automatic choice, else 1..6 */
    int park;             /* 1 = hold still until first input, as the game does */
} FsSpawn;

/* Game spawn at s: right lane, at rest, parked. */
FS_API FsSpawn fs_spawn_default(fs_real s);
FS_API void fs_car_reset(FsCar *car, const FsCourse *course, const FsSpawn *spawn);
/* Free placement in world coordinates. */
FS_API void fs_car_reset_at(FsCar *car, const FsCourse *course, fs_real x, fs_real z,
                     fs_real yaw, fs_real speed);

/* Applies at most one shift (if FS_KEY_LEFT or FS_KEY_RIGHT is set), then
 * advances `substeps` ticks of FS_DT holding the other keys.
 * substeps = 12 gives a 20 Hz control rate. */
FS_API void fs_car_step(FsCar *car, unsigned keys, int substeps);

/* Car-to-car contact, an addition with no counterpart in the game.
 * Contact never sets `impact` or `crashed` and causes no damage. */
typedef struct {
    int touching;
    fs_real impact;          /* velocity change given to car a, m/s */
    fs_real closing;         /* closing speed along the normal, m/s */
    fs_real nx, nz;          /* contact normal, from a to b */
    fs_real a_push, b_push;  /* each car's own speed toward the other */
} FsPairHit;
enum { FS_PAIR_SOLO = 0, FS_PAIR_BOTH = 1, FS_PAIR_KINEMATIC = 2 };
/* Resolves overlap between two cars; returns hit->impact. fixed_b: b is immovable. */
FS_API double fs_pair_collide(FsCar *a, FsCar *b, int fixed_b, FsPairHit *hit);
/* Steps two cars together. KINEMATIC moves b along its velocity, immovable. */
FS_API void fs_pair_step(FsCar *a, unsigned keys_a, FsCar *b, unsigned keys_b,
                         int mode, int substeps, FsPairHit *hit);

/* Explicit shift, dir = +1 or -1. Returns 1 if accepted, 0 if refused. */
FS_API int fs_car_shift(FsCar *car, int dir);
FS_API int fs_car_can_shift(const FsCar *car, int dir);
/* Engine rpm in `gear` at the current road speed. */
FS_API fs_real fs_car_rpm_in_gear(const FsCar *car, int gear);

/* Lookahead sample expressed in the car frame. */
typedef struct {
    FsRoadSample road;
    fs_real forward, right;  /* centerline point relative to the car */
    fs_real rel_heading;     /* wrap(road heading - yaw) */
} FsLookahead;
FS_API void fs_car_lookahead(const FsCar *car, const fs_real *offsets, int n, FsLookahead *out);

#ifndef FS_PHYSICS_SEPARATE
#include "fs_course_impl.h"
#include "fs_car_impl.h"
#endif

#ifdef __cplusplus
}
#endif
#endif
