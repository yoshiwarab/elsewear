import type { LookupState, PageProduct } from '../shared/types';

const styles = `
:host { all:initial; font-family:Arial,Helvetica,sans-serif; color:#191918; font-size:14px; line-height:1.4; }
*,*::before,*::after { box-sizing:border-box; } [hidden] { display:none!important; }
button,a { -webkit-tap-highlight-color:transparent; } button { font:inherit; color:inherit; cursor:pointer; } button:focus-visible,a:focus-visible { outline:2px solid #a45e3b; outline-offset:4px; }
.pill-wrap { position:fixed; z-index:2147483645; display:flex; gap:1px; border:1px solid #d9d8d3; border-radius:30px; background:#fafaf8; box-shadow:0 3px 16px #00000012; overflow:hidden; }
.pill { display:flex; align-items:center; gap:9px; min-height:42px; padding:9px 15px; background:transparent; border:0; white-space:nowrap; font-size:12px; letter-spacing:.02em; }
.pill-wrap.ready { background:#20211f; border-color:#20211f; color:white; } .pill-wrap.muted { color:#6a6a64; }
.mark { font-family:Georgia,serif; font-style:italic; font-size:18px; line-height:1; } .dot { width:5px; height:5px; background:currentColor; border-radius:50%; animation:pulse 1.5s infinite; }
.dismiss { border:0; background:transparent; padding:0 12px 0 0; font-size:16px; } .pill:disabled { cursor:default; } @keyframes pulse { 50% { opacity:.25; } }
.backdrop { position:fixed; inset:0; z-index:2147483647; padding:32px; background:#151614b8; display:flex; align-items:center; justify-content:center; backdrop-filter:blur(8px); }
.dialog { width:min(1120px,100%); height:min(860px,calc(100dvh - 64px)); background:#f9f9f6; display:flex; flex-direction:column; box-shadow:0 24px 100px #0005; }
.header { display:flex; align-items:center; justify-content:space-between; padding:21px 26px; border-bottom:1px solid #ddddd6; gap:16px; }
.brand { font-family:Georgia,'Times New Roman',serif; font-size:25px; letter-spacing:-1px; } .brand i { font-weight:normal; } .eyebrow { font-size:9px; letter-spacing:.17em; text-transform:uppercase; color:#76766e; margin-top:3px; }
.tools { display:flex; align-items:center; gap:9px; } .tool { border:1px solid #d1d1c9; background:transparent; padding:8px 12px; font-size:11px; } .tool[aria-pressed=true] { background:#22231f; border-color:#22231f; color:#fff; } .close { font-size:23px; line-height:1; border:0; background:transparent; padding:5px 3px 5px 12px; }
.stage { position:relative; flex:1; min-height:0; padding:18px 52px; display:flex; align-items:stretch; justify-content:center; gap:12px; background:#eeefea; }
.figure { margin:0; min-width:0; flex:1; display:flex; flex-direction:column; align-items:center; gap:8px; } .figure img { display:block; width:100%; min-height:0; flex:1; object-fit:contain; }
.caption { flex-shrink:0; font-size:9px; letter-spacing:.16em; color:#77786e; text-transform:uppercase; } .arrow { position:absolute; top:50%; transform:translateY(-50%); background:#fafaf8e8; border:1px solid #d6d7ce; width:32px; height:40px; font-size:21px; } .prev { left:12px; } .next { right:12px; }
.details { padding:16px 26px 12px; display:flex; justify-content:space-between; gap:24px; align-items:flex-start; } .product { font-family:Georgia,serif; font-size:18px; font-weight:normal; margin:0 0 4px; } .note { margin:4px 0 0; font-size:11px; color:#77776f; max-width:540px; } .source { color:#272820; font-size:11px; text-decoration:none; border-bottom:1px solid #b4b4a9; padding-bottom:2px; white-space:nowrap; } .view { font-size:9px; letter-spacing:.1em; text-transform:uppercase; color:#6b6c62; margin-top:9px; text-align:right; }
.footer { display:flex; align-items:center; justify-content:space-between; gap:20px; padding:0 26px 20px; } .thumbs { display:flex; gap:7px; overflow:auto; padding:4px; margin:-4px; } .thumb { flex-shrink:0; background:#efefea; border:1px solid transparent; padding:2px; width:44px; height:54px; } .thumb[aria-current=true] { border-color:#2a2b24; } .thumb img { width:100%; height:100%; object-fit:cover; } .count { font-size:10px; color:#77776d; white-space:nowrap; }
.error { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); padding:12px; background:#f9f9f6; text-align:center; font-size:12px; }
@media(max-width:640px) { .backdrop { padding:10px; } .dialog { height:calc(100dvh - 20px); } .header { padding:16px; } .brand { font-size:22px; } .tools { gap:6px; } .tool { padding:7px 9px; } .stage { padding:14px 34px; gap:5px; } .arrow { width:25px; } .prev { left:4px; } .next { right:4px; } .details { padding:14px 16px; gap:10px; } .product { font-size:16px; } .footer { padding:0 16px 16px; } }
@media(prefers-reduced-motion:reduce) { .dot { animation:none; } }
`;
function required<T extends Element>(element: T | null): T { if (!element) throw new Error('Elsewear UI element is missing.'); return element; }
export class Overlay {
  readonly host = document.createElement('div');
  readonly shadow: ShadowRoot;
  private state: LookupState = { status: 'idle' };
  private selected = 0;
  private compare = false;
  private opened = false;
  private dismissed = false;
  private priorFocus: Element | null = null;
  private readonly pillWrap: HTMLElement;
  private readonly pill: HTMLButtonElement;
  private readonly label: HTMLElement;
  private readonly backdrop: HTMLElement;
  private readonly modelImage: HTMLImageElement;
  private readonly flatImage: HTMLImageElement;
  private readonly compareFigure: HTMLElement;
  private readonly source: HTMLAnchorElement;
  private readonly thumbs: HTMLElement;
  private readonly keyHandler = (event: KeyboardEvent) => this.onKey(event);
  private readonly positionHandler = () => this.position();
  private readonly resizeObserver: ResizeObserver;
  constructor(private product: PageProduct, private gallery: Element | null, private actions: { search: (force: boolean) => void; settings: () => void }) {
    this.host.id = 'elsewear-extension';
    this.host.style.cssText = 'all:initial!important;font-family:Arial,Helvetica,sans-serif!important;font-size:14px!important;line-height:1.4!important;color:#191918!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;z-index:2147483647!important;';
    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="pill-wrap" hidden><button class="pill" type="button"><span class="mark" aria-hidden="true">e</span><span class="label">Find on-model</span></button><button class="dismiss" aria-label="Dismiss Elsewear" type="button" hidden>×</button></div>
      <div class="backdrop" hidden><section class="dialog" role="dialog" aria-modal="true" aria-label="On-model gallery">
        <header class="header"><div><div class="brand">Else<i>wear</i></div><div class="eyebrow">A different point of view</div></div><div class="tools"><button class="tool compare" aria-pressed="false" type="button">Compare</button><button class="tool refresh" type="button">Refresh</button><button class="close" aria-label="Close gallery" type="button">×</button></div></header>
        <div class="stage"><figure class="figure flat" hidden><img alt="Original retailer product photo" referrerpolicy="no-referrer"><figcaption class="caption">At the retailer</figcaption></figure><figure class="figure model"><img alt="Verified on-model photo" referrerpolicy="no-referrer"><figcaption class="caption">On the model</figcaption></figure><button class="arrow prev" aria-label="Previous photo" type="button">‹</button><button class="arrow next" aria-label="Next photo" type="button">›</button><div class="error" role="status" hidden>Photo unavailable. View it at the stockist using the link below.</div></div>
        <div class="details"><div><h2 class="product"></h2><p class="note model-note"></p><p class="note">AI-verified match. Compare the details before you buy.</p></div><div><a class="source" target="_blank" rel="noopener noreferrer"></a><div class="view"></div></div></div>
        <footer class="footer"><div class="thumbs" aria-label="Photo thumbnails"></div><span class="count"></span></footer>
      </section></div>`;
    const q = <T extends Element>(selector: string) => required(this.shadow.querySelector<T>(selector));
    this.pillWrap = q<HTMLElement>('.pill-wrap'); this.pill = q<HTMLButtonElement>('.pill'); this.label = q<HTMLElement>('.label');
    this.backdrop = q<HTMLElement>('.backdrop'); this.modelImage = q<HTMLImageElement>('.model img'); this.flatImage = q<HTMLImageElement>('.flat img');
    this.compareFigure = q<HTMLElement>('.flat'); this.source = q<HTMLAnchorElement>('.source'); this.thumbs = q<HTMLElement>('.thumbs');
    q<HTMLElement>('.product').textContent = [product.brand, product.title].filter(Boolean).join(' / ');
    this.flatImage.src = product.galleryImages[0] || '';
    this.pill.addEventListener('click', event => { if (!event.isTrusted) return; this.state.status === 'ready' ? this.open() : this.state.status === 'needs_key' ? this.actions.settings() : this.actions.search(this.state.status === 'no_matches'); });
    q('.dismiss').addEventListener('click', () => { this.dismissed = true; this.pillWrap.hidden = true; });
    q('.close').addEventListener('click', () => this.close());
    this.backdrop.addEventListener('click', event => { if (event.target === this.backdrop) this.close(); });
    q('.prev').addEventListener('click', () => this.move(-1)); q('.next').addEventListener('click', () => this.move(1));
    q('.compare').addEventListener('click', () => { this.compare = !this.compare; this.compareFigure.hidden = !this.compare; q('.compare').setAttribute('aria-pressed', String(this.compare)); });
    q('.refresh').addEventListener('click', event => { if (!event.isTrusted) return; this.close(); this.actions.search(true); });
    this.modelImage.addEventListener('error', () => { q<HTMLElement>('.error').hidden = false; });
    this.modelImage.addEventListener('load', () => { q<HTMLElement>('.error').hidden = true; });
    document.documentElement.append(this.host);
    window.addEventListener('keydown', this.keyHandler, true);
    window.addEventListener('scroll', this.positionHandler, { passive: true });
    window.addEventListener('resize', this.positionHandler, { passive: true });
    this.resizeObserver = new ResizeObserver(this.positionHandler);
    if (gallery) this.resizeObserver.observe(gallery);
    this.update({ status: 'idle' });
  }
  update(state: LookupState): void {
    this.state = state; this.dismissed = false; this.host.dataset.status = state.status;
    this.pillWrap.className = 'pill-wrap';
    const busy = ['checking_gallery', 'searching_stockists', 'verifying_matches'].includes(state.status);
    this.pill.disabled = busy;
    const mark = required(this.shadow.querySelector('.mark, .dot')); mark.className = busy ? 'dot' : 'mark'; mark.textContent = busy ? '' : 'e';
    required(this.shadow.querySelector<HTMLButtonElement>('.dismiss')).hidden = !['no_matches', 'error'].includes(state.status);
    this.pill.title = state.status === 'error' ? state.message : state.status === 'no_matches' ? state.reason : '';
    switch (state.status) {
      case 'idle': this.label.textContent = 'Find on-model'; break;
      case 'needs_key': this.label.textContent = 'Elsewear: Add key'; break;
      case 'checking_gallery': this.label.textContent = 'Checking photos'; break;
      case 'has_model_already': this.label.textContent = ''; break;
      case 'searching_stockists': this.label.textContent = 'Finding stockists'; break;
      case 'verifying_matches': this.label.textContent = 'Verifying photos'; break;
      case 'ready': this.label.textContent = `On-model (${state.matches.length})`; this.pillWrap.classList.add('ready'); break;
      case 'no_matches': this.label.textContent = 'No on-model shots · Retry ↻'; this.pillWrap.classList.add('muted'); break;
      case 'error': this.label.textContent = 'Couldn’t check · Retry ↻'; this.pillWrap.classList.add('muted'); break;
      default: { const exhaustive: never = state; return exhaustive; }
    }
    this.pillWrap.hidden = state.status === 'has_model_already';
    if (state.status !== 'ready') this.close();
    else if (this.opened) {
      this.selected = Math.max(0, Math.min(this.selected, state.matches.length - 1));
      this.renderPhoto();
    }
    this.position();
  }
  private position(): void {
    if (this.dismissed) return;
    const rect = this.gallery?.getBoundingClientRect();
    const usable = rect && rect.width > 180 && rect.height > 150 && rect.top < window.innerHeight - 60 && rect.bottom > 80;
    this.pillWrap.style.top = usable ? `${Math.max(16, rect.top + 16)}px` : 'auto';
    this.pillWrap.style.bottom = usable ? 'auto' : '24px';
    this.pillWrap.style.right = usable ? `${Math.max(16, window.innerWidth - Math.min(rect.right, window.innerWidth) + 16)}px` : '24px';
  }
  open(): void {
    if (this.state.status !== 'ready') return;
    this.priorFocus = document.activeElement; this.opened = true; this.selected = 0; this.backdrop.hidden = false;
    this.renderPhoto(); required(this.shadow.querySelector<HTMLButtonElement>('.close')).focus();
  }
  close(): void {
    if (!this.opened) return;
    this.opened = false; this.backdrop.hidden = true;
    if (this.priorFocus instanceof HTMLElement) this.priorFocus.focus({ preventScroll: true });
  }
  destroy(): void {
    this.close(); this.resizeObserver.disconnect(); this.host.remove();
    window.removeEventListener('keydown', this.keyHandler, true); window.removeEventListener('scroll', this.positionHandler); window.removeEventListener('resize', this.positionHandler);
  }
  private move(amount: number): void {
    if (this.state.status !== 'ready') return;
    this.selected = (this.selected + amount + this.state.matches.length) % this.state.matches.length; this.renderPhoto();
  }
  private renderPhoto(): void {
    if (this.state.status !== 'ready') return;
    const match = this.state.matches[this.selected]; if (!match) return;
    required(this.shadow.querySelector<HTMLElement>('.error')).hidden = true;
    if (this.modelImage.src !== match.imageUrl) this.modelImage.src = match.imageUrl;
    this.source.href = match.sourcePageUrl; this.source.textContent = `via ${match.sourceDomain} ↗`;
    required(this.shadow.querySelector('.view')).textContent = match.view;
    required(this.shadow.querySelector('.model-note')).textContent = match.modelNote || '';
    required(this.shadow.querySelector('.count')).textContent = `${String(this.selected + 1).padStart(2, '0')} / ${String(this.state.matches.length).padStart(2, '0')}`;
    this.thumbs.replaceChildren(...this.state.matches.map((item, index) => {
      const button = document.createElement('button'); button.className = 'thumb'; button.type = 'button';
      button.setAttribute('aria-label', `View photo ${index + 1}`); button.setAttribute('aria-current', String(index === this.selected));
      const image = document.createElement('img'); image.src = item.imageUrl; image.alt = item.view; image.referrerPolicy = 'no-referrer'; button.append(image);
      button.addEventListener('click', () => { this.selected = index; this.renderPhoto(); }); return button;
    }));
    for (const arrow of this.shadow.querySelectorAll<HTMLButtonElement>('.arrow')) arrow.hidden = this.state.matches.length < 2;
  }
  private onKey(event: KeyboardEvent): void {
    if (!this.opened) return;
    if (['Escape', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.key)) {
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { event.preventDefault(); this.close(); }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); this.move(event.key === 'ArrowLeft' ? -1 : 1); }
      if (event.key === 'Tab') {
        const focusable = [...this.shadow.querySelectorAll<HTMLElement>('.dialog button, .dialog a')].filter(element => element.getClientRects().length > 0);
        const first = focusable[0], last = focusable.at(-1), active = this.shadow.activeElement;
        if (event.shiftKey && active === first && last) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && active === last && first) { event.preventDefault(); first.focus(); }
      }
    }
  }
}
