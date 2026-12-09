import { extractProduct } from './extract';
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
const observer = new MutationObserver(records => {
  if (records.some(record => !(record.target instanceof Element && record.target.closest('#elsewear-extension')))) scheduleDetect();
});
observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src', 'content'] });
window.addEventListener('popstate', () => {
  const next = stripHash(location.href);
  if (next === observedUrl) return;
  observedUrl = next; current?.overlay.destroy(); current = null; scheduleDetect();
});
setInterval(() => {
  const next = stripHash(location.href);
  if (next !== observedUrl) { observedUrl = next; current?.overlay.destroy(); current = null; scheduleDetect(); }
}, 800);
detect();
