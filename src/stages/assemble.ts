/**
 * Stage 6, assemble (SPEC.md, sections 4 and 5). Deterministic: a `Timeline`
 * of the establishing clip then the dialogue clip, with the padded take
 * starting where the dialogue shot starts, rendered to 720 x 1280 at 30 fps
 * and brought to the target loudness.
 */
import type { MediaRef, Script, ShotClip, SpeechTake, Timeline } from "../contracts/index.js";
import { LIMITS } from "../contracts/index.js";
import { BITEXACT, measureLoudness, runOrThrow } from "../core/media.js";
import type { RunContext } from "../core/run-context.js";

const FPS = LIMITS.finalFps;
/** Aim the limiter a little under the true-peak ceiling. */
const PEAK_CEILING_DBTP = LIMITS.maxTruePeakDbtp - 0.5;

function floorToFrame(sec: number): number {
  return Math.floor(sec * FPS + 1e-6) / FPS;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function planTimeline(
  script: Script,
  clips: Record<string, ShotClip>,
  take: SpeechTake,
): Timeline {
  const [establishingShot, dialogueShot] = script.shots;
  const establishing = clips[establishingShot.id];
  const dialogue = clips[dialogueShot.id];
  if (establishing === undefined || dialogue === undefined) {
    throw new Error("Both clips are needed to plan the timeline");
  }
  // The dialogue shot is as long as the padded take (SPEC.md, section 4): the
  // talking clip, driven by the raw take, is held at both ends to fill it.
  const dialogueSec = Math.round(take.paddedSec * FPS) / FPS;
  const establishingSec = floorToFrame(
    Math.min(establishing.durationSec, LIMITS.finalMaxSec - dialogueSec),
  );
  return {
    width: LIMITS.finalWidth,
    height: LIMITS.finalHeight,
    fps: LIMITS.finalFps,
    clips: [
      {
        shotId: establishingShot.id,
        src: establishing.video.path,
        startSec: 0,
        durationSec: round3(establishingSec),
      },
      {
        shotId: dialogueShot.id,
        src: dialogue.video.path,
        startSec: round3(establishingSec),
        durationSec: round3(dialogueSec),
      },
    ],
    audio: [{ src: take.paddedAudio.path, startSec: round3(establishingSec) }],
  };
}

/**
 * Renders a timeline to `outRel`. Paths in the timeline are relative to the run
 * directory. `leadInSec` maps a shot to how long its first frame is held before
 * the clip plays; every clip's last frame is held when it is shorter than its
 * slot. Only the clip's own picture is read, never an attached thumbnail.
 */
export async function renderTimeline(
  ctx: RunContext,
  timeline: Timeline,
  outRel: string,
  leadInSec: Readonly<Record<string, number>> = {},
): Promise<void> {
  const totalSec = timeline.clips.reduce(
    (end, clip) => Math.max(end, clip.startSec + clip.durationSec),
    0,
  );
  const args = ["-v", "error", "-y"];
  for (const clip of timeline.clips) args.push("-i", ctx.abs(clip.src));
  for (const audio of timeline.audio) args.push("-i", ctx.abs(audio.src));

  const w = timeline.width;
  const h = timeline.height;
  const filters: string[] = [];
  timeline.clips.forEach((clip, index) => {
    const lead = leadInSec[clip.shotId] ?? 0;
    const slot = clip.durationSec.toFixed(3);
    filters.push(
      `[${index}:V:0]setpts=PTS-STARTPTS,` +
        `fps=${timeline.fps},scale=${w}:${h}:force_original_aspect_ratio=increase,` +
        `crop=${w}:${h},setsar=1,format=yuv420p,` +
        `tpad=start_duration=${lead.toFixed(3)}:start_mode=clone:stop_duration=${slot}:stop_mode=clone,` +
        `trim=duration=${slot},setpts=PTS-STARTPTS[v${index}]`,
    );
  });
  filters.push(
    `${timeline.clips.map((_c, i) => `[v${i}]`).join("")}concat=n=${timeline.clips.length}:v=1:a=0[vout]`,
  );

  const audioLabels: string[] = [];
  for (let i = 0; i < timeline.audio.length; i += 1) {
    const audio = timeline.audio[i];
    if (audio === undefined) continue;
    const loudness = await measureLoudness(ctx.tools, ctx.abs(audio.src));
    const gainDb = Number.isFinite(loudness.integratedLufs)
      ? LIMITS.targetLufs - loudness.integratedLufs
      : 0;
    const chain = [`aresample=48000`, `volume=${gainDb.toFixed(2)}dB`];
    if (loudness.truePeakDbtp + gainDb > PEAK_CEILING_DBTP) {
      const limit = 10 ** (PEAK_CEILING_DBTP / 20);
      chain.push(`alimiter=limit=${limit.toFixed(4)}:level=0:attack=1:release=50`);
    }
    chain.push(`adelay=${Math.round(audio.startSec * 1000)}:all=1`);
    const index = timeline.clips.length + i;
    filters.push(`[${index}:a]${chain.join(",")}[a${i}]`);
    audioLabels.push(`[a${i}]`);
  }
  if (audioLabels.length === 0) throw new Error("The timeline has no audio: the line is mandatory");
  const head =
    audioLabels.length === 1
      ? audioLabels.join("")
      : `${audioLabels.join("")}amix=inputs=${audioLabels.length}:normalize=0,`;
  filters.push(
    `${head}apad=whole_dur=${totalSec.toFixed(3)},` +
      `atrim=duration=${totalSec.toFixed(3)},aformat=channel_layouts=stereo[aout]`,
  );

  args.push("-filter_complex", filters.join(";"));
  args.push("-map", "[vout]", "-map", "[aout]");
  args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p");
  args.push("-r", String(timeline.fps));
  args.push("-c:a", "aac", "-b:a", "160k", "-ar", "48000");
  args.push("-t", totalSec.toFixed(3), "-movflags", "+faststart", "-map_metadata", "-1");
  args.push(...BITEXACT, ctx.abs(outRel));
  await runOrThrow(ctx.tools.ffmpeg, args);
}

export interface AssembleResult {
  timeline: Timeline;
  final: MediaRef;
}

export async function assembleStage(
  ctx: RunContext,
  script: Script,
  clips: Record<string, ShotClip>,
  take: SpeechTake,
  attempt: number,
): Promise<AssembleResult> {
  ctx.attempt("assemble", attempt);
  const timeline = planTimeline(script, clips, take);
  await ctx.writeJson("timeline.json", timeline);
  // The talking clip starts with the first word of the raw take; the padded
  // take starts with the lead-in, so the clip waits for it (SPEC.md, section 4).
  await renderTimeline(ctx, timeline, "final.mp4", { [script.shots[1].id]: LIMITS.leadInSec });
  const final = await ctx.media("final.mp4", "ffmpeg");
  return { timeline, final };
}
