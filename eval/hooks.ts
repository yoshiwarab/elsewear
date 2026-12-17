import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelRequest } from "../extension/src/shared/providers";
import type { Candidate } from "../extension/src/background/stockists";
export type Result = {
  output: unknown;
  costUsd: number | null;
  annotations?: unknown[];
  httpStatus: number;
  latencyMs: number;
};
export type ModelEvent = {
  stage: string;
  request: ModelRequest;
  /** Source image URL of every tile on the request's contact sheet, in tile order (#0 or #1 first). */
  tiles?: string[];
  result?: Result;
  error?: string;
  startedMs: number;
  endedMs: number;
};
export type StockistEvent = {
  url: string;
  ok: boolean;
  imageCount: number;
  images: Candidate[];
  error?: string;
  startedMs: number;
  endedMs: number;
};
export type Context = {
  id?: string;
  started: number;
  models: ModelEvent[];
  stockists: StockistEvent[];
  pending: Promise<unknown>[];
  tier2: boolean;
};
export const context = new AsyncLocalStorage<Context>();
// The production stage name of the model request whose HTTP call is in flight.
// Lets fetch stubs route provider calls by stage instead of by prompt text.
const modelStage = new AsyncLocalStorage<string>();
export function currentModelStage() {
  return modelStage.getStore();
}
// Contact sheets are data URLs; map each one to the image URLs of its tiles so model events can name their candidates.
const sheetTiles = new Map<string, string[]>();
export function recordSheet(dataUrl: string, tiles: string[]) {
  sheetTiles.set(dataUrl, tiles);
}
/** Replaces a model call (replay mode). Return undefined to call the provider. */
export type ModelOverride = (
  request: ModelRequest,
  event: ModelEvent,
  c: Context | undefined,
) => Promise<Result> | undefined;
let override: ModelOverride | undefined;
export function setModelOverride(fn: ModelOverride | undefined) {
  override = fn;
}
let spent = 0,
  unknownCosts = 0;
export const SPEND_GUARD_USD = 0.27;
export function spend() {
  return { spent, unknownCosts };
}
export async function modelHook(
  request: ModelRequest,
  run: (request: ModelRequest) => Promise<Result>,
) {
  const c = context.getStore();
  const event: ModelEvent = {
    stage: request.stage,
    request,
    ...(request.image && sheetTiles.has(request.image)
      ? { tiles: sheetTiles.get(request.image) }
      : {}),
    startedMs: c ? Math.round(performance.now() - c.started) : 0,
    endedMs: 0,
  };
  if (request.image) sheetTiles.delete(request.image);
  const replayed = override?.(request, event, c);
  if (!replayed && spent >= SPEND_GUARD_USD)
    throw Error(`Eval spend guard reached $${SPEND_GUARD_USD}`);
  c?.models.push(event);
  const pending = (
    replayed ?? modelStage.run(request.stage, () => run(request))
  )
    .then((result) => {
      event.result = result;
      if (!replayed) {
        if (result.costUsd === null) unknownCosts++;
        else spent += result.costUsd;
      }
      return result;
    })
    .catch((e) => {
      event.error = e instanceof Error ? e.message : "Model failed";
      throw e;
    })
    .finally(() => {
      event.endedMs = c ? Math.round(performance.now() - c.started) : 0;
    });
  c?.pending.push(pending);
  return pending;
}
export async function stockistHook(
  url: string,
  run: () => Promise<Candidate[]>,
) {
  const c = context.getStore();
  const startedMs = c ? Math.round(performance.now() - c.started) : 0;
  const endedMs = () => (c ? Math.round(performance.now() - c.started) : 0);
  try {
    const images = await run();
    c?.stockists.push({
      url,
      ok: true,
      imageCount: images.length,
      images,
      startedMs,
      endedMs: endedMs(),
    });
    return images;
  } catch (e) {
    c?.stockists.push({
      url,
      ok: false,
      imageCount: 0,
      images: [],
      error: e instanceof Error ? e.message : "Stockist failed",
      startedMs,
      endedMs: endedMs(),
    });
    throw e;
  }
}
