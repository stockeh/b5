# Stage III B5 driveline

The A4 body uses the [B5 S4 chassis profile](dynamics.md). Its acceleration model uses the B5 S4
2.7-litre V6 with two RS4 K04 turbos. The automatic driver shifts a six-speed
01E with a friction clutch. In Realism the player [shifts by hand](#manual-shifting).

## Full-load reference

The middle graph on [page 47 of MFT’s 2006 catalog](https://www.eldiape.com/downloadmap/MFT_Katalog_2006_low.pdf#page=47)
shows APR kit 60134 for the S4. The same page identifies the turbochargers.
The red dashed trace gives torque in lb-ft. I read it at roughly 250 rpm
intervals and cross-checked the solid red trace using hp = lb-ft × rpm / 5252.
The stock trace peaks around 255 hp, so the simulation treats the graph as
crank output. These are approximate readings from a small published plot.

| Engine rpm | Torque (lb-ft) | Power (hp, calculated) |
| ---: | ---: | ---: |
| 2,500 | 280 | 133 |
| 3,000 | 415 | 237 |
| 3,500 | 483 | 322 |
| 4,250 | 460 | 372 |
| 5,250 | 413 | 413 |
| 5,500 | 395 | 414 |
| 6,000 | 340 | 388 |
| 7,000 | 245 | 327 |

The model interpolates torque in N·m. Below 2,500 rpm the table extrapolates
toward idle. The pressure curve, spool and bleed times, overrun drag, clutch
capacity, rotational inertias, 85% driveline efficiency and 7,000–7,100 rpm limiter are
estimates. In particular, the graph supplies steady torque only. The 1.45 bar
peak gauge pressure comes from an [APR K04 owner's report of 21 psi](https://myaudis4.mygolfmk7.com/water-methanol-injection/)
before water injection.

At sea level a fully spooled engine at wide-open throttle reaches the reference
curve. On Flagstaff Road, ambient pressure falls with [survey elevation](route.md)
according to a [standard troposphere approximation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/earth-atmosphere-equation-metric/).
The model scales torque by the available absolute manifold pressure and gives
the turbos up to 7% additional gauge pressure to compensate. They take longer
to spool in the thinner air. These transient and altitude corrections are
assumptions pending actual boost logs.

## Showroom measurements

The [showroom](../../app/showroom/performance.tsx) reads the paused car's
elevation. Direct links use the surveyed centerline at `?m=` in metres,
defaulting to the course start. The [dyno](../../components/flagstaff/performance.ts)
holds full throttle and lets boost settle at each rpm. It uses the same
ambient pressure, Colorado boost compensation and torque functions as the
[driveline](../../components/flagstaff/powertrain.ts). Power is crank torque
times angular velocity, converted to mechanical horsepower. Peaks are found
at 1 rpm intervals from idle through the start of the limiter.

The road test runs a fresh vehicle at the game's fixed timestep on dry,
level asphalt at the selected elevation. It uses the current driving mode.
Timing starts with full throttle from rest, including spool and shifts.
The quarter-mile speed is the speed at the finish. A separate rolling start
measures full braking from 60 mph or 100 km/h to below 0.08 m/s. Results
describe this game model. Actual runs on Flagstaff Road also depend on
grade, grip, steering and vehicle condition.

## Quattro and gearing

The [01E workshop manual, sheet 00-3](https://www.carmanualsonline.info/audi-s4-1999-b5-1-g-01e-transmission-id-workshop-manual)
gives the EDU tooth counts and 37/9 final drive. For each shift, the model
compares full-load torque times gear ratio in adjacent gears at equal road
speed. It shifts at the crossover or 6,950 rpm. A 310 ms shift interrupts
drive and progressively reconnects the clutch. Downshifts include a blip
with the clutch open. Holding the brake raises the downshift threshold from
1,900 to 2,900 road-speed rpm. The next lower gear must stay below 6,100 rpm.
Closed-throttle engine drag returns as the clutch engages. A wheel spinning on snow can hit the rev limiter before
the car reaches the shift speed.

The [JHM B5 S4 short shifter](https://jhmotorsports.com/catalog/product/view/id/2)
ships at approximately 35% less throw and also offers a 10% setting.
The cockpit uses the shipped setting for fore-and-aft knob travel. The game
allows 180 ms for gear selection including synchronization, followed by
130 ms for clutch take-up. That timing is a simulation assumption. The
manufacturer specifies lever travel and gives no corresponding shift time.

The [01E EDU workshop data](https://manualzz.com/doc/53327589/audi-a4-avant-95-01-service-and-repair-manual)
gives a 38/11 reverse ratio. The driver selects reverse by holding the
brake below 2 mph for 0.2 seconds. The opposite control returns to first
under the same conditions. The hold and 130 ms clutch engagement are
game controls. Coasting or rolling down a grade leaves the gear selected.
Both [B5 reversing bulbs, M16 and M17](https://www.audimanual.ru/en/A4/B5-P/electrics/schemes/osveschenie-svetovaya-signalizaciya-i-vyklyuchateli)
follow the reverse switch independently of the brake light switch.

The [Audi quattro self-study program, pp. 14 and 39–40](https://www.vag-technique.fr/ext_files/ssp/vw/SSP_962103_Audi_quattro_EN.pdf#page=14)
describes the open axle differentials, center differential and brake-based
electronic differential lock. The game models the mechanical system alone
for unassisted driving. The center starts at 50/50. Load and grip at the
weaker wheel on each open axle estimate traction available before slip.
Once the shafts differentiate, internal friction opposes their speed difference.
The [2:1 torque bias limit](https://torsen.com/faqs/what-is-tbr/) caps either
axle at two-thirds of input torque. Both wheels on each axle receive equal
drive torque. Excess torque accelerates the wheels. With one wheel lifted,
once it reaches constant speed [there is no longer a reaction torque to multiply](https://torsen.com/ask-torsen-torque-bias-ratio-functional-questions/).

## Manual shifting

Realism uses [manual selection](../../components/flagstaff/shifting/manual.ts) on keyboard devices.
`.` or → shifts up and `,` or ← shifts down through R and 1–6, one gate per press. W always
accelerates and S always brakes, including in reverse. The Auto choice under Shifting in Settings, Casual, touch devices and
`?shift=0` keep the automatic driver, as does the showroom road test.

The clutch remains automatic, so the engine idles instead of stalling. Shifts use
the same 310 ms interruption. A hard fuel cut at about 7,070 rpm lasts at least
70 ms and releases below 7,000 rpm, which makes the engine bounce off the limiter.
Closed-throttle drag is about 40% higher than in automatic and rises steeply past
the cutoff. The tachometer face marks 7,000–8,000 rpm in red.

Downshifts are rev matched up to redline. Beyond it the clutch drags the engine
up, so a poor downshift over-revs and can make the tires slip. Engine braking is
capped near the tires' available grip, the clutch gives way toward 8,200 rpm, and
nothing is damaged. The gearbox refuses a change between R and 1 above 5 mph and a
downshift that would ask for more than 11,000 rpm. The handbrake opens the clutch.

The [shift reminder](../../components/flagstaff/shifting/reminder.ts) suggests an
upshift after holding the gas within 500 rpm of redline in gears 1–5: one second
before the first shift and three seconds after it. It suggests a downshift after
three seconds on the gas in gears 3–6 when road speed is below 1,800 rpm in that
gear. The hint stays four to eight seconds. Following it dismisses it, except
that the downshift hint stays while the new gear is still too tall.
Ignoring it starts a 20 second cooldown that doubles up to 80 seconds.

## Verification

Run `node scripts/flagstaff/powertrain-check.mjs` with Node 26. It checks the
driveline against six points on the power graph with constant-speed rollers,
then exercises spool, lift-off, idle, altitude, split traction, dry upshifts,
braking downshifts and snow wheelspin. `shifting-check.mjs` covers manual selection. The adjacent `dynamics-check.mjs`
measures acceleration, load transfer, braking and handling on the full chassis.
