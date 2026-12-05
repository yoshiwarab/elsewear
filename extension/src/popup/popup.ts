import { z } from 'zod';
import { getSettings, productReplySchema, settingsSchema, type LookupState, type PageProduct, type Settings } from '../shared/types';
function element<T extends HTMLElement>(id: string, constructor: { new(...args: never[]): T }): T {
  const node = document.getElementById(id);
  if (!(node instanceof constructor)) throw new Error(`Missing popup element: ${id}`);
  return node;
}
const provider = element('provider', HTMLSelectElement), key = element('api-key', HTMLInputElement), auto = element('auto', HTMLInputElement);
const primary = element('primary', HTMLButtonElement), status = element('status', HTMLParagraphElement), title = element('product-title', HTMLHeadingElement);
const saveStatus = element('save-status', HTMLElement), cacheCount = element('cache-count', HTMLElement), keysLink = element('keys-link', HTMLAnchorElement);
let activeTabId: number | undefined, product: PageProduct | null = null, state: LookupState = { status: 'idle' };
function updateLink(): void { keysLink.href = provider.value === 'fal' ? 'https://fal.ai/dashboard/keys' : 'https://openrouter.ai/settings/keys'; }
function render(): void {
  title.textContent = product ? [product.brand, product.title].filter(Boolean).join(' / ') : 'Find your next point of view.';
  primary.disabled = !product;
  if (!product) { primary.textContent = 'Find on-model shots ↗'; status.textContent = 'Open a clothing product page to begin.'; return; }
  switch (state.status) {
    case 'idle': status.textContent = 'See how this garment looks on a person.'; primary.textContent = 'Find on-model shots ↗'; break;
    case 'needs_key': status.textContent = 'Add your provider key below to start.'; primary.textContent = 'Add API key ↓'; break;
    case 'checking_gallery': status.textContent = 'Checking the retailer’s product photos…'; primary.textContent = 'Checking photos…'; primary.disabled = true; break;
    case 'searching_stockists': status.textContent = 'Looking for this garment at other stockists…'; primary.textContent = 'Finding stockists…'; primary.disabled = true; break;
    case 'verifying_matches': status.textContent = `Comparing ${state.candidateCount} photos from ${state.stockistCount} stockists…`; primary.textContent = 'Verifying photos…'; primary.disabled = true; break;
    case 'has_model_already': status.textContent = 'This retailer already has on-model photos.'; primary.textContent = 'Search anyway ↗'; break;
    case 'ready': status.textContent = `${state.matches.length} verified on-model ${state.matches.length === 1 ? 'photo' : 'photos'} found.`; primary.textContent = 'Open gallery ↗'; break;
    case 'no_matches': status.textContent = state.reason; primary.textContent = 'Refresh ↻'; break;
    case 'error': status.textContent = state.message; primary.textContent = 'Retry ↻'; break;
    default: { const exhaustive: never = state; return exhaustive; }
  }
}
async function refreshCacheCount(): Promise<void> {
  const raw: unknown = await chrome.runtime.sendMessage({ type: 'GET_CACHE_COUNT' });
  const parsed = z.object({ count: z.number() }).safeParse(raw);
  cacheCount.textContent = `${parsed.success ? parsed.data.count : 0} cached products · 24h`;
}
async function refreshProduct(): Promise<void> {
  if (activeTabId === undefined) return;
  try {
    const raw: unknown = await chrome.tabs.sendMessage(activeTabId, { type: 'GET_PRODUCT' });
    const reply = productReplySchema.safeParse(raw);
    if (reply.success) { product = reply.data.product; state = reply.data.state; render(); }
  } catch { product = null; render(); }
}
async function save(): Promise<void> {
  const settings: Settings = settingsSchema.parse({ provider: provider.value, apiKey: key.value.trim(), autoDetect: auto.checked });
  await chrome.storage.local.set({ settings });
  saveStatus.textContent = 'Saved'; setTimeout(() => { saveStatus.textContent = ''; }, 2500);
}
async function saveAutoOnly(): Promise<void> {
  const existing = await getSettings();
  const settings: Settings = settingsSchema.parse({ ...existing, autoDetect: auto.checked });
  await chrome.storage.local.set({ settings });
  saveStatus.textContent = 'Saved'; setTimeout(() => { saveStatus.textContent = ''; }, 2500);
}
element('settings-form', HTMLFormElement).addEventListener('submit', event => { event.preventDefault(); void save().catch(() => { saveStatus.textContent = 'Could not save'; }); });
auto.addEventListener('change', () => { void saveAutoOnly().catch(() => { saveStatus.textContent = 'Could not save'; }); });
provider.addEventListener('change', () => { key.value = ''; updateLink(); saveStatus.textContent = 'Add a key for this provider'; });
primary.addEventListener('click', async () => {
  const saved = await getSettings();
  if (state.status === 'needs_key' && !saved.apiKey.trim()) { key.focus(); return; }
  if (activeTabId === undefined || !product) return;
  if (state.status === 'ready') { await chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_GALLERY' }); window.close(); return; }
  await chrome.tabs.sendMessage(activeTabId, { type: 'LOOKUP', product, force: ['has_model_already', 'no_matches'].includes(state.status) });
  await refreshProduct();
});
element('clear-cache', HTMLButtonElement).addEventListener('click', async () => { await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' }); await refreshCacheCount(); await refreshProduct(); });
async function init(): Promise<void> {
  const settings = await getSettings();
  provider.value = settings.provider; key.value = settings.apiKey; auto.checked = settings.autoDetect; updateLink();
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0];
  if (active?.url?.startsWith(chrome.runtime.getURL(''))) {
    const websites = await chrome.tabs.query({ currentWindow: true, url: ['https://*/*', 'http://*/*'] });
    activeTabId = websites.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0]?.id;
  } else activeTabId = active?.id;
  render(); await Promise.all([refreshProduct(), refreshCacheCount()]);
}
void init().catch(() => { status.textContent = 'Reload Elsewear to reconnect.'; });
setInterval(() => { void refreshProduct(); }, 1000);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some(name => name.startsWith('elsewear:cache:'))) void refreshCacheCount();
});
