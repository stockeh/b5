/* Vehicle dynamics, manual powertrain, collisions and session rules.
 * Port of dynamics.ts, powertrain.ts, shifting/manual.ts, collisions.ts,
 * damage.ts and session.ts (realism mode, manual gearbox). */
#ifndef FS_CAR_IMPL_H
#define FS_CAR_IMPL_H

#define FS_G 9.81
#define FS_H 0.485
#define FS_FF 0.60
#define FS_WB 2.607
#define FS_TF 1.498
#define FS_TR 1.490
#define FS_R 0.315
#define FS_IY 2850.0
#define FS_IP 2680.0
#define FS_IR 660.0
#define FS_SPRUNG (1705.0 - 2 * (43 + 39))
#define FS_WI 1.55
#define FS_RPM (30 / FS_PI)
#define FS_IDLE 850.0
#define FS_RED 7000.0
#define FS_CUT 7100.0
#define FS_EI 0.21
#define FS_EFF 0.85
#define FS_SEL 0.18
#define FS_CLU 0.13
#define FS_SHIFT (0.18 + 0.13)
#define FS_FINAL (37.0 / 9)
#define FS_REV (-38.0 / 11)

static const double fs_ratios[6] = {28.0 / 8, 34.0 / 18, 32.0 / 26, 29.0 / 30, 29.0 / 36, 26.0 / 38};
static const double fs_upshift[6] = {6870, 6410, 5950, 5840, 5800, 1e300};
static const double fs_torque[26] = {105, 121, 136, 150, 166, 187, 223, 280, 351, 415, 464, 483, 476,
    468, 460, 450, 435, 421, 413, 395, 366, 340, 318, 291, 268, 245};
static const double fs_press[26] = {0, 0.01, 0.04, 0.08, 0.13, 0.22, 0.39, 0.62, 0.93, 1.18, 1.37, 1.45, 1.44,
    1.43, 1.42, 1.41, 1.39, 1.37, 1.35, 1.32, 1.28, 1.23, 1.17, 1.1, 1.02, 0.95};

static const double fs_fwd[4] = {FS_WB * (1 - FS_FF), FS_WB * (1 - FS_FF), FS_WB * (0 - FS_FF), FS_WB * (0 - FS_FF)};
static const double fs_rgt[4] = {-0.5 * FS_TF, 0.5 * FS_TF, -0.5 * FS_TR, 0.5 * FS_TR};
#define FS_LOAD_F (FS_MASS * FS_G * FS_FF / 2)
#define FS_LOAD_R (FS_MASS * FS_G * (1 - FS_FF) / 2)
static const double fs_load0[4] = {FS_LOAD_F, FS_LOAD_F, FS_LOAD_R, FS_LOAD_R};
static const double fs_kg[4] = {43, 43, 39, 39};

/* ---------- powertrain ---------- */
FS_FN double fs_interp(const double *v, double rpm) {
    double x = fs_min(25, fs_max(0, (rpm - 750) / 250));
    int i = (int)x; if (i > 24) i = 24;
    return v[i] + (v[i + 1] - v[i]) * (x - i);
}
FS_FN void fs_drive_reset(FsCar *car, double omega, int gear) {
    FsPrivate *P = &car->priv;
    int g = 0;
    double road = omega * FS_FINAL * FS_RPM;
    while (road * fs_ratios[g] >= fs_upshift[g]) g++;
    if (gear >= 1 && gear <= 6) g = gear - 1;
    car->gear = car->prev_gear = g + 1;
    car->rpm = fs_max(FS_IDLE, road * fs_ratios[g]);
    P->free_omega = omega;
    car->boost = P->shift = car->throttle = car->clutch_torque = P->cut = P->limiting = 0;
    P->down = P->forced = 0;
    car->shift_progress = 1; car->shifting = car->limiter = 0;
}
FS_FN double fs_forward(const FsCar *car) { return car->vx * sin(car->yaw) - car->vz * cos(car->yaw); }

FS_FN int fs_next_gear(int g, int dir) {
    int n = g + dir;
    if (n == 0) return dir;
    return (n < -1 || n > 6) ? g : n;
}
FS_FN double fs_next_rpm(int to, double fwd) {
    return to > 0 ? fs_max(0, fwd / FS_R) * FS_RPM * FS_FINAL * fs_ratios[to - 1] : 0;
}
FS_FN int fs_can(int g, int n, double fwd, double rpm) {
    if (n == g) return 0;
    if (n < 0 || g < 0) return fabs(fwd) <= 5 * 0.44704;
    return n > g || rpm <= 11000;
}
FS_API int fs_car_can_shift(const FsCar *car, int dir) {
    if (dir != 1 && dir != -1) return 0;
    double f = fs_forward(car);
    int n = fs_next_gear(car->gear, dir);
    return fs_can(car->gear, n, f, fs_next_rpm(n, f));
}
FS_API fs_real fs_car_rpm_in_gear(const FsCar *car, int gear) {
    double f = fs_forward(car);
    if (gear == -1) return fs_max(0, f / FS_R * FS_RPM * FS_FINAL * FS_REV);
    return gear >= 1 && gear <= 6 ? fs_next_rpm(gear, f) : 0;
}
FS_API int fs_car_shift(FsCar *car, int dir) {
    if (dir != 1 && dir != -1) return 0;
    FsPrivate *P = &car->priv;
    double f = fs_forward(car);
    int to = fs_next_gear(car->gear, dir);
    double nr = fs_next_rpm(to, f);
    if (!fs_can(car->gear, to, f, nr)) { car->shift_result = -1; return 0; }
    car->prev_gear = car->gear; car->gear = to;
    P->forced = dir < 0 && nr > FS_RED;
    P->down = dir < 0 && to > 0;
    P->shift = FS_SHIFT; P->cut = 0;
    car->shift_progress = 0; car->shifting = 1;
    car->parked = 0; car->shift_result = 1;
    return 1;
}

FS_FN void fs_drive_step(FsCar *car, double throttle, int handbrake, double *out) {
    const double dt = FS_DT;
    FsPrivate *P = &car->priv;
    FsWheel *w = car->wheels;
    double front = (w[0].omega + w[1].omega) / 2, rear = (w[2].omega + w[3].omega) / 2;
    double omega = (front + rear) / 2, rpm = car->rpm;
    P->shift = fs_max(0, P->shift - dt);
    double ratio = (car->gear < 0 ? FS_REV : fs_ratios[car->gear - 1]) * FS_FINAL;
    double target = omega * ratio * FS_RPM;
    double engage = fs_max(0, 1 - P->shift / FS_CLU);
    int blip = P->down && P->shift > FS_CLU && rpm < target - 150 && !(P->forced && rpm > FS_RED - 300);
    if (P->cut > 0) P->cut = fs_max(rpm > FS_RED ? 0.01 : 0, P->cut - dt);
    else P->cut = rpm >= FS_CUT - 30 ? 0.07 : 0;
    double limiter = P->cut ? 0 : 1;
    P->limiting = ((P->cut && throttle > 0) || rpm > FS_CUT + 100) ? 0.2 : fs_max(0, P->limiting - dt);
    double pedal = limiter * (blip ? 1 : throttle * engage);

    double air = pow(1 - fs_max(0, car->y) / 44330, 5.256);
    double nominal = fs_interp(fs_press, rpm);
    double req = pedal * (nominal + fs_min(1 - air, 0.07 * nominal));
    double lag = req > car->boost ? (0.12 + fs_max(0, 4100 - rpm) * 0.00011) / air : 0.14;
    car->boost += (req - car->boost) * (1 - exp(-dt / lag));
    double avail = fs_interp(fs_torque, rpm) * 1.35581795 * (air + fs_min(car->boost, req)) / (1 + nominal);
    double drag = fs_unit((rpm - FS_IDLE) / 300) * (34 + rpm * 0.014 + fs_max(0, rpm - FS_CUT) * 0.16);
    double engine = pedal * avail - (1 - pedal) * drag;

    double launch = throttle * fs_sq(fs_max(0, rpm - FS_IDLE) / 1900);
    double rolling = (target - FS_IDLE - throttle * 750) / 700;
    double cap = 770 * engage * fs_min(1, fs_max(rolling, launch));
    if (handbrake) cap = 0;
    double slip = (rpm - target) / FS_RPM + (engine * dt) / FS_EI - (omega - P->free_omega) * ratio;
    double drive = slip >= 0 ? FS_EFF : 1 / FS_EFF;
    double inv = 1 / FS_EI + ratio * ratio * drive / (4 * FS_WI);
    double held = 0;
    for (int i = 0; i < 4; i++) held += w[i].load * w[i].grip * FS_R;
    double fl = fs_min(cap, fs_max(150, 1.05 * held / fabs(ratio * (1 / FS_EFF))));
    if (rpm > 7800) fl *= fs_unit((8200 - rpm) / 400);
    double clutch = fs_max(-fl, fs_min(cap, slip / (dt * inv)));
    car->throttle = pedal; car->clutch_torque = clutch;
    car->rpm = fs_max(FS_IDLE, rpm + ((engine - clutch) * dt * FS_RPM) / FS_EI);
    car->shift_progress = fs_min(1, (FS_SHIFT - P->shift) / FS_SEL);
    car->shifting = P->shift > 0;
    car->limiter = P->limiting > 0;

    double total = clutch * ratio * drive;
    P->free_omega = omega + (total * dt) / (4 * FS_WI);
    double half = fabs(total) / 2, lim = half / 3;
    double f = 2 * FS_R * fs_min(w[0].load * w[0].grip, w[1].load * w[1].grip);
    double r = 2 * FS_R * fs_min(w[2].load * w[2].grip, w[3].load * w[3].grip);
    double react = fs_sign(total) * (fs_min(f, half) - fs_min(r, half));
    double lock = ((rear - front) * FS_WI) / dt;
    double spare = fs_max(0, lim - fabs(lock));
    double bias = fs_clamp(lock, -lim, lim) + fs_clamp(react, -spare, spare);
    out[0] = out[1] = (total / 2 + bias) / 2;
    out[2] = out[3] = (total / 2 - bias) / 2;
}

/* ---------- tires ---------- */
FS_FN int fs_contact_surface(const FsGround *g) { return g->snow > 0.5 ? FS_SNOW : g->gravel > 0.5 ? FS_GRAVEL : g->surface; }

FS_FN double fs_friction(FsCorner *c, int front, double wet, double load, double speed) {
    const FsGround *g = &c->g;
    double packed = g->snow * 0.5, stones = (1 - g->snow) * g->gravel * 0.5;
    double dirt = g->surface == FS_DIRT ? (1 - g->snow) * (1 - g->gravel) : 0;
    double loose = dirt + stones, paved = 1 - loose - packed;
    double pave = 1.08 - wet * (0.23 + fs_min(0.24, speed * 0.006));
    double peak = pave * paved + (0.53 - wet * 0.13) * dirt + 0.56 * stones + 0.33 * packed;
    double dry = (1 - wet) * paved;
    c->loose = loose;
    c->sliding = 0.81 + 0.02 * loose - 0.12 * packed;
    c->lat_grip = 1 - (front ? 0.025 : 0.033) * dry - 0.125 * loose + 0.09 * packed;
    c->rolling = 0.013 * paved + 0.084 * dirt + 0.068 * stones + 0.052 * packed;
    c->peak_x = 0.133 + 0.09 * loose + 0.062 * packed;
    c->peak_y = 0.171 - (front ? 0.015 : 0.012) * dry + 0.11 * loose + 0.065 * packed;
    return peak * fs_clamp(1 - 0.09 * (load / 3700 - 1), 0.78, 1.07);
}
FS_FN double fs_brush(double x, double y, double sl) {
    double q = sqrt(x * x + y * y);
    return q < 1 ? 3 - 3 * q + q * q : (sl + (1 - sl) / (1 + 0.42 * fs_sq(q - 1))) / q;
}
FS_FN double fs_braked(double w, double a) { return w - fs_clamp(w, -a, a); }

typedef struct { double fr, ret, cap, tr, lx, ly, ax, sx, sy, lo, hi, sl, ipx, u, v; } FsTire;

FS_FN void fs_tire_prep(FsTire *T, const FsWheel *w, const FsCorner *c, double u, double v, double drive, double brake) {
    const double dt = FS_DT;
    double mu = w->grip;
    T->u = u; T->v = v;
    T->fr = w->omega + dt * drive / FS_WI; T->ret = dt * brake / FS_WI; T->cap = w->load * mu;
    double tr = fs_max(fabs(u), fs_max(fabs(v) * 0.5, fabs(w->omega) * FS_R * 0.5));
    double roll = fs_min(1, tr / 4), el = 0.014 * mu * (1 - roll);
    double lx = 0.2 * roll + el / c->peak_x, ly = 0.285 * roll + el / c->peak_y;
    double damp = 0.034 / (1 + 0.38 * tr);
    double ax = (dt + damp) / (lx + dt * tr), ay = (dt + damp) / (ly + dt * tr);
    T->tr = tr; T->lx = lx; T->ly = ly; T->ax = ax;
    T->sx = c->stx * (1 - tr * ax) - ax * u;
    T->sy = (c->sty * (1 - tr * ay) - ay * v) / c->peak_y;
    T->lo = -T->cap; T->hi = T->cap; T->sl = c->sliding; T->ipx = 1 / c->peak_x;
}

/* Implicit wheel solve by bisection. The four independent searches run in
 * lockstep so the CPU can overlap them. */
FS_FN void fs_tire_solve(FsTire *T) {
    const double react = FS_DT * FS_R / FS_WI;
    double lo[4], hi[4], g[4], o[4], fr[4], ret[4], cap[4], sy2[4], sl[4];
    int done[4];
    for (int i = 0; i < 4; i++) {
        lo[i] = T[i].lo; hi[i] = T[i].hi; fr[i] = T[i].fr; ret[i] = T[i].ret; cap[i] = T[i].cap;
        sy2[i] = T[i].sy * T[i].sy; sl[i] = T[i].sl; done[i] = 0;
        o[i] = T[i].sx * T[i].ipx; g[i] = T[i].ax * FS_R * T[i].ipx;
    }
    for (int k = 0; k < 13; k++) {
        for (int i = 0; i < 4; i++) {
            double fx = (lo[i] + hi[i]) * 0.5;
            double om = fr[i] - react * fx;
            om -= fs_max(-ret[i], fs_min(om, ret[i]));
            double x = o[i] + g[i] * om;
            double q = sqrt(x * x + sy2[i]);
            double b1 = 3 - 3 * q + q * q;
            double b2 = (sl[i] + (1 - sl[i]) / (1 + 0.42 * (q - 1) * (q - 1))) / q;
            double res = cap[i] * x * (q < 1 ? b1 : b2) - fx;
            double nl = res > 0 ? fx : lo[i], nh = res > 0 ? hi[i] : fx;
            int stop = fabs(res) < 0.0001;
            if (stop) nl = nh = fx;
            if (!done[i]) { lo[i] = nl; hi[i] = nh; }
            done[i] |= stop;
        }
    }
    for (int i = 0; i < 4; i++) { T[i].lo = lo[i]; T[i].hi = hi[i]; }
}

FS_FN void fs_tire_finish(const FsTire *T, FsWheel *w, FsCorner *c, int front) {
    const double dt = FS_DT, react = FS_DT * FS_R / FS_WI;
    double lo = T->lo, hi = T->hi, fr = T->fr, ret = T->ret, cap = T->cap, sy = T->sy, u = T->u, v = T->v, tr = T->tr;
    double trial = fs_braked(fr - react * ((lo + hi) / 2), ret);
    double x = (T->sx + T->ax * FS_R * trial) / c->peak_x;
    double scale = cap * fs_brush(x, sy, c->sliding);
    w->fx = fs_clamp(scale * x, lo, hi);
    double bal = front ? -fs_clamp((fabs(sy) - 1) * 2.5, 0, 1) : fs_min(1, sy * sy);
    w->fy = scale * c->lat_grip * sy * (1 + 0.12 * bal);
    w->omega = fs_braked(fr - react * w->fx, ret);
    w->spin += w->omega * dt;
    double slip = w->omega * FS_R - u;
    w->slip_ratio = slip / fs_max(fabs(u), 0.5);
    c->tu = u; c->tv = v;
    c->stx = cap ? (T->lx * c->stx + dt * slip) / (T->lx + dt * tr) : 0;
    c->sty = cap ? (T->ly * c->sty - dt * v) / (T->ly + dt * tr) : 0;
    if (tr < 6) {
        double lim = 0.86 + 0.4 * tr * tr, mag = fs_hyp(c->stx / c->peak_x, c->sty / c->peak_y);
        if (mag > lim) { c->stx *= lim / mag; c->sty *= lim / mag; }
    }
}

/* ---------- damage ---------- */
enum { FS_FRONT, FS_REAR, FS_LEFT, FS_RIGHT };
static const double fs_crush[3][3][3] = {
    {{.10, 55, 205}, {.43, 255, 485}, {.42, 530, 1500}},
    {{.09, 48, 180}, {.38, 220, 440}, {.38, 485, 1400}},
    {{.08, 50, 170}, {.20, 260, 650}, {.20, 720, 1900}}};

FS_FN double fs_crush_depth(const FsDent *h, double energy) {
    int end = h->side <= FS_REAR;
    const double (*cv)[3] = fs_crush[end ? h->side : 2];
    double res;
    if (end) {
        double mounts = fs_unit(1 - (fabs(h->z + .49) - h->width / 2) / .54) + fs_unit(1 - (fabs(h->z - .49) - h->width / 2) / .54);
        double al = fs_unit(1 - fabs(h->y - .43) / .32);
        res = (.48 + .26 * mounts) * (.78 + .22 * al);
    } else res = .68 + .32 * fs_unit(h->width / 1.5);
    double work = energy / 1000 / res - (end ? 1.1 : .65), depth = 0;
    for (int i = 0; i < 3; i++) {
        double st = cv[i][0], a = cv[i][1], b = cv[i][2];
        if (work <= 0) break;
        double area = st * (a + b) / 2;
        if (work < area) {
            double k = (b - a) / st;
            return depth + 2 * work / (a + sqrt(a * a + 2 * k * work));
        }
        depth += st; work -= area;
    }
    return depth;
}
FS_FN void fs_record_hit(FsPrivate *P, FsDent *n, double speed) {
    int end = n->side <= FS_REAR;
    FsDent *h = NULL;
    for (int i = 0; i < P->n_dents; i++) {
        FsDent *d = P->dents + i;
        if (d->side == n->side && fabs(end ? d->z - n->z : d->x - n->x) < .22 && fabs(d->width - n->width) < .5) { h = d; break; }
    }
    double energy = (h ? h->energy : 0) + n->energy, start = h ? h->depth : 0;
    double target = fs_crush_depth(n, energy);
    if (target <= start + .001) return;
    if (!h && P->n_dents >= 10) {
        int m = 0;
        for (int i = 1; i < 10; i++) if (P->dents[i].target < P->dents[m].target) m = i;
        if (P->dents[m].target >= target) return;
        memmove(P->dents + m, P->dents + m + 1, sizeof(FsDent) * (9 - m));
        P->n_dents--;
    }
    n->time = P->clock; n->energy = energy; n->depth = n->start = start; n->target = target;
    if (h) { n->x = h->x; n->z = h->z; }
    n->dur = fs_max(.025, fs_min(.115, 2 * (target - start) / speed));
    if (h) *h = *n; else P->dents[P->n_dents++] = *n;
}
FS_FN void fs_advance_crush(FsCar *car) {
    FsPrivate *P = &car->priv;
    P->clock += FS_DT;
    for (int k = 0; k < P->n_dents; k++) {
        FsDent *h = P->dents + k;
        if (h->depth >= h->target) continue;
        double t = fs_unit((P->clock - h->time) / h->dur);
        double depth = t == 1 ? h->target : h->start + (h->target - h->start) * t * (2 - t);
        double d = depth - h->depth, s = sin(car->yaw), c = cos(car->yaw);
        car->x += d * (h->nx * s + h->nz * c);
        car->z += d * (-h->nx * c + h->nz * s);
        h->depth = depth;
        int end = h->side <= FS_REAR;
        for (int i = 0; i < 4; i++) {
            double x = i < 2 ? -1.35 : 1.26, z = i % 2 ? -.735 : .735;
            if (end ? h->x * x <= 0 : h->z * z <= 0) continue;
            double gap = (end ? fabs(h->z - z) : fabs(h->x - x)) - h->width / 2;
            double reach = fs_unit(1 - gap / (end ? .48 : .54)), shear = fs_unit(1 - h->width / 1.65);
            double on = end ? (i < 2 ? .34 : .43) - .12 * shear : .055;
            double fail = end ? (i < 2 ? .94 : .84) - .33 * shear : .36 - .13 * shear;
            P->c[i].bent = fs_max(P->c[i].bent, fs_unit((depth * reach - on) / (fail - on)));
            car->damage = fs_max(car->damage, P->c[i].bent);
        }
    }
}

/* ---------- collisions ---------- */
#define FS_CG (1.35 - (1 - FS_FF) * FS_WB)
#define FS_CORNER 0.36
#define FS_NOSE (2.24 - FS_CG - FS_CORNER)
#define FS_TAIL (-2.25 - FS_CG + FS_CORNER)
#define FS_HALF (0.86 - FS_CORNER)

typedef struct {
    FsCar *car;
    double s, c, pitch, roll, depth, nf, nr, f, r, h, fric, low, high, diam;
} FsCol;

FS_FN void fs_contact(FsCol *k, const FsObstacle *o, double t, double x, double z) {
    FsCar *b = k->car;
    double nose = FS_NOSE, tail = FS_TAIL, left = -FS_HALF, right = FS_HALF;
    for (int i = 0; i < b->priv.n_dents; i++) {
        const FsDent *h = b->priv.dents + i;
        double gap = (h->side <= FS_REAR ? fabs(z + h->z) : fabs(x + FS_CG + h->x)) - h->width / 2;
        double set = h->depth * fs_clamp(1 - gap / .45, 0, 1);
        switch (h->side) {
        case FS_FRONT: nose = fs_min(nose, FS_NOSE - set); break;
        case FS_REAR: tail = fs_max(tail, FS_TAIL + set); break;
        case FS_LEFT: left = fs_max(left, set - FS_HALF); break;
        default: right = fs_min(right, FS_HALF - set);
        }
    }
    double df = fs_clamp(x, tail, nose) - x, dr = fs_clamp(z, left, right) - z;
    double sum = o->radius + FS_CORNER, d2 = df * df + dr * dr;
    if (d2 >= sum * sum) return;
    double d = sqrt(d2);
    if (d > 1e-8) { df /= d; dr /= d; }
    else {
        double gap = fs_min(fs_min(nose - x, x - tail), fs_min(right - z, z - left));
        d = -gap;
        if (gap == nose - x) df = -1; else if (gap == x - tail) df = 1; else dr = gap == z - left ? 1 : -1;
    }
    if (sum - d < k->depth - 0.003) return;
    double fwd = x + df * (d - FS_CORNER), rgt = z + dr * (d - FS_CORNER);
    double ground = b->y + k->pitch * fwd - k->roll * rgt;
    double bot = o->y + t * o->dy, top = bot + o->height;
    double roof = fabs(fwd + FS_CG) > 1.3 ? 0.75 : 1.38;
    if (top < ground + 0.14 || bot > ground + roof) return;
    double lat = fabs(df) >= fabs(dr) ? rgt : fwd;
    if (k->depth && sum - d <= k->depth + 0.003 && k->nf * df + k->nr * dr > 0.9999) {
        k->low = fs_min(k->low, lat); k->high = fs_max(k->high, lat);
        double a = k->f * k->nr - k->r * k->nf, bb = fwd * k->nr - rgt * k->nf;
        double q = a == bb ? 0 : fs_clamp(a / (a - bb), 0, 1);
        k->f += q * (fwd - k->f); k->r += q * (rgt - k->r);
        k->depth = fs_max(k->depth, sum - d);
        return;
    }
    if (sum - d <= k->depth) return;
    k->depth = sum - d; k->low = k->high = lat; k->diam = 2 * o->radius;
    k->nf = df; k->nr = dr; k->f = fwd; k->r = rgt;
    k->h = fs_clamp(ground + 0.43, bot, top) - ground - FS_H;
    k->fric = o->friction;
}

FS_FN double fs_impulse(FsCol *k, double u, double v, int tangent, double limit) {
    FsCar *b = k->car;
    double x = u * k->s + v * k->c, z = -u * k->c + v * k->s;
    double yaw = k->f * v - k->r * u, pitch = -u * k->h, roll = v * k->h;
    double sp = b->vx * x + b->vz * z + yaw * b->yaw_rate + pitch * b->pitch_rate + roll * b->roll_rate;
    double inv = 1 / FS_MASS + yaw * yaw / FS_IY + pitch * pitch / FS_IP + roll * roll / FS_IR;
    double j = tangent ? fs_clamp(-sp / inv, -limit, limit) : fs_max(0, -sp * (sp < -1.5 ? 1.09 : 1) / inv);
    if (!tangent && sp < -1.2) {
        int end = fabs(u) >= fabs(v);
        double mid = (k->low + k->high) / 2;
        FsDent h; memset(&h, 0, sizeof h);
        h.side = end ? (u < 0 ? FS_FRONT : FS_REAR) : (v < 0 ? FS_RIGHT : FS_LEFT);
        h.x = -(end ? k->f : mid) - FS_CG; h.y = k->h + FS_H; h.z = -(end ? mid : k->r);
        h.nx = -u; h.nz = -v;
        h.width = k->high - k->low > .01 ? k->high - k->low : fs_clamp(k->diam, .1, .65);
        h.energy = j * (-sp - .5 * j * inv);
        fs_record_hit(&b->priv, &h, -sp);
    }
    b->vx += x * j / FS_MASS; b->vz += z * j / FS_MASS;
    b->yaw_rate += yaw * j / FS_IY; b->pitch_rate += pitch * j / FS_IP; b->roll_rate += roll * j / FS_IR;
    return j;
}

FS_FN double fs_collide(FsCar *b) {
    const FsCourse *C = b->course;
    if (!(fabs(b->x) < 1e6 && fabs(b->z) < 1e6)) return 0;
    int id = fs_bin_id(&C->obs_bins, fs_ifloor(b->x / FS_OBS_CELL), fs_ifloor(b->z / FS_OBS_CELL));
    if (id < 0) return 0;
    int k0 = C->obs_bins.start[id], k1 = C->obs_bins.start[id + 1];
    if (k0 == k1) return 0;
    double reach = fs_hyp(FS_TAIL, FS_HALF) + FS_CORNER;
    double lx = b->x - reach, hx = b->x + reach, lz = b->z - reach, hz = b->z + reach;
    FsCol k; memset(&k, 0, sizeof k);
    k.car = b;
    int ready = 0;
    double impact = 0, budget = 0;
    for (int pass = 0; pass < 4; pass++) {
        k.depth = 0;
        int any = 0;
        for (int n = k0; n < k1; n++) {
            const FsObstacle *o = C->obs + C->obs_bins.items[n];
            if (o->x + fs_max(0, o->dx) + o->radius < lx || o->x + fs_min(0, o->dx) - o->radius > hx ||
                o->z + fs_max(0, o->dz) + o->radius < lz || o->z + fs_min(0, o->dz) - o->radius > hz) continue;
            any = 1;
            if (!ready) {
                ready = 1;
                k.s = sin(b->yaw); k.c = cos(b->yaw); k.pitch = sin(b->pitch); k.roll = sin(b->roll);
                budget = FS_DT * (fs_hyp(b->vx, b->vz) + reach * fabs(b->yaw_rate) + 0.5);
            }
            double x = o->x - b->x, z = o->z - b->z;
            double a = x * k.s - z * k.c, bb = x * k.c + z * k.s;
            fs_contact(&k, o, 0, a, bb);
            if (!o->dx && !o->dz) continue;
            double u = o->dx * k.s - o->dz * k.c, v = o->dx * k.c + o->dz * k.s;
            fs_contact(&k, o, 1, a + u, bb + v);
            double l2 = u * u + v * v;
            for (int i = 0; i < 4; i++) {
                double t = (((i & 1 ? FS_NOSE : FS_TAIL) - a) * u + ((i & 2 ? FS_HALF : -FS_HALF) - bb) * v) / l2;
                if (t > 0 && t < 1) fs_contact(&k, o, t, a + t * u, bb + t * v);
            }
        }
        if (!any || k.depth < 1e-7) break;
        k.depth = fs_min(k.depth, budget);
        budget -= k.depth;
        b->x += (k.nf * k.s + k.nr * k.c) * k.depth;
        b->z += (-k.nf * k.c + k.nr * k.s) * k.depth;
        if (k.high - k.low > .01) {
            int end = fabs(k.nf) >= fabs(k.nr);
            k.low -= k.low <= (end ? -FS_HALF : FS_TAIL) + .001 ? FS_CORNER : k.diam / 2;
            k.high += k.high >= (end ? FS_HALF : FS_NOSE) - .001 ? FS_CORNER : k.diam / 2;
            if (k.low * k.high > 0 && fabs(k.nf) > .99) k.r = (k.low + k.high) / 2;
        }
        double nrm = fs_impulse(&k, k.nf, k.nr, 0, 0);
        impact = fs_max(impact, nrm / FS_MASS);
        if (nrm > 0) fs_impulse(&k, -k.nr, k.nf, 1, nrm * k.fric);
        if (budget <= 0) break;
    }
    return impact;
}

/* ---------- chassis ---------- */
FS_FN double fs_limit_travel(double t, double steer, double right) {
    double lip = 0.049 + (steer * right > 0 ? 0.00021 : 0.00054) / (steer * steer + 0.002);
    return fs_clamp(t, -0.087, fs_min(0.065, lip));
}

FS_FN void fs_sample_wheels(FsCar *b, double s, double c) {
    double sp = sin(b->pitch), cp = cos(b->pitch), sr = sin(b->roll), cr = cos(b->roll);
    for (int i = 0; i < 4; i++) {
        FsCorner *k = b->priv.c + i;
        double f = fs_fwd[i], r = fs_rgt[i];
        k->x = f * cp + r * sr * sp; k->z = r * cr; k->height = f * sp - r * sr * cp;
        fs_ground(b->course, b->priv.tc, b->x + s * k->x + c * k->z, b->z - c * k->x + s * k->z, &k->g);
    }
}

FS_FN void fs_floor_contact(FsCar *b, double s, double c) {
    double depth = 0; int w = 0;
    for (int i = 0; i < 4; i++) {
        FsCorner *k = b->priv.c + i;
        double ov = k->g.height - (b->y + k->height + 0.115);
        if (ov <= 0) continue;
        double d = ov / fs_hyp3(1, k->g.slope_x, k->g.slope_z);
        if (d > depth) { depth = d; w = i; }
    }
    if (!depth) return;
    FsCorner *k = b->priv.c + w;
    double ny = 1 / fs_hyp3(1, k->g.slope_x, k->g.slope_z), nx = -ny * k->g.slope_x, nz = -ny * k->g.slope_z;
    double f = nx * s - nz * c, r = nx * c + nz * s, h = FS_H - k->height - 0.115;
    double yaw = k->x * r - k->z * f, pitch = k->x * ny + h * f, roll = -k->z * ny - h * r;
    double cl = nx * b->vx + ny * b->vy + nz * b->vz + yaw * b->yaw_rate + pitch * b->pitch_rate + roll * b->roll_rate;
    double inv = 1 / FS_MASS + yaw * yaw / FS_IY + pitch * pitch / FS_IP + roll * roll / FS_IR;
    double j = fs_max(0, -cl / inv);
    b->vx += nx * j / FS_MASS; b->vy += ny * j / FS_MASS; b->vz += nz * j / FS_MASS;
    b->yaw_rate += yaw * j / FS_IY; b->pitch_rate += pitch * j / FS_IP; b->roll_rate += roll * j / FS_IR;
    if (k->bent == 1) {
        double u = b->vx * s - b->vz * c - k->z * b->yaw_rate, v = b->vx * c + b->vz * s + k->x * b->yaw_rate;
        double sl = fs_hyp(u, v), s1 = sl ? sl : 1;
        double arm = (v * k->x - u * k->z) / s1;
        double dr = fs_min(.48 * j, sl / (1 / FS_MASS + arm * arm / FS_IY));
        b->vx -= (u * s + v * c) * dr / (s1 * FS_MASS);
        b->vz -= (-u * c + v * s) * dr / (s1 * FS_MASS);
        b->yaw_rate -= arm * dr / FS_IY;
    }
    b->x += depth * nx; b->y += depth * ny; b->z += depth * nz;
    for (int i = 0; i < 4; i++) b->priv.c[i].hub += depth * ny;
    fs_sample_wheels(b, s, c);
}

FS_FN double fs_susp_stop(FsCar *b, int i, double steer) {
    FsCorner *k = b->priv.c + i;
    double base = b->y + k->height, t = k->hub - base, lim = fs_limit_travel(t, steer, fs_rgt[i]);
    if (t != lim) {
        k->hub = base + lim;
        double rel = k->hub_speed - b->vy - k->x * b->pitch_rate + k->z * b->roll_rate;
        if (rel * t > 0) {
            double inv = 1 / fs_kg[i] + 1 / FS_SPRUNG + k->x * k->x / FS_IP + k->z * k->z / FS_IR;
            double j = rel / inv;
            k->hub_speed -= j / fs_kg[i]; b->vy += j / FS_SPRUNG;
            b->pitch_rate += k->x * j / FS_IP; b->roll_rate -= k->z * j / FS_IR;
        }
    }
    return lim;
}

FS_FN void fs_vehicle_step(FsCar *b, double throttle, double brake_in, double steer_in, int hb_in) {
    const double dt = FS_DT;
    FsPrivate *P = &b->priv;
    FsWheel *W = b->wheels;
    if (P->n_dents) fs_advance_crush(b);
    double s = sin(b->yaw), c = cos(b->yaw);
    fs_sample_wheels(b, s, c);
    fs_floor_contact(b, s, c);
    double fwd = b->vx * s - b->vz * c, side = b->vx * c + b->vz * s, speed = fs_hyp(fwd, side);
    double ramp = fs_clamp((speed - 7) / 6, 0, 1), blend = ramp * ramp * (3 - 2 * ramp);
    if (hb_in || b->handbrake) b->handbrake = fs_clamp(b->handbrake + dt * (hb_in ? 8 : -16), 0, 1);
    int hb = b->handbrake > 0;
    if (P->counter || (hb && fs_min(W[2].slip_ratio, W[3].slip_ratio) < -.2)) {
        double sl = atan2(side, fwd);
        P->counter = (sl - fs_clamp(sl, -.03, .03)) * fs_clamp((fwd - 3) / 5, 0, 1);
    }
    int unwind = !steer_in || steer_in * P->rack < 0;
    double defl = fabs(P->rack);
    double slow = unwind ? fs_min(3, 2 + 2 * defl) : fs_min(2.15, 1 + 2.8 * defl);
    double turn = 2.25 + 0.55 * fs_clamp((21 - speed) / 7, 0, 1);
    double road = unwind ? (steer_in ? 7 : 5) : turn;
    double rate = slow + (road - slow) * blend;
    if (P->counter * steer_in > 0) rate = fs_max(rate, 7);
    P->rack += fs_clamp(steer_in - P->rack, -dt * rate, dt * rate);
    b->brake += fs_clamp(brake_in - b->brake, -dt * 10, dt * 10);
    double pressure = b->brake;
    double lock = 0.035 + 0.515 / (1 + pow(speed / 11, 1.7));
    double angle = lock * P->rack * (1 - 0.14 * blend * fs_sq(fs_sq(P->rack)));
    if (P->counter * P->rack > 0) angle = fs_clamp(angle + P->rack * fabs(P->counter), -.55, .55);
    b->steer = P->rack; b->steer_angle = angle;
    double steer = tan(angle);
    for (int i = 0; i < 4; i++) {
        FsCorner *k = P->c + i; FsWheel *w = W + i;
        w->surface = fs_contact_surface(&k->g); w->on_road = k->g.on_road;
        w->snow = k->g.snow; w->gravel = k->g.gravel;
        w->steer = i < 2 ? atan2(steer, 1 - steer * fs_rgt[i] / FS_WB) : 0;
        double bent = k->bent;
        if (bent == 1) {
            w->load = w->fx = w->fy = w->spin = w->omega = w->steer = w->travel = w->slip_ratio = w->slip_angle = w->grip = 0;
            continue;
        }
        w->steer += fs_sign(fs_rgt[i]) * .27 * bent * bent;
        w->travel = fs_susp_stop(b, i, w->steer);
        double vx = b->vx + b->yaw_rate * (c * k->x - s * k->z), vz = b->vz + b->yaw_rate * (s * k->x + c * k->z);
        k->road_speed = vx * k->g.slope_x + vz * k->g.slope_z;
        double def = fs_load0[i] / 235000 + k->g.height - k->hub;
        w->load = def <= 0 ? 0 : fs_clamp(235000 * def + 540 * (k->road_speed - k->hub_speed), 0, 30000);
        w->grip = fs_friction(k, i < 2, b->wetness, w->load, speed) * (1 - .55 * bent * bent);
    }
    double tq[4];
    fs_drive_step(b, throttle, hb, tq);

    double yaw = 0, along = 0, across = 0, thrust = 0, fside = 0, rside = 0;
    FsTire T[4];
    double F[4][7];
    for (int i = 0; i < 4; i++) {
        FsCorner *k = P->c + i; FsWheel *w = W + i;
        if (k->bent == 1) { memset(T + i, 0, sizeof T[i]); continue; }
        int fr = i < 2;
        double f = fs_fwd[i], rg = fs_rgt[i], t0 = w->travel;
        double bump = fs_max(0, t0 - 0.037), droop = fs_min(0, t0 + 0.072);
        double vel = k->hub_speed - b->vy - f * b->pitch_rate + rg * b->roll_rate;
        double rd = k->hub_speed - P->c[i ^ 1].hub_speed + 2 * rg * b->roll_rate;
        double rdm = 2800 * (1 - blend) * fs_clamp(rd, -0.45, 0.45);
        double dmp = vel * (vel > 0 ? (fr ? 3200 : 2600) : (fr ? 5700 : 4700)) * (0.37 + 0.63 / (1 + fabs(vel) / 0.36));
        double spr = (fr ? 46000 : 36500) * t0 * (1 + 4 * fs_max(0, t0)) + 180000 * bump + 250000 * droop;
        k->susp = spr + dmp;
        if (P->c[i ^ 1].bent != 1) k->susp += rdm + (fr ? 15500 : 7800) * (t0 - W[i ^ 1].travel);

        double a = 1, bb = 0;
        if (w->steer != 0) { a = cos(w->steer); bb = sin(w->steer); }
        double gx = k->g.slope_x, gz = k->g.slope_z;
        double dx = s * a + c * bb, dz = -c * a + s * bb;
        double p = gx * dx + gz * dz, q = -gx * dz + gz * dx;
        double t = 1 / sqrt(1 + p * p), n = 1 / sqrt(1 + p * p + q * q);
        double u = fwd - b->yaw_rate * k->z, v = side + b->yaw_rate * k->x;
        double lat = -u * bb + v * a, lon = (u * a + v * bb) / t + lat * p * q * t;
        double slip = -fs_sign(lon) * w->slip_ratio;
        if (fabs(lon) < 1.4 || !pressure) k->relief = 0;
        else {
            double rr = slip > .95 * k->peak_x ? 12 : slip < .65 * k->peak_x ? -4 : 0;
            k->relief = fs_clamp(k->relief + rr * dt, 0, pressure);
        }
        double brk = (pressure - k->relief) * (fr ? 2080 : 595) + (fr ? 0 : 2350 * b->handbrake);
        double lv = lat * t / n;
        fs_tire_prep(T + i, w, k, lon, lv, tq[i], brk);
        F[i][0] = a; F[i][1] = bb; F[i][2] = p; F[i][3] = q; F[i][4] = t; F[i][5] = n; F[i][6] = slip;
    }
    fs_tire_solve(T);
    for (int i = 0; i < 4; i++) {
        FsCorner *k = P->c + i; FsWheel *w = W + i;
        if (k->bent == 1) continue;
        int fr = i < 2;
        double a = F[i][0], bb = F[i][1], p = F[i][2], q = F[i][3], t = F[i][4], n = F[i][5], slip = F[i][6];
        double lon = T[i].u, lv = T[i].v;
        fs_tire_finish(T + i, w, k, fr);
        double plow = 0.065 * k->loose * fs_clamp(slip, 0, 1);
        double drag = w->load * (k->rolling + plow) / fs_max(0.45, fs_hyp(lon, lv));
        double fx = w->fx - drag * lon, fy = w->fy - drag * lv, nrm = w->load * n;
        double x = fx * t - fy * p * q * t * n - nrm * p, z = fy * n / t - nrm * q;
        k->vert = nrm + fx * p * t + fy * q * t * n;
        double ff = x * a - z * bb, r = x * bb + z * a;
        along += ff; across += r; thrust += fx * a - fy * bb;
        if (fr) fside += fx * bb + fy * a; else rside += fx * bb + fy * a;
        yaw += k->x * r - k->z * ff;
    }
    double anti = thrust * FS_H * (thrust < 0 ? 0.25 : 0.14) / (2 * FS_WB);
    double froll = fside * 0.065 / FS_TF, rroll = rside * 0.105 / FS_TR;
    double lift = 0, pitch = FS_H * thrust, roll = -FS_H * (fside + rside);
    for (int i = 0; i < 4; i++) {
        FsCorner *k = P->c + i;
        double link = (i < 2 ? -anti : anti) + (i % 2 ? -1 : 1) * (i < 2 ? froll : rroll);
        int missing = k->bent == 1;
        double force = missing ? fs_kg[i] * FS_G - fs_load0[i] : k->susp + link;
        lift += force; pitch += k->x * force; roll -= k->z * force;
        if (missing) continue;
        k->hub_speed += dt * (k->vert - fs_load0[i] - force) / fs_kg[i];
        k->hub += dt * k->hub_speed;
    }
    double drag = 0.5 * 1.01 * 0.63 * speed;
    b->vx += dt * (along * s + across * c - drag * b->vx) / FS_MASS;
    b->vz += dt * (-along * c + across * s - drag * b->vz) / FS_MASS;
    b->vy += dt * lift / FS_SPRUNG;
    b->yaw_rate += dt * yaw / FS_IY; b->pitch_rate += dt * pitch / FS_IP; b->roll_rate += dt * roll / FS_IR;
    b->x += dt * b->vx; b->y += dt * b->vy; b->z += dt * b->vz;
    b->yaw += dt * b->yaw_rate; b->pitch += dt * b->pitch_rate; b->roll += dt * b->roll_rate;
    if (fabs(b->pitch) > 0.95) { b->pitch = fs_sign(b->pitch) * 0.95; b->pitch_rate = 0; }
    if (fabs(b->roll) > 1.05) { b->roll = fs_sign(b->roll) * 1.05; b->roll_rate = 0; }
}

/* ---------- session ---------- */
FS_FN int fs_road_wheels(const FsCar *b) {
    int n = 0;
    for (int i = 0; i < 4; i++) if (b->priv.c[i].g.on_road && b->priv.c[i].bent != 1) n++;
    return n;
}

FS_FN void fs_derive(FsCar *b) {
    double s = sin(b->yaw), c = cos(b->yaw);
    b->v_forward = b->vx * s - b->vz * c;
    b->v_lateral = b->vx * c + b->vz * s;
    b->speed = fs_hyp(b->vx, b->vz);
    b->slip = atan2(b->v_lateral, fabs(b->v_forward));
    FsNear r;
    b->lost = !fs_nearest(b->course, b->x, b->z, &r);
    if (!b->lost) { b->s = r.s; b->lateral = r.lateral; }
    fs_course_sample(b->course, b->s, &b->road);
    if (b->lost) {
        double dx = b->x - b->road.x, dz = b->z - b->road.z;
        b->lateral = -dx * b->road.dz + dz * b->road.dx;
    }
    b->progress = fs_course_progress(b->s);
    b->heading_error = fs_wrap_angle(b->yaw - b->road.heading);
    b->road_wheels = fs_road_wheels(b);
    for (int i = 0; i < 4; i++) {
        const FsCorner *k = b->priv.c + i;
        b->wheels[i].slip_angle = k->bent == 1 ? 0 : atan2(k->tv, fs_max(fabs(k->tu), 0.5));
    }
}

FS_FN void fs_place(FsCar *b, const FsCourse *C, double x, double z, double yaw, double speed,
                    double s0, double wet, int gear, int park) {
    memset(b, 0, sizeof *b);
    b->course = C; b->wetness = wet; b->s = s0;
    FsPrivate *P = &b->priv;
    for (int i = 0; i < FS_TCACHE; i++) P->tc[i].i = 0x7fffffff;
    P->grace = FS_HZ;
    double sn = sin(yaw), cs = cos(yaw);
    b->x = x; b->z = z; b->yaw = yaw; b->vx = speed * sn; b->vz = -speed * cs;
    for (int pass = 0; pass < 3; pass++) {
        fs_sample_wheels(b, sn, cs);
        double fl = P->c[0].g.height, fr = P->c[1].g.height, rl = P->c[2].g.height, rr = P->c[3].g.height;
        double front = (fl + fr) / 2, rear = (rl + rr) / 2;
        b->pitch = asin(fs_clamp((front - rear) / FS_WB, -0.8, 0.8));
        b->roll = asin(fs_clamp(((fl - fr) / FS_TF + (rl - rr) / FS_TR) / (2 * cos(b->pitch)), -0.8, 0.8));
        b->y = FS_FF * front + (1 - FS_FF) * rear;
    }
    b->vy = speed * tan(b->pitch);
    double om = speed / (FS_R * cos(b->pitch));
    fs_drive_reset(b, om, gear);
    for (int i = 0; i < 4; i++) {
        FsCorner *k = P->c + i; FsWheel *w = b->wheels + i;
        k->hub = k->g.height; k->hub_speed = b->vy;
        w->load = fs_load0[i]; w->omega = om; w->travel = k->hub - b->y - k->height;
        w->surface = fs_contact_surface(&k->g); w->on_road = k->g.on_road;
        w->snow = k->g.snow; w->gravel = k->g.gravel;
        w->grip = fs_friction(k, i < 2, wet, w->load, speed);
    }
    b->parked = park;
    fs_derive(b);
}

FS_API FsSpawn fs_spawn_default(fs_real s) {
    FsSpawn sp; memset(&sp, 0, sizeof sp);
    sp.s = s; sp.lateral = FS_LANE_OFFSET; sp.park = 1;
    return sp;
}
FS_API void fs_car_reset(FsCar *b, const FsCourse *C, const FsSpawn *sp) {
    FsSpawn d;
    if (!sp) { d = fs_spawn_default(FS_START_S); sp = &d; }
    double s = fs_min(FS_END_S, fs_max(FS_START_S, sp->s));
    FsPt p; fs_sample(C, s, &p);
    fs_place(b, C, p.x - p.dz * sp->lateral, p.z + p.dx * sp->lateral, atan2(p.dx, -p.dz) + sp->yaw_offset,
             sp->speed, s, sp->wetness, sp->gear, sp->park);
}
FS_API void fs_car_reset_at(FsCar *b, const FsCourse *C, fs_real x, fs_real z, fs_real yaw, fs_real speed) {
    fs_place(b, C, x, z, yaw, speed, FS_START_S, 0, 0, 0);
}

FS_API void fs_car_step(FsCar *b, unsigned keys, int substeps) {
    FsPrivate *P = &b->priv;
    b->shift_result = 0;
    int dir = !!(keys & FS_KEY_RIGHT) - !!(keys & FS_KEY_LEFT);
    if (dir) fs_car_shift(b, dir);
    double th = !!(keys & FS_KEY_W), br = !!(keys & FS_KEY_S);
    double st = !!(keys & FS_KEY_D) - !!(keys & FS_KEY_A);
    int hb = !!(keys & FS_KEY_SPACE);
    double vx0 = b->vx, vz0 = b->vz, s0 = b->s;
    b->impact = b->ds = b->a_forward = b->a_lateral = 0;
    if (b->parked) {
        if (!(th || br || st || hb)) return;
        b->parked = 0;
    }
    if (substeps <= 0) return;
    for (int i = 0; i < substeps; i++) {
        fs_vehicle_step(b, th, br, st, hb);
        double hit = fs_collide(b);
        if (hit > b->impact) b->impact = hit;
        int rw = fs_road_wheels(b);
        b->offroad_time = rw ? 0 : b->offroad_time + FS_DT;
        if (!b->crashed) {
            if (hit >= FS_HARD_IMPACT || b->damage >= .5) b->crashed = 1;
            else if (!rw) {
                FsNear r;
                if (!fs_nearest(b->course, b->x, b->z, &r) || r.distance >= FS_DEEP_DEPARTURE || --P->grace <= 0) b->crashed = 1;
            } else P->grace = FS_HZ;
        }
        b->ticks++;
    }
    fs_derive(b);
    b->ds = b->s - s0;
    double inv = 1 / (substeps * FS_DT), ax = (b->vx - vx0) * inv, az = (b->vz - vz0) * inv;
    double s = sin(b->yaw), c = cos(b->yaw);
    b->a_forward = ax * s - az * c; b->a_lateral = ax * c + az * s;
}

FS_API void fs_car_lookahead(const FsCar *b, const fs_real *off, int n, FsLookahead *out) {
    double s = sin(b->yaw), c = cos(b->yaw);
    for (int i = 0; i < n; i++) {
        FsLookahead *o = out + i;
        fs_course_sample(b->course, b->s + off[i], &o->road);
        double dx = o->road.x - b->x, dz = o->road.z - b->z;
        o->forward = dx * s - dz * c; o->right = dx * c + dz * s;
        o->rel_heading = fs_wrap_angle(o->road.heading - b->yaw);
    }
}
/* ---------- car-to-car collisions (not in the game) ----------
 * Two oriented boxes in the ground plane. Overlap is split evenly and an
 * impulse with restitution and friction acts on both cars. */
#define FS_BOX_L 2.2    /* half length */
#define FS_BOX_W 0.84   /* half width */
#define FS_BOX_E 0.15   /* restitution */
#define FS_BOX_MU 0.3   /* friction between bodies */

/* Overlap of two boxes along axis (ax, az); < 0 when separated. */
FS_FN double fs_box_overlap(double ax, double az, double dx, double dz,
        double s1, double c1, double s2, double c2) {
    double r1 = FS_BOX_L * fabs(ax * s1 - az * c1) + FS_BOX_W * fabs(ax * c1 + az * s1);
    double r2 = FS_BOX_L * fabs(ax * s2 - az * c2) + FS_BOX_W * fabs(ax * c2 + az * s2);
    return r1 + r2 - fabs(ax * dx + az * dz);
}

/* Mean of the corners of box (x, z) lying inside the other box. */
FS_FN int fs_box_inside(double x, double z, double s1, double c1,
        double ox, double oz, double s2, double c2, double *px, double *pz) {
    int n = 0;
    for (int i = 0; i < 4; i++) {
        double f = i & 1 ? FS_BOX_L : -FS_BOX_L, r = i & 2 ? FS_BOX_W : -FS_BOX_W;
        double qx = x + f * s1 + r * c1, qz = z - f * c1 + r * s1;
        double ex = qx - ox, ez = qz - oz;
        if (fabs(ex * s2 - ez * c2) <= FS_BOX_L + 1e-6 && fabs(ex * c2 + ez * s2) <= FS_BOX_W + 1e-6) {
            *px += qx; *pz += qz; n++;
        }
    }
    return n;
}

FS_API double fs_pair_collide(FsCar *a, FsCar *b, int fixed_b, FsPairHit *hit) {
    memset(hit, 0, sizeof *hit);
    double dx = b->x - a->x, dz = b->z - a->z;
    if (!(dx * dx + dz * dz < 36) || fabs(a->y - b->y) > 2.5) return 0;
    double s1 = sin(a->yaw), c1 = cos(a->yaw), s2 = sin(b->yaw), c2 = cos(b->yaw);
    double ax = a->x - FS_CG * s1, az = a->z + FS_CG * c1;
    double bx = b->x - FS_CG * s2, bz = b->z + FS_CG * c2;
    dx = bx - ax; dz = bz - az;
    double axes[8] = {s1, -c1, c1, s1, s2, -c2, c2, s2};
    double depth = 1e9, nx = 0, nz = 0;
    for (int i = 0; i < 4; i++) {
        double o = fs_box_overlap(axes[2 * i], axes[2 * i + 1], dx, dz, s1, c1, s2, c2);
        if (o <= 0) return 0;
        if (o < depth) { depth = o; nx = axes[2 * i]; nz = axes[2 * i + 1]; }
    }
    if (nx * dx + nz * dz < 0) { nx = -nx; nz = -nz; } /* n points from a to b */
    double px = 0, pz = 0;
    int n = fs_box_inside(ax, az, s1, c1, bx, bz, s2, c2, &px, &pz)
          + fs_box_inside(bx, bz, s2, c2, ax, az, s1, c1, &px, &pz);
    if (n) { px /= n; pz /= n; } else { px = (ax + bx) / 2; pz = (az + bz) / 2; }

    double share = fixed_b ? 1 : 0.5, push = fs_min(depth, 0.2);
    a->x -= nx * push * share; a->z -= nz * push * share;
    b->x += nx * push * (1 - share); b->z += nz * push * (1 - share);

    /* Velocity of a point offset (rx, rz): v + w * (-rz, rx). */
    double rax = px - a->x, raz = pz - a->z, rbx = px - b->x, rbz = pz - b->z;
    double vax = a->vx - a->yaw_rate * raz, vaz = a->vz + a->yaw_rate * rax;
    double vbx = b->vx - b->yaw_rate * rbz, vbz = b->vz + b->yaw_rate * rbx;
    double closing = (vax - vbx) * nx + (vaz - vbz) * nz;
    hit->touching = 1;
    hit->nx = nx; hit->nz = nz;
    hit->a_push = vax * nx + vaz * nz;
    hit->b_push = -(vbx * nx + vbz * nz);
    hit->closing = fs_max(0, closing);
    if (closing <= 0) return 0;

    double wb = fixed_b ? 0 : 1;
    double ka = rax * nz - raz * nx, kb = rbx * nz - rbz * nx;
    double inv = 1 / FS_MASS + ka * ka / FS_IY + wb * (1 / FS_MASS + kb * kb / FS_IY);
    double j = closing * (1 + (closing > 1 ? FS_BOX_E : 0)) / inv;
    double tx = -nz, tz = nx;
    double slide = (vax - vbx) * tx + (vaz - vbz) * tz;
    double ta = rax * tz - raz * tx, tb = rbx * tz - rbz * tx;
    double tinv = 1 / FS_MASS + ta * ta / FS_IY + wb * (1 / FS_MASS + tb * tb / FS_IY);
    double jt = fs_clamp(-slide / tinv, -FS_BOX_MU * j, FS_BOX_MU * j);
    double ix = -j * nx + jt * tx, iz = -j * nz + jt * tz;
    a->vx += ix / FS_MASS; a->vz += iz / FS_MASS;
    a->yaw_rate += (rax * iz - raz * ix) / FS_IY;
    if (!fixed_b) {
        b->vx -= ix / FS_MASS; b->vz -= iz / FS_MASS;
        b->yaw_rate -= (rbx * iz - rbz * ix) / FS_IY;
    }
    hit->impact = j / FS_MASS;
    return hit->impact;
}

FS_FN void fs_pair_tick(FsCar *b) {
    FsPrivate *P = &b->priv;
    double hit = fs_collide(b);
    if (hit > b->impact) b->impact = hit;
    int rw = fs_road_wheels(b);
    b->offroad_time = rw ? 0 : b->offroad_time + FS_DT;
    if (!b->crashed) {
        if (hit >= FS_HARD_IMPACT || b->damage >= .5) b->crashed = 1;
        else if (!rw) {
            FsNear r;
            if (!fs_nearest(b->course, b->x, b->z, &r) || r.distance >= FS_DEEP_DEPARTURE || --P->grace <= 0) b->crashed = 1;
        } else P->grace = FS_HZ;
    }
    b->ticks++;
}

FS_API void fs_pair_step(FsCar *a, unsigned ka, FsCar *b, unsigned kb, int mode, int substeps, FsPairHit *out) {
    FsCar *car[2] = {a, b};
    unsigned key[2] = {ka, kb};
    int live = mode == FS_PAIR_BOTH ? 2 : 1;
    double v0[2][3];
    memset(out, 0, sizeof *out);
    for (int i = 0; i < live; i++) {
        FsCar *c = car[i];
        c->shift_result = 0;
        int dir = !!(key[i] & FS_KEY_RIGHT) - !!(key[i] & FS_KEY_LEFT);
        if (dir) fs_car_shift(c, dir);
        v0[i][0] = c->vx; v0[i][1] = c->vz; v0[i][2] = c->s;
        c->impact = c->ds = c->a_forward = c->a_lateral = 0;
        c->parked = 0;
    }
    for (int t = 0; t < substeps; t++) {
        for (int i = 0; i < live; i++)
            fs_vehicle_step(car[i], !!(key[i] & FS_KEY_W), !!(key[i] & FS_KEY_S),
                !!(key[i] & FS_KEY_D) - !!(key[i] & FS_KEY_A), !!(key[i] & FS_KEY_SPACE));
        if (mode == FS_PAIR_KINEMATIC) { b->x += b->vx * FS_DT; b->z += b->vz * FS_DT; }
        if (mode != FS_PAIR_SOLO) {
            FsPairHit h;
            fs_pair_collide(a, b, mode == FS_PAIR_KINEMATIC, &h);
            if (h.touching && (!out->touching || h.impact > out->impact)) *out = h;
        }
        for (int i = 0; i < live; i++) fs_pair_tick(car[i]);
    }
    for (int i = 0; i < live; i++) {
        FsCar *c = car[i];
        fs_derive(c);
        c->ds = c->s - v0[i][2];
        double inv = 1 / (substeps * FS_DT), ax = (c->vx - v0[i][0]) * inv, az = (c->vz - v0[i][1]) * inv;
        double s = sin(c->yaw), co = cos(c->yaw);
        c->a_forward = ax * s - az * co; c->a_lateral = ax * co + az * s;
    }
}

#undef FS_BOX_L
#undef FS_BOX_W
#undef FS_BOX_E
#undef FS_BOX_MU
/* Keep internal macros out of the including translation unit. */
#undef FS_PI
#undef FS_STRIDE
#undef FS_TCACHE
#undef FS_OBS_CELL
#undef FS_REACH
#undef FS_G
#undef FS_H
#undef FS_FF
#undef FS_WB
#undef FS_TF
#undef FS_TR
#undef FS_R
#undef FS_IY
#undef FS_IP
#undef FS_IR
#undef FS_SPRUNG
#undef FS_WI
#undef FS_RPM
#undef FS_IDLE
#undef FS_RED
#undef FS_CUT
#undef FS_EI
#undef FS_EFF
#undef FS_SEL
#undef FS_CLU
#undef FS_SHIFT
#undef FS_FINAL
#undef FS_REV
#undef FS_LOAD_F
#undef FS_LOAD_R
#undef FS_CG
#undef FS_CORNER
#undef FS_NOSE
#undef FS_TAIL
#undef FS_HALF
#undef FS_FN
#endif
