// Where the floating pill sits. The geometry is pure so it can be tested without a DOM; measureTopBars is the only part
// that reads the page, and it runs on every scroll frame, so it probes a handful of points instead of walking the tree.

export type Box = { top: number; bottom: number; right: number; width: number; height: number };
export type BarStyle = { position: string; display: string; visibility: string; opacity: string };
export type Viewport = { width: number; height: number };

export const PILL_GAP = 16;
export const PILL_HEIGHT = 46;

// A fixed or sticky strip pinned to `edge` (the top of the viewport, or the bottom of a bar already found above it).
// Tall or narrow fixed layers are backdrops, drawers and sidebars, not navigation, so they never push the pill down.
export function isTopBar(style: BarStyle, box: Box, viewport: Viewport, edge = 0): boolean {
  return (style.position === 'fixed' || style.position === 'sticky')
    && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
    && box.top <= edge + 12 && box.bottom > edge
    && box.height > 0 && box.height <= Math.min(220, viewport.height * .35)
    && box.width >= viewport.width * .4;
}

// The pill's top in viewport pixels, or null when the gallery is out of reach and the pill parks in the corner.
export function pillTop(gallery: Box | undefined, viewport: Viewport, barBottom: number, pillHeight = PILL_HEIGHT): number | null {
  const minTop = barBottom + PILL_GAP;
  const usable = gallery && gallery.width > 180 && gallery.height > 150 && gallery.top < viewport.height - 60
    && gallery.bottom > minTop + pillHeight + PILL_GAP;
  if (!usable) return null;
  return Math.min(Math.max(minTop, gallery.top + PILL_GAP), gallery.bottom - pillHeight - PILL_GAP);
}

// The bottom edge of the fixed or sticky bars covering the top of the viewport, 0 when there are none. A second probe
// just under the first bar catches a sticky nav stacked below a fixed announcement bar.
export function measureTopBars(probeXs: number[], skip: Element): number {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const seen = new Set<Element>();
  let bottom = 0;
  const check = (element: Element, edge: number) => {
    if (seen.has(element)) return;
    seen.add(element);
    if (element === document.documentElement || element === document.body || element === skip) return;
    const style = getComputedStyle(element);
    if (style.position !== 'fixed' && style.position !== 'sticky') return;
    const box = element.getBoundingClientRect();
    if (isTopBar(style, box, viewport, edge)) bottom = Math.max(bottom, box.bottom);
  };
  // Hit-testing costs about 0.1ms a point, so once one point at this height finds a bar the rest are skipped.
  const probe = (y: number, edge: number) => {
    const before = bottom;
    for (const x of probeXs) {
      if (bottom > before) return;
      for (const hit of document.elementsFromPoint(x, y)) {
        if (hit === skip || skip.contains(hit)) continue;
        for (let element: Element | null = hit; element && !seen.has(element); element = element.parentElement) check(element, edge);
      }
    }
  };
  probe(2, 0);
  // Overlays or wrappers can sit over the bar at the probed points, so the usual landmarks are checked as well.
  for (const element of document.querySelectorAll('header, nav, [role="banner"]')) check(element, 0);
  if (bottom > 0 && bottom + 4 < viewport.height) {
    const first = bottom;
    seen.clear();
    probe(first + 4, first);
  }
  return bottom;
}
