// Tiny fetch helper with a per-host throttle so a big refresh doesn't trip
// Apple's ~20 requests/minute limit on the iTunes Search API.
const lastHit = new Map();
const GAP_MS = Number(process.env.ASO_REQUEST_GAP_MS || 1500);
// Apple's autocomplete (search hints) host isn't the rate-limited Search API; 30 requests at 250ms passed fine.
const HOST_GAP_MS = { 'search.itunes.apple.com': Math.min(GAP_MS, 250) };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle(host) {
  // Reserve the next slot synchronously so concurrent callers queue up.
  const now = Date.now();
  const next = Math.max(now, (lastHit.get(host) || 0) + (HOST_GAP_MS[host] ?? GAP_MS));
  lastHit.set(host, next);
  if (next > now) await sleep(next - now);
}

export async function get(url, { headers = {}, as = 'json', retries = 3 } = {}) {
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    await throttle(host);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'aso-tracker/1.0', ...headers },
    });
    // Apple's iTunes API answers 403 (not 429) when it rate-limits you.
    const limited = res.status === 429 || res.status >= 500 || (res.status === 403 && host === 'itunes.apple.com');
    if (limited && attempt < retries) {
      const wait = 10_000 * (attempt + 1);
      lastHit.set(host, Date.now() + wait); // hold back other requests to this host too
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${host}`);
    return as === 'json' ? res.json() : res.text();
  }
}

// Only for HTML store pages (the iTunes API rejects browser user agents).
export const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

export function decodeEntities(s) {
  if (s == null) return s;
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}
