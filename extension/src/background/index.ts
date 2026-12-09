import { extensionMessageSchema, getSettings, lookupStateSchema, type CachedState, type LookupState } from '../shared/types';
import { isCacheable, isCacheFresh, LookupCoordinator, runPipeline } from './pipeline';
import { TELEMETRY_STORAGE_KEY } from './telemetry';

const prefix = 'elsewear:cache:';
// Each tab's looked-up product and the page it came from, without the hash. The content script re-sends LOOKUP whenever that page changes.
const tabs = new Map<number, { canonicalUrl: string; pageUrl: string }>();
const stripHash = (url: string) => url.split('#')[0] ?? url;
const cacheKey = (url: string) => prefix + url;
async function cacheEntries() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all).flatMap(([key, value]) => {
    if (!key.startsWith(prefix)) return [];
    const parsed = lookupStateSchema.safeParse(value);
    return parsed.success && isCacheable(parsed.data) ? [{ key, state: parsed.data }] : [];
  });
}
async function readCache(url: string): Promise<CachedState | null> {
  const stored = await chrome.storage.local.get(cacheKey(url));
  const parsed = lookupStateSchema.safeParse(stored[cacheKey(url)]);
  return parsed.success && isCacheable(parsed.data) && isCacheFresh(parsed.data) ? parsed.data : null;
}
async function writeCache(url: string, state: CachedState) {
  await chrome.storage.local.set({ [cacheKey(url)]: state });
  const entries = await cacheEntries();
  const expired = entries.filter(entry => !isCacheFresh(entry.state)).map(entry => entry.key);
  const fresh = entries.filter(entry => isCacheFresh(entry.state)).sort((a, b) => {
    const time = (value: CachedState) => value.status === 'has_model_already' ? value.checkedAt : value.cachedAt;
    return time(b.state) - time(a.state);
  });
  await chrome.storage.local.remove([...expired, ...fresh.slice(200).map(entry => entry.key)]);
}
function broadcast(url: string, state: LookupState) {
  for (const [tabId, tab] of tabs) if (tab.canonicalUrl === url) {
    void chrome.tabs.sendMessage(tabId, { type: 'STATE_UPDATED', canonicalUrl: url, state }).catch(() => {});
    void chrome.action.setBadgeText({ tabId, text: state.status === 'ready' ? String(state.matches.length) : '' }).catch(() => {});
    void chrome.action.setBadgeBackgroundColor({ tabId, color: '#191918' }).catch(() => {});
  }
}
const coordinator = new LookupCoordinator({ readCache, writeCache, broadcast, run: runPipeline });
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
chrome.tabs.onRemoved.addListener(tabId => tabs.delete(tabId));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'loading') return;
  // Chrome reports hash-only changes as loading too. The page keeps its product then, so keep its updates.
  if (change.url && stripHash(change.url) === tabs.get(tabId)?.pageUrl) return;
  tabs.delete(tabId); void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
});
chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  const parsed = extensionMessageSchema.safeParse(raw);
  if (!parsed.success) return false;
  const message = parsed.data;
  async function handle(): Promise<unknown> {
    switch (message.type) {
      case 'LOOKUP': {
        const tabId = sender.tab?.id;
        if (tabId === undefined || !sender.url || new URL(sender.url).hostname !== new URL(message.product.url).hostname) return { state: { status: 'idle' } };
        tabs.set(tabId, { canonicalUrl: message.product.canonicalUrl, pageUrl: stripHash(sender.url) });
        const settings = await getSettings();
        void coordinator.lookup(message.product, settings, message);
        return { state: coordinator.get(message.product.canonicalUrl) };
      }
      case 'GET_STATE': {
        const state = coordinator.states.get(message.canonicalUrl) || await readCache(message.canonicalUrl) || { status: 'idle' };
        return { state };
      }
      case 'OPEN_SETTINGS':
        await chrome.action.openPopup().catch(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') })); return { ok: true };
      case 'CLEAR_CACHE': {
        const keys = (await cacheEntries()).map(entry => entry.key);
        await chrome.storage.local.remove([...keys, TELEMETRY_STORAGE_KEY]);
        for (const [url, state] of coordinator.states) if (isCacheable(state) && !coordinator.inFlight.has(url)) coordinator.update(url, { status: 'idle' });
        return { count: 0 };
      }
      case 'GET_CACHE_COUNT': return { count: (await cacheEntries()).filter(entry => isCacheFresh(entry.state)).length };
      case 'STATE_UPDATED': case 'GET_PRODUCT': case 'OPEN_GALLERY': case 'SETTINGS_CHANGED': return { ok: false };
      default: { const exhaustive: never = message; return exhaustive; }
    }
  }
  void handle().then(respond).catch(() => respond({ error: 'Elsewear could not complete the request.' }));
  return true;
});
// Extension API activity keeps an ongoing lookup alive during slower provider requests.
setInterval(() => { if (coordinator.inFlight.size) void chrome.runtime.getPlatformInfo(); }, 20_000);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    for (const [url, state] of coordinator.states) {
      if (state.status === 'error' || state.status === 'needs_key') coordinator.update(url, { status: 'idle' });
    }
    void chrome.tabs.query({ url: ['https://*/*', 'http://*/*'] }).then(tabs => {
      for (const tab of tabs) {
        if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { type: 'SETTINGS_CHANGED' }).catch(() => {});
      }
    }).catch(() => {});
  }
});
