/**
 * The fake "speech": a take is a pure tone between two stretches of silence.
 * The tone's pitch says which take it is; where the tone sits says when the
 * words were spoken.
 *
 * This keeps the fakes honest. The fake recognizer does not look anything up
 * by file name or hash: it decodes whatever audio it is given, including a
 * padded take or the sound track of the final file, and reports what is
 * really in it. Truncated takes, shifted speech and speech in the wrong place
 * are therefore visible to the pipeline the same way they would be with real
 * models.
 */
import { run } from "../support/media.js";

export const SAMPLE_RATE = 24_000;
const AMPLITUDE = 0.5;
const FADE_SEC = 0.005;
/**
 * A spoken word dies away; a real take ends quiet even with no silence after
 * it. With a decay this long, the last 60 ms of a take that has no silence at
 * all after its sound are about 12 dB below the take, as the quietest-ending
 * real takes were (11 and 15 dB). A shorter decay would put a complete take
 * under the truncation limit.
 */
const DECAY_SEC = 0.15;

const BASE_HZ = 280;
const STEP_HZ = 60;
export const MAX_TAKES = 20;

export function toneFrequency(take: number): number {
  if (!Number.isInteger(take) || take < 1 || take > MAX_TAKES) {
    throw new Error(`Fake speech supports takes 1 to ${MAX_TAKES}, got ${take}`);
  }
  return BASE_HZ + STEP_HZ * take;
}

export function takeFromFrequency(hz: number): number | null {
  const take = Math.round((hz - BASE_HZ) / STEP_HZ);
  if (take < 1 || take > MAX_TAKES) return null;
  return Math.abs(toneFrequency(take) - hz) <= STEP_HZ / 3 ? take : null;
}

export interface TakeShape {
  take: number;
  speechSec: number;
  leadSilenceSec: number;
  tailSilenceSec: number;
  /** The sound stops at full level: no decay. With no tail silence, a take that was cut off. */
  cutOff?: boolean;
}

/** Renders a take as a 16-bit mono WAV file. */
export function synthesizeTake(shape: TakeShape): Uint8Array {
  const lead = Math.round(shape.leadSilenceSec * SAMPLE_RATE);
  const speech = Math.round(shape.speechSec * SAMPLE_RATE);
  const tail = Math.round(shape.tailSilenceSec * SAMPLE_RATE);
  const total = lead + speech + tail;
  const fade = Math.max(1, Math.round(FADE_SEC * SAMPLE_RATE));
  const decay = Math.max(1, Math.round(DECAY_SEC * SAMPLE_RATE));
  const hz = toneFrequency(shape.take);

  const header = 44;
  const bytes = new Uint8Array(header + total * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + total * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, total * 2, true);

  for (let i = 0; i < speech; i += 1) {
    const ending = shape.cutOff === true ? 1 : (speech - 1 - i) / decay;
    const envelope = Math.min(1, i / fade, ending);
    const sample = AMPLITUDE * envelope * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE);
    view.setInt16(header + (lead + i) * 2, Math.round(sample * 32767), true);
  }
  return bytes;
}

export interface SpeechSegment {
  startSec: number;
  endSec: number;
  frequencyHz: number;
  /** The take this pitch belongs to, or null for a sound that is no known take. */
  take: number | null;
}

export interface AudioAnalysis {
  durationSec: number;
  /** Stretches of sound in the band where the fake voice lives. */
  segments: SpeechSegment[];
  /**
   * Stretches with sound below that band and no voice over it: a bed of
   * scene sound, a rumble. A real recognizer hears through such sound and at
   * most notes that it is there.
   */
  background: { startSec: number; endSec: number }[];
}

const WINDOW_SEC = 0.01;
const ACTIVE_RMS = 0.01 * 32768;
/** Quieter than any voice, louder than digital silence. */
const BACKGROUND_RMS = 0.002 * 32768;
const MERGE_GAP_SEC = 0.2;
const MIN_SEGMENT_SEC = 0.05;
const MIN_BACKGROUND_SEC = 0.3;
/** The fake voice is a tone of 340 Hz or more; scene sound in the fakes stays under 110 Hz. */
const VOICE_BAND_HZ = 250;

/** A fourth-order Butterworth high-pass: two biquads in a row. */
function highPass(samples: Int16Array, cutoffHz: number): Float32Array {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] ?? 0;
  const w0 = (2 * Math.PI * cutoffHz) / SAMPLE_RATE;
  for (const q of [0.5412, 1.3066]) {
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    const b0 = (1 + cos) / 2 / a0;
    const b1 = -(1 + cos) / a0;
    const b2 = (1 + cos) / 2 / a0;
    const a1 = (-2 * cos) / a0;
    const a2 = (1 - alpha) / a0;
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < out.length; i += 1) {
      const x0 = out[i] ?? 0;
      const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      out[i] = y0;
    }
  }
  return out;
}

function windowRms(samples: ArrayLike<number>, from: number, length: number): number {
  let sum = 0;
  for (let i = from; i < from + length; i += 1) {
    const sample = samples[i] ?? 0;
    sum += sample * sample;
  }
  return Math.sqrt(sum / length);
}

/** Runs of `true`, with runs closer than `MERGE_GAP_SEC` joined, as window indices. */
function runs(flags: boolean[]): { start: number; end: number }[] {
  const raw: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (let w = 0; w <= flags.length; w += 1) {
    const on = w < flags.length && flags[w] === true;
    if (on && open === null) open = w;
    if (!on && open !== null) {
      raw.push({ start: open, end: w });
      open = null;
    }
  }
  const merged: { start: number; end: number }[] = [];
  for (const run of raw) {
    const last = merged.at(-1);
    if (last && (run.start - last.end) * WINDOW_SEC <= MERGE_GAP_SEC) last.end = run.end;
    else merged.push({ ...run });
  }
  return merged;
}

/**
 * Decodes the first audio stream of any media file and finds the stretches of
 * sound in it. A file with no audio stream has no segments.
 *
 * The voice is looked for above `VOICE_BAND_HZ` only, so that a quiet bed of
 * low sound under it changes neither what is heard nor when: a real
 * recognizer hears a line through rain, and so must this one.
 */
export async function analyzeAudio(path: string, ffmpegPath: string): Promise<AudioAnalysis> {
  const decoded = await run(ffmpegPath, [
    "-v",
    "error",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    String(SAMPLE_RATE),
    "-f",
    "s16le",
    "-",
  ]);
  if (decoded.code !== 0 || decoded.stdout.length < 2) {
    return { durationSec: 0, segments: [], background: [] };
  }
  const pcm = new Int16Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.length / 2),
  );
  const voice = highPass(pcm, VOICE_BAND_HZ);
  const window = Math.round(WINDOW_SEC * SAMPLE_RATE);
  const windows = Math.floor(pcm.length / window);

  const active: boolean[] = [];
  const quietSound: boolean[] = [];
  for (let w = 0; w < windows; w += 1) {
    const voiced = windowRms(voice, w * window, window) > ACTIVE_RMS;
    active.push(voiced);
    quietSound.push(!voiced && windowRms(pcm, w * window, window) > BACKGROUND_RMS);
  }

  const segments: SpeechSegment[] = [];
  for (const segment of runs(active)) {
    const startSec = segment.start * WINDOW_SEC;
    const endSec = segment.end * WINDOW_SEC;
    if (endSec - startSec < MIN_SEGMENT_SEC) continue;
    let crossings = 0;
    let previous = 0;
    for (let i = segment.start * window; i < segment.end * window; i += 1) {
      const sample = voice[i] ?? 0;
      if (sample === 0) continue;
      const sign = sample > 0 ? 1 : -1;
      if (previous !== 0 && sign !== previous) crossings += 1;
      previous = sign;
    }
    const frequencyHz = crossings / (2 * (endSec - startSec));
    segments.push({ startSec, endSec, frequencyHz, take: takeFromFrequency(frequencyHz) });
  }

  // Sound under a voice is not background of its own: a take's own decay
  // would otherwise count as a second sound.
  const voiced = (sec: number): boolean =>
    segments.some((segment) => sec >= segment.startSec - 0.25 && sec <= segment.endSec + 0.25);
  const background = runs(quietSound)
    .map((run) => ({ startSec: run.start * WINDOW_SEC, endSec: run.end * WINDOW_SEC }))
    .filter(
      (stretch) =>
        stretch.endSec - stretch.startSec >= MIN_BACKGROUND_SEC &&
        !(voiced(stretch.startSec) && voiced(stretch.endSec)),
    );

  return { durationSec: pcm.length / SAMPLE_RATE, segments, background };
}
