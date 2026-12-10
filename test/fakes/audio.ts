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
  segments: SpeechSegment[];
}

const WINDOW_SEC = 0.01;
const ACTIVE_RMS = 0.01 * 32768;
const MERGE_GAP_SEC = 0.2;
const MIN_SEGMENT_SEC = 0.05;

/**
 * Decodes the first audio stream of any media file and finds the stretches of
 * sound in it. A file with no audio stream has no segments.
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
    return { durationSec: 0, segments: [] };
  }
  const pcm = new Int16Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.length / 2),
  );
  const window = Math.round(WINDOW_SEC * SAMPLE_RATE);
  const windows = Math.floor(pcm.length / window);

  const active: boolean[] = [];
  for (let w = 0; w < windows; w += 1) {
    let sum = 0;
    for (let i = w * window; i < (w + 1) * window; i += 1) {
      const sample = pcm[i] ?? 0;
      sum += sample * sample;
    }
    active.push(Math.sqrt(sum / window) > ACTIVE_RMS);
  }

  const raw: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (let w = 0; w <= windows; w += 1) {
    const isActive = w < windows && active[w] === true;
    if (isActive && open === null) open = w;
    if (!isActive && open !== null) {
      raw.push({ start: open, end: w });
      open = null;
    }
  }

  const merged: { start: number; end: number }[] = [];
  for (const segment of raw) {
    const last = merged.at(-1);
    if (last && (segment.start - last.end) * WINDOW_SEC <= MERGE_GAP_SEC) {
      last.end = segment.end;
    } else {
      merged.push({ ...segment });
    }
  }

  const segments: SpeechSegment[] = [];
  for (const segment of merged) {
    const startSec = segment.start * WINDOW_SEC;
    const endSec = segment.end * WINDOW_SEC;
    if (endSec - startSec < MIN_SEGMENT_SEC) continue;
    let crossings = 0;
    let previous = 0;
    for (let i = segment.start * window; i < segment.end * window; i += 1) {
      const sample = pcm[i] ?? 0;
      if (sample === 0) continue;
      const sign = sample > 0 ? 1 : -1;
      if (previous !== 0 && sign !== previous) crossings += 1;
      previous = sign;
    }
    const frequencyHz = crossings / (2 * (endSec - startSec));
    segments.push({ startSec, endSec, frequencyHz, take: takeFromFrequency(frequencyHz) });
  }

  return { durationSec: pcm.length / SAMPLE_RATE, segments };
}
