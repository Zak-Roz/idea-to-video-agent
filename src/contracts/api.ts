/**
 * The surface the implementation must expose from `src/index.ts`.
 *
 * The acceptance tests under `test/acceptance` reach the implementation only
 * through this interface and the files a run leaves on disk. Everything behind
 * it (graph, stages, cache, adapters) is free to change.
 */
import type { Line, Manifest, QcReport } from "./artifacts.js";
import type { ExitCode } from "./policy.js";
import type { ModelConfig, ProviderGateway } from "./providers.js";

export type IdeaRejection =
  | "empty"
  | "too_long"
  | "not_english"
  | "multiple_quotes"
  | "line_empty"
  | "line_too_long";

export type ParsedIdea =
  | {
      ok: true;
      idea: string;
      /** Text of the single quoted span, exactly as written, or null. */
      quotedLine: string | null;
    }
  | { ok: false; reason: IdeaRejection; message: string };

export interface LintFinding {
  kind: "digit" | "symbol" | "abbreviation" | "heteronym";
  /** The offending token as it appears in the text. */
  token: string;
}

export interface VerbatimComparison {
  equal: boolean;
  referenceTokens: string[];
  transcriptTokens: string[];
}

export interface RunRequest {
  /** Required for a new run. */
  idea?: string;
  /** Continue this run instead of starting a new one. */
  resumeRunId?: string;
  /** Defaults to `LIMITS.defaultMaxCostUsd`. */
  maxCostUsd?: number;
  /** Defaults to "draft". */
  quality?: "draft" | "final";
  /**
   * Put the scene's own sound under the film (SPEC.md, section 4). Defaults
   * to true; false is `--no-sound`.
   */
  sceneSound?: boolean;
  /**
   * Read from the artifact cache only what this run wrote itself, so that
   * every call is made again (SPEC.md, section 9). For a new run only: with
   * `resumeRunId` the request is invalid.
   */
  fresh?: boolean;
}

export interface PipelineDeps {
  gateway: ProviderGateway;
  models: ModelConfig;
  /** Absolute directory that holds one sub-directory per run. */
  runsDir: string;
  /** Absolute directory of the content-addressed artifact cache. */
  cacheDir: string;
  /** Default: "ffmpeg" and "ffprobe" from PATH. */
  ffmpegPath?: string;
  ffprobePath?: string;
  /**
   * Values that must never be written anywhere: not to artifacts, events,
   * manifests or messages. The command line passes the API key here.
   */
  secrets?: readonly string[];
  /** Injected so that backoff does not slow the tests down. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface RunResult {
  exitCode: ExitCode;
  runId: string;
  /** Absolute path of the run directory; `manifest.json` is always in it. */
  runDir: string;
  manifest: Manifest;
  /** What the command line prints for a person. */
  message: string;
}

export interface FinalQcInput {
  /** Absolute path of the file to check. */
  videoPath: string;
  line: Line;
  /** Where the dialogue shot sits in the file, in seconds. */
  dialogue: { startSec: number; endSec: number };
  gateway: ProviderGateway;
  models: ModelConfig;
  /** Absolute directory for temporary files. */
  workDir: string;
  ffmpegPath?: string;
  ffprobePath?: string;
}

export interface Implementation {
  /** Applies the input rules of SPEC.md, section 3. Pure. */
  parseIdea(idea: string): ParsedIdea;

  /** Pronunciation lint of SPEC.md, section 6. Pure. Empty list means clean. */
  lintPronunciation(text: string): LintFinding[];

  /** The normalizer of SPEC.md, section 7.1. Pure. */
  normalizeTranscript(text: string): string[];

  /** Normalizes both sides and compares the token sequences. Pure. */
  compareVerbatim(reference: string, transcript: string): VerbatimComparison;

  /** The final-file gate of SPEC.md, section 7.5, on any file. */
  runFinalQc(input: FinalQcInput): Promise<QcReport>;

  /**
   * One run from idea to `final.mp4`.
   *
   * Resolves for every outcome the pipeline handles: success, a failed gate,
   * invalid input or environment, the cost cap. Rejects only when something
   * that is not a `ProviderError` is thrown underneath it, which is a crash;
   * the run can then be continued with `resumeRunId`.
   *
   * `resumeRunId` also continues a run that ended on a failed gate or on the
   * cost cap (SPEC.md, sections 3 and 8).
   */
  runPipeline(request: RunRequest, deps: PipelineDeps): Promise<RunResult>;
}
