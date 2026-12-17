// Stockists print the model's height and worn size in one short sentence ("Model is 6ft 1" and wears size L.").
// These helpers find that sentence in page text whose element boundaries are already newlines, and boil it down to
// the few characters the gallery's fit chip shows. Both are pure, so the background and the overlay can share them.

const MAX_NOTE = 140;
// The clause that names the model: "Model is", "The model wears", "Model height:", "Our model measures".
const MODEL_CLAUSE = /\b(?:the\s+)?models?(?:'s|’s)?\s*(?:is|are|wears?|wearing|height|measures?|stands|size)\b/i;
// Store buttons and links that sit beside the note on a product page. A note never runs on into them.
const CHROME = /\b(?:add to (?:bag|cart|basket|wishlist|favou?rites)|size (?:guide|chart)|sold out|item info|product details|out of stock|in stock|select (?:a |your )?size|notify me|buy now|shop now|free (?:shipping|returns|delivery))\b/i;
// Only a sentence that measures or sizes something is a fit note; "This model is made in Italy" is not.
const FIT_DETAIL = /\d|\bsize\b|\bwear|\btall\b/i;
// A short sentence that says what the model wears, kept when it directly follows a height-only sentence.
const WORN_SIZE = /^(?:(?:and|she|he|they)\s+)?(?:is\s+)?(?:wears?|wearing|in|size)\b/i;

/** Where the sentence starting at `text[0]` ends: just past its terminator, or at the end of the text. */
function sentenceEnd(text: string): number {
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '\n' || char === '•' || char === '·' || char === '|') return index;
    if (char !== '.' && char !== '!') continue;
    const rest = text.slice(index + 1);
    // 1.86m and 1,86 m keep their decimal point.
    if (char === '.' && /^\d/.test(rest)) continue;
    // "6 ft. 1 in. and wears" runs on: an abbreviation's period is followed by a digit or a lowercase word.
    if (/^\s+[\p{Ll}\d]/u.test(rest)) continue;
    // A period glued to the next word ("L.SIZE GUIDE") still ends the sentence when that word is capitalized.
    if (rest === '' || /^\s/.test(rest) || /^\p{Lu}/u.test(rest)) return index + 1;
  }
  return text.length;
}

function tidy(sentence: string): string {
  return sentence.replace(/\s+/g, ' ').replace(/^[\s\-–—:;,.·•|]+/, '').replace(/[\s\-–—:;,·•|]+$/, '').trim();
}

/** The model-fit sentence in `text`, or undefined. Element boundaries in `text` must already be newlines. */
export function extractModelNote(text: string): string | undefined {
  // Text glued without a boundary ("Add to WishlistModel is ...") still breaks before the capitalized "Model".
  const lines = text.replace(/(?<=\p{L})(?=Model\b)/gu, '\n').split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  for (const [index, line] of lines.entries()) {
    const found = MODEL_CLAUSE.exec(line);
    if (!found) continue;
    let rest = line.slice(found.index);
    const chrome = CHROME.exec(rest);
    if (chrome) rest = rest.slice(0, chrome.index);
    const end = sentenceEnd(rest);
    let note = tidy(rest.slice(0, end));
    if (!FIT_DETAIL.test(note)) continue;
    // "Model is 186 cm. Wearing size 48." keeps its second sentence when the first gave no size.
    const after = tidy(rest.slice(end)) || (chrome ? '' : lines[index + 1] ?? '');
    const next = tidy((after.split(/[•·|]/)[0] ?? '').split(CHROME)[0] ?? '');
    if (next && !/\bsize\b|\bwear/i.test(note) && WORN_SIZE.test(next)) {
      const second = tidy(next.slice(0, sentenceEnd(next)));
      if (second.length <= 60 && /\bsize\b|\b(?:X{0,3}[SL]|M)\b/.test(second)) note = `${note.replace(/[.!]?$/, '.')} ${second}`;
    }
    note = note.charAt(0).toUpperCase() + note.slice(1);
    if (note.length > MAX_NOTE) note = `${note.slice(0, MAX_NOTE - 1).replace(/\s+\S*$/, '')}…`;
    return note;
  }
  return undefined;
}

const FEET = /(\d)\s*(?:ft\.?|feet|foot|'|′|’)\s*(?:(\d{1,2}(?:\.5)?)\s*(?:in(?:ch(?:es)?)?\.?|"|″|”|'')?)?/i;
const CENTIMETRES = /(\d{3})\s*cm\b/i;
const METRES = /\b([12])[.,](\d{1,2})\s*m\b/i;
const LETTER_SIZE = '(?:XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|[2-4]XL|OS|O\\/S)';
// After the word "size" any short size counts; after "wears"/"in" only a capitalized letter size does, so "in black" never reads as a size.
const SIZE_AFTER_WORD = /\bsize\b\s*:?\s*(?:an?\s+)?(?:(?:US|EU|UK|IT|FR|JP|DE)\s*)?(\d{1,2}(?:[.,]5)?|[A-Za-z]{1,4}(?:\/[A-Za-z]{1,3})?)(?![\p{L}\d])/iu;
const SIZE_AFTER_WEAR = new RegExp(`\\b(?:[Ww]ears?|[Ww]earing|in)\\s+(?:an?\\s+|the\\s+)?(${LETTER_SIZE})(?![\\p{L}\\d])`, 'u');
const KNOWN_LETTER = new RegExp(`^${LETTER_SIZE}$`);

function height(note: string): string | undefined {
  const matches = [
    { at: note.search(FEET), read: () => { const [, feet, inches] = note.match(FEET)!; return `${feet}'${inches ?? 0}"`; } },
    { at: note.search(CENTIMETRES), read: () => `${note.match(CENTIMETRES)![1]} cm` },
    { at: note.search(METRES), read: () => { const [, whole, part] = note.match(METRES)!; return `${Math.round(Number(`${whole}.${part}`) * 100)} cm`; } },
  ].filter(match => match.at >= 0).sort((a, b) => a.at - b.at);
  return matches[0]?.read();
}

function size(note: string): string | undefined {
  const named = note.match(SIZE_AFTER_WORD)?.[1];
  if (named) {
    const upper = named.toUpperCase();
    if (/^\d/.test(named) || KNOWN_LETTER.test(upper)) return upper;
  }
  return note.match(SIZE_AFTER_WEAR)?.[1];
}

/** The fit chip's label: `6'1" · L`, `186 cm · 48`, `Size L`, `185 cm`, or `Fit` for a note that does not parse. */
export function formatFitChip(note: string): string {
  const tall = height(note), worn = size(note);
  if (tall && worn) return `${tall} · ${worn}`;
  if (worn) return `Size ${worn}`;
  return tall ?? 'Fit';
}
