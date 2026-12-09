import { render } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { Dialog, DialogBackdrop, DialogClose, DialogContent } from '@ui-sdk/solid/dialog';
import type { LookupState, PageProduct } from '../shared/types';

const styles = `
:host { all:initial; font-family:Arial,Helvetica,sans-serif; color:#191918; font-size:14px; line-height:1.4; }
*,*::before,*::after { box-sizing:border-box; } [hidden] { display:none!important; }
button,a { -webkit-tap-highlight-color:transparent; } button { font:inherit; color:inherit; cursor:pointer; } button:focus-visible,a:focus-visible { outline:2px solid #a45e3b; outline-offset:4px; }
.pill-wrap { position:fixed; z-index:2147483645; display:flex; gap:1px; border:1px solid #d9d8d3; border-radius:30px; background:#fafaf8; box-shadow:0 3px 16px #00000012; overflow:hidden; }
.pill { display:flex; align-items:center; gap:9px; min-height:42px; padding:9px 15px; background:transparent; border:0; white-space:nowrap; font-size:12px; letter-spacing:.02em; }
.pill-wrap.ready { background:#20211f; border-color:#20211f; color:white; } .pill-wrap.muted { color:#6a6a64; }
.mark { font-family:Georgia,serif; font-style:italic; font-size:18px; line-height:1; } .dot { width:5px; height:5px; background:currentColor; border-radius:50%; animation:pulse 1.5s infinite; }
.dismiss { border:0; background:transparent; padding:0 12px 0 0; font-size:16px; } .pill-wrap button:focus-visible { outline-offset:-4px; border-radius:30px; } .pill:disabled { cursor:default; } @keyframes pulse { 50% { opacity:.25; } }
.backdrop { position:fixed; inset:0; width:auto; height:auto; max-width:none; max-height:none; margin:0; padding:0; border:0; background:#151614b8; backdrop-filter:blur(8px); }
.dialog { position:fixed; inset:0; margin:auto; border:0; padding:0; max-width:none; max-height:none; overflow:visible; color:inherit; width:min(1120px,calc(100% - 64px)); height:min(860px,calc(100dvh - 64px)); background:#f9f9f6; display:flex; flex-direction:column; box-shadow:0 24px 100px #0005; outline:0; }
.dialog::backdrop { background:transparent; }
.header { display:flex; align-items:center; justify-content:space-between; padding:21px 26px; border-bottom:1px solid #ddddd6; gap:16px; }
.brand { font-family:Georgia,'Times New Roman',serif; font-size:25px; letter-spacing:-1px; } .brand i { font-weight:normal; } .eyebrow { font-size:9px; letter-spacing:.17em; text-transform:uppercase; color:#76766e; margin-top:3px; }
.tools { display:flex; align-items:center; gap:9px; } .tool { border:1px solid #d1d1c9; background:transparent; padding:8px 12px; font-size:11px; } .tool[aria-pressed=true] { background:#22231f; border-color:#22231f; color:#fff; } .close { font-size:23px; line-height:1; border:0; background:transparent; padding:5px 3px 5px 12px; }
.stage { position:relative; flex:1; min-height:0; padding:18px 52px; display:flex; align-items:stretch; justify-content:center; gap:12px; background:#eeefea; }
.figure { margin:0; min-width:0; flex:1; display:flex; flex-direction:column; align-items:center; gap:8px; } .figure img { display:block; width:100%; min-height:0; flex:1; object-fit:contain; }
.caption { flex-shrink:0; font-size:9px; letter-spacing:.16em; color:#77786e; text-transform:uppercase; } .arrow { position:absolute; top:50%; transform:translateY(-50%); background:#fafaf8e8; border:1px solid #d6d7ce; width:32px; height:40px; font-size:21px; } .prev { left:12px; } .next { right:12px; }
.details { padding:16px 26px 12px; display:flex; justify-content:space-between; gap:24px; align-items:flex-start; } .product { font-family:Georgia,serif; font-size:18px; font-weight:normal; margin:0 0 4px; } .note { margin:4px 0 0; font-size:11px; color:#77776f; max-width:540px; } .source { color:#272820; font-size:11px; text-decoration:none; border-bottom:1px solid #b4b4a9; padding-bottom:2px; white-space:nowrap; } .view { font-size:9px; letter-spacing:.1em; text-transform:uppercase; color:#6b6c62; margin-top:9px; text-align:right; }
.footer { display:flex; align-items:center; justify-content:space-between; gap:20px; padding:0 26px 20px; } .thumbs { display:flex; gap:7px; overflow:auto; padding:4px; margin:-4px; } .thumb { flex-shrink:0; background:#efefea; border:1px solid transparent; padding:2px; width:44px; height:54px; } .thumb[aria-current=true] { border-color:#2a2b24; } .thumb img { width:100%; height:100%; object-fit:cover; } .count { font-size:10px; color:#77776d; white-space:nowrap; }
.error { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); padding:12px; background:#f9f9f6; text-align:center; font-size:12px; }
@media(max-width:640px) { .dialog { width:calc(100% - 20px); height:calc(100dvh - 20px); } .header { padding:16px; } .brand { font-size:22px; } .tools { gap:6px; } .tool { padding:7px 9px; } .stage { padding:14px 34px; gap:5px; } .arrow { width:25px; } .prev { left:4px; } .next { right:4px; } .details { padding:14px 16px; gap:10px; } .product { font-size:16px; } .footer { padding:0 16px 16px; } }
@media(prefers-reduced-motion:reduce) { .dot { animation:none; } }
`;

type PillView = { label: string; tone?: 'ready' | 'muted'; busy?: boolean; retry?: boolean; hidden?: boolean; title?: string };
const pillViews: { [S in LookupState['status']]: (state: Extract<LookupState, { status: S }>) => PillView } = {
  idle: () => ({ label: 'Find on-model' }),
  needs_key: () => ({ label: 'Elsewear: Add key' }),
  checking_gallery: () => ({ label: 'Checking photos', busy: true }),
  searching_stockists: () => ({ label: 'Finding stockists', busy: true }),
  verifying_matches: () => ({ label: 'Verifying photos', busy: true }),
  has_model_already: () => ({ label: '', hidden: true }),
  ready: state => ({ label: `On-model (${state.matches.length})`, tone: 'ready' }),
  no_matches: state => ({ label: 'No on-model shots · Retry ↻', tone: 'muted', retry: true, title: state.reason }),
  error: state => ({ label: 'Couldn’t check · Retry ↻', tone: 'muted', retry: true, title: state.message }),
};
const pillView = (state: LookupState): PillView => (pillViews[state.status] as (state: LookupState) => PillView)(state);
const pad = (value: number) => String(value).padStart(2, '0');
const navigationKeys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

export type Overlay = { update(state: LookupState): void; open(): void; destroy(): void };
export function mountOverlay(product: PageProduct, gallery: Element | null, actions: { search: (force: boolean) => void; settings: () => void }): Overlay {
  const host = document.createElement('div');
  host.id = 'elsewear-extension';
  host.style.cssText = 'all:initial!important;font-family:Arial,Helvetica,sans-serif!important;font-size:14px!important;line-height:1.4!important;color:#191918!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important;';
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style'); style.textContent = styles;
  const root = document.createElement('div');
  shadow.append(style, root);

  const [state, setState] = createSignal<LookupState>({ status: 'idle' });
  const [opened, setOpened] = createSignal(false);
  const [selected, setSelected] = createSignal(0);
  const [compare, setCompare] = createSignal(false);
  const [dismissed, setDismissed] = createSignal(false);
  const [photoFailed, setPhotoFailed] = createSignal(false);
  const [place, setPlace] = createSignal({ top: 'auto', bottom: '24px', right: '24px' });
  const matches = () => { const current = state(); return current.status === 'ready' ? current.matches : []; };
  const match = () => matches()[selected()];
  let closeButton: HTMLButtonElement | undefined;

  function select(index: number): void { setSelected(index); setPhotoFailed(false); }
  function move(amount: number): void {
    const count = matches().length;
    if (count) select((selected() + amount + count) % count);
  }
  function open(): void {
    if (state().status !== 'ready') return;
    select(0); setOpened(true);
  }
  function position(): void {
    const rect = gallery?.getBoundingClientRect();
    const usable = rect && rect.width > 180 && rect.height > 150 && rect.top < window.innerHeight - 60 && rect.bottom > 80;
    setPlace(usable
      ? { top: `${Math.max(16, rect.top + 16)}px`, bottom: 'auto', right: `${Math.max(16, window.innerWidth - Math.min(rect.right, window.innerWidth) + 16)}px` }
      : { top: 'auto', bottom: '24px', right: '24px' });
  }
  // The page can listen for arrow keys too, so the gallery claims them before anything else sees them.
  function onKey(event: KeyboardEvent): void {
    const amount = navigationKeys[event.key];
    if (!opened() || amount === undefined) return;
    event.preventDefault(); event.stopImmediatePropagation(); move(amount);
  }
  // Keep Escape and Tab from bubbling out of the shadow root into the page's own handlers.
  function isolate(event: KeyboardEvent): void { if (opened()) event.stopPropagation(); }

  function App() {
    const view = () => pillView(state());
    return (
      <>
        <div class={['pill-wrap', view().tone]} hidden={view().hidden || dismissed()} style={place()}>
          <button class="pill" type="button" disabled={view().busy} title={view().title ?? ''} onClick={event => {
            if (!event.isTrusted) return;
            const status = state().status;
            if (status === 'ready') open();
            else if (status === 'needs_key') actions.settings();
            else actions.search(status === 'no_matches');
          }}>
            {view().busy ? <span class="dot" aria-hidden="true" /> : <span class="mark" aria-hidden="true">e</span>}
            <span class="label">{view().label}</span>
          </button>
          <button class="dismiss" aria-label="Dismiss Elsewear" type="button" hidden={!view().retry} onClick={() => setDismissed(true)}>×</button>
        </div>
        <Dialog open={opened()} onOpenChange={next => setOpened(next)} container={root}>
          <DialogBackdrop class="backdrop" />
          <DialogContent class="dialog" aria-label="On-model gallery" initialFocus={() => closeButton}>
            <header class="header">
              <div><div class="brand">Else<i>wear</i></div><div class="eyebrow">A different point of view</div></div>
              <div class="tools">
                <button class="tool compare" aria-pressed={compare() ? 'true' : 'false'} type="button" onClick={() => setCompare(value => !value)}>Compare</button>
                <button class="tool refresh" type="button" onClick={event => { if (!event.isTrusted) return; setOpened(false); actions.search(true); }}>Refresh</button>
                <DialogClose ref={element => { closeButton = element; }} class="close" aria-label="Close gallery">×</DialogClose>
              </div>
            </header>
            <div class="stage">
              <figure class="figure flat" hidden={!compare()}><img src={product.galleryImages[0]} alt="Original retailer product photo" referrerpolicy="no-referrer" /><figcaption class="caption">At the retailer</figcaption></figure>
              <figure class="figure model"><img src={match()?.imageUrl} alt="Verified on-model photo" referrerpolicy="no-referrer" onError={() => setPhotoFailed(true)} onLoad={() => setPhotoFailed(false)} /><figcaption class="caption">On the model</figcaption></figure>
              <button class="arrow prev" aria-label="Previous photo" type="button" hidden={matches().length < 2} onClick={() => move(-1)}>‹</button>
              <button class="arrow next" aria-label="Next photo" type="button" hidden={matches().length < 2} onClick={() => move(1)}>›</button>
              <div class="error" role="status" hidden={!photoFailed()}>Photo unavailable. View it at the stockist using the link below.</div>
            </div>
            <div class="details">
              <div><h2 class="product">{[product.brand, product.title].filter(Boolean).join(' / ')}</h2><p class="note model-note">{match()?.modelNote ?? ''}</p><p class="note">AI-verified match. Compare the details before you buy.</p></div>
              <div><a class="source" target="_blank" rel="noopener noreferrer" href={match()?.sourcePageUrl}>{match() ? `via ${match()?.sourceDomain} ↗` : ''}</a><div class="view">{match()?.view}</div></div>
            </div>
            <footer class="footer">
              <div class="thumbs" aria-label="Photo thumbnails">
                <For each={matches()}>{(item, index) => (
                  <button class="thumb" type="button" aria-label={`View photo ${index() + 1}`} aria-current={index() === selected() ? 'true' : 'false'} onClick={() => select(index())}>
                    <img src={item.imageUrl} alt={item.view} referrerpolicy="no-referrer" />
                  </button>
                )}</For>
              </div>
              <span class="count">{`${pad(selected() + 1)} / ${pad(matches().length)}`}</span>
            </footer>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  const dispose = render(() => <App />, root);
  document.documentElement.append(host);
  const resizeObserver = new ResizeObserver(position);
  if (gallery) resizeObserver.observe(gallery);
  window.addEventListener('keydown', onKey, true);
  host.addEventListener('keydown', isolate);
  window.addEventListener('scroll', position, { passive: true });
  window.addEventListener('resize', position, { passive: true });
  function update(next: LookupState): void {
    host.dataset.status = next.status;
    setState(next); setDismissed(false);
    if (next.status !== 'ready') setOpened(false);
    else setSelected(index => Math.max(0, Math.min(index, next.matches.length - 1)));
    position();
  }
  update({ status: 'idle' });
  return {
    update, open,
    destroy() {
      dispose(); resizeObserver.disconnect(); host.remove();
      window.removeEventListener('keydown', onKey, true); window.removeEventListener('scroll', position); window.removeEventListener('resize', position);
    },
  };
}
