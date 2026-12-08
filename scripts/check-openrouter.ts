/**
 * Smoke check for OpenRouter access: sends one small text request and prints
 * the reply and token usage. Run with `npm run check:openrouter`.
 *
 * Exit codes: 0 ok, 1 request failed, 2 key missing.
 */
import { OpenRouter } from "@openrouter/sdk";

const DEFAULT_MODEL = "anthropic/claude-haiku-5.5";
const REQUEST_TIMEOUT_MS = 60_000;

async function main(): Promise<number> {
  const apiKey = process.env["OPENROUTER_API_KEY"]?.trim();
  if (!apiKey) {
    console.error(
      "OPENROUTER_API_KEY is not set.\n" +
        "Create a key at https://openrouter.ai/keys, then either export it or\n" +
        "copy .env.example to .env and put it there (.env is git-ignored).",
    );
    return 2;
  }

  const model = process.env["OPENROUTER_CHECK_MODEL"]?.trim() || DEFAULT_MODEL;
  const client = new OpenRouter({ apiKey });

  const response = await client.responses.send(
    {
      responsesRequest: {
        model,
        input: "Reply with exactly one short sentence confirming you are reachable.",
      },
    },
    { fetchOptions: { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) } },
  );

  if (!("output" in response)) {
    throw new Error("Expected a non-streaming response");
  }
  if (response.status !== "completed") {
    throw new Error(response.error?.message ?? `Response ended as ${response.status}`);
  }

  const message = response.output.find((item) => item.type === "message");
  const text = message?.content.find((part) => part.type === "output_text")?.text;
  if (!text) {
    // A completed response can still carry no text; treat that as a failure.
    throw new Error(`Empty reply (response ${response.id})`);
  }

  console.log(`model: ${model}`);
  console.log(`reply: ${text.trim()}`);
  if (response.usage) {
    console.log(`usage: ${JSON.stringify(response.usage)}`);
  }
  return 0;
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  // SDK errors carry the HTTP status; show it so 401 / 402 / 429 are obvious.
  const status = (error as { statusCode?: unknown }).statusCode;
  const prefix = typeof status === "number" ? `HTTP ${status} ` : "";
  return `${prefix}${error.name}: ${error.message}`;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(`OpenRouter check failed. ${describeError(error)}`);
    process.exitCode = 1;
  },
);
