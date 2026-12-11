import { describe, expect, it } from "vitest";
import { withoutSoundNotes, wordsWithoutSoundNotes } from "../../src/core/text.js";
import { steadiestStretch } from "../../src/stages/scene-sound.js";

describe("steadiestStretch", () => {
  it("avoids a loud event and takes the stretch whose level varies least", () => {
    const levels = [-38, -37, -38, -37, -24, -23, -38, -38, -38, -38, -37];
    expect(steadiestStretch(levels, 4, 0.1)?.startSec).toBeCloseTo(0.6);
  });

  it("does not take digital silence as steady sound", () => {
    const levels = [-120, -120, -120, -120, -40, -39, -40, -41];
    expect(steadiestStretch(levels, 4, 0.1)?.startSec).toBeCloseTo(0.4);
    expect(steadiestStretch([-120, -120, -120], 2, 0.1)).toBeNull();
  });

  it("finds nothing in sound shorter than the stretch", () => {
    expect(steadiestStretch([-40, -40], 3, 0.1)).toBeNull();
  });
});

describe("sound notes in transcripts", () => {
  it("leaves only what was heard as words", () => {
    expect(withoutSoundNotes("[door closes] Hi (laughs) there *sigh* ♪")).toBe("Hi there");
    expect(withoutSoundNotes("[background noise]")).toBe("");
  });

  it("drops note words from the word timings, notes of several words included", () => {
    const words = [
      { text: "[door", startSec: 0, endSec: 0.1 },
      { text: "closes]", startSec: 0.1, endSec: 0.2 },
      { text: "*sigh*", startSec: 0.2, endSec: 0.3 },
      { text: "Meet", startSec: 5.3, endSec: 5.5 },
      { text: "♪", startSec: 5.5, endSec: 5.6 },
      { text: "me.", startSec: 5.6, endSec: 5.8 },
    ];
    expect(wordsWithoutSoundNotes(words).map((word) => word.text)).toEqual(["Meet", "me."]);
  });
});
