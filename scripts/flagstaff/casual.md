# Casual driving

The optional third argument of `session.advance` selects the driving mode.
Realism is the engine default. Both modes run the [same 240 Hz solver](dynamics.md)
and [Stage III powertrain](powertrain.md). [Casual](../../components/flagstaff/casual.ts)
tunes steering, cornering, braking and traction for the same inputs on both platforms.
It has no access to the road alignment, destination or car position.

[Furka](https://furka.alexmichael.net/) describes its Casual option in terms
of guardrails and damage. Its menu gives no steering or grip parameters.
The values below are tuning choices for the B5 on Flagstaff. Collisions,
surfaces, suspension and gearing stay shared. Below 2 mph, holding the
brake engages reverse after 0.55 s in Casual and 0.2 s in Realism.

## Touch controls

Both modes use the same spring-centered steering slider. Thumb position
sets rack position directly, ignoring offsets under one CSS pixel at center.
At parking speed a quarter slide gives a quarter of full steering angle.
At speed Realism maps travel to the available steering angle and Casual
also adjusts for grip and the car's rotation. The cockpit wheel follows
the resulting front wheel angles in both modes.

To smooth abrupt jumps, the rack can turn at up to 3.5 center-to-lock
lengths per second at parking speed, rising to 6.5 between 7 and 13 m/s.
It unwinds at 8 per second, returning from full lock in 125 ms on release.

Gas, Brake and Handbrake are independent hold buttons. Slide from one
to another to switch without lifting, or hold two at once with separate
fingers.

## Steering

The first steering-only setup kept the slow rack from Realism and also
reduced its range. A tap was easy to modulate but took too long to change
the car’s direction. Three references informed the revision.

- [BeamNG.drive 0.26](https://www.beamng.com/game/news/patch/beamng-drive-v0-26/)
  separates steering speed at high speed from limiting excessive steering into a corner.
- [Forza Motorsport](https://support.forza.net/hc/en-us/articles/21423900676371-Forza-Motorsport-Advanced-Wheel-Tuning)
  describes how Normal steering changes the response to rapid reversals through yaw inertia.
  Our car keeps its original inertia and uses measured yaw rate as feedback instead.
- [Vehicle Physics Pro](https://vehiclephysics.com/advanced/misc-topics-explained/)
  relaxes steering limits when the player countersteers into a slide.

Casual softens the first part of a steering key press. At launch, a
small rack deflection gets about a tenth of the usual steering angle.
A smooth ramp restores the full mechanical range near the edge.

Between 8 and 13 m/s, keyboard steering switches to a response of
`r × (0.25 + 0.75 × |r|)` for normalized rack input `r`. Above 78%
travel, the angle eases towards full input, reaching it at 96%. This
helps a sustained key press hold a tight turn. When the driver steers
against the current rotation, the center softening eases off to
let the wheels respond quickly. The rack travels at up to 3.15 units
per second on entry, 7 on release and 12 when changing direction.
Releasing the controls returns the rack to center.

The angle calculation uses the same blend. A bicycle model gives
an initial full-input angle of `atan2(L × a, v²) + 0.009` radians, where
L is wheelbase and v is forward speed. The reference acceleration a starts
at 9.3 m/s² on dry asphalt. It falls by up to 40% as the average of the
four wheel friction coefficients falls from 0.98 to 0.33. A 100 ms filter
smooths the transition across patchy surfaces. Tire grip and load transfer
still determine the forces at each contact.

Compare the requested angle to `atan2(L × yaw rate, v)`. The difference
adds angle at turn-in, then takes it out as the car rotates. If the body
slides outwards by more than 0.032 radians, the steering eases further.
On low grip the driver can also apply more opposite lock to catch a slide.
Feedback cannot steer against the rack or exceed the original mechanical lock.

## Sustained cornering

The surveyed right turn near 1.10% has a centerline radius of roughly
19–27 m near its tightest sections, estimated from the change in heading
over 8 m. At 50 mph (22.35 m/s), `v² / R` gives about 1.9–2.7 g.
Increasing steering lock alone would saturate the tires. Casual uses
arcade cornering forces to reach this speed on a wide line. These
accelerations exceed the modeled B5's physical grip.

Extra cornering force starts at 45% of rack travel and reaches full strength
at 96%. It fades in between 8 and 21 m/s. The steering target gains
up to 12.6 m/s² of reference acceleration on dry pavement. This keeps the
tighter front response from pulling the car too far inside the bend. For keys the
entire gain follows the cornering force ramp. The slider includes half
the available gain in the angle calculation from center, then adds the
rest along the ramp. Both fade back to the ordinary target as grip falls.
Parking maneuvers, reverse and small corrections get no extra lateral force.

Each wheel contributes up to 1.65 times its actual lateral tire force as
additional horizontal force at the same longitudinal and lateral position
but at center-of-mass height. It turns the chassis and preserves tire scrub
without multiplying the overturning moment. The extra force ramps in with
a 40 ms time constant and fades out over a 180 ms time constant. Releasing
the steering lets the chassis settle on the existing tire forces.

The current mean friction coefficient scales the extra force down from
0.95 to zero at 0.65. A sudden change onto snow can leave the body spinning
faster than the new grip supports. While the cornering assistance fades, a
damping moment opposes excess rotation beyond about `8 μ / v` radians per
second. It cannot initiate a turn. The handbrake disables both extra force
and yaw damping. The force ramps back up from zero once the cable releases.
Both modes allow extra [opposite lock](dynamics.md) while the rear slides.

## Traction

When turning forward on a slippery surface, Casual reduces throttle in
response to wheelspin above 6.5% slip. The reduction scales with steering
and grip loss and tops out at 82%. Releasing steering restores the driver's
requested throttle. This leaves straight-line acceleration, reverse and
intentional handbrake slides alone. The engine torque curve stays shared.

## Braking

Both modes use the [A8 brake profile and four-channel ABS](dynamics.md#a8-front-brakes).
Casual builds pressure in 62.5 ms and maps half pedal to 72.5% of full
pressure, so a quick tap slows the car sooner.
The brake torque limit at each wheel accounts for its load, grip and
engine drag. Steering reserves more grip for cornering, especially at the rear.

Casual adds a force at the center of mass opposite the direction of travel,
up to 51% of the actual tire braking force. This arcade assist lets the car
stop more quickly than the physical brakes alone would allow. It also
counteracts the pull when one side brakes harder and helps align the body
with the direction of travel during a slide. These assists fade out below
4.5 m/s and drop to zero at 1.5 m/s. Pulling the handbrake disables them.

The [braking checks](brakes-check.mjs) measure straight stops and a
one-second steering input under full braking from 60 mph. In the turning
test the car must change direction and stop without spinning on dry and
wet asphalt, gravel and snow. Another test places snow under the right
wheels and checks that braking straight keeps lateral drift below 0.5 m.

## Reproduction

Run `node scripts/flagstaff/casual-check.mjs` with Node 26. The first test
launches at 94.25% with a fixed command on the keyboard steering curve.
Over the first 18 m at full throttle, 6.2% right steering moves the car
0.19 m sideways, 10% moves it 0.32–0.33 m and 14% moves it 0.51 m. The earlier
linear response at launch gave 1.48 m, 2.39 m and 3.36 m respectively.

The comparison at speed starts both runs with the same launch to 20 m/s. The
selected mode then takes over for one second. Travel is measured perpendicular
to the initial heading. Input durations are rounded to the nearest physics tick.

| Control | Casual | Realism |
| --- | ---: | ---: |
| Desktop, 220 ms left key then coast | 0.63 m | 1.39 m |
| Keyboard curve, 40% left and 75% gas for 650 ms then coast | 0.68 m | 2.31 m |
| Slider, 10% right for 650 ms while coasting | 0.65 m | 0.81 m |
| Slider, 25% right for 650 ms while coasting | 1.53 m | 1.86 m |
| Slider, 50% right for 650 ms while coasting | 2.68 m | 2.93 m |

The tight right-turn replay starts from rest at 0.61%. At 60 Hz it holds
right during frames 155–172 and 248–409 and holds gas except for a lift
during frames 294–333. Mobile uses 50% travel on approach and 95% in
the turn. Desktop uses full key input. Both keep all four wheels on asphalt through
the exit at 1.60%.

| Road mesh | Speed at 1.10% | Range from 1.00% to 1.38% | Peak roll |
| --- | ---: | ---: | ---: |
| Desktop | 50.45 mph | 47.2–54.7 mph | 3.1° |
| Mobile | 50.32 mph | 47.4–54.2 mph | 3.9° |

The test also replays the opening bend with a throttle lift and ±3% steering
jitter on mobile and checks full steering lock at rest. It compares all
vehicle and wheel state at every frame of identical straight-line inputs,
including partial throttle, shifts, coasting and handbrake, on dry and wet
pavement, a snowy section and a steep grade. The separate
[braking checks](brakes-check.mjs) compare stopping distances and wheel slip.

The level-ground test enters each surface at 20 m/s, holds full right for
one second, then full left for one second and coasts straight for one second.
The delay runs from opposite input until the body’s yaw rate changes sign.
Peak sideslip is the largest angle between body heading and direction of travel.

| Test surface | Key delay | Key peak sideslip | Slider delay | Slider peak sideslip |
| --- | ---: | ---: | ---: | ---: |
| Dry asphalt | 179 ms | 2.7° | 183 ms | 2.9° |
| Wet asphalt | 292 ms | 4.3° | 250 ms | 4.4° |
| Snow | 300 ms | 4.5° | 254 ms | 4.6° |
| Gravel | 288 ms | 4.0° | 254 ms | 4.3° |
| Asphalt with snow on one side | 279 ms | 4.5° | 258 ms | 4.6° |

The final replay holds right for five seconds from 50 mph and releases
for two seconds. It covers dry asphalt, a 250 ms patch of snow and an
abrupt change to continuous snow 800 ms into the turn. The continuous snow
case also runs under full throttle to check traction control. These are controlled
simulation tests on level ground.
