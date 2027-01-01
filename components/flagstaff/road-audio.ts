import type { AudioLoops } from "./audio-loops";
import { chassis } from "./dynamics";
import type { VehicleState } from "./game";

const unit = (x: number) => Math.max(0, Math.min(1, x));

function texture(buffer: AudioBuffer) {
  const data = buffer.getChannelData(0);
  for (let i = 0; i < 64; i++) {
    data[i] *= i / 64;
    data[data.length - i - 1] *= i / 64;
  }
  return Promise.resolve({ buffer, start: 0, end: buffer.duration });
}

// Short clusters of grains breaking under the tread. A soft continuous
// bed of compressed powder underneath keeps this distinct from stone hits.
function snowCrust(context: BaseAudioContext) {
  const buffer = context.createBuffer(1, 73913, 24000);
  const data = buffer.getChannelData(0);
  let powder = 0, crackle = 0, pressure = 0;
  for (let i = 0; i < data.length; ++i) {
    if (Math.random() < .002) crackle = Math.random();
    crackle *= .998;
    pressure += .013 * (crackle - pressure);
    powder += .21 * (2 * Math.random() - 1 - powder);
    data[i] = powder * (.25 + .19 * pressure);
  }
  return texture(buffer);
}

// Rubber in a sustained slide excites several resonances together.
// Let their frequencies wander independently as the contact patch flexes.
function squeal(context: BaseAudioContext) {
  const buffer = context.createBuffer(1, 114719, 24000);
  const data = buffer.getChannelData(0);
  for (const hz of [1060, 1490, 2050]) {
    let a = 0, b = 0, drift = 0, coefficient = 0;
    const decay = .995;
    let rasp = 0;
    for (let i = 0; i < data.length; i++) {
      if (i % 64 === 0) {
        drift = .98 * drift + .012 * (Math.random() - .5);
        coefficient = 2 * decay * Math.cos(2 * Math.PI * hz * (1 + drift) / buffer.sampleRate);
      }
      const noise = Math.random() * 2 - 1;
      const x = coefficient * a - decay * decay * b + noise;
      b = a;
      a = x;
      rasp += .61 * (noise - rasp);
      data[i] += .0022 * x + .089 * rasp;
    }
  }
  return texture(buffer);
}

// The initial tire slap excites a lower, longer chassis resonance.
function bumpStop(context: BaseAudioContext) {
  const buffer = context.createBuffer(1, 4800, 24000);
  const data = buffer.getChannelData(0);
  let slap = 0;
  for (let i = 0; i < data.length; ++i) {
    const t = i / buffer.sampleRate;
    slap += .38 * (2 * Math.random() - 1 - slap);
    data[i] = unit(t * 800) * (slap * Math.exp(-136 * t) +
      .42 * Math.sin(2 * Math.PI * 78 * t) * Math.exp(-28 * t) +
      .27 * Math.sin(2 * Math.PI * 153 * t) * Math.exp(-54 * t));
  }
  return buffer;
}

export function roadAudio(context: BaseAudioContext, road: AudioNode, { bed, loop }: AudioLoops) {
  // Share each texture across the four corners. Weight its playback rate
  // and stereo position by the contribution of each loaded contact.
  function layer(asset: ReturnType<typeof bed>, cutoff?: number) {
    const pan = context.createStereoPanner();
    pan.connect(road);
    const play = loop(asset, pan, cutoff);
    let gain = 0, balance = 0, pitch = 0, rate = 1;
    return {
      add(side: number, level: number, speed: number) {
        gain += level;
        balance += side * level;
        pitch += speed * level;
      },
      update(right: number) {
        if (gain > 0) {
          rate = pitch / gain;
          pan.pan.setTargetAtTime(.43 * right * balance / gain, context.currentTime, .045);
        }
        play(gain, rate, .045);
        gain = balance = pitch = 0;
      },
    };
  }

  const rush = loop(bed("ridge"), road, 2600);
  const tread = layer(bed("tread")), spray = layer(bed("spray"));
  const grit = layer(bed("grit")), earth = layer(bed("grit"), 950);
  const crust = layer(snowCrust(context), 3200);
  const rubber = layer(squeal(context), 3900);
  const layers = [tread, spray, grit, earth, crust, rubber];
  const knock = bumpStop(context);
  const playing = new Set<AudioBufferSourceNode>();
  const travel = [0, 0, 0, 0];
  let ready = false, nextBump = 0;

  function update(state: VehicleState, wet: number, dt: number, right: number) {
    const speed = Math.hypot(state.vx, state.vz);
    const air = unit(speed / 48);
    rush(.56 * air ** 1.6, 1.22 + air * .76);

    let bump = 0, balance = 0, total = 0;
    for (let i = 0; i < state.wheels.length; i++) {
      const w = state.wheels[i];
      const side = i % 2 ? 1 : -1;
      const compression = w.travel - travel[i];
      travel[i] = w.travel;
      if (!w.load || state.damage?.wheels[i] === 1) continue;

      // Only rapid, loaded compression transmits a knock. Skip the first
      // pose, seeks and pauses. The progressive stops begin at +37 mm.
      if (ready && dt > 0 && dt < .15 && compression > 0) {
        const strength = unit((compression / dt - .3) / 1.35) *
          unit(w.load / 7600 + Math.max(0, w.travel - .037) / .028);
        bump = Math.max(bump, strength);
        balance += side * strength;
        total += strength;
      }

      const rolling = Math.abs(w.omega) * chassis.radius;
      const patchSpeed = Math.max(speed, rolling);
      const pace = unit(patchSpeed / 32);
      const load = Math.min(1.24, Math.sqrt(w.load / 4200)) / 4;
      const motion = load * Math.sqrt(pace) * unit((patchSpeed - .08) / 1.25);
      if (!motion) continue;

      // Side scrub builds near the grip limit. Locked wheels stop making
      // tread noise, but continue to slide, plow loose material and spray.
      const slip = Math.hypot(w.slipRatio, 1.3 * w.slipAngle);
      const slide = unit((slip - .09) / .24) * unit((patchSpeed * unit(slip) - .65) / 4);
      const snow = w.contact?.snow ?? Number(w.surface === "snow");
      const gravel = (1 - snow) * (w.contact?.gravel ?? Number(w.surface === "gravel"));
      const bare = 1 - snow - gravel;
      const dirt = w.surface === "dirt" || w.contact?.surface === "dirt" ? bare : 0;
      const asphalt = bare - dirt;
      const turning = unit(rolling / Math.max(speed, .5));
      tread.add(side, motion * turning * (.54 * asphalt + .19 * gravel + .32 * dirt + .13 * snow),
        .6 + .72 * unit(rolling / 32));
      spray.add(side, motion * wet * (.68 * asphalt + .29 * gravel + .2 * dirt) * (1 + .3 * slide),
        .78 + .5 * pace);
      const churn = motion * (1 + .67 * slide);
      grit.add(side, churn * gravel * (.87 - .23 * wet), .75 + .78 * pace + .17 * slide);
      earth.add(side, churn * dirt * (.93 - .23 * wet), .48 + .48 * pace);
      crust.add(side, churn * snow * .8, .54 + .65 * pace);
      const lateral = unit(Math.abs(w.slipAngle) / .38);
      rubber.add(side, load * asphalt * Math.sqrt(slide) * (.57 - .4 * wet),
        .62 + .16 * pace + .14 * lateral + .09 * turning - .08 * slide);
    }
    ready = true;
    for (const layer of layers) layer.update(right);

    if (bump > .035 && context.currentTime >= nextBump) {
      const source = context.createBufferSource();
      const pan = context.createStereoPanner();
      const level = context.createGain();
      source.buffer = knock;
      source.playbackRate.value = 1.12 - .26 * bump + .09 * Math.random();
      level.gain.value = .54 * Math.sqrt(bump);
      pan.pan.value = .48 * right * balance / total;
      source.connect(level).connect(pan).connect(road);
      source.onended = () => playing.delete(source);
      playing.add(source);
      source.start();
      nextBump = context.currentTime + .07;
    }
  }

  return {
    update,
    dispose() {
      for (const source of playing) source.stop();
      playing.clear();
    },
  };
}
