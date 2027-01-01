# B5 chassis and tires

The [vehicle solver](../../components/flagstaff/dynamics.ts) consumes keyboard
commands and four samples of the actual Flagstaff mesh at 240 Hz. The route
only determines where the car spawns. Once it moves, no steering command,
throttle, brake or horizontal position comes from the route.

## Chassis calibration

The shared chassis uses a [US six-speed S4 sedan](https://www.automobile-catalog.com/car/2001/243290/audi_s4.html)
at 1,630 kg curb weight plus 75 kg for the driver. The A4 body remains
visible. The [Stage III engine model](powertrain.md) is unchanged.
[Audi's B5 S4 technical sheet](https://www.audi.de/dam/nemo/customer-area/more-information/predecessor-models/a4/pdf/s4/1998_02_s4_s4av_b5.pdf)
gives a 2.607 m wheelbase, 1.498/1.490 m front/rear tracks, a 16.2:1
steering ratio and an 11.4 m turning circle. At the simulated 0.55 rad
parking lock, the outer front wheel centre traces an 11.28 m diameter
circle under ideal Ackermann geometry, about 11.50 m across the outside
of a 225 mm tire. The 0.315 m rolling radius matches the rendered wheels.
The A4 model retains its original hub pivots and arch clearances, with the
simulated contact centres 12 mm farther out at the front and 14 mm at the rear.

The [approximate 60/40 split](https://audizine.com/threads/project-b5-2-v10-swapped-b5-s4.904362/)
puts the centre of gravity 1.043 m behind the front axle. The height of
0.485 m assumes the lowered suspension. The yaw, pitch and roll inertias
scale the previous estimates by the mass ratio, preserving the radii of
gyration. Corner weights, centre height and inertias need measurements
from the actual build for further validation.

[H&R lists the B5 quattro Race kit](https://www.hrsprings.com/application/search/results/3/31/1997)
with a nominal drop of 1.9 inches front and 1.5 inches rear. The shared
assembly already defines the stance. Applying that drop again would lower
the body twice. The damper model assumes the [Bilstein B8](https://workshop.bilstein.com/en-us/products/bilstein-b8/)
for lowering springs. Exact wheel rates and force–velocity traces for this
car were unavailable. The values below are tuning estimates at the wheel.

| Parameter per corner | Front | Rear |
| --- | ---: | ---: |
| Static normal force | 5,018 N | 3,345 N |
| Unsprung mass | 43 kg | 39 kg |
| Wheel rate at ride height | 46 N/mm | 36.5 N/mm |
| Sprung ride frequency before tire compliance | 1.58 Hz | 1.75 Hz |
| Anti-roll coupling per mm of left-right travel difference | 15.5 N | 7.8 N |
| Low-speed compression damping | 3,200 N·s/m | 2,600 N·s/m |
| Low-speed rebound damping | 5,700 N·s/m | 4,700 N·s/m |
| Brake torque at full pedal | 2,080 N·m | 595 N·m |

To reduce rocking in slow slaloms, the simulation adds damping between
opposite wheels on each axle. It applies 2,800 N·s/m to the difference in
suspension speeds, capped at 1,260 N per side. The equal and opposite
forces cancel in heave and pitch. This gameplay adjustment fades out
between 7 and 13 m/s and leaves steady-state spring rates unchanged.

The [driving view](../../components/flagstaff/session.ts) gives the lowered
body a firmer response in both modes. It estimates bank from the left and
right wheel heights on both axles, smoothing that estimate over 70 ms.
The driving view reduces body lean relative to that bank by 58%.
The correction stops at 2° or when a wheel reaches
its travel limit. The wheels move relative to the body to keep the tread
on the ground. These are visual tuning choices for the H&R and Bilstein
setup. The solver still uses the full roll to calculate tire loads.

The simulated spring stiffens in compression. Progressive bump stops begin
at 37 mm and the rebound stop begins at 72 mm droop. A hard stop exchanges
momentum between body and hub at +65/−87 mm of travel. With steering lock,
the front tires can reach the rolled arch before the strut bottoms out.
Sweeping the rotating A4 tread against both front fenders gave separate
clearance curves for the inside and outside wheels. The simulation treats
contact as a hard stop, with about 49.5 and 51.3 mm of compression available
at full lock. It omits tire rubbing. Collision damage can shift a hub beyond the normal travel envelope.

Damper force increases more slowly above 0.36 m/s. On an impact with a bank, the floor carries a
normal impulse once the ground reaches 115 mm above the nominal contact
plane. The model supports jumps and slides while upright. It limits extreme
body rotations before wheel queries invert and does not simulate rollover
damage.

## Impact damage

The [collision solver](../../components/flagstaff/collisions.ts) samples posts and barrier segments against the rounded shell at 240 Hz. The contact patch determines which part of the beam or door takes the load. The normal impulse acts at the centre of a partial frontal overlap and accounts for pitch, roll and yaw. A flush wall can load both rails without producing yaw. The guided rear sled contributes its inverse mass along the test axis and receives the opposite impulse.

For closing speed `v`, normal impulse `J` and effective inverse mass `K`, the energy lost in the normal direction is `J(v − JK/2)`. This excludes rebound and tangential friction. The room shows this loss summed over damaging contacts in kJ and the largest local permanent crush in mm. A fast parallel scrape transfers little normal energy. The [damage calculation](../../components/flagstaff/damage.ts) subtracts an initial elastic allowance and inverts the area under a piecewise linear force curve. Each end has separate absorber, folding and bulkhead stages. A strike between the mounts can bend the beam more locally. Only the struck end receives direct loading. The side uses a shorter stroke.

The existing rigid-body impulse changes velocity immediately. The body and contact shape then advance through the lost stroke over 25–115 ms. The [mesh deformation](../../components/flagstaff/crumple.ts) moves vertices and normals from the original assembly, with local creases, paint scuffs and cracks on the glass. [Breakaway parts](../../components/flagstaff/breakaway.ts) retain their shape at release. They move independently at 120 Hz against the terrain and obstacles. A bent wheel changes toe and reduces grip. A missing wheel supplies no tire force or suspension support, and the sill can scrape the ground.

The renderer uploads one 81 × 25 × 35 displacement grid when the visible shape changes. The [vertex shader](../../components/flagstaff/crush-shader.ts) samples it in both the colour and shadow passes. The CPU keeps the glass accessible for tracing cracks and bakes a panel into a reusable buffer at the instant it detaches. This lets the physics keep its full release rate even when the screen draws fewer frames. The crash room primes the hidden engine and spare parts during loading. With the development server running, `pnpm test:crash` reports frame intervals and checks for new WebGL buffers and shader compilation during playback.

The 64 km/h, 40% overlap preset takes its approach geometry from the supplied B5 notes. The room uses rigid targets and the game's existing 1,705 kg chassis. Force curves, release thresholds and folding shapes are estimates. The model cannot predict real damage, crash pulses or occupant injury. It retains the ten most significant contact patches, keeps chassis mass fixed after shedding parts and omits collisions between loose pieces. The crash room checks release at a fixed 120 Hz for repeatable comparisons. On the road the render frame in which a fastener lets go can affect the exact landing spot.

## A8 front brakes

This profile assumes the [D2 A8 conversion for the B5](https://www.audizine.com/threads/comprehensive-list-of-oem-b5-a4-brake-upgrades.696555/)
with 312 × 25 mm front rotors. The exact donor parts are unconfirmed.
The [B5 workshop data](https://www.carmanualsonline.info/audi-a4-1998-b5-1-g-brakes-technical-data-workshop-manual)
list 288 × 25 mm fronts with 57 mm Teves pistons and 245 mm rears.
The [representative wheel meshes](../../cars/1998b5a4/scripts/b5/wheels.py)
retain the 288 mm front geometry. In the simulation, [larger carriers](https://www.ecstuning.com/News/Audi_B5_A4_30V_ECS_Stage_1_Big_Brake_Kits/)
move the original front calipers and pads outward by 12 mm.

At fixed clamp force and pad friction, [brake torque scales with effective radius](https://roadraceengineering.com/instructions/stoptech-tech.htm).
The modeled front pad averages about 125 mm from the axle, assuming uniform
pressure. Moving it to about 137 mm gives 1,530 × 137 / 125 ≈ 1,675 N·m
per front wheel at the same pressure. The solver omits brake temperature
and fade.

The earlier A4 profile requested 1,620/465 N·m front/rear per wheel.
For the heavier S4, full pedal requests 2,080/595 N·m. This preserves about
77.8% front bias and assumes higher maximum clamp force. Full pedal is
calibrated against the period 70 mph stop below. Rotor diameter alone
does not establish the line pressure or maximum brake torque.

The S4 has ABS. The simplified four-channel model releases service pressure
at each wheel above 95% of its estimated peak-slip ratio and builds pressure
back below 65%. It disengages below 1.4 m/s. These thresholds and the valve
rates are estimates. The driver must apply the brakes. The mechanical
handbrake bypasses modulation. Realism takes 100 ms to reach full pressure.
[Casual braking](casual.md#braking) reaches it in 62.5 ms and adds a
gameplay assist. Both retain the same maximum caliper torque, 100 ms pedal
release time and automatic downshift schedule.

## Forces

The force balance follows the longitudinal, lateral and vertical dynamics in
[Chalmers' Vehicle Dynamics Compendium](https://research.chalmers.se/publication/520229/file/520229_Fulltext.pdf#page=307).
The body moves in world space with independent heave, pitch, roll and yaw.
Each unsprung mass responds to a radial tire spring, road velocity, the
suspension force and gravity. Static spring preload cancels gravity at ride
height. In flight the ground supplies zero force. Banks and grades contribute
through each contact normal. Geometric anti-dive, anti-squat and roll center
heights route part of the weight transfer directly through the links.

The [handling models in Project Chrono](https://api.projectchrono.org/wheeled_tire.html)
informed the contact design. Each steered tire has an orthonormal frame on
the sampled triangle. Contact velocity includes yaw and the wheel's offset
from the center of gravity. A brush approximation combines longitudinal and
lateral slip within a load-sensitive friction ellipse. Contact shear builds
over 0.20 m longitudinally and 0.285 m laterally. Solving wheel angular
velocity and tire reaction torque together keeps slip stable at low speeds.
Limiting stored elastic deformation prevents a locked tire from rebounding
a stopped car. Steering follows Ackermann geometry. Keys ramp toward full
lock and the [touch slider](casual.md#touch-controls) sets a proportional
rack position. [Casual](casual.md) assists steering, cornering and braking.
Neither mode uses lane control.

Realism reduces maximum steering angle with speed so the front tires stay
near peak grip at full input. Touch maps linearly to that limit. Keyboard
steering moves at 2.8 centre-to-lock lengths per second around 30 mph
and eases into full lock. The rate falls to 2.25 between 14 and 21 m/s.
Both inputs unwind faster than they turn in.

In both modes the handbrake cable builds to 2,350 N·m per rear wheel
over 125 ms and releases from full tension in 62.5 ms. These timings
are gameplay estimates. A short tap can scrub the rear tires. Holding
the lever lets the lighter wheel lock first as weight transfers to the
outside of a turn. Each tire's combined slip determines how much lateral
grip remains. ABS can still relieve service pressure independently.

Once either rear tire exceeds 20% braking slip under the handbrake,
countersteering can use more of the rack. The extra angle follows body
sideslip beyond 0.03 radians, scales with driver input toward the direction
of travel and fades out from 8 to 3 m/s of forward speed. The center
steering angle stays within ±0.55 radians. Releasing the lever keeps
opposite lock available until the slide settles. A centered rack leaves
both front wheels straight.

| Surface | Longitudinal peak μ | Front lateral peak μ | Rolling coefficient |
| --- | ---: | ---: | ---: |
| Dry asphalt | 1.08 | 1.05 | 0.013 |
| Wet asphalt at 20 m/s | 0.73 | 0.73 | 0.013 |
| Loose gravel over dry pavement | 0.82 | 0.76 | 0.0405 |
| Packed snow over dry pavement | 0.705 | 0.73 | 0.0325 |

These are reference-load coefficients, blended by tread coverage and
adjusted for normal force. Both modes give gravel and snow half their
actual coverage in the force calculation, with the balance assigned to
pavement at the current wetness. The table shows full coverage after this
gameplay adjustment. Surface labels and spray still use actual coverage.

Dry and wet values assume road performance tires. Under pure cornering on dry
pavement the brush curve peaks at about 8.9° of front slip and 9.0° of rear slip.
The slightly earlier front peak and 0.8% increase in available front
lateral force help the loaded front tires turn the car at moderate slip.
These are estimates for the modified car. The rear lateral force
multiplier rises quadratically with normalized lateral slip to 1.12 at
peak slip. The front multiplier falls from 1 to 0.88 between peak slip
and 1.4 times peak slip on all surfaces. This helps the front tires break
away first when a rapid change of direction unloads the rear. Both axles
retain combined slip and load sensitivity.

Wet grip falls with speed, without modeling standing water depth. The
[CRREL gravel tests, pp. 17–18](https://erdc-library.erdc.dren.mil/bitstreams/81b728f8-7cba-4ef8-e053-411ac80adeb3/download#page=27)
measured 0.56 longitudinal traction in loose pea stone and much higher
resistance in deep piles. The shoulder resistance estimate lies between
their baseline and deep-gravel cases. A locked tire plows through the loose
layer, consistent with [NHTSA's gravel stops](https://www.nhtsa.gov/sites/nhtsa.gov/files/nhtsaabst4finalrpt.pdf).
This per-wheel drag creates a yaw moment toward a gravel shoulder. The
snow model uses the [CRREL passenger tire peak in Table 3](https://erdc-library.erdc.dren.mil/bitstreams/81b728f8-7c5e-4ef8-e053-411ac80adeb3/download#page=24)
and a lateral estimate guided by [SAE 960652](https://saemobilus.sae.org/papers/vehicle-traction-experiments-snow-ice-960652).
These studies describe different tires and surfaces. The blend and the
post-peak curves are approximations. The terrain does not accumulate ruts.

## Checks

Run `node scripts/flagstaff/dynamics-check.mjs` using Node 26. The checks
measure shift interruption, stopping distance, split grip, a constant turn
in both directions, handbrake lock, a single-wheel bump and hill rollback.
The slide test compares identical turns at 20 m/s with and without a
250 ms pull, then applies opposite steering for 350 ms. It checks that
the car regains grip while still moving on dry and wet asphalt in both
modes, with keys and with the slider.
At 10 mph, alternating full left and right every 250 ms gives 0.84° peak
body roll in Realism and 0.76° in Casual. A separate test at 45 mph lifts
off the throttle, turns right for one second, then left for one second
and releases the steering. It checks that the rear settles on pavement
and after crossing a short patch of gravel or snow. A 50 mph rolling
start repeats the reversal over a 0.4 s wet patch and allows two seconds
after release for the car to settle.

The steady corner test adjusts the throttle and steering slider to hold
45 mph and 0.80 g in each direction. It measures how far the rack angle
exceeds the geometric angle `atan(wheelbase / radius)`. That excess
fell from 0.738° to 0.590°, so the same turn takes 56.45° at the steering
wheel instead of 58.84°. The positive excess indicates mild understeer.

The [road replay](casual-check.mjs) enters the left at 2,826 m in Realism
at 45 mph with 35% throttle. After 0.40 s straight, it holds 45% left
slider travel for 3.10 s. On the desktop road the car finishes 1.93 m
right of the road centreline at 44.07 mph. The previous tune finished
2.60 m right of centre at 44.16 mph. The right lane centre is at 1.61 m.

On level ground compare the settled change in front axle load during braking
to mass × deceleration × CG height / wheelbase. In a constant turn the sum
of left-minus-right loads times the half-track at each axle should approach
mass × lateral acceleration × CG height. The tests also print per-wheel
normal loads, longitudinal and lateral forces, slip ratios and slip angles.

Run `node scripts/flagstaff/brakes-check.mjs` to measure response in the
first 100 ms, peak braking slip above 1.5 m/s and distance from 60 mph
to below 0.08 m/s on flat asphalt. The car goes straight from full throttle
to braking. Distances below are simulated, in meters.

| Brake profile | Dry full pedal | Dry half pedal | Fully wet full pedal |
| --- | ---: | ---: | ---: |
| Previous A4 with A8 fronts | 41.76 | 70.85 | 58.48 |
| S4 with A8 fronts and ABS, Realism | 38.65 | 65.51 | 53.08 |
| S4 with A8 fronts and ABS, Casual | 27.27 | 34.65 | 36.54 |

At 50% wetness the 60 mph stop takes 44.08 m in Realism and 30.52 m in
Casual. On the dry descent at 94.25%, Realism stops in 42.20 m on the
desktop mesh and 42.27 m on mobile. Casual takes 28.50 m and 28.49 m.

### Period S4 comparison

[Car and Driver](https://www.caranddriver.com/reviews/comparison-test/a15141199/1999-audi-s4-quattro-vs-bmw-m3-mercedes-benz-c43-amg-saab-9-3-viggen-archived-comparison-test/)
measured 169 ft from 70 mph and 0.83 g on a 300 ft skidpad.
[MotorTrend](https://www.motortrend.com/reviews/2000-audi-s4) measured
0.89 g and reported mild understeer. Both tested stock cars.

The simulated Realism car stops in 170.4 ft from 70 mph on flat dry asphalt.
Holding 40% throttle and 88% steering after a 20 m/s entry gives 0.938 g
at 45.14 m radius in both directions. The front tires develop larger slip
angles than the rears, so the car pushes wide at the limit. The extra dry
grip assumes performance tires on the modified car. This is a calibration
against stock references, without measured tire data for this build.
