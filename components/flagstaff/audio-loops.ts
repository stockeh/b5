// Leave room for MP3 priming/padding on either side. Fold the beginning
// into the end once on decode so a long idle never exposes a loop seam.
function join(buffer: AudioBuffer) {
  const pad = Math.round(buffer.sampleRate * .08);
  const end = buffer.length - pad;
  const fade = Math.min(Math.floor((end - pad) / 4), Math.round(buffer.sampleRate * .9));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    for (let i = 0; i < fade; i++) {
      const a = Math.PI / 2 * i / fade;
      const j = end - fade + i;
      samples[j] = samples[j] * Math.cos(a) + samples[pad + i] * Math.sin(a);
    }
  }
  return { start: (pad + fade) / buffer.sampleRate, end: end / buffer.sampleRate };
}

type Bed = Promise<{ buffer: AudioBuffer; start: number; end: number } | null>;
export type AudioLoops = ReturnType<typeof audioLoops>;

export function audioLoops(
  context: BaseAudioContext,
  load: (url: string) => Promise<AudioBuffer>,
) {
  let disposed = false;
  const voices: AudioBufferSourceNode[] = [];
  // The wind and speed rush share one decode. Join mutates the samples,
  // so cache the finished splice as well as the in-flight request.
  const beds = new Map<string, Bed>();
  function bed(name: string) {
    const existing = beds.get(name);
    if (existing) return existing;
    const clip = load(`/audio/${name}.mp3`).then(buffer => ({ buffer, ...join(buffer) })).catch(() => null);
    beds.set(name, clip);
    return clip;
  }

  function loop(asset: Bed, output: AudioNode, cutoff?: number) {
    const gain = context.createGain();
    gain.gain.value = 0;
    if (cutoff) {
      const filter = context.createBiquadFilter();
      filter.frequency.value = cutoff;
      filter.Q.value = -3;
      gain.connect(filter).connect(output);
    } else gain.connect(output);
    const source = context.createBufferSource();
    source.loop = true;
    source.connect(gain);
    // Choose the offset independently of network and decode order.
    const offset = Math.random();
    void asset.then(clip => {
      if (!clip || disposed) return;
      source.buffer = clip.buffer;
      source.loopStart = clip.start;
      source.loopEnd = clip.end;
      source.start(0, clip.start + offset * (clip.end - clip.start));
      voices.push(source);
    });
    let lastRate = 1, lastLevel = 0;
    return (level: number, rate = 1, glide = .09) => {
      const now = context.currentTime;
      if (lastLevel !== level) gain.gain.setTargetAtTime(level, now, glide);
      if (lastRate !== rate) source.playbackRate.setTargetAtTime(rate, now, glide);
      lastLevel = level;
      lastRate = rate;
    };
  }

  return {
    bed, loop,
    dispose() {
      disposed = true;
      for (const voice of voices) {
        voice.stop();
        voice.disconnect();
      }
      beds.clear();
    },
  };
}
