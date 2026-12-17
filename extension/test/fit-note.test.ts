import { describe, expect, test } from 'bun:test';
import { parse } from 'node-html-parser';
import { blockText, extractGalleryHtml, modelNoteFromHtml } from '../src/background/stockists';
import { extractModelNote, formatFitChip } from '../src/shared/fit-note';

const fromHtml = (html: string) => modelNoteFromHtml(parse(html));

describe('model note extraction', () => {
  test('SSENSE product details: no sold-out, bag, wishlist or size-guide chrome around the note', () => {
    const html = `<main><div class="pdp-buttons"><button>Sold Out</button><button><span>ADD TO BAG</span></button><button>Add to Wishlist</button></div>
      <div class="pdp-details"><p>Model is 6ft 1" and wears size L.</p><a href="#size-guide">SIZE GUIDE</a>
      <h3>Item info</h3><p>Knit cotton cardigan. · Stripes throughout</p></div></main>`;
    expect(fromHtml(html)).toBe('Model is 6ft 1" and wears size L.');
    expect(extractGalleryHtml(`<html><body>${html}</body></html>`, 'https://www.ssense.com/en-us/men/product/x/cardigan/1').modelNote).toBe('Model is 6ft 1" and wears size L.');
  });
  test('the old glued SSENSE text still yields only the sentence', () => {
    expect(extractModelNote('Sold OutADD TO BAGAdd to WishlistModel is 6ft 1" and wears size L.SIZE GUIDEItem infoKnit cotton cardigan. · Stripes throughout'))
      .toBe('Model is 6ft 1" and wears size L.');
  });
  test('inline phrasing tags join the sentence instead of splitting it', () => {
    expect(fromHtml('<div><p>Model is <strong>186 cm</strong> and wears size <strong>L</strong>.</p></div>')).toBe('Model is 186 cm and wears size L.');
    expect(fromHtml('<p>The model is <em>6\'2"</em> / <b>188cm</b> and wears size <i>M</i>.</p>')).toBe('The model is 6\'2" / 188cm and wears size M.');
  });
  test('block elements become line breaks', () => {
    expect(blockText(parse('<div><span>ADD TO BAG</span><span>SIZE GUIDE</span></div><p>Model is <strong>186 cm</strong></p>'))).toBe('ADD TO BAG\nSIZE GUIDE\nModel is 186 cm');
  });
  test('never reaches back before the clause naming the model', () => {
    expect(extractModelNote('Wool trousers in navy. Model is 185 cm tall.')).toBe('Model is 185 cm tall.');
    expect(extractModelNote('Shown in black. Our model wears a size M.')).toBe('Model wears a size M.');
  });
  test('decimal heights and abbreviations do not end the sentence', () => {
    expect(extractModelNote('Model is 1.86 m and wears size 48. Fabric: 100% wool.')).toBe('Model is 1.86 m and wears size 48.');
    expect(extractModelNote('Model is 1.85m and wears a size 3. Made in Japan.')).toBe('Model is 1.85m and wears a size 3.');
    expect(extractModelNote('The model is 6 ft. 1 in. and wears size L. Dry clean only.')).toBe('The model is 6 ft. 1 in. and wears size L.');
  });
  test('keeps a following short worn-size sentence, and only that', () => {
    expect(extractModelNote('Model is 186 cm. Wearing size 48. Made in Italy.')).toBe('Model is 186 cm. Wearing size 48.');
    expect(extractModelNote('Model height: 6\'1". Wears size L. Relaxed fit.')).toBe('Model height: 6\'1". Wears size L.');
    expect(extractModelNote('Model is 185 cm tall. Made in Portugal.')).toBe('Model is 185 cm tall.');
    expect(extractModelNote('Model wears size M. Wearing it oversized.')).toBe('Model wears size M.');
  });
  test('separators end the note', () => {
    expect(extractModelNote('Model is 188 cm and wears size M · Regular fit | Wool')).toBe('Model is 188 cm and wears size M');
    expect(extractModelNote('Model wears size S • Cropped length')).toBe('Model wears size S');
  });
  test('Shopify body_html: paragraph and line breaks are boundaries', () => {
    const body = '<p>A boxy chore coat in cotton canvas.</p><p><strong>Fit:</strong> Model is 6\'0" / 183cm<br>Wearing size M</p><ul><li>100% cotton</li></ul>';
    expect(fromHtml(body)).toBe('Model is 6\'0" / 183cm. Wearing size M');
    expect(fromHtml('<p>Relaxed shirt.</p><p>The model is 178 cm and wears a size S.</p><p>Machine wash.</p>')).toBe('The model is 178 cm and wears a size S.');
  });
  test('caps long notes and strips stray punctuation', () => {
    const note = extractModelNote(`— Model is 190 cm and wears size L, ${'with the sleeves rolled and the hem tucked into wide pleated trousers '.repeat(3)}.`)!;
    expect(note.startsWith('Model is 190 cm')).toBe(true);
    expect(note.length).toBeLessThanOrEqual(140);
    expect(note.endsWith('…')).toBe(true);
  });
  test('pages without model fit info give no note', () => {
    expect(fromHtml('<main><h1>Cardigan</h1><button>ADD TO BAG</button><p>Knit cotton cardigan.</p></main>')).toBeUndefined();
    expect(extractModelNote('This model is made in Italy from organic cotton.')).toBeUndefined();
    expect(fromHtml('<script>{"note":"Model is 180 cm and wears size M."}</script><p>Plain tee.</p>')).toBeUndefined();
  });
});

describe('fit chip label', () => {
  test.each([
    ['Model is 6ft 1" and wears size L.', '6\'1" · L'],
    ['Model is 6\'2" / 188cm and wears size M.', '6\'2" · M'],
    ['Model is 186 cm and wears size 48.', '186 cm · 48'],
    ['Model is 1.85m and wears a size 3.', '185 cm · 3'],
    ['Model is 1.86 m and wears size 48.', '186 cm · 48'],
    ['The model is 6 ft. 1 in. and wears size L.', '6\'1" · L'],
    ['Model height: 6\'1". Wears size L.', '6\'1" · L'],
    ['Model is 186 cm. Wearing size 48.', '186 cm · 48'],
    ['Model is 6 feet and wears a size XL.', '6\'0" · XL'],
    ['Model wears size L.', 'Size L'],
    ['Model wears an XS.', 'Size XS'],
    ['Model wears size xxl.', 'Size XXL'],
    ['Model wears size S.', 'Size S'],
    ['Model wears size M.', 'Size M'],
    ['Model is wearing a size EU 42.', 'Size 42'],
    ['Model is 185 cm tall.', '185 cm'],
    ['Model is 5\'10".', '5\'10"'],
    ['Model is wearing the jacket in black.', 'Fit'],
    ['Model wears it oversized.', 'Fit'],
  ])('%s → %s', (note, label) => { expect(formatFitChip(note)).toBe(label); });
});
