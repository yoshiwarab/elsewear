import { render } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { Dialog, DialogBackdrop, DialogClose, DialogContent } from '@ui-sdk/solid/dialog';
import type { LookupState, PageProduct } from '../shared/types';
import { formatFitChip } from '../shared/fit-note';
import { colors, tokenDeclarations, type, typeScale } from '../shared/tokens';
import { measureTopBars, PILL_HEIGHT, pillTop } from './placement';

// The faces register under Elsewear-only names so they never replace a page's own Inter Tight or Syncopate.
// Every size, ink, rule, red and radius below is a shared token from ../shared/tokens, the same set the popup uses.

// Refresh and close are two glass lobes joined by a pinched metaball neck. Each lobe leaves its circle at `leave` degrees
// on the tangent, and a cubic bezier carries that tangent into the flat midpoint of the waist, so the outline has no kinks.
// The shape is a mask on the frosted element itself. An SVG goo filter drops backdrop-filter, clip-path on the same
// element leaves the frost painted across its whole bounding box, and clip-path on a wrapper stops the blur entirely.
const lobe = 21, neckGap = 14, waist = 9, leave = (35 * Math.PI) / 180, pull = 6, ease = 5;
const toolsWidth = 4 * lobe + neckGap;
const toolsPath = (() => {
  const n = (value: number) => +value.toFixed(2);
  const sin = Math.sin(leave), cos = Math.cos(leave), mid = toolsWidth / 2, y = lobe, half = waist / 2;
  const lx = lobe + lobe * cos, rx = toolsWidth - lx, dy = lobe * sin;
  const neck = (fromX: number, fromY: number, toX: number, toY: number, edge: number, sign: 1 | -1, dir: 1 | -1) =>
    `C ${n(fromX + dir * pull * sin)} ${n(fromY + sign * pull * cos)} ${n(mid - dir * ease)} ${n(y + edge)} ${n(mid)} ${n(y + edge)} ` +
    `C ${n(mid + dir * ease)} ${n(y + edge)} ${n(toX - dir * pull * sin)} ${n(toY + sign * pull * cos)} ${n(toX)} ${n(toY)}`;
  return `M ${n(lx)} ${n(y - dy)} ${neck(lx, y - dy, rx, y - dy, -half, 1, 1)} A ${lobe} ${lobe} 0 1 1 ${n(rx)} ${n(y + dy)} ` +
    `${neck(rx, y + dy, lx, y + dy, half, -1, -1)} A ${lobe} ${lobe} 0 1 1 ${n(lx)} ${n(y - dy)} Z`;
})();
const toolsMask = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${toolsWidth}' height='${2 * lobe}'><path d='${toolsPath}'/></svg>`)}") 0 0/100% 100% no-repeat`;

// Daylight Double-Frost. Layer 0 (.backdrop) softens the page, layer 1 (.dialog) is pale frost, and layer 2 (.glass)
// frosts whatever sits under it inside the dialog. Nothing between .dialog and a .glass plane may set opacity, filter,
// mask, clip-path or will-change: each would start a new backdrop root and the inner planes would stop blurring the photo.
const styles = `
:host { all:initial; ${tokenDeclarations}; font-family:var(--ew-sans); font-weight:400; color:var(--ew-ink); ${type('md')} -webkit-font-smoothing:antialiased; }
*,*::before,*::after { box-sizing:border-box; } [hidden] { display:none!important; }
button,a { -webkit-tap-highlight-color:transparent; } button { font:inherit; color:inherit; cursor:pointer; margin:0; }
button:focus-visible,a:focus-visible { outline:2px solid var(--ew-red); outline-offset:3px; }

.pill-wrap { position:fixed; z-index:2147483645; display:flex; align-items:center; border-radius:var(--ew-radius-pill); color:#fff; background:rgba(24,24,26,.72); border:1px solid rgba(255,255,255,.14); backdrop-filter:blur(20px) saturate(1.2); -webkit-backdrop-filter:blur(20px) saturate(1.2); font-family:var(--ew-sans); transition:background-color .2s; }
.pill-wrap.busy { background:rgba(92,92,94,.62); }
.pill { display:flex; align-items:center; gap:10px; min-height:44px; padding:0 18px 0 16px; background:transparent; border:0; border-radius:var(--ew-radius-pill); white-space:nowrap; ${type('md')} }
.pill:disabled { cursor:default; }
.pill-wrap button:focus-visible { outline-offset:-3px; }
.mark { font-family:var(--ew-display); ${type('mark')} margin-top:-2px; }
.ready .mark { color:var(--ew-red-dark); }
.muted .mark, .muted .label { color:rgba(255,255,255,.62); } .muted .action { color:#fff; }
.dot { width:6px; height:6px; margin:0 2px; background:#fff; border-radius:50%; animation:pulse 1.4s ease-in-out infinite; }
.minis { display:flex; gap:3px; margin:0 -11px 0 2px; }
.minis img { display:block; width:22px; height:30px; object-fit:cover; border-radius:4px; border:1px solid rgba(255,255,255,.85); background:#e8e8e5; }
.dismiss { display:grid; place-items:center; width:30px; height:30px; margin:0 7px 0 -8px; border:0; border-radius:50%; background:rgba(255,255,255,.14); color:#fff; ${type('lg')} }
.dismiss:hover { background:rgba(255,255,255,.22); }
@keyframes pulse { 50% { opacity:.25; } }

.backdrop { position:fixed; inset:0; width:auto; height:auto; max-width:none; max-height:none; margin:0; padding:0; border:0; background:rgba(20,20,20,.18); backdrop-filter:blur(6px); -webkit-backdrop-filter:blur(6px); }
.dialog { position:fixed; inset:0; margin:auto; border:0; padding:0; max-width:none; max-height:none; overflow:hidden; outline:0; width:min(1120px,calc(100% - 64px)); height:min(736px,calc(100dvh - 64px)); border-radius:var(--ew-radius-modal); color:var(--ew-ink); background:rgba(232,232,229,.56); backdrop-filter:blur(16px) saturate(1.1); -webkit-backdrop-filter:blur(16px) saturate(1.1); box-shadow:inset 0 0 0 1px rgba(255,255,255,.65); font-family:var(--ew-sans); }
.dialog::backdrop { background:transparent; }
.glass { backdrop-filter:blur(32px) saturate(1.2); -webkit-backdrop-filter:blur(32px) saturate(1.2); background:linear-gradient(rgba(255,255,255,.30),transparent 55%),rgba(255,255,255,.60); box-shadow:inset 0 0 0 1px var(--ew-rule); color:var(--ew-ink); }

.stage { position:absolute; inset:0 328px 0 0; display:flex; align-items:center; justify-content:center; }
.figure { margin:0; height:100%; width:100%; display:flex; align-items:center; justify-content:center; padding:0 72px; }
.figure img { display:block; height:100%; width:auto; max-width:100%; object-fit:contain; border-left:1px solid rgba(0,0,0,.05); border-right:1px solid rgba(0,0,0,.05); background:rgba(255,255,255,.35); }
.wordmark { position:absolute; top:14px; left:14px; display:flex; align-items:center; height:38px; padding:0 22px; border-radius:var(--ew-radius-pill); font-family:var(--ew-display); ${type('mark')} }
.arrow { position:absolute; top:50%; translate:0 -50%; display:grid; place-items:center; width:42px; height:40px; padding:0; border:0; color:var(--ew-ink); transition:color .2s, background-color .2s; }
.arrow:hover { color:var(--ew-red); background:linear-gradient(rgba(255,255,255,.4),transparent 55%),rgba(255,255,255,.8); }
.arrow:focus-visible { outline:0; box-shadow:inset 0 0 0 2px var(--ew-red); }
.arrow svg { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.prev { left:20px; border-radius:20px 12px 12px 20px; } .next { right:20px; border-radius:12px 20px 20px 12px; }
.prev svg { translate:1px 0; } .next svg { translate:-1px 0; }
.caption { position:absolute; left:20px; bottom:16px; margin:0; ${type('sm')} color:var(--ew-ink-soft); }
.caption b { font-weight:400; color:var(--ew-ink); }
.fit-trigger { position:absolute; right:20px; bottom:14px; display:flex; align-items:center; gap:6px; height:30px; padding:0 9px 0 12px; border:0; border-radius:var(--ew-radius-pill); ${type('sm')} white-space:nowrap; color:var(--ew-ink); transition:color .2s, background-color .2s; }
.fit-trigger.icon-only { width:30px; padding:0; justify-content:center; }
.fit-trigger:hover, .fit-trigger:focus-visible, .fit-trigger[aria-expanded=true] { color:var(--ew-red); background:linear-gradient(rgba(255,255,255,.4),transparent 55%),rgba(255,255,255,.8); }
.fit-trigger:focus-visible { outline:0; box-shadow:inset 0 0 0 2px var(--ew-red); }
.fit-trigger svg { flex-shrink:0; width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.fit-popover { position:absolute; right:20px; bottom:52px; width:min(260px,calc(100% - 40px)); margin:0; padding:14px 16px; border-radius:14px; text-align:left; }
.fit-kicker { margin:0 0 4px; ${type('sm')} color:var(--ew-ink-muted); }
.fit-sentence { margin:0; ${type('md')} color:var(--ew-ink); }
.fit-ai { margin:10px 0 0; padding-top:10px; border-top:1px solid var(--ew-rule); ${type('sm')} color:var(--ew-ink-muted); }
.fit-ai.solo { margin:0; padding:0; border:0; color:var(--ew-ink-soft); }
.error { position:absolute; left:50%; top:50%; translate:-50% -50%; max-width:280px; padding:14px 18px; border-radius:14px; text-align:center; ${type('sm')} }

.tools { position:absolute; top:14px; right:14px; width:${toolsWidth}px; height:${2 * lobe}px; -webkit-mask:${toolsMask}; mask:${toolsMask}; box-shadow:none; }
.tools-edge { position:absolute; inset:0; pointer-events:none; }
.tools button { position:absolute; top:0; display:grid; place-items:center; width:${2 * lobe}px; height:${2 * lobe}px; padding:0; border:0; border-radius:50%; background:transparent; color:var(--ew-ink); transition:color .2s, background-color .2s; }
.tools button:hover { color:var(--ew-red); background:rgba(255,255,255,.28); }
.tools button:focus-visible { outline:0; box-shadow:inset 0 0 0 2px var(--ew-red); }
.tools svg.icon { width:18px; height:18px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; }
.refresh { left:0; } .close { right:0; }

.panel { position:absolute; top:66px; right:14px; bottom:14px; width:300px; display:flex; flex-direction:column; border-radius:var(--ew-radius-panel); padding:26px 22px 16px; }
.product { margin:0; padding:0 0 14px; ${type('sm')} font-weight:400; color:var(--ew-ink-soft); border-bottom:1px solid var(--ew-rule); }
.list { flex:1; min-height:0; overflow:auto; margin:0 -6px; padding:0 6px; scrollbar-width:thin; }
.thumb { display:flex; align-items:center; gap:14px; width:100%; padding:9px 0; border:0; border-bottom:1px solid var(--ew-rule); background:transparent; text-align:left; }
.thumb:last-child { border-bottom:0; }
.thumb img { flex-shrink:0; display:block; width:32px; height:40px; object-fit:cover; border-radius:4px; background:rgba(255,255,255,.6); outline:1px solid rgba(0,0,0,.06); outline-offset:0; transition:outline-color .2s; }
.thumb[aria-current=true] img { outline:1.5px solid var(--ew-red); outline-offset:2px; }
.thumb:focus-visible { outline-offset:-2px; border-radius:6px; }
.domain { display:block; ${type('lg')} color:var(--ew-ink); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; transition:color .2s; }
.thumb > span { min-width:0; }
.thumb:hover .domain, .thumb[aria-current=true] .domain { color:var(--ew-red); }
.view { display:block; margin-top:2px; ${type('sm')} color:var(--ew-ink-muted); }
.meta { padding-top:0; }
.source-row { padding-top:12px; border-top:1px solid var(--ew-rule); }
.source { color:var(--ew-ink); ${type('sm')} text-decoration:underline; text-decoration-thickness:1px; text-underline-offset:3px; transition:color .2s; } .source:hover { color:var(--ew-red); }

@media (max-width:820px) {
  .dialog { width:calc(100% - 20px); height:calc(100dvh - 20px); overflow:auto; display:flex; flex-direction:column; }
  .stage { position:relative; inset:auto; flex:0 0 auto; height:min(62dvh,560px); }
  .figure { padding:0 56px; }
  .arrow { width:38px; height:36px; } .prev { left:12px; border-radius:18px 10px 10px 18px; } .next { right:12px; border-radius:10px 18px 18px 10px; }
  .wordmark { height:34px; padding:0 16px; }
  .fit-trigger { right:12px; bottom:10px; } .fit-popover { right:12px; bottom:48px; width:min(260px,calc(100% - 24px)); }
  .panel { position:relative; inset:auto; width:auto; margin:0 10px 10px; flex:0 0 auto; border-radius:32px 32px 14px 14px; padding:24px 20px 16px; }
  .list { max-height:none; overflow:visible; }
}
@media (prefers-reduced-motion:reduce) { .dot { animation:none; } *,*::before,*::after { transition:none!important; } }
`;

const fontFiles = [
  { family: 'Elsewear Inter Tight', file: 'fonts/inter-tight-400-latin.woff2' },
  { family: 'Elsewear Syncopate', file: 'fonts/syncopate-400-latin.woff2' },
];
let fontsLoaded = false;
// @font-face inside a shadow root is ignored, so the faces go on the page's FontFaceSet, loaded from the extension.
function loadFonts(): void {
  if (fontsLoaded) return;
  fontsLoaded = true;
  try {
    for (const { family, file } of fontFiles) {
      const face = new FontFace(family, `url("${chrome.runtime.getURL(file)}") format("woff2")`, { weight: '400', style: 'normal', display: 'swap' });
      document.fonts.add(face);
      void face.load().catch(() => undefined);
    }
  } catch { /* Not running as an extension (tests), or the page blocks FontFace: the system fallback is fine. */ }
}

// Results cached before matchKind existed are exact; a same-cut result is marked on the state or on every match.
const isSameCut = (state: Extract<LookupState, { status: 'ready' }>) =>
  state.matchKind === 'different_colorway' || (!state.matchKind && state.matches.every(match => match.matchKind === 'different_colorway'));
const sameCutNote = (match: Extract<LookupState, { status: 'ready' }>['matches'][number] | undefined) =>
  match?.matchKind === 'different_colorway' ? `Same cut · ${match.differenceNote || 'Different color/wash'}` : '';
type PillView = { label: string; action?: string; tone?: 'ready' | 'muted' | 'busy'; busy?: boolean; retry?: boolean; hidden?: boolean; title?: string };
const pillViews: { [S in LookupState['status']]: (state: Extract<LookupState, { status: S }>) => PillView } = {
  idle: () => ({ label: 'Find on-model' }),
  needs_key: () => ({ label: 'Elsewear: Add key' }),
  checking_gallery: () => ({ label: 'Checking photos', tone: 'busy', busy: true }),
  searching_stockists: () => ({ label: 'Finding stockists', tone: 'busy', busy: true }),
  verifying_matches: () => ({ label: 'Verifying photos', tone: 'busy', busy: true }),
  has_model_already: () => ({ label: '', hidden: true }),
  ready: state => isSameCut(state)
    ? { label: `Same cut (${state.matches.length})`, tone: 'ready', title: 'Different color or wash — same garment cut' }
    : { label: `On-model (${state.matches.length})`, tone: 'ready' },
  no_matches: state => ({ label: 'No on-model shots', action: 'Retry ↻', tone: 'muted', retry: true, title: state.reason }),
  error: state => ({ label: 'Couldn’t check', action: 'Retry ↻', tone: 'muted', retry: true, title: state.message }),
};
const pillView = (state: LookupState): PillView => (pillViews[state.status] as (state: LookupState) => PillView)(state);
const navigationKeys: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };

export type Overlay = { update(state: LookupState): void; open(): void; destroy(): void };
export function mountOverlay(product: PageProduct, gallery: Element | null, actions: { search: (force: boolean) => void; settings: () => void }): Overlay {
  loadFonts();
  const host = document.createElement('div');
  host.id = 'elsewear-extension';
  host.style.cssText = `all:initial!important;font-family:system-ui,sans-serif!important;font-size:${typeScale.md.size}!important;line-height:${typeScale.md.lineHeight}!important;color:${colors.ink}!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important;`;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style'); style.textContent = styles;
  const root = document.createElement('div');
  shadow.append(style, root);

  const [state, setState] = createSignal<LookupState>({ status: 'idle' });
  const [opened, setOpened] = createSignal(false);
  const [selected, setSelected] = createSignal(0);
  const [dismissed, setDismissed] = createSignal(false);
  const [photoFailed, setPhotoFailed] = createSignal(false);
  const [place, setPlace] = createSignal({ top: 'auto', bottom: '24px', right: '24px' });
  const matches = () => { const current = state(); return current.status === 'ready' ? current.matches : []; };
  const match = () => matches()[selected()];
  // The fit popover opens while the pointer rests on the chip or popover, while the chip has keyboard focus, or once
  // a click pins it. A pin lasts until a second click, Escape, a photo switch or a click anywhere else.
  const [fitHover, setFitHover] = createSignal(false);
  const [fitFocus, setFitFocus] = createSignal(false);
  const [fitPinned, setFitPinned] = createSignal(false);
  const fitOpen = () => !!match() && (fitPinned() || fitHover() || fitFocus());
  let fitTrigger: HTMLButtonElement | undefined;
  let fitPopover: HTMLDivElement | undefined;
  let fitLeave: ReturnType<typeof setTimeout> | undefined;
  function hoverFit(on: boolean): void {
    clearTimeout(fitLeave);
    // A short grace period carries the pointer across the gap between chip and popover without a flicker.
    if (on) setFitHover(true); else fitLeave = setTimeout(() => setFitHover(false), 120);
  }
  function closeFit(): void { clearTimeout(fitLeave); setFitHover(false); setFitFocus(false); setFitPinned(false); }
  function onFitKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !fitOpen()) return;
    // Escape closes the popover first; only a second Escape closes the gallery.
    event.preventDefault(); event.stopPropagation(); closeFit(); fitTrigger?.blur();
  }
  function onShadowPointer(event: Event): void {
    if (!fitPinned()) return;
    const path = event.composedPath();
    if (!path.some(node => node === fitTrigger || node === fitPopover)) closeFit();
  }
  let closeButton: HTMLButtonElement | undefined;
  let pillWrap: HTMLDivElement | undefined;
  let frame = 0;

  function select(index: number): void { setSelected(index); setPhotoFailed(false); closeFit(); }
  function move(amount: number): void {
    const count = matches().length;
    if (count) select((selected() + amount + count) % count);
  }
  function open(): void {
    if (state().status !== 'ready') return;
    select(0); setOpened(true);
  }
  // The pill starts at the gallery's top-right corner, stays below any sticky or fixed site header, and parks in the
  // viewport corner once the gallery has scrolled out from under it.
  function position(): void {
    const rect = gallery?.getBoundingClientRect();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const right = rect ? Math.max(16, viewport.width - Math.min(rect.right, viewport.width) + 16) : 24;
    const top = rect ? pillTop(rect, viewport, measureTopBars([viewport.width - right, viewport.width / 2], host), pillWrap?.getBoundingClientRect().height || PILL_HEIGHT) : null;
    setPlace(top === null ? { top: 'auto', bottom: '24px', right: '24px' } : { top: `${top}px`, bottom: 'auto', right: `${right}px` });
  }
  // Scroll and resize fire faster than frames, so their repositioning is coalesced into one measurement per frame.
  function schedule(): void {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; position(); });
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
        <div ref={element => { pillWrap = element; }} class={['pill-wrap', view().tone]} hidden={view().hidden || dismissed()} style={place()}>
          <button class="pill" type="button" disabled={view().busy} title={view().title ?? ''} onClick={event => {
            if (!event.isTrusted) return;
            const status = state().status;
            if (status === 'ready') open();
            else if (status === 'needs_key') actions.settings();
            else actions.search(status === 'no_matches');
          }}>
            {view().busy ? <span class="dot" aria-hidden="true" /> : <span class="mark" aria-hidden="true">e</span>}
            <span class="label">{view().label}{view().action ? <> · <span class="action">{view().action}</span></> : null}</span>
            <span class="minis" aria-hidden="true" hidden={!matches().length}>
              <For each={matches().slice(0, 3)}>{item => <img src={item.imageUrl} alt="" referrerpolicy="no-referrer" />}</For>
            </span>
          </button>
          <button class="dismiss" aria-label="Dismiss Elsewear" type="button" hidden={!view().retry} onClick={() => setDismissed(true)}>×</button>
        </div>
        <Dialog open={opened()} onOpenChange={next => setOpened(next)} container={root}>
          <DialogBackdrop class="backdrop" />
          <DialogContent class="dialog" aria-label="On-model gallery" initialFocus={() => closeButton}>
            <div class="stage">
              <figure class="figure model">
                <img src={match()?.imageUrl} alt="Verified on-model photo" referrerpolicy="no-referrer" onError={() => setPhotoFailed(true)} onLoad={() => setPhotoFailed(false)} />
              </figure>
              <div class="wordmark glass" aria-label="Elsewear" role="img">eLSEWEaR</div>
              <button class="arrow prev glass" aria-label="Previous photo" type="button" hidden={matches().length < 2} onClick={() => move(-1)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg></button>
              <button class="arrow next glass" aria-label="Next photo" type="button" hidden={matches().length < 2} onClick={() => move(1)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></button>
              <p class="caption" hidden={!match()}><b>{match()?.sourceDomain}</b>{match()?.view ? <> · {match()?.view}</> : null}{sameCutNote(match()) ? <> · {sameCutNote(match())}</> : null}</p>
              <button ref={element => { fitTrigger = element; }} class={['fit-trigger', 'glass', { 'icon-only': !match()?.modelNote }]} type="button" hidden={!match()}
                aria-label={match()?.modelNote ? `Fit details: ${match()?.modelNote}` : 'Match info'} aria-expanded={fitOpen() ? 'true' : 'false'} aria-controls="ew-fit-popover"
                onMouseEnter={() => hoverFit(true)} onMouseLeave={() => hoverFit(false)} onKeyDown={onFitKey}
                onFocusIn={event => { if ((event.currentTarget as HTMLElement).matches(':focus-visible')) setFitFocus(true); }} onFocusOut={() => setFitFocus(false)}
                onClick={() => { const pinned = !fitPinned(); setFitPinned(pinned); if (!pinned) { clearTimeout(fitLeave); setFitHover(false); setFitFocus(false); } }}>
                {match()?.modelNote ? <span>{formatFitChip(match()!.modelNote!)}</span> : null}
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 7.75v.01" /></svg>
              </button>
              <div ref={element => { fitPopover = element; }} id="ew-fit-popover" class="fit-popover glass" role="region" aria-label="Fit and match details" hidden={!fitOpen()}
                onMouseEnter={() => hoverFit(true)} onMouseLeave={() => hoverFit(false)} onKeyDown={onFitKey}>
                {match()?.modelNote ? <>
                  <p class="fit-kicker">From {match()?.sourceDomain}</p>
                  <p class="fit-sentence">{match()?.modelNote}</p>
                </> : null}
                <p class={['fit-ai', { solo: !match()?.modelNote }]}>{sameCutNote(match()) ? `${sameCutNote(match())}. AI-verified same garment cut in a different color or wash.` : 'AI-verified match. Compare the details before you buy.'}</p>
              </div>
              <div class="error glass" role="status" hidden={!photoFailed()}>Photo unavailable. View it at the stockist using the link beside it.</div>
            </div>
            <div class="tools glass">
              <svg class="tools-edge" viewBox={`0 0 ${toolsWidth} ${2 * lobe}`} aria-hidden="true"><path d={toolsPath} fill="none" stroke="var(--ew-rule)" stroke-width="2" /></svg>
              <button class="refresh" type="button" aria-label="Refresh" title="Refresh" onClick={event => { if (!event.isTrusted) return; setOpened(false); actions.search(true); }}>
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 12a8.5 8.5 0 1 1-2.49-6.01L20.5 8.5" /><path d="M20.5 3.5v5h-5" /></svg>
              </button>
              <DialogClose ref={element => { closeButton = element; }} class="close" aria-label="Close gallery" title="Close">
                <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M17 7 7 17M7 7l10 10" /></svg>
              </DialogClose>
            </div>
            <aside class="panel glass">
              <h2 class="product">{[product.brand, product.title].filter(Boolean).join(' / ')}</h2>
              <div class="list" role="group" aria-label="Photos by stockist">
                <For each={matches()}>{(item, index) => (
                  <button class="thumb" type="button" aria-label={`View photo ${index() + 1}`} aria-current={index() === selected() ? 'true' : 'false'} onClick={() => select(index())}>
                    <img src={item.imageUrl} alt={item.view} referrerpolicy="no-referrer" />
                    <span><span class="domain">{item.sourceDomain}</span><span class="view">{item.view}</span></span>
                  </button>
                )}</For>
              </div>
              <div class="meta">
                <div class="source-row"><a class="source" target="_blank" rel="noopener noreferrer" href={match()?.sourcePageUrl}>{match() ? `via ${match()?.sourceDomain} ↗` : ''}</a></div>
              </div>
            </aside>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  const dispose = render(() => <App />, root);
  document.documentElement.append(host);
  const resizeObserver = new ResizeObserver(schedule);
  if (gallery) resizeObserver.observe(gallery);
  window.addEventListener('keydown', onKey, true);
  host.addEventListener('keydown', isolate);
  shadow.addEventListener('pointerdown', onShadowPointer);
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  function update(next: LookupState): void {
    host.dataset.status = next.status;
    setState(next); setDismissed(false);
    if (next.status !== 'ready') { setOpened(false); closeFit(); }
    else setSelected(index => Math.max(0, Math.min(index, next.matches.length - 1)));
    position();
  }
  update({ status: 'idle' });
  return {
    update, open,
    destroy() {
      dispose(); clearTimeout(fitLeave); resizeObserver.disconnect(); cancelAnimationFrame(frame); host.remove();
      window.removeEventListener('keydown', onKey, true); window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule);
    },
  };
}
