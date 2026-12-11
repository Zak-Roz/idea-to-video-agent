/**
 * ffmpeg and ffprobe, always started with an argument array. User text never
 * reaches these programs: arguments are paths and numbers.
 */
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { LIMITS } from "../contracts/index.js";

export interface Tools {
  ffmpeg: string;
  ffprobe: string;
}

export interface ProcessResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

/** Raised when a tool runs past its time limit. A plain `Error`: the run crashes and can be resumed. */
export class ToolTimeout extends Error {
  override readonly name = "ToolTimeout";
}

/**
 * Runs a program and collects its output. A program that has not exited after
 * `timeoutMs` (default `LIMITS.toolTimeoutSec`) is killed and the promise
 * rejects with a `ToolTimeout` naming the program and the limit (SPEC.md, 8).
 * Failing to start the program is not an error here: `code` is -1.
 */
export function runProcess(
  command: string,
  args: readonly string[],
  timeoutMs: number = LIMITS.toolTimeoutSec * 1000,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(error) });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: Buffer.concat(out), stderr: String(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new ToolTimeout(
            `${basename(command)} did not finish within ${timeoutMs / 1000} s and was killed`,
          ),
        );
        return;
      }
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

export async function runOrThrow(command: string, args: readonly string[]): Promise<ProcessResult> {
  const result = await runProcess(command, args);
  if (result.code !== 0) {
    throw new Error(`${command} exited with ${result.code}: ${result.stderr.slice(-1500)}`);
  }
  return result;
}

/** Flags that keep ffmpeg output byte-identical between runs, so the cache can hit. */
export const BITEXACT = ["-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact"];

export interface VideoInfo {
  codec: string;
  pixelFormat: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}

export interface AudioInfo {
  codec: string;
  durationSec: number;
}

export interface ProbeInfo {
  formatName: string;
  durationSec: number;
  videoStreams: number;
  audioStreams: number;
  video: VideoInfo | null;
  audio: AudioInfo | null;
}

interface RawStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split("/").map(Number);
  if (num === undefined || Number.isNaN(num)) return 0;
  if (den === undefined || Number.isNaN(den) || den === 0) return num;
  return num / den;
}

export async function probe(tools: Tools, path: string): Promise<ProbeInfo> {
  const result = await runOrThrow(tools.ffprobe, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    path,
  ]);
  const parsed = JSON.parse(result.stdout.toString("utf8")) as {
    format?: { format_name?: string; duration?: string };
    streams?: RawStream[];
  };
  const streams = parsed.streams ?? [];
  const formatDuration = Number(parsed.format?.duration ?? 0);
  const videos = streams.filter((stream) => stream.codec_type === "video");
  const audios = streams.filter((stream) => stream.codec_type === "audio");
  // A provider's file may carry a still image as a second video stream, in any
  // order: the clip is the video stream that is not an attached picture.
  const video = videos.find((stream) => stream.disposition?.attached_pic !== 1);
  const audio = audios[0];
  const duration = (value: string | undefined): number => {
    const n = Number(value);
    return value === undefined || Number.isNaN(n) ? formatDuration : n;
  };
  return {
    formatName: parsed.format?.format_name ?? "",
    durationSec: formatDuration,
    videoStreams: videos.length,
    audioStreams: audios.length,
    video: video
      ? {
          codec: video.codec_name ?? "",
          pixelFormat: video.pix_fmt ?? "",
          width: video.width ?? 0,
          height: video.height ?? 0,
          fps: parseRate(video.avg_frame_rate),
          durationSec: duration(video.duration),
        }
      : null,
    audio: audio ? { codec: audio.codec_name ?? "", durationSec: duration(audio.duration) } : null,
  };
}

/** True when width:height is 9:16 within the given relative tolerance. */
export function isPortrait916(width: number, height: number, tolerance: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const target = 9 / 16;
  return Math.abs(width / height - target) / target <= tolerance;
}

export interface Loudness {
  integratedLufs: number;
  truePeakDbtp: number;
}

/** EBU R 128 integrated loudness and true peak of the first audio stream. */
export async function measureLoudness(tools: Tools, path: string): Promise<Loudness> {
  const result = await runOrThrow(tools.ffmpeg, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-af",
    "ebur128=peak=true",
    "-f",
    "null",
    "-",
  ]);
  const summary = result.stderr.slice(result.stderr.lastIndexOf("Summary:"));
  const integrated = /I:\s+(-?\d+(?:\.\d+)?|-inf) LUFS/.exec(summary)?.[1];
  const peak = /Peak:\s+(-?\d+(?:\.\d+)?|-inf) dBFS/.exec(summary)?.[1];
  if (integrated === undefined || peak === undefined) {
    throw new Error("Could not read loudness from the ffmpeg output");
  }
  const toNumber = (value: string): number =>
    value === "-inf" ? Number.NEGATIVE_INFINITY : Number(value);
  return { integratedLufs: toNumber(integrated), truePeakDbtp: toNumber(peak) };
}

/**
 * The RMS level (dBFS) of the first audio stream, mixed to mono, window by
 * window from its start, as ffmpeg's `astats` measures it. Only whole windows
 * are returned. Digital silence is -120.
 */
export async function levelProfile(
  tools: Tools,
  path: string,
  windowSec: number,
): Promise<number[]> {
  const rate = 48_000;
  const samples = Math.round(windowSec * rate);
  const result = await runOrThrow(tools.ffmpeg, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-af",
    `aresample=${rate},asetnsamples=n=${samples}:p=1,` +
      "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level," +
      "ametadata=mode=print:key=lavfi.astats.Overall.RMS_level",
    "-f",
    "null",
    "-",
  ]);
  const levels = [...result.stderr.matchAll(/lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf)/g)]
    .map((match) => (match[1] === "-inf" ? -120 : Math.max(-120, Number(match[1]))))
    .filter((level) => Number.isFinite(level));
  // With p=1 the last window is padded with silence: it is not a whole window.
  const info = await probe(tools, path);
  const whole = Math.floor((info.audio?.durationSec ?? info.durationSec) / windowSec + 1e-6);
  return levels.slice(0, whole);
}

export interface Interval {
  startSec: number;
  endSec: number;
}

/**
 * How much quieter (RMS, dB) the last `windowSec` of the first audio stream
 * are than the whole of it: the truncation measure of SPEC.md, section 7.1.
 * A complete take dies away; a take cut inside a word ends loud.
 */
export async function endDropDb(tools: Tools, path: string, windowSec: number): Promise<number> {
  const rate = 16_000;
  const decoded = await runOrThrow(tools.ffmpeg, [
    "-v",
    "error",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    String(rate),
    "-f",
    "s16le",
    "-",
  ]);
  const samples = Math.floor(decoded.stdout.length / 2);
  const level = (from: number): number => {
    let sum = 0;
    for (let i = from; i < samples; i += 1) sum += decoded.stdout.readInt16LE(i * 2) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, samples - from)) / 32768;
    return rms > 0 ? 20 * Math.log10(rms) : -120;
  };
  return level(0) - level(Math.max(0, samples - Math.round(windowSec * rate)));
}

export async function detectBlack(tools: Tools, path: string, minSec: number): Promise<Interval[]> {
  const result = await runOrThrow(tools.ffmpeg, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:V:0",
    "-vf",
    `blackdetect=d=${minSec}:pix_th=0.10`,
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const intervals: Interval[] = [];
  for (const match of result.stderr.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)) {
    intervals.push({ startSec: Number(match[1]), endSec: Number(match[2]) });
  }
  return intervals;
}

/** Frozen stretches of at least `minSec`. One that runs to the end ends at `durationSec`. */
export async function detectFreeze(
  tools: Tools,
  path: string,
  minSec: number,
  durationSec: number,
): Promise<Interval[]> {
  const result = await runOrThrow(tools.ffmpeg, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:V:0",
    "-vf",
    `freezedetect=n=-60dB:d=${minSec}`,
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const starts = [...result.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...result.stderr.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  return starts.map((startSec, index) => ({ startSec, endSec: ends[index] ?? durationSec }));
}

/** Lead-in silence, the take, tail silence, as 48 kHz mono 16-bit WAV. */
export async function padTake(
  tools: Tools,
  input: string,
  output: string,
  leadInSec: number,
  tailSec: number,
): Promise<void> {
  await runOrThrow(tools.ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    input,
    "-af",
    `aresample=48000,adelay=${Math.round(leadInSec * 1000)}:all=1,apad=pad_dur=${tailSec}`,
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    "-map_metadata",
    "-1",
    ...BITEXACT,
    output,
  ]);
}

/** The first audio stream of any media file as 48 kHz mono WAV. */
export async function extractAudio(tools: Tools, input: string, output: string): Promise<void> {
  await runOrThrow(tools.ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    input,
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-c:a",
    "pcm_s16le",
    "-map_metadata",
    "-1",
    ...BITEXACT,
    output,
  ]);
}

/**
 * Frames sampled at `fps` between `startSec` and `endSec`, tiled into contact
 * sheets of 4 x 3 frames. Returns the sheet paths in order.
 */
export async function sampleFrameSheets(
  tools: Tools,
  input: string,
  outputPrefix: string,
  options: { startSec: number; endSec: number; fps: number },
): Promise<string[]> {
  const pattern = `${outputPrefix}-%02d.png`;
  await runOrThrow(tools.ffmpeg, [
    "-v",
    "error",
    "-y",
    "-ss",
    options.startSec.toFixed(3),
    "-t",
    Math.max(0.2, options.endSec - options.startSec).toFixed(3),
    "-i",
    input,
    "-map",
    "0:V:0",
    "-vf",
    `fps=${options.fps},scale=240:-2,tile=4x3`,
    "-map_metadata",
    "-1",
    ...BITEXACT,
    pattern,
  ]);
  const sheets: string[] = [];
  for (let index = 1; index < 100; index += 1) {
    const path = `${outputPrefix}-${String(index).padStart(2, "0")}.png`;
    try {
      await access(path);
    } catch {
      break;
    }
    sheets.push(path);
  }
  return sheets;
}

/** Major version of the ffmpeg at `path`, or why it cannot be used. */
export async function ffmpegVersion(
  path: string,
): Promise<{ ok: true; major: number | null; version: string } | { ok: false; reason: string }> {
  const result = await runProcess(path, ["-version"]);
  if (result.code !== 0) {
    return { ok: false, reason: `ffmpeg was not found or did not run (${path})` };
  }
  const text = `${result.stdout.toString("utf8")}\n${result.stderr}`;
  const version = /ffmpeg version (\S+)/.exec(text)?.[1];
  if (version === undefined) return { ok: false, reason: `${path} does not look like ffmpeg` };
  const major = /^n?(\d+)\./.exec(version)?.[1];
  // Builds from git ("N-12345-g...") carry no release number; they are recent.
  return { ok: true, major: major === undefined ? null : Number(major), version };
}
