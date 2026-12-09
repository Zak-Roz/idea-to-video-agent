import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const S = Annotation.Root({
  a: Annotation<number | null>({ reducer: (_x, y) => y, default: () => null }),
  b: Annotation<number | null>({ reducer: (_x, y) => y, default: () => null }),
  log: Annotation<string[]>({ reducer: (x, y) => [...x, ...y], default: () => [] }),
});
let crash = true;
const g = new StateGraph(S)
  .addNode("one", async () => ({ a: 1, log: ["one"] }))
  .addNode("two", async () => { if (crash) throw new Error("simulated crash"); return { b: 2, log: ["two"] }; })
  .addEdge(START, "one")
  .addConditionalEdges("one", (s) => (s.a === 1 ? "two" : END), ["two", END])
  .addEdge("two", END);
const dir = mkdtempSync(join(tmpdir(), "lg-"));
const saver = SqliteSaver.fromConnString(join(dir, "c.sqlite"));
const app = g.compile({ checkpointer: saver });
const config = { configurable: { thread_id: "r1" } };
try { await app.invoke({}, config); } catch (e) { console.log("caught", (e as Error).message, (e as Error).constructor.name); }
console.log("next", (await app.getState(config)).next);
crash = false;
const out = await app.invoke(null, config);
console.log("resumed", out);
console.log("next after", (await app.getState(config)).next);
saver.db.close();
