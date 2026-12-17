// Record live HTTP and model responses during eval/run.ts, and serve them back for --replay.
// Fixtures never hold credentials: provider requests are not recorded, only parsed model results.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { setModelOverride, type Context, type ModelEvent, type Result } from "./hooks";

export const FIXTURE_FILE = "replay-fixtures.json",
  BLOB_DIR = "replay-blobs";
type HttpFixture = {
  status: number;
  contentType: string | null;
  finalUrl: string;
  /** UTF-8 body for text responses. */
  body?: string;
  /** sha256 file name under replay-blobs/ for binary responses (images). */
  blob?: string;
  /** Live time from request to full body. Replay waits this long for text responses (pages, JSON) so stockist
   * pages settle in their live order: production batching (a 2 s first-batch window) and sampling depend on it. */
  latencyMs?: number;
  error?: string;
};
type ModelFixture = {
  stage: string;
  tiles?: string[];
  output: unknown;
  annotations?: unknown[];
  costUsd: number | null;
  latencyMs: number;
  httpStatus: number;
  error?: string;
};
export type Fixtures = {
  version: 1;
  recordedAt: string;
  source: { head: string; datasetSha256: string };
  http: Record<string, HttpFixture>;
  models: Record<string, ModelFixture[]>;
};
const PROVIDER = /^https:\/\/(?:fal\.run|openrouter\.ai)\//;
const isText = (type: string | null) =>
  !!type && /^(?:text\/|application\/(?:[\w.+-]*json|xml|javascript|xhtml))/i.test(type);
const native = globalThis.fetch;

export function startRecording(out: string) {
  const http: Fixtures["http"] = {},
    blobs = new Map<string, Uint8Array>(),
    captures: Promise<void>[] = [];
  const recorder: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (PROVIDER.test(url) || (init?.method && init.method !== "GET"))
        return native(input, init);
      let response: Response;
      const started = performance.now();
      try {
        response = await native(input, init);
      } catch (e) {
        // Timeouts depend on the run; only record hard failures so replay can serve a later success.
        if (!(e instanceof Error && /abort|timeout/i.test(e.name + e.message)) && !http[url])
          http[url] = { status: 0, contentType: null, finalUrl: url, error: e instanceof Error ? e.message : String(e) };
        throw e;
      }
      const contentType = response.headers.get("content-type");
      const copy = response.clone();
      const capture = copy
        .arrayBuffer()
        .then((buffer) => {
          const bytes = new Uint8Array(buffer);
          const fixture: HttpFixture = {
            status: response.status,
            contentType,
            finalUrl: response.url || url,
            latencyMs: Math.round(performance.now() - started),
          };
          if (isText(contentType)) fixture.body = new TextDecoder().decode(bytes);
          else {
            const hash = createHash("sha256").update(bytes).digest("hex");
            blobs.set(hash, bytes);
            fixture.blob = hash;
          }
          http[url] = fixture;
        })
        .catch(() => {});
      captures.push(capture);
      return response;
    },
    { preconnect: native.preconnect },
  );
  globalThis.fetch = recorder;
  return {
    async save(source: Fixtures["source"], models: Fixtures["models"]) {
      globalThis.fetch = native;
      await Promise.all(captures);
      await mkdir(`${out}/${BLOB_DIR}`, { recursive: true });
      for (const [hash, bytes] of blobs) await writeFile(`${out}/${BLOB_DIR}/${hash}`, bytes);
      const fixtures: Fixtures = { version: 1, recordedAt: new Date().toISOString(), source, http, models };
      await writeFile(`${out}/${FIXTURE_FILE}`, JSON.stringify(fixtures));
      return { httpResponses: Object.keys(http).length, blobs: blobs.size };
    },
  };
}
export function modelFixtures(models: ModelEvent[]): ModelFixture[] {
  return models.flatMap((m) =>
    m.result || m.error
      ? [
          {
            stage: m.stage,
            ...(m.tiles ? { tiles: m.tiles } : {}),
            output: m.result?.output ?? null,
            ...(m.result?.annotations ? { annotations: m.result.annotations } : {}),
            costUsd: m.result?.costUsd ?? null,
            latencyMs: m.result?.latencyMs ?? 0,
            httpStatus: m.result?.httpStatus ?? 0,
            ...(m.error ? { error: m.error } : {}),
          },
        ]
      : [],
  );
}

export type ReplayStats = { httpMisses: string[]; modelMisses: string[]; remappedMatches: number; droppedMatches: number };
/**
 * Serve recorded HTTP for every non-provider fetch and recorded model results for every model call.
 * Verification results are remapped by tile image URL, so a sampler change that reorders or swaps
 * candidates still replays: a recorded match whose image is no longer on the sheet is dropped.
 * With liveVerify, photo verification calls the real provider instead.
 */
export async function startReplay(dir: string, options: { liveVerify: boolean }) {
  const file = Bun.file(`${dir}/${FIXTURE_FILE}`);
  if (!(await file.exists())) throw Error(`--replay ${dir} has no ${FIXTURE_FILE}; record one with a live run first`);
  const fixtures = (await file.json()) as Fixtures;
  if (fixtures.version !== 1) throw Error(`Unsupported replay fixture version ${fixtures.version}`);
  const stats: ReplayStats = { httpMisses: [], modelMisses: [], remappedMatches: 0, droppedMatches: 0 };
  const replayer: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = input instanceof Request ? input.url : String(input);
      if (PROVIDER.test(url)) {
        if (options.liveVerify) return native(input, init);
        throw Error(`Replay made an unrecorded provider request to ${url}`);
      }
      const f = fixtures.http[url];
      if (!f) {
        stats.httpMisses.push(url);
        return withUrl(new Response("Not recorded", { status: 404 }), url);
      }
      if (f.body !== undefined && f.latencyMs) await Bun.sleep(f.latencyMs);
      if (f.error) throw Error(f.error);
      const body = f.blob ? await Bun.file(`${dir}/${BLOB_DIR}/${f.blob}`).arrayBuffer() : (f.body ?? "");
      return withUrl(
        new Response(body, { status: f.status, headers: f.contentType ? { "content-type": f.contentType } : {} }),
        f.finalUrl,
      );
    },
    { preconnect: native.preconnect },
  );
  globalThis.fetch = replayer;
  const used = new Map<string, Set<number>>();
  setModelOverride((request, event, c: Context | undefined) => {
    const verify = request.stage.startsWith("Photo verification");
    if (verify && options.liveVerify) return undefined;
    const id = c?.id ?? "";
    const recorded = fixtures.models[id] ?? [];
    const taken = used.get(id) ?? new Set<number>();
    used.set(id, taken);
    const index = recorded.findIndex((m, n) => !taken.has(n) && m.stage === request.stage);
    if (index < 0) {
      stats.modelMisses.push(`${id}: ${request.stage}`);
      // An unrecorded search or verification finds nothing; an unrecorded gallery check cannot be guessed.
      if (request.stage === "Gallery check") return Promise.reject(Error(`Replay has no recorded ${request.stage} for ${id}`));
      return Promise.resolve(result({ output: verify ? { matches: [] } : { urls: [] }, costUsd: 0, latencyMs: 0, httpStatus: 200 }));
    }
    taken.add(index);
    const m = recorded[index]!;
    if (m.error) return Promise.reject(Error(m.error));
    if (!verify || !m.tiles || !event.tiles) return Promise.resolve(result(m));
    return Promise.resolve(result({ ...m, output: remap(m.output, m.tiles, event.tiles, stats) }));
  });
  return {
    fixtures,
    stats,
    stop() {
      globalThis.fetch = native;
      setModelOverride(undefined);
    },
  };
}
function result(m: Pick<ModelFixture, "output" | "annotations" | "costUsd" | "latencyMs" | "httpStatus">): Result {
  return { output: m.output, costUsd: m.costUsd, latencyMs: m.latencyMs, httpStatus: m.httpStatus, ...(m.annotations ? { annotations: m.annotations } : {}) };
}
function withUrl(response: Response, url: string) {
  // Stockist parsing reads response.url; synthesized responses have an empty one.
  Object.defineProperty(response, "url", { value: url });
  return response;
}
function remap(output: unknown, recordedTiles: string[], tiles: string[], stats: ReplayStats) {
  const parsed = (typeof output === "object" && output ? output : {}) as { matches?: { index?: unknown }[] };
  if (!Array.isArray(parsed.matches)) return output;
  const matches = parsed.matches.flatMap((match) => {
    const url = typeof match.index === "number" ? recordedTiles[match.index] : undefined;
    const index = url ? tiles.indexOf(url) : -1;
    // Tile 0 is the target; a match must land on a candidate tile.
    if (index < 1) {
      stats.droppedMatches++;
      return [];
    }
    if (index !== match.index) stats.remappedMatches++;
    return [{ ...match, index }];
  });
  return { ...parsed, matches };
}
