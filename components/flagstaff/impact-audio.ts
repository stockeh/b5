import type { Impact } from "./collisions";

const unit = (x: number) => Math.min(1, Math.max(0, x));

// Approximate resonances in Hz and decay times in seconds. The obstacle
// rings independently of the crumpling B5. A short steel upright has much
// less bass and more treble than a continuous beam.
const surfaces = {
  metal: { modes: [183, 416, 743, 1636], decay: .092, scrape: 1460, q: 3.6, rate: .94 },
  post:  { modes: [354, 885, 1341, 2075], decay: .074, scrape: 2410, q: 4, rate: 1.32 },
  stone: { modes: [96, 275, 696, 1258], decay: .021, scrape: 930, q: .83, rate: 1.04 },
  wood:  { modes: [156, 321, 618, 905], decay: .034, scrape: 420, q: 1.1, rate: .68 },
};

export function impactAudio(
  context: BaseAudioContext,
  road: AudioNode,
  load: (url: string) => Promise<AudioBuffer>,
) {
  let strike: AudioBuffer | undefined;
  void load("/audio/impact.wav").then(buffer => { strike = buffer; }).catch(() => {});

  const rate = 24000;
  function sound(duration: number, sample: (time: number) => number) {
    const buffer = context.createBuffer(1, Math.round(rate * duration), rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = sample(i / rate);
    return buffer;
  }

  // Synthesize short transients once. Multiple inharmonic modes are
  // excited together, with the higher frequencies damping out first.
  function knock({ modes, decay }: typeof surfaces.metal) {
    return sound(6 * decay, t => {
      let value = 0;
      for (let i = 0; i < modes.length; i++) {
        value += (.105 - i * .012) * Math.sin(2 * Math.PI * modes[i] * t) *
          Math.exp(-(1 + .12 * i) * t / decay);
      }
      return value + .66 * (Math.random() - .5) * Math.exp(-t * 4 / decay);
    });
  }
  const knocks = {
    metal: knock(surfaces.metal), post: knock(surfaces.post),
    stone: knock(surfaces.stone), wood: knock(surfaces.wood),
  };
  // A brief, downward-pitched body thump also survives the cabin low pass.
  const thump = sound(.38, t =>
    (.49 * Math.sin(2 * Math.PI * (58 * t + .92 * (1 - Math.exp(-64 * t)))) +
      .22 * Math.sin(2 * Math.PI * 131 * t)) * Math.exp(-19 * t));

  // Successive folds buckle with a broad low-mid crunch, followed by
  // progressively smaller plastic cracks. Generate the pulses on the
  // sample clock so their attack survives a low frame rate.
  let rumble = 0, panel = 0, crack = 0, fold = 0;
  const crush = sound(.68, t => {
    const noise = Math.random() * 2 - 1;
    rumble += .049 * (noise - rumble);
    panel += .28 * (noise - panel);
    if (t === 0 || Math.random() < .004) fold = .55 + .45 * Math.random();
    if (Math.random() < .024) crack = Math.random();
    fold *= .993;
    crack *= .948;
    return Math.tanh((rumble * 2.6 + .67 * panel) * (.25 + fold) + noise * crack * .63) *
      unit(t / .018) * Math.exp(-t * 7.4);
  });

  // Loose trim and hardware vibrating after a hard blow. Individual
  // ticks have a much sharper leading edge than the panel folds.
  let tick = 0, step = 0, phase = 0;
  const rattle = sound(.81, t => {
    if (Math.random() < .0026 * (1 - t)) {
      step = 2 * Math.PI * (1100 + 3900 * Math.random()) / rate;
      tick = .3 + .7 * Math.random();
      phase = 0;
    }
    phase += step;
    tick *= .988;
    return (.29 * Math.sin(phase) + .78 * (Math.random() - .5)) * tick * Math.exp(-4.8 * t);
  });

  // Irregular catches in sheet metal. At low speed the grain passes slowly,
  // accelerating and brightening as the side of the car slides faster.
  let grain = 0;
  const rough = sound(1.13, () => {
    if (Math.random() < .014) grain = .3 + Math.random() * .7;
    grain *= .987;
    return (Math.random() * 2 - 1) * (.17 + .83 * grain);
  });
  const drag = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const friction = context.createGain();
  const bearing = context.createStereoPanner();
  drag.buffer = rough;
  drag.loop = true;
  filter.type = "bandpass";
  friction.gain.value = 0;
  drag.connect(filter).connect(friction).connect(bearing).connect(road);
  drag.start();

  const playing = new Map<AudioBufferSourceNode, GainNode>();
  function play(buffer: AudioBuffer, volume: number, rate: number, side: number, delay = 0) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    const pan = context.createStereoPanner();
    pan.pan.value = side;
    source.buffer = buffer;
    source.playbackRate.value = rate;
    gain.gain.value = volume;
    source.connect(gain).connect(pan).connect(road);
    playing.set(source, gain);
    source.onended = () => { playing.delete(source); };
    const when = context.currentTime + delay;
    source.start(when);
    if (buffer === strike) {
      // Only the sheet-metal attack. The second rebound on the original
      // take would sound even if the car never made a second contact.
      gain.gain.setTargetAtTime(0, when + .06 / rate, .018);
      source.stop(when + .21);
    }
  }

  let last = -Infinity, strength = 0, lastSlide = -Infinity, lastRelease = -Infinity;
  function update(hit?: Impact, right = 1) {
    if (!hit) return;
    const now = context.currentTime;
    const side = (hit.side ?? 0) * right * .65;
    if (hit.slide > .6) {
      const pace = unit(hit.slide / 25);
      const texture = surfaces[hit.slideMaterial ?? hit.material];
      const pan = (hit.slideSide ?? hit.side ?? 0) * right * .68;
      bearing.pan.setTargetAtTime(pan, now, .018);
      drag.playbackRate.setTargetAtTime(.55 + pace, now, .024);
      filter.frequency.setTargetAtTime(texture.scrape * (.6 + .72 * pace), now, .02);
      filter.Q.setTargetAtTime(texture.q, now, .02);
      // Automatically die away even when the next frame is a parked pose.
      friction.gain.cancelScheduledValues(now);
      friction.gain.setTargetAtTime(.76 * Math.sqrt(pace), now, .009);
      friction.gain.setTargetAtTime(0, now + .04, .044);
    }

    // A torn mount can release well after the first hit. Trigger only on
    // actual releases and limit even a whole bumper assembly to one clatter.
    if (hit.parts && now - lastRelease > .07) {
      lastRelease = now;
      const level = .17 + .05 * Math.min(4, hit.parts);
      play(crush, level * .74, 1.6 + Math.random() * .42, side);
      play(knocks.metal, level, 1.48, side, .09 + Math.random() * .05);
      play(knocks.post, level * .65, .8 + Math.random() * .2, side, .22 + Math.random() * .1);
    }

    // Coalesce a long glancing slide and adjacent beam segments, allowing
    // a harder second blow to cut through immediately.
    const rubbing = hit.slide > .6 && now - lastSlide < .12;
    if (hit.slide > .6) lastSlide = now;
    if (hit.strength < .35 || (rubbing && hit.strength < 1.3) ||
        (now - last < .16 && hit.strength < strength * 1.5)) return;
    last = now;
    strength = hit.strength;
    const severity = unit(strength / 15);
    const loudness = Math.sqrt(severity);
    const pitch = 1.14 - .33 * severity + .16 * (Math.random() - .5);
    play(thump, .56 * loudness, pitch, side * .42);
    play(knocks[hit.material], .22 + .53 * loudness, pitch, side);
    const weight = surfaces[hit.material].rate;
    if (strength > 1.4)
      play(crush, .61 * unit((strength - 1.4) / 11), pitch * weight, side, .006);
    if (strike && strength > 1.2)
      play(strike, unit((strength - 1.2) / 8) * .43, pitch * weight, side, .012);
    if (strength > 5) {
      const buckling = unit((strength - 5) / 10);
      play(crush, .39 * buckling, .64 + .18 * Math.random(), side * .7, .095);
      play(rattle, .53 * buckling, .79 + .3 * Math.random(), side, .114);
    }
  }

  function reset() {
    if (last === -Infinity && lastSlide === -Infinity && !playing.size) return;
    const now = context.currentTime;
    last = lastSlide = lastRelease = -Infinity;
    friction.gain.cancelScheduledValues(now);
    friction.gain.setTargetAtTime(0, now, .005);
    for (const [source, gain] of playing) {
      gain.gain.setTargetAtTime(0, now, .004);
      source.stop(now + .025);
    }
    playing.clear();
  }

  return {
    update, reset,
    dispose() {
      reset();
      drag.stop();
      bearing.disconnect();
    },
  };
}
