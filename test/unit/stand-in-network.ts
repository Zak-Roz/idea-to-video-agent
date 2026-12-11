/**
 * A stand-in for the network, for unit tests of the real gateway. Nothing
 * leaves the process. Requests are answered by "METHOD path" (the OpenRouter
 * prefix `/api/v1` removed); each route plays its replies in order, then
 * repeats the last. Every request is recorded with its headers and body.
 *
 * The catalogs default to copies of the public ones of 2026-12-10, trimmed to
 * the configured models (`fixtures/`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Reply = Response | Error;

export interface SeenRequest {
  route: string;
  url: string;
  headers: Headers;
  body: string;
  redirect: RequestRedirect | undefined;
}

const FIXTURES = join(import.meta.dirname, "fixtures");

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const CATALOG_ROUTES: Record<string, Reply[]> = {
  "GET /models": [json(200, fixture("models.json"))],
  "GET /videos/models": [json(200, fixture("videos-models.json"))],
  "GET /audio/speech/models": [json(200, fixture("speech-models.json"))],
  "GET /audio/transcriptions/models": [json(200, fixture("stt-models.json"))],
  "GET /images/models": [json(200, fixture("images-models.json"))],
};

export function standInNetwork(routes: Record<string, Reply[]>) {
  const all = { ...CATALOG_ROUTES, ...routes };
  const seen: SeenRequest[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname.replace(/^\/api\/v1/, "")}`;
    const count = seen.filter((r) => r.route === route).length;
    seen.push({
      route,
      url: request.url,
      headers: request.headers,
      body: request.method === "GET" ? "" : await request.clone().text(),
      redirect: init?.redirect,
    });
    const replies = all[route];
    const reply = replies?.[Math.min(count, replies.length - 1)];
    if (reply === undefined) return new Response("not found", { status: 404 });
    if (reply instanceof Error) throw reply;
    return reply.clone();
  };
  return {
    fetcher,
    seen,
    count: (route: string) => seen.filter((r) => r.route === route).length,
    /** The JSON bodies sent to a route, in order. */
    bodies: (route: string) =>
      seen
        .filter((r) => r.route === route)
        .map((r) => JSON.parse(r.body) as Record<string, unknown>),
  };
}
