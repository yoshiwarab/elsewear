export const userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
export async function get(url: string, timeoutMs = 20000) {
  const response = await fetch(url, { headers: { 'user-agent': userAgent }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}${new URL(url).pathname}`);
  return response;
}
export async function imageBuffer(url: string) {
  const response = await get(url, 10000);
  const type = response.headers.get('content-type') ?? '';
  if (!type.startsWith('image/')) throw new Error(`Not an image: ${type}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 15_000_000) throw new Error('Image exceeds 15MB');
  return buffer;
}
