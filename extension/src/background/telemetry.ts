import { sanitizeProviderError } from '../shared/providers';
import type { Settings } from '../shared/types';

declare const __ELSEWEAR_DEV_TELEMETRY__: boolean | undefined;

export const TELEMETRY_STORAGE_KEY = 'elsewear:telemetry';
export const TELEMETRY_LIMIT = 50;
export const TELEMETRY_ENDPOINT = 'http://127.0.0.1:4789/events';

export type TelemetryEvent = {
  ts: string;
  runId?: string;
  firstReadyMs?: number;
  tierUsed?: 1 | 2;
  tier1Matched?: boolean;
  costUsd?: number | null;
  step: string;
  provider: Settings['provider'];
  model?: string;
  httpStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  latencyMs?: number | null;
  domain: string;
  path?: string;
  urlsFound?: number;
  stockistsFetched?: number;
  candidatesCount?: number;
  matchCount?: number;
  resultStatus: string;
};

type StorageArea = {
  get: (keys: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function devTelemetryEnabled(): boolean {
  return typeof __ELSEWEAR_DEV_TELEMETRY__ === 'boolean' ? __ELSEWEAR_DEV_TELEMETRY__ : false;
}

export function sanitizeTelemetryEvent(event: TelemetryEvent): TelemetryEvent {
  return {
    ts: event.ts,
    ...(event.runId ? { runId: event.runId } : {}),
    ...(event.firstReadyMs !== undefined ? { firstReadyMs: event.firstReadyMs } : {}),
    ...(event.costUsd !== undefined ? { costUsd: event.costUsd } : {}),
    ...(event.tierUsed !== undefined ? { tierUsed: event.tierUsed } : {}),
    ...(event.tier1Matched !== undefined ? { tier1Matched: event.tier1Matched } : {}),
    step: event.step,
    provider: event.provider,
    ...(event.model ? { model: event.model } : {}),
    ...(event.httpStatus !== undefined ? { httpStatus: event.httpStatus } : {}),
    ...(event.errorCode !== undefined ? { errorCode: event.errorCode } : {}),
    ...(event.errorMessage ? { errorMessage: sanitizeProviderError(event.errorMessage) } : {}),
    ...(event.latencyMs !== undefined ? { latencyMs: event.latencyMs } : {}),
    domain: event.domain,
    ...(event.path ? { path: event.path.slice(0, 120) } : {}),
    ...(event.urlsFound !== undefined ? { urlsFound: event.urlsFound } : {}),
    ...(event.stockistsFetched !== undefined ? { stockistsFetched: event.stockistsFetched } : {}),
    ...(event.candidatesCount !== undefined ? { candidatesCount: event.candidatesCount } : {}),
    ...(event.matchCount !== undefined ? { matchCount: event.matchCount } : {}),
    resultStatus: event.resultStatus,
  };
}

export async function appendTelemetryRing(event: TelemetryEvent, storage?: StorageArea): Promise<TelemetryEvent[]> {
  const clean = sanitizeTelemetryEvent(event);
  const store = storage ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : undefined);
  if (!store) return [clean];
  try {
    const existing = await store.get(TELEMETRY_STORAGE_KEY);
    const list = Array.isArray(existing[TELEMETRY_STORAGE_KEY]) ? existing[TELEMETRY_STORAGE_KEY] : [];
    const next = [...list, clean].slice(-TELEMETRY_LIMIT) as TelemetryEvent[];
    await store.set({ [TELEMETRY_STORAGE_KEY]: next });
    return next;
  } catch {
    return [clean];
  }
}

let pendingTelemetry = Promise.resolve();

export function recordTelemetry(
  event: Omit<TelemetryEvent, 'ts'> & { ts?: string },
  options: { storage?: StorageArea; post?: boolean; endpoint?: string } = {},
): void {
  const full: TelemetryEvent = sanitizeTelemetryEvent({ ...event, ts: event.ts ?? new Date().toISOString() });
  pendingTelemetry = pendingTelemetry.then(async () => { await appendTelemetryRing(full, options.storage); });
  const shouldPost = options.post ?? devTelemetryEnabled();
  if (!shouldPost) return;
  try {
    void fetch(options.endpoint ?? TELEMETRY_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(full),
      signal: AbortSignal.timeout(1500),
      credentials: 'omit',
    }).catch(() => {});
  } catch {
    // Ignore local collector network errors.
  }
}
