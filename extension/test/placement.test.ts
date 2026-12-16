import { describe, expect, test } from 'bun:test';
import { isTopBar, pillTop, type Box } from '../src/content/placement';

const viewport = { width: 1440, height: 900 };
const visible = { display: 'block', visibility: 'visible', opacity: '1' };
const box = (top: number, height: number, width = viewport.width, right = viewport.width): Box => ({ top, bottom: top + height, right, width, height });
const gallery = (top: number, height = 800) => box(top, height, 720, 760);

describe('sticky header detection', () => {
  test('counts a full-width sticky or fixed nav pinned to the top', () => {
    expect(isTopBar({ ...visible, position: 'sticky' }, box(0, 74), viewport)).toBe(true);
    expect(isTopBar({ ...visible, position: 'fixed' }, box(0, 40), viewport)).toBe(true);
  });
  test('ignores static, hidden, narrow, offscreen and scrolled-away bars', () => {
    expect(isTopBar({ ...visible, position: 'static' }, box(0, 74), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed', display: 'none' }, box(0, 74), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed', visibility: 'hidden' }, box(0, 74), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed', opacity: '0' }, box(0, 74), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed' }, box(0, 74, 300), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'sticky' }, box(200, 74), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed' }, box(-74, 74), viewport)).toBe(false);
  });
  test('ignores a wide full-page fixed backdrop taller than 220px', () => {
    expect(isTopBar({ ...visible, position: 'fixed' }, box(0, viewport.height), viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'fixed' }, box(0, 240), viewport)).toBe(false);
  });
  test('finds a sticky nav stacked under a fixed announcement bar', () => {
    const announcement = box(0, 36);
    expect(isTopBar({ ...visible, position: 'fixed' }, announcement, viewport)).toBe(true);
    const nav = box(announcement.bottom, 74);
    expect(isTopBar({ ...visible, position: 'sticky' }, nav, viewport)).toBe(false);
    expect(isTopBar({ ...visible, position: 'sticky' }, nav, viewport, announcement.bottom)).toBe(true);
  });
});

describe('pill clamping', () => {
  test('sits 16px inside the gallery top when the page is not scrolled', () => {
    expect(pillTop(gallery(140), viewport, 74)).toBe(156);
    expect(pillTop(gallery(40), viewport, 0)).toBe(56);
  });
  test('stays below a sticky header once the gallery scrolls under it', () => {
    expect(pillTop(gallery(-110), viewport, 74)).toBe(90);
    expect(pillTop(gallery(-110), viewport, 0)).toBe(16);
  });
  test('clears a stacked announcement and sticky nav', () => {
    expect(pillTop(gallery(-110), viewport, 36 + 74)).toBe(126);
  });
  test('keeps clearing the header until the gallery bottom is too close, then parks', () => {
    expect(pillTop(gallery(-600), viewport, 74, 46)).toBe(90);
    expect(pillTop(gallery(-650), viewport, 74, 46)).toBeNull();
  });
  test('parks in the corner once the gallery is scrolled past or missing', () => {
    expect(pillTop(gallery(-700), viewport, 74)).toBeNull();
    expect(pillTop(gallery(950), viewport, 74)).toBeNull();
    expect(pillTop(box(0, 120, 720), viewport, 0)).toBeNull();
    expect(pillTop(undefined, viewport, 74)).toBeNull();
  });
});
