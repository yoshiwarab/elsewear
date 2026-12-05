import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { recordTelemetry, TELEMETRY_STORAGE_KEY } from '../src/background/telemetry';
import type { PageProduct } from '../src/shared/types';

type Listener = (...args: any[]) => unknown;
const listeners = { message: [] as Listener[], updated: [] as Listener[], removed: [] as Listener[], storage: [] as Listener[] };
const storage = new Map<string, unknown>();
const sent: { tabId: number; message: any }[] = [];
const fakeChrome = {
  storage: {
    local: {
      async get(keys: string | null) {
        if (keys === null) return Object.fromEntries(storage);
        return storage.has(keys) ? { [keys]: storage.get(keys) } : {};
      },
      async set(items: Record<string, unknown>) { for (const [key, value] of Object.entries(items)) storage.set(key, value); },
      async remove(keys: string | string[]) { for (const key of [keys].flat()) storage.delete(key); },
      async setAccessLevel() {},
    },
    onChanged: { addListener: (listener: Listener) => listeners.storage.push(listener) },
  },
  tabs: {
    onRemoved: { addListener: (listener: Listener) => listeners.removed.push(listener) },
    onUpdated: { addListener: (listener: Listener) => listeners.updated.push(listener) },
    async sendMessage(tabId: number, message: unknown) { sent.push({ tabId, message }); },
    async query() { return []; },
  },
  action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
  runtime: { onMessage: { addListener: (listener: Listener) => listeners.message.push(listener) }, async getPlatformInfo() {} },
};

const pageUrl = 'https://shop.test/products/coat';
const product: PageProduct = {
  url: pageUrl, canonicalUrl: pageUrl, storeDomain: 'shop.test', brand: 'Brand', title: 'Coat', galleryImages: ['https://shop.test/coat.jpg'],
};
function message(raw: unknown, sender: { tab?: { id: number }; url?: string } = {}) {
  return new Promise(resolve => { for (const listener of listeners.message) listener(raw, sender, resolve); });
}
function lookupFrom(tabId: number, url = pageUrl) {
  return message({ type: 'LOOKUP', product, force: false, automatic: true }, { tab: { id: tabId }, url });
}
function navigate(tabId: number, url: string) {
  for (const listener of listeners.updated) listener(tabId, { status: 'loading', url });
}
async function changeSettings() {
  for (const listener of listeners.storage) listener({ settings: { newValue: {} } }, 'local');
  await Bun.sleep(0);
}
const stateUpdatesFor = (tabId: number) => sent.filter(entry => entry.tabId === tabId && entry.message.type === 'STATE_UPDATED');

beforeAll(async () => {
  Reflect.set(globalThis, 'chrome', fakeChrome);
  await import('../src/background/index');
});
afterAll(() => { Reflect.deleteProperty(globalThis, 'chrome'); });

describe('background tab tracking', () => {
  test('a hash-only change keeps the tab subscribed to its product state', async () => {
    // No API key: the lookup settles on needs_key, and a settings change resets it to idle with a broadcast.
    await lookupFrom(1);
    await Bun.sleep(0);
    navigate(1, `${pageUrl}#size-guide`);
    sent.length = 0;
    await changeSettings();
    expect(stateUpdatesFor(1).map(entry => entry.message.state.status)).toEqual(['idle']);
  });
  test('navigating to another page stops updates until the page looks up again', async () => {
    await lookupFrom(2);
    await Bun.sleep(0);
    navigate(2, 'https://shop.test/products/other');
    sent.length = 0;
    await lookupFrom(1);
    await changeSettings();
    expect(stateUpdatesFor(2)).toEqual([]);
  });
});

describe('telemetry in a default build', () => {
  test('records nothing to storage or the network', async () => {
    const fetchMock = spyOn(globalThis, 'fetch');
    try {
      recordTelemetry({ step: 'pipeline', provider: 'fal', domain: 'shop.test', resultStatus: 'ok' });
      await Bun.sleep(10);
      expect(storage.has(TELEMETRY_STORAGE_KEY)).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally { fetchMock.mockRestore(); }
  });
  test('clearing the cache also clears stored telemetry', async () => {
    storage.set(TELEMETRY_STORAGE_KEY, [{ step: 'pipeline' }]);
    await message({ type: 'CLEAR_CACHE' });
    expect(storage.has(TELEMETRY_STORAGE_KEY)).toBe(false);
  });
});
