import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
const width = 300, height = 380;
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
async function tile(buffer: Buffer, label: string, target: boolean) {
  const picture = await sharp(buffer).rotate().resize(280, 326, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#fff' }).toBuffer();
  const svg = Buffer.from(`<svg width="300" height="380"><rect width="300" height="380" fill="white" stroke="${target ? '#db4600' : '#cbd5e1'}" stroke-width="${target ? 10 : 2}"/><text x="12" y="31" font-family="sans-serif" font-size="${Math.min(19, Math.floor(275 / (label.length * 0.61)))}" font-weight="bold">${escape(label)}</text></svg>`);
  return sharp(svg).composite([{ input: picture, left: 10, top: 44 }]).jpeg({ quality: 88 }).toBuffer();
}
export async function sheet(items: { buffer: Buffer; label: string; target?: boolean }[], path: string, columns = 4) {
  if (!items.length) throw new Error('Cannot render an empty sheet');
  const cols = Math.min(columns, items.length);
  const tiles = await Promise.all(items.map(i => tile(i.buffer, i.label, Boolean(i.target))));
  const canvas = sharp({ create: { width: cols * width, height: Math.ceil(items.length / cols) * height, channels: 3, background: '#e2e8f0' } }).composite(tiles.map((input, i) => ({ input, left: (i % cols) * width, top: Math.floor(i / cols) * height })));
  const png = await canvas.clone().png().toBuffer();
  const jpeg = await canvas.clone().jpeg({ quality: 85 }).toBuffer();
  await writeFile(path, path.endsWith('.png') ? png : jpeg);
  if (jpeg.length * 4 / 3 > 1_500_000) throw new Error('Contact sheet data URI exceeds 1.5MB');
  return { buffer: jpeg, dataUri: `data:image/jpeg;base64,${jpeg.toString('base64')}`, bytes: jpeg.length, path };
}
