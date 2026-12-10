/**
 * Builds files shaped like the pipeline's `final.mp4` without using the
 * pipeline: an establishing part with no sound, then a dialogue part whose
 * sound is a padded take. Tests use it to hand the final-file gate both a
 * correct file and files that are wrong in exactly one way.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS } from "../../src/contracts/index.js";
import { FFMPEG, measureLoudness, probe, runOrThrow } from "./media.js";

export interface FinalLikeOptions {
  /** Directory for the result and for temporary files. */
  dir: string;
  /** File name of the result inside `dir`. */
  name: string;
  /** The raw take, as WAV bytes. */
  take: Uint8Array;
  /** Length of the silent establishing part. */
  establishingSec: number;
  /** Leave the audio stream out. */
  noAudio?: boolean;
  /** Render 1280 x 720 instead of 720 x 1280. */
  landscape?: boolean;
  /** Integrated loudness to aim for. Default: the target of the final gate. */
  targetLufs?: number;
  /**
   * A sound file to lay under the whole film as a bed of scene sound, at the
   * level SPEC.md, section 4, gives it. It has to be at least as long as the
   * film.
   */
  bedPath?: string;
}

export interface FinalLike {
  path: string;
  /** Where the dialogue part sits in the file. */
  dialogue: { startSec: number; endSec: number };
  totalSec: number;
}

export async function buildFinalLike(options: FinalLikeOptions): Promise<FinalLike> {
  const takePath = join(options.dir, `${options.name}.take.wav`);
  await writeFile(takePath, options.take);
  const takeSec = (await probe(takePath)).durationSec;

  const dialogueSec = LIMITS.leadInSec + takeSec + LIMITS.tailSec;
  const totalSec = options.establishingSec + dialogueSec;
  const delayMs = Math.round((options.establishingSec + LIMITS.leadInSec) * 1000);

  // Place the take on a silent track of the full length, then set its level
  // with a plain gain so the result is exactly on target.
  const trackPath = join(options.dir, `${options.name}.track.wav`);
  await runOrThrow(FFMPEG, [
    "-v",
    "error",
    "-y",
    "-i",
    takePath,
    "-af",
    `adelay=${delayMs}:all=1,apad=whole_dur=${totalSec.toFixed(3)}`,
    "-ar",
    "48000",
    "-ac",
    "2",
    trackPath,
  ]);
  const measured = await measureLoudness(trackPath);
  const gainDb = (options.targetLufs ?? LIMITS.targetLufs) - measured.integratedLufs;

  // The speech is brought to the target first and the bed is laid under it,
  // far enough below not to move the film's loudness.
  let soundPath = trackPath;
  let soundFilter = `volume=${gainDb.toFixed(2)}dB`;
  if (options.bedPath !== undefined) {
    const bedGainDb =
      LIMITS.sceneSoundLufs - (await measureLoudness(options.bedPath)).integratedLufs;
    soundPath = join(options.dir, `${options.name}.mix.wav`);
    await runOrThrow(FFMPEG, [
      "-v",
      "error",
      "-y",
      "-i",
      trackPath,
      "-i",
      options.bedPath,
      "-filter_complex",
      `[0:a]volume=${gainDb.toFixed(2)}dB[s];` +
        `[1:a]aresample=48000,volume=${bedGainDb.toFixed(2)}dB,atrim=0:${totalSec.toFixed(3)}[b];` +
        "[s][b]amix=inputs=2:normalize=0[a]",
      "-map",
      "[a]",
      "-ac",
      "2",
      soundPath,
    ]);
    soundFilter = "anull";
  }

  const size = options.landscape === true ? "1280x720" : "720x1280";
  const out = join(options.dir, `${options.name}.mp4`);
  const args = [
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${size}:rate=${LIMITS.finalFps}`,
  ];
  if (options.noAudio === true) {
    args.push("-an");
  } else {
    args.push("-i", soundPath, "-map", "0:v:0", "-map", "1:a:0");
    args.push("-af", soundFilter, "-c:a", "aac", "-b:a", "160k");
  }
  args.push("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p");
  args.push("-t", totalSec.toFixed(3), "-movflags", "+faststart", out);
  await runOrThrow(FFMPEG, args);

  return {
    path: out,
    dialogue: { startSec: options.establishingSec, endSec: totalSec },
    totalSec,
  };
}
