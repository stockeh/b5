# Flagstaff audio

The [Web Audio mixer](../../components/flagstaff/audio.ts) runs entirely in the browser.
The first interaction opens a single context and fetches the [local clips](../../public/audio).
Settings fades the vehicle down and leaves the landscape audible. Mute, hidden tabs
and the showroom suspend playback. The mix contains no music.

## Engine sources

The [cold idle](../../public/audio/b5-cold-idle.wav) is a 2.4-second loop of
an A4 1.8T engine already running. The edit reduces handling noise, equalizes
the low mids and overlaps six pulses at the loop boundary.

The [simulated driveline](powertrain.md) has the B5 S4's 2.7T V6. Six pulses per
two revolutions give a firing frequency in Hz of RPM divided by 20. The recording's
dominant 65 Hz pulse fits a V6 at 1,300 rpm. On first Play it settles to 850 rpm
over 6.5 seconds or hands off as the actual RPM climbs. The raised idle affects
sound only. The tachometer and vehicle physics keep their simulated values.

The higher-load S4 sounds are approximations generated with OpenAI Sound.
The exhaust sweep was resampled by firing phase for 2,200, 3,500, 4,700 and
6,000 rpm. The intake uses its own 4,600 rpm loop. The six engine samples use
24 kHz, 16-bit mono PCM with whole 720° cycles. The [engine mixer](../../components/flagstaff/engine-audio.ts)
corrects for resampling at the device rate and blends adjacent RPM bands.

The mixer reads effective throttle and signed clutch torque from the simulation.
On an upshift, induction drops during the 180 ms selector movement. The 130 ms
clutch take-up brings the load back, with a short shudder if the crank and
gearbox speeds still differ. On a downshift you hear the actual rev match,
which ends when the engine catches up. Closed-throttle engine braking brings
out the lower exhaust note from the individual cylinder banks.

The K04 recirculation sound follows pressure left over after a lift, using
the same altitude-adjusted boost target as the driveline. The gear whine
follows the 01E output shaft and selected gear's tooth count. Reverse brings
the whine forward in the mix. Filtered noise supplies the mechanical details.

### Exhaust

The 2.7T fires in the order 1–4–3–6–2–5, alternating between two banks
with a turbo on each. See [Audi Self-Study Programme 198, page 5](https://www.vaglinks.com/Docs/Audi/B5/S4/Audi_S4_engine_english.pdf#page=5).
At 4,700 rpm the combined firing tone is 235 Hz and each bank pulses at
117.5 Hz. The recordings already carry a strong combined tone, so the
synthesized bank pulses skip that harmonic. Both banks follow the same
crank phase as the recordings, with slight changes in pulse strength
over 47 four-stroke cycles. They fade in above 1,300 rpm, leaving the
recorded idle intact.

One path arrives 0.42 ms later and softer, so the bank notes remain
audible after the two paths join. As throttle, boost and clutch torque
rise, the mixer trades some of the recorded note for these pulses. A
broad 460 Hz resonance adds body. The pulses also shape the flow noise
around 1,750 Hz for a rasp that grows at high RPM. Lifting removes that
texture and brings out the lower bank rhythm under engine braking.
The path difference and resonances are estimates for a muffled street
exhaust.

## Tires and suspension

The [road mixer](../../components/flagstaff/road-audio.ts) weighs each wheel by
its load and the fractions of tread on gravel, snow and the underlying ground.
A wheel can move onto a soft shoulder before the whole car leaves the lane.
The mixer places the sound on that side and follows the camera as it turns.
A lifted or detached wheel contributes no contact sound.

Rolling speed drives tread noise. A locked tire still scrubs along the ground,
while a spinning wheel can throw dirt or water at low vehicle speed. Wetness
raises spray and reduces squeal. Loose gravel gets sharper stone hits than
dirt. The mixer synthesizes snow crunch, tire friction and a short suspension
knock from rapid, loaded compression. Suspension events use the displayed
travel, so very short bumps may merge at low frame rates.

## Contact and damage

The [collision solver](../../components/flagstaff/collisions.ts) preserves the
strongest normal impact and the fastest loaded scrape between pictures.
Each has its own contact side and material. The
[impact mixer](../../components/flagstaff/impact-audio.ts) distinguishes steel
rails, narrow posts, wood and stone or concrete. Sliding friction follows
the speed along the obstacle. A hard blow adds body thump, metal buckling
and loose hardware. Only the first attack of the original impact recording
plays. The car reports parts breaking away separately. Recovery and course
seeks clear the sounds of the previous incident.

## Environment and listening position

OpenAI Sound supplied the original wind, birds, tread, water, gravel,
collision and dashboard switch clips. The [loop mixer](../../components/flagstaff/audio-loops.ts)
crossfades loop ends once after decoding and shares the wind recording
between the landscape and the moving car. New synthesized effects use
estimated resonances and decay times. These are listening approximations.

The [landscape mixer](../../components/flagstaff/landscape-audio.ts) follows
the sky's afternoon wind cycle. Higher, exposed sections carry more wind.
Nearby pine crowns pull the forest sound toward the trees, and a low-pass
filter softens bird calls as the sun sets while keeping foliage audible.

The [spatial mixer](../../components/flagstaff/spatial.ts) measures the distance
from the camera to the intake, exhaust and road. Changes in travel time produce
Doppler shift. A chase camera moving at a steady distance hears steady pitch.
Turning in the seat changes the direction, ear timing and tone. A camera cut
crossfades between two delay taps. Short reflections approximate the slopes
and tree cover on each side of the car, with less return over snow.

## Listening checks

Run `pnpm test:audio --render` with system Chrome. Listen to both stereo
WAVs under `build/flagstaff/check/` with headphones. The browser renders
the shipping mixer offline at 40 updates per second.

| File | Time (s) | Listen for |
| --- | --- | --- |
| `drive-audio.wav` (44.1 kHz) | 0–5 | Home, then Play and cold idle at 2 |
| | 5–12 | Acceleration through third gear, hood at 8, driver's seat at 10, lift at 11 |
| | 12–23 | Two braking downshifts, chase orbit, reverse at 16, Home at 21 and mute |
| `stages-audio.wav` (48 kHz) | 0–8 | Daylight in the trees, night at 3, open ridge at 6 |
| | 8–18 | Dry pavement, wet pavement, gravel with a right-front bump, dirt and snow at two-second intervals |
| | 18–23 | Side slip, then three seconds of locked wheels |
| | 24–29 | Right post, left wood, right rail and a slowing scrape |
| | 29–33 | 75 km/h frontal crash, a scripted part release, Settings and mute |

The second render holds speed and RPM constant across surfaces, injects
matched contact events and then runs the [frontal crash simulation](../../components/flagstaff/crash-test.ts).
An isolated tailpipe check at 4,700 rpm compares the power in the bank,
firing and second harmonic tones under boost and on overrun.
The checks also compare shift levels, surface detail, stereo placement, crash
tails, headroom and silence after mute. Separate spatial checks cover pitch,
camera cuts, ear timing, cabin filtering, reflections and tree cover.
