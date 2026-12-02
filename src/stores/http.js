// Tiny fetch helper with a per-host throttle so a big refresh doesn't trip
// Apple's ~20 requests/minute limit on the iTunes Search API.
const lastHit = new Map();
const GAP_MS = Number(process.env.ASO_REQUEST_GAP_MS || 1500);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function throttle(host) {
  // Reserve the next slot synchronously so concurrent callers queue up.
  const now = Date.now();
  const next = Math.max(now, (lastHit.get(host) || 0) + GAP_MS);
  lastHit.set(host, next);
  if (next > now) await sleep(next - now);
}

export async function get(url, { headers = {}, as = 'json', retries = 2 } = {}) {
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    await throttle(host);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'aso-tracker/1.0', ...headers },
    });
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(5000 * (attempt + 1));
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
