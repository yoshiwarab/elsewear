export function cleanUrl(raw: string, base?: string, image = false): string | null {
  try {
    const url = new URL(raw.replaceAll('&amp;', '&'), base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(key) || (image && /^(width|height|w|h|quality|q|v)$/i.test(key))) url.searchParams.delete(key);
    }
    // Shopify lazy-load templates such as image_{width}x.jpg name the original image once the size slot is removed.
    if (image) url.pathname = url.pathname.replace(/_(?:%7B|\{)width(?:%7D|\})x(?=\.[a-z0-9]+$)/i, '');
    if (image && (/\.(svg|gif)(\?|$)/i.test(url.href) || /(?:logo|favicon|placeholder|payment[-_]|icon[-_])/i.test(url.pathname))) return null;
    return url.href;
  } catch { return null; }
}
export function imageKey(raw: string): string {
  const url = new URL(raw);
  return url.hostname + url.pathname.replace(/_\d+x\d*(?=\.[^.]+$)/, '');
}
export function uniqueImages(raw: string[], base: string): string[] {
  const seen = new Set<string>();
  return raw.flatMap(src => {
    const url = cleanUrl(src, base, true);
    if (!url || seen.has(imageKey(url))) return [];
    seen.add(imageKey(url));
    return [url];
  });
}
export function isPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.includes(':') || host.startsWith('[')) return false;
  if (/\.(?:localhost|local|internal|lan|home|arpa|ts\.net)$/.test(host)) return false;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return false;
  }
  return host.includes('.');
}
const PRIVATE_HOST_ERROR = 'Elsewear only fetches from public websites.';
const MAX_REDIRECTS = 5;
function assertPublic(url: string): void {
  if (!isPublicHost(new URL(url).hostname)) throw new Error(PRIVATE_HOST_ERROR);
}
// Background fetches follow URLs from visited pages, stockist HTML and model output. Each redirect hop is
// checked before it is requested, so a private host is never contacted where the runtime exposes Location.
export async function fetchPublic(url: string, init: RequestInit): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertPublic(current);
    const response = await fetch(current, { ...init, redirect: 'manual' });
    // Browsers hide Location from manual redirects, even in extensions. Let the browser follow it and check where it landed.
    const final = response.type === 'opaqueredirect' ? await fetch(current, init) : response;
    const location = final.status >= 300 && final.status < 400 ? final.headers.get('location') : null;
    if (!location) {
      // response.url is the URL actually served; it is empty only for synthesized responses.
      if (!isPublicHost(new URL(final.url || current).hostname)) { void final.body?.cancel().catch(() => {}); throw new Error(PRIVATE_HOST_ERROR); }
      return final;
    }
    void response.body?.cancel().catch(() => {});
    current = new URL(location, current).href;
  }
  throw new Error('Too many redirects.');
}
export function stockistUrls(raw: string[], excludedDomain: string, options: { allowBroadPaths?: boolean; triedDomains?: string[] } = {}): string[] {
  const seen = new Set<string>();
  const excluded = [excludedDomain, ...options.triedDomains ?? []].map(domain => domain.toLowerCase().replace(/^www\./, ''));
  return raw.flatMap(value => {
    const cleaned = cleanUrl(value);
    if (!cleaned) return [];
    const parsed = new URL(cleaned), domain = parsed.hostname.replace(/^www\./, '');
    // Shopify serves a product under any collection path; the plain /products/ URL is the same page.
    parsed.pathname = parsed.pathname.replace(/\/collections\/[^/]+(?=\/products\/[^/])/i, '');
    const url = parsed.href, key = url.replace(/\/$/, '');
    if (parsed.protocol !== 'https:' || !isPublicHost(parsed.hostname) || excluded.some(host => domain === host || domain.endsWith('.' + host)) || /\/(?:search|collections?|categor(?:y|ies))(?:\/|$)/i.test(parsed.pathname) || (!options.allowBroadPaths && /\/(?:blogs?|journal|editorials?|lookbooks?|styling)(?:\/|$)/i.test(parsed.pathname)) || seen.has(key)) return [];
    seen.add(key); return [url];
  }).slice(0, options.allowBroadPaths ? 10 : 8);
}

export function sheetThumbnailUrl(imageUrl: string, width = 480): string {
  const parsed = new URL(imageUrl);
  if (parsed.hostname === 'cdn.shopify.com' || parsed.pathname.includes('/cdn/shop/')) {
    parsed.searchParams.set('width', String(width));
    return parsed.href;
  }
  return imageUrl;
}
