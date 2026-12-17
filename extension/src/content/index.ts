import { extractProduct, isLikelyProductUrl } from './extract';
import { mountOverlay, type Overlay } from './overlay';
import { extensionMessageSchema, stateReplySchema, type LookupState, type PageProduct } from '../shared/types';

const stripHash = (url: string) => url.split('#')[0] ?? url;
let current: { product: PageProduct; overlay: Overlay; state: LookupState } | null = null;
let observedUrl = stripHash(location.href);
let detecting = false;
async function search(force = false, automatic = false): Promise<void> {
  const active = current;
  if (!active) return;
  try {
    const raw: unknown = await chrome.runtime.sendMessage({ type: 'LOOKUP', product: active.product, force, automatic });
    const reply = stateReplySchema.safeParse(raw);
    if (reply.success && current === active && (active.state.status === 'idle' || active.state.status === 'needs_key' || active.state.status === 'error')) { active.state = reply.data.state; active.overlay.update(reply.data.state); }
  } catch {
    if (current === active) { active.state = { status: 'error', message: 'Elsewear was updated. Reload this page to reconnect.' }; active.overlay.update(active.state); }
  }
}
function detect(): void {
  if (detecting) return;
  detecting = true;
  try {
    const extracted = extractProduct(document, location.href);
    if (extracted?.product.canonicalUrl === current?.product.canonicalUrl) return;
    current?.overlay.destroy(); current = null;
    if (!extracted) return;
    const overlay = mountOverlay(extracted.product, extracted.gallery, {
      search: force => { void search(force); }, settings: () => { void chrome.runtime.sendMessage({ type: 'OPEN_SETTINGS' }); },
    });
    current = { product: extracted.product, overlay, state: { status: 'idle' } };
    void search(false, true);
  } finally { detecting = false; }
}
chrome.runtime.onMessage.addListener((raw: unknown, _sender, respond) => {
  const parsed = extensionMessageSchema.safeParse(raw);
  if (!parsed.success) return false;
  switch (parsed.data.type) {
    case 'SETTINGS_CHANGED': void search(false, true); break;
    case 'GET_PRODUCT': respond({ product: current?.product ?? null, state: current?.state ?? { status: 'idle' } }); break;
    case 'OPEN_GALLERY': current?.overlay.open(); respond({ ok: current?.state.status === 'ready' }); break;
    case 'LOOKUP': void search(parsed.data.force, false); respond({ ok: true }); break;
    case 'STATE_UPDATED':
      if (current && current.product.canonicalUrl === parsed.data.canonicalUrl) { current.state = parsed.data.state; current.overlay.update(current.state); }
      break;
  }
  return false;
});
let timer: ReturnType<typeof setTimeout> | undefined;
function scheduleDetect(): void { clearTimeout(timer); timer = setTimeout(detect, 350); }
// Watching every DOM change forever would cost CPU on busy non-shop pages (mail, docs, code review).
// Observe for a few seconds after each navigation, and keep observing only on likely product URLs.
const SETTLE_WINDOW_MS = 6_000;
const observer = new MutationObserver(records => {
  if (records.some(record => !(record.target instanceof Element && record.target.closest('#elsewear-extension')))) scheduleDetect();
});
let observing = false, settleTimer: ReturnType<typeof setTimeout> | undefined;
function watchDom(): void {
  if (!observing) observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src', 'content'] });
  observing = true;
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    if (isLikelyProductUrl(location.href)) return;
    observer.disconnect(); observing = false;
  }, SETTLE_WINDOW_MS);
}
function checkUrl(): void {
  const next = stripHash(location.href);
  if (next === observedUrl) return;
  observedUrl = next; current?.overlay.destroy(); current = null;
  scheduleDetect(); watchDom();
}
window.addEventListener('popstate', checkUrl);
window.addEventListener('hashchange', checkUrl);
// pushState from the page's own scripts fires no event a content script can hear; a string compare is cheap.
setInterval(checkUrl, 800);
detect();
watchDom();
