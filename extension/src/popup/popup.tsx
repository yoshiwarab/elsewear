import { render } from '@solidjs/web';
import { createSignal, onCleanup } from 'solid-js';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/solid/field';
import { Input } from '@ui-sdk/solid/input';
import { Switch, SwitchThumb } from '@ui-sdk/solid/switch';
import * as z from 'zod/mini';
import { getSettings, productReplySchema, settingsSchema, type LookupState, type PageProduct, type ProviderId, type Settings } from '../shared/types';

const providers: { value: ProviderId; label: string; keysUrl: string }[] = [
  { value: 'fal', label: 'fal.ai', keysUrl: 'https://fal.ai/dashboard/keys' },
  { value: 'openrouter', label: 'OpenRouter', keysUrl: 'https://openrouter.ai/settings/keys' },
];
const providerIdSchema = settingsSchema.shape.provider;

type View = { status: string; primary: string; arrow?: string; busy?: boolean };
const views: { [S in LookupState['status']]: (state: Extract<LookupState, { status: S }>) => View } = {
  idle: () => ({ status: 'See how this garment looks on a person.', primary: 'Find on-model shots', arrow: '↗' }),
  needs_key: () => ({ status: 'Add your provider key below to start.', primary: 'Add API key', arrow: '↓' }),
  checking_gallery: () => ({ status: 'Checking the retailer’s product photos…', primary: 'Checking photos…', busy: true }),
  searching_stockists: () => ({ status: 'Looking for this garment at other stockists…', primary: 'Finding stockists…', busy: true }),
  verifying_matches: state => ({ status: `Comparing ${state.candidateCount} photos from ${state.stockistCount} stockists…`, primary: 'Verifying photos…', busy: true }),
  has_model_already: () => ({ status: 'This retailer already has on-model photos.', primary: 'Search anyway', arrow: '↗' }),
  ready: state => ({ status: state.matchKind === 'different_colorway' ? `${state.matches.length} same-cut on-model ${state.matches.length === 1 ? 'photo' : 'photos'} found (different color).` : `${state.matches.length} verified on-model ${state.matches.length === 1 ? 'photo' : 'photos'} found.`, primary: 'Open gallery', arrow: '↗' }),
  no_matches: state => ({ status: state.reason, primary: 'Refresh', arrow: '↻' }),
  error: state => ({ status: state.message, primary: 'Retry', arrow: '↻' }),
};
const viewFor = (state: LookupState): View => (views[state.status] as (state: LookupState) => View)(state);
const noProduct: View = { status: 'Open a clothing product page to begin.', primary: 'Find on-model shots', arrow: '↗', busy: true };

function Popup() {
  const [provider, setProvider] = createSignal<ProviderId>('fal');
  const [apiKey, setApiKey] = createSignal('');
  const [autoDetect, setAutoDetect] = createSignal(true);
  const [product, setProduct] = createSignal<PageProduct | null>(null);
  const [state, setState] = createSignal<LookupState>({ status: 'idle' });
  const [saveStatus, setSaveStatus] = createSignal('');
  const [cacheCount, setCacheCount] = createSignal(0);
  const [failed, setFailed] = createSignal(false);
  // The provider and key form folds behind one row once a key is saved, and opens by itself while none is.
  const [savedKey, setSavedKey] = createSignal(false);
  const [expanded, setExpanded] = createSignal(true);
  let activeTabId: number | undefined;
  let keyInput: HTMLInputElement | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const view = () => {
    if (failed()) return { ...noProduct, status: 'Reload Elsewear to reconnect.' };
    return product() ? viewFor(state()) : noProduct;
  };
  const keysUrl = () => providers.find(item => item.value === provider())?.keysUrl;
  const providerLabel = () => providers.find(item => item.value === provider())?.label ?? '';
  function flash(message: string): void {
    clearTimeout(saveTimer); setSaveStatus(message);
    if (message === 'Saved') saveTimer = setTimeout(() => setSaveStatus(''), 2500);
  }
  async function persist(settings: Settings): Promise<void> {
    await chrome.storage.local.set({ settings: settingsSchema.parse(settings) });
    const hasKey = settings.apiKey.trim().length > 0;
    setSavedKey(hasKey);
    if (!hasKey) setExpanded(true);
    flash('Saved');
  }
  async function refreshCacheCount(): Promise<void> {
    const raw: unknown = await chrome.runtime.sendMessage({ type: 'GET_CACHE_COUNT' });
    const parsed = z.object({ count: z.number() }).safeParse(raw);
    setCacheCount(parsed.success ? parsed.data.count : 0);
  }
  async function refreshProduct(): Promise<void> {
    if (activeTabId === undefined) return;
    try {
      const raw: unknown = await chrome.tabs.sendMessage(activeTabId, { type: 'GET_PRODUCT' });
      const reply = productReplySchema.safeParse(raw);
      if (reply.success) { setProduct(reply.data.product); setState(reply.data.state); }
    } catch { setProduct(null); }
  }
  async function primary(): Promise<void> {
    const saved = await getSettings();
    if (state().status === 'needs_key' && !saved.apiKey.trim()) {
      setExpanded(true);
      requestAnimationFrame(() => keyInput?.focus());
      return;
    }
    const current = product();
    if (activeTabId === undefined || !current) return;
    if (state().status === 'ready') { await chrome.tabs.sendMessage(activeTabId, { type: 'OPEN_GALLERY' }); window.close(); return; }
    await chrome.tabs.sendMessage(activeTabId, { type: 'LOOKUP', product: current, force: ['has_model_already', 'no_matches'].includes(state().status) });
    await refreshProduct();
  }
  async function clearCache(): Promise<void> {
    await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
    await refreshCacheCount(); await refreshProduct();
  }
  async function init(): Promise<void> {
    const settings = await getSettings();
    setProvider(settings.provider); setApiKey(settings.apiKey); setAutoDetect(settings.autoDetect);
    const hasKey = settings.apiKey.trim().length > 0;
    setSavedKey(hasKey); setExpanded(!hasKey);
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const active = tabs[0];
    if (active?.url?.startsWith(chrome.runtime.getURL(''))) {
      const websites = await chrome.tabs.query({ currentWindow: true, url: ['https://*/*', 'http://*/*'] });
      activeTabId = websites.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0]?.id;
    } else activeTabId = active?.id;
    await Promise.all([refreshProduct(), refreshCacheCount()]);
  }
  void init().catch(() => setFailed(true));
  const poll = setInterval(() => { void refreshProduct(); }, 1000);
  const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && Object.keys(changes).some(name => name.startsWith('elsewear:cache:'))) void refreshCacheCount();
  };
  chrome.storage.onChanged.addListener(onStorage);
  onCleanup(() => { clearInterval(poll); clearTimeout(saveTimer); chrome.storage.onChanged.removeListener(onStorage); });

  function chooseProvider(next: ProviderId): void {
    if (next === provider()) return;
    setProvider(next); setApiKey(''); flash('Add a key for this provider');
  }
  function onProviderKey(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = providers.findIndex(item => item.value === provider());
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = providers[(index + step + providers.length) % providers.length];
    if (!next) return;
    chooseProvider(next.value);
    const group = event.currentTarget;
    if (group instanceof HTMLElement) group.querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)?.focus();
  }

  return (
    <>
      <header><div class="wordmark" aria-label="Elsewear" role="img">eLSEWEaR</div></header>
      <main>
        <section class="product-section">
          <div class="eyebrow">On this page</div>
          <h1>{product() ? [product()?.brand, product()?.title].filter(Boolean).join(' / ') : 'Find your next point of view.'}</h1>
          <p class="status" role="status">{view().status}</p>
          <button class="primary" type="button" disabled={view().busy} onClick={() => { void primary(); }}>
            <span>{view().primary}</span><span class="primary-arrow" aria-hidden="true">{view().arrow ?? ''}</span>
          </button>
        </section>
        <Field class="toggle-row">
          <span><FieldLabel>Auto-check product pages</FieldLabel><FieldDescription>Search when the gallery has no model photos.</FieldDescription></span>
          <Switch checked={autoDetect()} onCheckedChange={checked => {
            setAutoDetect(checked);
            void getSettings().then(existing => persist({ ...existing, autoDetect: checked })).catch(() => flash('Could not save'));
          }}><SwitchThumb /></Switch>
        </Field>
        <section class="settings">
          <button class="disclosure" type="button" aria-expanded={expanded() ? 'true' : 'false'} aria-controls="api-settings" onClick={() => setExpanded(open => !open)}>
            <span>API key</span>
            <span class="disclosure-meta">{providerLabel()} · {savedKey() ? 'Saved' : 'Not set'}<span class="chevron" aria-hidden="true">▾</span></span>
          </button>
          <form id="api-settings" class="api-form" hidden={!expanded()} onSubmit={event => {
            event.preventDefault();
            void persist({ provider: provider(), apiKey: apiKey().trim(), autoDetect: autoDetect() }).catch(() => flash('Could not save'));
          }}>
            <div class="provider-row">
              <span id="provider-label">Provider</span>
              <div class="segmented" role="radiogroup" aria-labelledby="provider-label" onKeyDown={onProviderKey}>
                {providers.map(item => (
                  <button type="button" role="radio" data-value={item.value} aria-checked={provider() === item.value ? 'true' : 'false'} tabindex={provider() === item.value ? 0 : -1} onClick={() => {
                    const parsed = providerIdSchema.safeParse(item.value);
                    if (parsed.success) chooseProvider(parsed.data);
                  }}>{item.label}</button>
                ))}
              </div>
            </div>
            <Field class="key-field">
              <div class="label-row"><FieldLabel>API key</FieldLabel><a href={keysUrl()} target="_blank" rel="noopener noreferrer">Get a key ↗</a></div>
              <Input ref={element => { keyInput = element; }} type="password" autocomplete="off" spellcheck={false} placeholder="Paste your API key" value={apiKey()} onValueChange={setApiKey} />
              <FieldDescription class="hint">Stored only in this browser. Product photos and details go to your provider when you search.</FieldDescription>
            </Field>
            <div class="save-row"><button class="save" type="submit">Save settings</button><span class="save-status" role="status">{saveStatus()}</span></div>
          </form>
        </section>
        <footer><span>{cacheCount()} cached {cacheCount() === 1 ? 'product' : 'products'} · 24h</span><button type="button" onClick={() => { void clearCache(); }}>Clear cache</button></footer>
      </main>
    </>
  );
}

render(() => <Popup />, document.body);
