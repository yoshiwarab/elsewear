import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelRequest } from "../extension/src/shared/providers";
import type { Candidate } from "../extension/src/background/stockists";
type Result = {
  output: unknown;
  costUsd: number | null;
  annotations?: unknown[];
  httpStatus: number;
  latencyMs: number;
};
export type ModelEvent = {
  stage: string;
  request: ModelRequest;
  result?: Result;
  error?: string;
  startedMs: number;
  endedMs: number;
};
export type Context = {
  started: number;
  models: ModelEvent[];
  stockists: {
    url: string;
    ok: boolean;
    imageCount: number;
    images: Candidate[];
    error?: string;
  }[];
  pending: Promise<unknown>[];
  tier2: boolean;
};
export const context = new AsyncLocalStorage<Context>();
let spent = 0,
  unknownCosts = 0;
export function spend() {
  return { spent, unknownCosts };
}
export async function modelHook(
  request: ModelRequest,
  run: (request: ModelRequest) => Promise<Result>,
) {
  if (spent >= 0.27) throw Error("Eval spend guard reached $0.27");
  const c = context.getStore();
  const event: ModelEvent = {
    stage: request.stage,
    request,
    startedMs: c ? Math.round(performance.now() - c.started) : 0,
    endedMs: 0,
  };
  c?.models.push(event);
  const pending = run(request)
    .then((result) => {
      event.result = result;
      if (result.costUsd === null) unknownCosts++;
      else spent += result.costUsd;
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
  try {
    const images = await run();
    c?.stockists.push({ url, ok: true, imageCount: images.length, images });
    return images;
  } catch (e) {
    c?.stockists.push({
      url,
      ok: false,
      imageCount: 0,
      images: [],
      error: e instanceof Error ? e.message : "Stockist failed",
    });
    throw e;
  }
}
