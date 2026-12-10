/**
 * Independent media measurements for the tests. They call ffmpeg and ffprobe
 * directly so that a test never has to trust the implementation's own checks.
 */
import { spawn } from "node:child_process";

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

export interface ProcessResult {
  code: number;
  stdout: Buffer;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  /** Replaces the environment of the child process. */
  env?: Record<string, string>;
}

/** Runs a program with an argument array. Never goes through a shell. */
export function run(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

export async function runOrThrow(command: string, args: readonly string[]): Promise<ProcessResult> {
  const result = await run(command, args);
  if (result.code !== 0) {
    throw new Error(`${command} exited with ${result.code}: ${result.stderr.slice(-2000)}`);
  }
  return result;
}

export interface VideoStreamInfo {
  codec: string;
  pixelFormat: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}

export interface AudioStreamInfo {
  codec: string;
  sampleRate: number;
  channels: number;
  durationSec: number;
}

export interface ProbeInfo {
  formatName: string;
  durationSec: number;
  /** Streams of type video, a still image attached as a thumbnail included. */
  videoStreams: number;
  audioStreams: number;
  /** Video streams that are only an attached picture. */
  attachedPictures: number;
  /** Stream types in the order the file holds them. */
  streamTypes: string[];
  /** The first video stream that is not an attached picture. */
  video: VideoStreamInfo | null;
  audio: AudioStreamInfo | null;
}

interface RawStream {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  duration?: string;
  sample_rate?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split("/").map(Number);
  if (num === undefined || Number.isNaN(num)) return 0;
  if (den === undefined || Number.isNaN(den) || den === 0) return num;
  return num / den;
}

export async function probe(path: string): Promise<ProbeInfo> {
  const result = await runOrThrow(FFPROBE, [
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
  const pictures = videos.filter((stream) => stream.disposition?.attached_pic === 1);
  const video = videos.find((stream) => stream.disposition?.attached_pic !== 1);
  const audio = audios[0];
  return {
    formatName: parsed.format?.format_name ?? "",
    durationSec: formatDuration,
    videoStreams: videos.length,
    audioStreams: audios.length,
    attachedPictures: pictures.length,
    streamTypes: streams.map((stream) => stream.codec_type ?? ""),
    video: video
      ? {
          codec: video.codec_name ?? "",
          pixelFormat: video.pix_fmt ?? "",
          width: video.width ?? 0,
          height: video.height ?? 0,
          fps: parseRate(video.avg_frame_rate),
          durationSec: Number(video.duration ?? formatDuration),
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name ?? "",
          sampleRate: Number(audio.sample_rate ?? 0),
          channels: audio.channels ?? 0,
          durationSec: Number(audio.duration ?? formatDuration),
        }
      : null,
  };
}

export interface Loudness {
  integratedLufs: number;
  truePeakDbtp: number;
}

/** EBU R 128 integrated loudness and true peak of the first audio stream. */
export async function measureLoudness(path: string): Promise<Loudness> {
  const result = await runOrThrow(FFMPEG, [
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
  const integrated = /I:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(summary)?.[1];
  const peak = /Peak:\s+(-?\d+(?:\.\d+)?|-inf) dBFS/.exec(summary)?.[1];
  if (integrated === undefined || peak === undefined) {
    throw new Error(`Could not read loudness from ffmpeg output:\n${summary}`);
  }
  return {
    integratedLufs: Number(integrated),
    truePeakDbtp: peak === "-inf" ? Number.NEGATIVE_INFINITY : Number(peak),
  };
}

/**
 * How much quieter the end of a sound file is than the file as a whole, in
 * dB (RMS): the measure behind the truncation gate of SPEC.md, section 7.1.
 */
export async function endDropDb(path: string, windowSec: number): Promise<number> {
  const rate = 16_000;
  const decoded = await runOrThrow(FFMPEG, [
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
  const pcm = new Int16Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.length / 2),
  );
  const level = (from: number): number => {
    let sum = 0;
    for (let i = from; i < pcm.length; i += 1) sum += (pcm[i] ?? 0) ** 2;
    const rms = Math.sqrt(sum / Math.max(1, pcm.length - from)) / 32768;
    return rms > 0 ? 20 * Math.log10(rms) : -120;
  };
  return level(0) - level(Math.max(0, pcm.length - Math.round(windowSec * rate)));
}

/**
 * The level of a sound file window by window, in dBFS (RMS), from its start.
 * -120 stands for digital silence. A file with no audio stream has no windows.
 */
export async function levelsDb(path: string, windowSec: number): Promise<number[]> {
  const rate = 16_000;
  const decoded = await run(FFMPEG, [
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
  if (decoded.code !== 0) return [];
  const pcm = new Int16Array(
    decoded.stdout.buffer,
    decoded.stdout.byteOffset,
    Math.floor(decoded.stdout.length / 2),
  );
  const size = Math.round(windowSec * rate);
  const levels: number[] = [];
  for (let from = 0; from + size <= pcm.length; from += size) {
    let sum = 0;
    for (let i = from; i < from + size; i += 1) sum += (pcm[i] ?? 0) ** 2;
    const rms = Math.sqrt(sum / size) / 32768;
    levels.push(rms > 0 ? Math.max(-120, 20 * Math.log10(rms)) : -120);
  }
  return levels;
}

export interface Interval {
  startSec: number;
  endSec: number;
}

/** Black segments at least `minSec` long. */
export async function detectBlack(path: string, minSec: number): Promise<Interval[]> {
  const result = await runOrThrow(FFMPEG, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:v:0",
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

/** Frozen segments at least `minSec` long. A freeze that runs to the end has `endSec` = duration. */
export async function detectFreeze(path: string, minSec: number): Promise<Interval[]> {
  const info = await probe(path);
  const result = await runOrThrow(FFMPEG, [
    "-hide_banner",
    "-nostats",
    "-i",
    path,
    "-map",
    "0:v:0",
    "-vf",
    `freezedetect=n=-60dB:d=${minSec}`,
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const starts = [...result.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...result.stderr.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  return starts.map((startSec, index) => ({
    startSec,
    endSec: ends[index] ?? info.durationSec,
  }));
}
