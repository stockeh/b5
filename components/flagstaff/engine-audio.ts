import type { VehicleState } from "./game";
import { fullLoad, powertrain } from "./powertrain";

// Each mono loop starts at the same firing phase and contains a whole
// number of four-stroke cycles. On the 2.7T that's six pulses per 720°.
// The 65 Hz pulse in the real A4 recording matches 1300 rpm on the V6.
const exhaustRpm = [1300, 2200, 3500, 4700, 6000];
// 01E output gear tooth counts from powertrain.ts, reverse first.
const teeth = [38, 28, 34, 32, 29, 29, 26];

function unit(x: number) {
  return Math.max(0, Math.min(1, x));
}

// At 4800 rpm one bank fires every 400 samples at 48 kHz. The second
// harmonic coincides with the strong 3rd engine order already in the
// recordings. Leave it to the samples and fill in the neighbouring orders.
function bankPulses(context: BaseAudioContext, noise: Float32Array) {
  const pulse = new Float32Array(400);
  for (let h = 1; h <= 16; h++) {
    if (h === 2) continue;
    const weight = .16 * Math.exp(-h / 6) / Math.sqrt(h);
    for (let i = 0; i < pulse.length; i++)
      pulse[i] += weight * Math.cos(2 * Math.PI * h * i / pulse.length);
  }
  // An odd number of whole cycles keeps the two banks half a pulse
  // apart. Vary the strength smoothly at each firing, including the seam.
  const count = 47 * 3;
  const buffer = context.createBuffer(1, count * pulse.length, 48000);
  const samples = buffer.getChannelData(0);
  for (let n = 0; n < count; n++) {
    const from = noise[n], to = noise[(n + 1) % count];
    for (let i = 0; i < pulse.length; i++) {
      const variation = from + (to - from) * i / pulse.length;
      samples[n * pulse.length + i] = pulse[i] * (1 + .31 * variation);
    }
  }
  return buffer;
}

export function createEngineAudio(
  context: BaseAudioContext,
  exhaust: AudioNode,
  intake: AudioNode,
  load: (url: string) => Promise<AudioBuffer>,
) {
  let disposed = false;
  let started = false;
  let coldUntil = 0;
  let lastShift = 1, lastGear = 0, lastUpdate = -Infinity;
  let readyAt = Infinity;
  let pending: VehicleState | undefined;

  function filter(output: AudioNode, type: BiquadFilterType, frequency: number, q: number) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.connect(output);
    return node;
  }

  const pipes = filter(exhaust, "lowpass", 2400, -3);
  // Keep the recorded burble audible on speakers that roll off the
  // 42–65 Hz fundamental. Only colour the idle recording.
  const idle = filter(pipes, "peaking", 320, .72);
  idle.gain.value = 4.5;
  const airbox = filter(intake, "lowpass", 2200, -3);
  const sources: AudioBufferSourceNode[] = [];

  function voice(output: AudioNode, reference: number) {
    const source = context.createBufferSource();
    const volume = context.createGain();
    volume.gain.value = 0;
    source.loop = true;
    source.connect(volume).connect(output);
    sources.push(source);
    return { source, gain: volume.gain, reference, rate: 1 / reference };
  }

  const exhaustLoops = exhaustRpm.map((reference, i) => voice(i ? pipes : idle, reference));
  // The alternating banks contribute a second, lower pulse train. Feed it
  // from the A4 too so its low exhaust note stays present under load.
  const bank = voice(pipes, 2600);
  const induction = voice(airbox, 4600);

  // 1–4–3–6–2–5 alternates banks every 120°. Let the second bank arrive
  // slightly softer and later through its own pipe. This breaks the exact
  // cancellation of the odd bank harmonics when the two streams meet.
  const chamber = filter(pipes, "peaking", 460, 1.18);
  chamber.gain.value = 3.8;
  const pressure = context.createGain();
  pressure.gain.value = 0;
  pressure.connect(chamber);
  const branch = context.createDelay(.001);
  branch.delayTime.value = .00042;
  branch.connect(pressure);
  const left = voice(pressure, 4800), right = voice(branch, 4800);
  left.gain.value = 1;
  right.gain.value = .69;

  // Drive the compressor, recirculation and gearbox filters from one
  // broadband source. Narrow bands leave some grain in the whine.
  const noise = context.createBuffer(1, 41113, 24000);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = 2 * Math.random() - 1;
  const pulses = bankPulses(context, data);

  // Start together on one audio-clock tick, even if downloads finish apart.
  // A missing clip can be covered by the neighboring loops.
  const names = ["cold-idle", ...exhaustRpm.slice(1), "intake"];
  void Promise.all(names.map(name => load(`/audio/b5-${name}.wav`).catch(() => null)))
    .then(buffers => {
      if (disposed) return;
      readyAt = context.currentTime + 0.02;
      const initial = Math.max(pending?.rpm ?? 0, powertrain.idle + 450 * unit((coldUntil - readyAt) / 5));
      function play(layer: ReturnType<typeof voice>, buffer: AudioBuffer | null, offset = 0) {
        if (!buffer) return;
        // Browser resampling can truncate a loop by one frame at 44.1 kHz.
        // Preserve crank phase over long drives using the decoded duration.
        const cycles = Math.round(buffer.duration * layer.reference / 120);
        layer.rate = buffer.duration / (120 * cycles);
        layer.source.buffer = buffer;
        layer.source.playbackRate.value = initial * layer.rate;
        layer.source.start(readyAt, offset);
      }
      exhaustLoops.forEach((layer, i) => play(layer, buffers[i]));
      play(bank, buffers[0]);
      play(left, pulses);
      play(right, pulses, pulses.duration / 6);
      play(induction, buffers[exhaustRpm.length]);
      for (let i = exhaustLoops.length - 1; i >= 0; --i) {
        if (!buffers[i]) exhaustLoops.splice(i, 1);
      }
      if (pending) update(pending);
      pending = undefined;
    });

  const airflow = context.createBufferSource();
  airflow.buffer = noise;
  airflow.loop = true;
  // Flow through the resonator rises in bursts with each exhaust pulse.
  // Modulate broadband turbulence at audio rate so it tracks every firing
  // even on slow frames. The pipe's passband stays fixed as RPM climbs.
  const flow = context.createGain();
  flow.gain.value = 0;
  flow.connect(pipes);
  const bursts = context.createGain();
  bursts.gain.value = .018;
  pressure.connect(bursts.gain);
  airflow.connect(bursts);
  bursts.connect(filter(flow, "bandpass", 1750, .95));

  function band(frequency: number, q: number) {
    const volume = context.createGain();
    volume.gain.value = 0;
    volume.connect(intake);
    const node = filter(volume, "bandpass", frequency, q);
    airflow.connect(node);
    return { frequency: node.frequency, gain: volume.gain };
  }
  const turbo = band(1400, 24);
  const bypass = band(2000, 1.05);
  const selector = band(830, 2.3);
  const clutch = band(145, 1.7);
  const mesh = band(500, 48);
  airflow.start();
  sources.push(airflow);

  function update(state: VehicleState) {
    if (disposed) return;
    if (readyAt === Infinity) {
      pending = state;
      return;
    }
    const now = Math.max(context.currentTime, readyAt);
    // The phone clip begins with the car already running. Let its raised
    // idle settle once, yielding immediately to the real driveline on launch.
    let cold = unit((coldUntil - now) / 5);
    if (state.rpm >= powertrain.idle + 450 * cold) coldUntil = cold = 0;
    const rpm = Math.max(state.rpm, powertrain.idle + 450 * cold);
    const rev = unit((rpm - powertrain.idle) / (powertrain.redline - powertrain.idle));
    // The selector seats before clutch take-up. Use the driveline's actual
    // blip, torque interruption, reapplication and limiter at every frame.
    const { effectiveThrottle: throttle, clutchTorque, gear, shiftProgress } = state;
    const boost = unit(state.boost / (1.45 * (1 + powertrain.boostCompensation)));
    const drive = unit(clutchTorque / 550) * throttle;
    const coast = unit(-clutchTorque / 70) * (1 - throttle);
    // Driven by hand, the engine strains past redline and the limiter's
    // fuel cut chops the exhaust.
    const strain = state.manual ? unit((rpm - powertrain.redline) / 800) : 0;
    const chop = state.manual && state.limiter && state.accelerator > .5 && !throttle ? .72 : 1;
    const edge = state.manual && state.limiter ? .008 : .025;

    // Interpolate neighboring takes in crank speed. The shared firing
    // component adds coherently, so only compensate the uncorrelated detail.
    const aboveIdle = unit((rpm - 1300) / 950);
    const load = aboveIdle * (.38 * throttle + .22 * drive + .40 * boost * throttle);
    const level = .27 + .07 * cold + .055 * rev + .18 * throttle + .08 * drive + .09 * boost * throttle
      - .16 * load - .11 * coast * aboveIdle;
    for (let i = 0; i < exhaustLoops.length; ++i) {
      const layer = exhaustLoops[i];
      const other = exhaustLoops[rpm < layer.reference ? i - 1 : i + 1];
      const weight = other ? unit((rpm - other.reference) / (layer.reference - other.reference)) : 1;
      const blend = weight * (1 + 0.34 * (1 - weight));
      layer.source.playbackRate.setTargetAtTime(rpm * layer.rate, now, 0.025);
      layer.gain.setTargetAtTime((level + .08 * strain) * chop * blend, now, edge);
    }
    pipes.frequency.setTargetAtTime(1700 - 650 * rev - 320 * coast + 3500 * throttle + 1800 * drive + 1600 * strain, now, .03);
    left.source.playbackRate.setTargetAtTime(rpm * left.rate, now, .025);
    right.source.playbackRate.setTargetAtTime(rpm * right.rate, now, .025);
    pressure.gain.setTargetAtTime(.49 * load + .125 * aboveIdle * coast + .16 * strain, now, .018);
    flow.gain.setTargetAtTime(load * (.23 + .79 * rev ** 2), now, .038);
    // Each bank fires at half the combined rate. Let that lower note
    // stand out during engine braking.
    bank.source.playbackRate.setTargetAtTime(rpm * bank.rate, now, 0.025);
    bank.gain.setTargetAtTime(unit((rpm - 1350) / 1500) * (.09 + .14 * load + .185 * coast), now, .048);

    induction.source.playbackRate.setTargetAtTime(rpm * induction.rate, now, 0.025);
    induction.gain.setTargetAtTime(.064 + .05 * rev + throttle * (.17 + .105 * boost), now, .016);
    airbox.frequency.setTargetAtTime(1400 + 1000 * rev + 5700 * throttle, now, .02);
    turbo.frequency.setTargetAtTime(950 + 1800 * boost + 630 * rev, now, .065);
    turbo.gain.setTargetAtTime(boost * (.03 + .08 * throttle), now, .05);
    // Only the pressure above the new request escapes back into the intake.
    // Follow the K04s' simulated bleed so a partial lift is shorter and
    // quieter than snapping shut under boost. A steady pedal stays quiet.
    const request = fullLoad(state.rpm, state.y).boost * throttle;
    const vent = unit((state.boost - request - .05) / 1.4) * (1 - throttle);
    bypass.frequency.setTargetAtTime(880 + 1750 * vent + 360 * rev, now, .023);
    bypass.gain.setTargetAtTime(.20 * vent, now, .012);

    // Tooth contact follows the output shaft even while the clutch slips.
    // Keep the forward whine well below the engine and more audible in R.
    let omega = 0;
    for (const wheel of state.wheels) omega += wheel.omega / 4;
    const shaft = omega * powertrain.finalDrive / (2 * Math.PI);
    const hz = Math.abs(shaft) * teeth[Math.max(0, gear)];
    mesh.frequency.setTargetAtTime(Math.max(80, Math.min(4400, hz)), now, 0.043);
    const meshLevel = gear < 0 ? .22 + .11 * drive : .025 + .05 * drive + .06 * coast + .08 * strain;
    mesh.gain.setTargetAtTime(unit(hz / 350) * shiftProgress * meshLevel, now, .035);

    // A quiet gate click as the selector seats, then a lower shudder only
    // while the plates transfer torque at different speeds. A matched
    // downshift has much less of that second sound than a hard 1–2 shift.
    if (lastGear === gear && state.previousGear !== gear && now - lastUpdate < powertrain.selectorTime &&
        lastShift < .92 && shiftProgress >= .92) {
      selector.gain.setValueAtTime(0, now);
      selector.gain.linearRampToValueAtTime(.17 + .08 * rev, now + .002);
      selector.gain.setTargetAtTime(0, now + .002, .015);
    }
    const ratio = gear < 0 ? powertrain.reverseRatio : powertrain.ratios[gear - 1];
    const slip = Math.abs(state.rpm - shaft * ratio * 60);
    const friction = unit((slip - 45) / 1450) * unit(Math.abs(clutchTorque) / 460);
    clutch.gain.setTargetAtTime(.52 * friction, now, .019);
    lastGear = gear;
    lastShift = shiftProgress;
    lastUpdate = now;
  }

  function start() {
    if (started) return;
    started = true;
    coldUntil = context.currentTime + 6.5;
  }

  function dispose() {
    disposed = true;
    for (const source of sources) {
      if (source.buffer) source.stop();
      source.disconnect();
    }
    pipes.disconnect();
    airbox.disconnect();
  }

  return { start, update, dispose, get cold() { return coldUntil > context.currentTime; } };
}
