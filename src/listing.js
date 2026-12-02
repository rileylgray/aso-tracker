// Store listing rules per platform, and deterministic checks / fixes applied to
// Claude's rewrite so what you copy is within limits and policy.
//
// Limits and policies as documented by Apple (App Store Connect help, App
// Review Guidelines 2.3) and Google (Play Console help, Metadata policy).

export const RULES = {
  ios: {
    where: 'App Store Connect → your app. Name and subtitle are under App Information; keywords, promotional text and description are on the version page. All but promotional text go live with your next version submission.',
    fields: [
      { key: 'title', label: 'App name', limit: 30, indexed: true },
      { key: 'subtitle', label: 'Subtitle', limit: 30, indexed: true },
      { key: 'keywords', label: 'Keywords', limit: 100, indexed: true, note: 'Hidden field. Comma-separated, no spaces.' },
      { key: 'promotional_text', label: 'Promotional text', limit: 170, indexed: false, note: 'Not used for search; can be changed any time without a new version.' },
      { key: 'description', label: 'Description', limit: 4000, indexed: false, optional: true, note: 'Not used for App Store search, so it should aim to convert visitors into installs.' },
    ],
    guidance: `App Store rules:
- App name ≤30 chars: brand + the most valuable keyword(s), readable, not a list.
- Subtitle ≤30 chars: next most valuable keywords as a natural phrase. Don't repeat words from the name (no extra ranking benefit).
- Keywords ≤100 chars: comma-separated, NO spaces, single words preferred (Apple combines them across name/subtitle/keywords), singular forms, no words already in name or subtitle, no app name, no "app"/"free"/category names, no competitor or trademarked names, no duplicates.
- Promotional text ≤170 chars: not indexed; a timely hook.
- Never use prices, "free", "best", "#1", rankings, or other apps' names in name/subtitle (App Review 2.3.7).`,
  },
  android: {
    where: 'Play Console → Grow users → Store presence → Main store listing. Changes go live after review; no app update needed.',
    fields: [
      { key: 'title', label: 'App name', limit: 30, indexed: true },
      { key: 'short_description', label: 'Short description', limit: 80, indexed: true },
      { key: 'description', label: 'Full description', limit: 4000, indexed: true },
    ],
    guidance: `Google Play rules (Metadata policy):
- App name ≤30 chars, short description ≤80 chars, full description ≤4000 chars. All three are indexed for search.
- No emojis, emoticons or repeated special characters in the name or short description. No ALL CAPS unless it's the brand.
- No performance or ranking claims, prices or promotions ("best", "#1", "top", "free", "sale", "new", "million downloads") in the name, icon or short description.
- No keyword stuffing: work each target keyword into the full description naturally, about 2-5 times for the main ones. Never list keywords.
- No user testimonials, no other apps' names, no misleading references.
- Full description: plain text, short paragraphs and "•" bullet lines, strongest benefits and keywords in the first 2-3 lines.`,
  },
};

const CLAIMS = /(^|[^\p{L}\p{N}])(best|#\s?1|no\.?\s?1|number one|top|free|sale|discount|cheap|new|hot|million downloads)(?=$|[^\p{L}\p{N}])/iu;
const EMOJI = /\p{Extended_Pictographic}/u;
const words = (s) => String(s || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(?<=[a-z]{3})s$/, ''); // naive singular

/**
 * Clean an iOS keyword field: lowercase, no spaces around commas, no
 * duplicates, nothing already in the name/subtitle, then fit to the limit by
 * dropping items from the end (Claude lists the most valuable first).
 */
export function normalizeKeywordField(value, { title = '', subtitle = '', appName = '', limit = 100 } = {}) {
  const used = new Set([...words(title), ...words(subtitle)].map(stem));
  const brand = new Set(words(appName).map(stem));
  const removed = [];
  const seen = new Set();
  const items = [];
  for (const raw of String(value || '').split(/[,،、，]/)) {
    const item = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!item) continue;
    const ws = words(item).map(stem);
    if (!ws.length || seen.has(ws.join(' '))) continue;
    if (ws.every((w) => used.has(w) || brand.has(w))) { removed.push(item); continue; }
    seen.add(ws.join(' '));
    items.push(item);
  }
  const kept = [];
  const dropped = [];
  for (const item of items) {
    if ([...kept, item].join(',').length <= limit) kept.push(item);
    else dropped.push(item);
  }
  return { value: kept.join(','), removed, dropped };
}

/** Trim long text at the last paragraph / sentence break that fits. */
export function fitText(text, limit) {
  const t = String(text || '').trim();
  if (t.length <= limit) return t;
  const cut = t.slice(0, limit);
  const at = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf('. ') + 1);
  return (at > limit * 0.6 ? cut.slice(0, at) : cut.replace(/\s+\S*$/, '')).trim();
}

/**
 * Check every field against its platform's rules. Returns the fields as shown
 * to the user: value, current value, character count and issues.
 * Issues with level "error" break a store rule; "warn" are policy risks.
 */
export function checkListing(store, values, { current = {}, competitorNames = [], targets = [] } = {}) {
  const rules = RULES[store];
  const rivals = competitorNames
    .map((n) => String(n || '').split(/[:\-–—|(]/)[0].trim().toLowerCase())
    .filter((n) => n.length >= 4);
  return rules.fields
    .filter((f) => values[f.key] != null && values[f.key] !== '')
    .map((f) => {
      const value = String(values[f.key]);
      const issues = [];
      if (value.length > f.limit) issues.push({ level: 'error', text: `${value.length - f.limit} characters over the ${f.limit} limit` });
      const short = f.key !== 'description' && f.key !== 'promotional_text';
      if (short && f.key !== 'keywords' && CLAIMS.test(value)) issues.push({ level: 'warn', text: `Contains "${value.match(CLAIMS)[2]}": claims and price words aren't allowed here` });
      if (store === 'android' && short && EMOJI.test(value)) issues.push({ level: 'error', text: 'Emojis aren\'t allowed here on Google Play' });
      if (store === 'android' && short && /\b[A-Z]{4,}\b/.test(value)) issues.push({ level: 'warn', text: 'ALL CAPS words are only allowed for brand names' });
      if (f.key === 'keywords' && /,\s/.test(value)) issues.push({ level: 'warn', text: 'Remove spaces after commas: they waste characters' });
      const lower = value.toLowerCase();
      const rival = rivals.find((r) => lower.includes(r));
      if (rival) issues.push({ level: 'warn', text: `Mentions a competitor ("${rival}"), which both stores prohibit` });
      if (store === 'android' && f.key === 'description') {
        for (const t of targets.slice(0, 5)) {
          const n = lower.split(t.toLowerCase()).length - 1;
          if (n > 6) issues.push({ level: 'warn', text: `"${t}" appears ${n}×, which may read as keyword stuffing` });
        }
      }
      return { key: f.key, label: f.label, limit: f.limit, note: f.note, indexed: f.indexed, value, count: value.length, current: current[f.key] ?? null, issues };
    });
}
