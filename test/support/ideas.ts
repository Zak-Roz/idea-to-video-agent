/** Inputs shared by the acceptance tests. */

export const QUOTED_LINE = "Meet me at the old lighthouse before midnight";

/** An idea that gives the line itself. */
export const QUOTED_IDEA = `A lighthouse keeper warns a late sailor over the radio. She says "${QUOTED_LINE}"`;

/** An idea that leaves the line to the script step. */
export const GENERATED_IDEA =
  "A lighthouse keeper warns a late sailor over the radio as a storm rolls in.";

/** What a recognizer reports when a scenario makes it mishear a take. */
export const MISHEARD = "meet me at the cold lighthouse before midnight";

const FILLER = ["waves", "keep", "rolling", "over", "quiet", "stones", "under", "pale", "skies"];

/** A line of exactly `count` plain words. */
export function lineOfWords(count: number): string {
  return Array.from({ length: count }, (_, index) => FILLER[index % FILLER.length]).join(" ");
}

export function ideaWithLine(line: string): string {
  return `A keeper speaks to the sea at dusk. She says "${line}"`;
}
