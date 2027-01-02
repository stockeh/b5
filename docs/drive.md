# Driving guide

[PROJECT B5](../README.md) · [Local setup](README.md#local-setup) · [Controls](#controls) · [Course shortcuts](#course-shortcuts) · [Crash room](#crash-room)

## Showroom

Drive the pearl white B5 A4 from Gregory Canyon in Boulder to the Walker Ranch Loop trailhead, 7.35 miles along Flagstaff Road. Choose a mode below **Play** or use the car icon beside Settings to open the [showroom](http://localhost:3000/showroom).

The showroom puts the A4 on a turntable under a ring light. Tap the camera to expand **Exterior**, **Cockpit**, **Engine** and **Brakes**. Drag to look around and pause the turntable, then use the play icon to restart rotation. From an active session, **Home** returns to the same course position and driving mode.

Open **Stage III** and drag across the dyno to read crank horsepower, torque and boost at any engine speed. The 1.8T body houses the game's simulated 2.7T V6 drivetrain. Output follows the car's elevation on Flagstaff Road. Try the [start](http://localhost:3000/showroom) and [higher up the road](http://localhost:3000/showroom?m=6550). The road test runs a separate car on dry, level asphalt at that elevation in the selected driving mode. **Gearing & chassis** shows the JHM shifter, shift points and vehicle specifications. [How the game calculates these figures](../scripts/flagstaff/powertrain.md#showroom-measurements).

The A4 starts on silver VMR V710 wheels. Use the wheel button in **Exterior** to switch to the silver B7 A4 or gunmetal B5 Avus wheels. The browser remembers your choice. The [B7](https://www.ecstuning.com/Audi-B7_A4-Quattro-2.0T/Wheels/OEM_Wheels/17_inch/) and [Avus](https://www.vaglinks.com/Docs/Catalogues/Audi_A4-S4_Accessories.pdf#page=38) share a 17×7.5 ET45 fitment. The [V710](https://www.purems.com/Products/V710-1885-5112-HS35VMR-V710-Rim-Hyper-Silver) uses 18×8.5 ET35. Its 225/35R18 profile is an estimate from the parked photos. The selection carries over to the drive and changes the appearance only.

## Controls

Each page load starts in **[Casual](../scripts/flagstaff/casual.md)** on mobile and **Realism** on desktop. Casual softens short steering key presses, responds quickly to countersteering and adds cornering grip on dry pavement. It also strengthens partial braking, stabilizes stops on uneven surfaces and eases power when wheels spin in slippery turns. You still choose your line and when to brake. Both platforms use the same driving model and Stage III engine. Your mode stays selected when you return Home.

| Control | Action |
| --- | --- |
| W | Gas, in every gear with manual shifting. With automatic shifting, brake in reverse and hold to return to first gear. |
| A / D | Steer left / right |
| S | Brake. With automatic shifting, hold below 2 mph for 0.2 seconds in Realism or 0.55 seconds in Casual to engage reverse. |
| < / > or ← / → | Downshift / upshift in Realism. Downshift from first below 5 mph for reverse. |
| Space | Rear handbrake |
| RESET or R | Return to the right lane 25 m before the incident at a quarter of your original speed. A hard impact enables RESET immediately and resetting repairs the car. With all four tires off the road, it appears after 1 second or as soon as the car’s center reaches 3 m beyond the edge. |
| L | Toggle headlights and running lights. Return Home to restore automatic timing. |
| Eye icon beside Settings or V | Cycle through chase (default), hood and driver’s seat. |
| Drag the scene | Pan the camera. On mobile, start the drag above the driving controls. Chase holds for 2.3 seconds after release, then eases back to center. Hood and driver’s seat each keep their own angle until you drag again or reload. |
| Left steering slider | Slide a little for small corrections or farther for tighter turns. Lift to center the steering. |
| Gas and Brake | Hold to drive or brake. Slide between pedals or hold Brake at a stop to reverse. |
| Handbrake above the pedals | Hold to apply the rear handbrake, independently of steering and pedals. |
| Home or Esc | Pause at the current position and return Home. Play resumes the drive. |
| Course slider | Place the car in the right lane at 0–100% of the route, at rest. |

For more room on iPhone, use Safari’s **Share → Add to Home Screen**, leave **Open as Web App** enabled and launch Flagstaff from the Home Screen.

## Cameras and mirrors

The mounted cameras follow the body over bumps and through pitch and roll. In the driver’s seat, the steering wheel follows the front wheels and the needles track engine RPM and road speed on the original printed dials. The FOV slider sets a reference angle for the current view. The driver’s seat starts at 48° and remembers its own setting. Chase and hood share a 60° default. Each view offsets the angle for its framing and screen shape.

The rear-view and side mirrors show the road behind you in real time. Drag to look toward either door and see the view shift with your head. Each side mirror uses its own angle and curvature. Only mirrors in view render a reflection.

On Home, the camera pans around a separate car driving from your current course position. The preview stays still if your device requests reduced motion. Play resumes your own car where you left it. The car waits for the first driving input after placement. Once moving, it can roll backward on a grade. Realism shifts manually on a keyboard unless **Shifting** in Settings is set to Auto. Casual, touch devices and `?shift=0` shift automatically. If you hold the gas near redline, the shift keys appear in the bottom right and gently pulse red. It appears after one second if you have never shifted and after three seconds once you have. Lugging the engine in third gear or higher brings them up too. Shifting dismisses it, and ignoring it holds the next one back for 20 seconds, doubling up to 80.

Use a WebGL 2 browser. The gear icon on Home and in the drive opens the same settings. Adjust units, field of view, local time and volume with the scene visible. Driving pauses while the menu is open. Press Esc to close settings, then Esc again to return Home.

## Sound and daylight

Sound starts after you interact with the game. **Volume** defaults to 85% and stays saved on this device. Set it to zero to mute. Home has mountain wind, birds and soft tire noise. On the first Play, listen for the A4’s cold idle. Accelerate through the gears to hear the turbos spool, then brake for the downshift blips. Straddling the edge of the pavement brings up gravel on that side of the car. Orbit behind the car for the exhaust, switch to the hood for the intake or take the driver’s seat for the quieter cabin. The [audio notes](../scripts/flagstaff/audio.md) cover the recordings, generated layers and camera effects.

The time slider covers March 13, 2023 in Boulder, Colorado. The game starts at **4:47 PM MDT** by default, with the sun about 24.7° above the horizon. The western ridge shades the start of the route well before the sun sets over a flat horizon. Try **3:50 AM** at **69%** to see the waning Moon to the southeast. Headlights and running lights switch on at 6:45 PM and off at 7:35 AM MDT.

The low cloud banks and higher wisps move at different speeds, with stronger winds in the afternoon. Sunlight and moonlight scatter through the low clouds. Move the time slider back to the same minute to see the same formations.

The low beams use [B5 Valeo D2S projector comparisons](https://www.audizine.com/threads/official-b5-a4-s4-headlight-and-hid-thread.470440/) and [HELLA’s light distribution diagrams](https://www.hella.com/techworld/en/technical/automotive-lighting/light-distribution/) as visual references. Each beam has a lower cutoff on the left and a small step up to the right. Color and intensity are tuned for the game's exposure.

The [motion shader](../components/flagstaff/motion.ts) follows each wheel’s axle and angular speed over a 9 ms exposure. It traces the curved wheel face across the gaps between spokes, so the brakes and road visible through them don’t leave sharp outlines. The scenery uses a shorter 4.5 ms exposure. Nearby rails and trees move across more pixels than distant hills, while a camera pan also carries the skyline. Reduced motion disables this scenery effect. The [atmosphere](../components/flagstaff/atmosphere.ts) adds distance haze and a thin layer of mist along snowy sections. Both effects share the existing final render pass and use fewer samples on mobile.

## Course shortcuts

For the tight right at **1.10%**, start at **0.61%** in Casual. Accelerate, tap right on approach (half travel on the slider), then hold right from about **0.90%** (near full travel). Briefly lift off the throttle around **1.02%**, get back on it around **1.17%**, and unwind at **1.40%**. The [replay](../scripts/flagstaff/casual-check.mjs) reaches the apex at 50 mph.

For a quick test, try the guardrail at **4.50%**, the aspen grove at **68.14%**, the downhill straight at **94.25%** or the gravel at **99.95%**. With the slider focused, arrow keys step 0.01% (about 1.18 m). Home and End jump to the endpoints. The percentage follows the nearest surveyed road and holds at the last known station beyond 25 m off course.

## Crash room

With `pnpm dev` running, open the [crash room](http://localhost:3000/crash) directly. Production builds return 404 for this route. Select an impact, choose 5–120 km/h and press **Run**. **Space** runs or pauses the test, **R** resets, and **0.25× / 1×** switches playback speed. Drag to orbit and scroll or pinch to zoom. The obstacle fades after contact so you can inspect the damage.

- Compare **40% left** and **40% right** at 64 km/h with **Full front**. Watch the car rotate and compare the two front wheel openings.
- Compare **Center pole** and **Wheel strike** at the same speed. The narrow strike at the right corner can tear off the wheel. **Side pole** sends the car sideways into the post.
- In **Rear wall** the Audi reverses into a fixed wall. In **Rear strike** a guided 1,500 kg barrier hits a stationary Audi. The slider sets the speed of whichever object moves.

The same [damage model](../scripts/flagstaff/dynamics.md#impact-damage) runs on the road. A hard hit can buckle a panel, crack glass, free a bumper or lid, bend a wheel or tear it off. Damage stays with your car through Home and Play. RESET or moving the course slider restores it. The showroom and Home preview stay undamaged.
