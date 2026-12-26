// Apple App Store via Apple's public, key-less endpoints:
//  - iTunes Search/Lookup API  (search results + app metadata)
//  - Customer reviews RSS feed  (recent reviews)
//  - Search hints endpoint      (autocomplete, used for suggestions/popularity)
//  - apps.apple.com page        (subtitle, which the API doesn't return)
import { get, decodeEntities, BROWSER_UA } from './http.js';

// Storefront IDs for the search-hints endpoint. Add more as needed.
const STOREFRONTS = {
  us: 143441, gb: 143444, ca: 143455, au: 143460, nz: 143461, ie: 143449, de: 143443,
  fr: 143442, es: 143454, it: 143450, nl: 143452, se: 143456, no: 143457, dk: 143458,
  fi: 143447, br: 143503, mx: 143468, in: 143467, jp: 143462, kr: 143466, sg: 143464,
  za: 143472, ph: 143474, my: 143473, ae: 143481, sa: 143479, pl: 143478, pt: 143453,
  ch: 143459, at: 143445, be: 143446, tr: 143480, ru: 143469, cn: 143465, tw: 143470, hk: 143463,
};

const toApp = (r) => ({
  id: String(r.trackId),
  name: r.trackName,
  developer: r.sellerName || r.artistName,
  icon: r.artworkUrl100 || r.artworkUrl512,
  rating: r.averageUserRating ?? null,
  ratingCount: r.userRatingCount ?? 0,
});

export async function search(term, country = 'us', num = 200) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&country=${country}&entity=software&limit=${Math.min(num, 200)}`;
  const data = await get(url);
  return (data.results || []).map(toApp);
}

async function fetchSubtitle(url) {
  try {
    const html = await get(url, { as: 'text', retries: 0, headers: { 'User-Agent': BROWSER_UA } });
    const m = html.match(/<p class="subtitle[^"]*"[^>]*>([^<]*)<\/p>/);
    return m ? decodeEntities(m[1].trim()) : null;
  } catch {
    return null;
  }
}

export async function lookup(id, country = 'us') {
  const data = await get(`https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&country=${country}&entity=software`);
  const r = data.results?.find((x) => x.wrapperType === 'software' || x.kind === 'software') || data.results?.[0];
  if (!r) throw new Error(`App ${id} not found in the ${country.toUpperCase()} App Store`);
  const url = r.trackViewUrl?.split('?')[0];
  return {
    store_id: String(r.trackId),
    name: r.trackName,
    developer: r.sellerName || r.artistName,
    icon: r.artworkUrl512 || r.artworkUrl100,
    url,
    snapshot: {
      title: r.trackName,
      subtitle: url ? await fetchSubtitle(url) : null,
      description: r.description,
      version: r.version,
      rating: r.averageUserRating ?? null,
      rating_count: r.userRatingCount ?? null,
      price: r.price ?? null,
      genre: r.primaryGenreName,
      release_notes: r.releaseNotes,
      store_updated: r.currentVersionReleaseDate,
      screenshots: (r.screenshotUrls?.length || 0) + (r.ipadScreenshotUrls?.length || 0),
    },
  };
}

/** The bundle ID (com.example.app), which is how Firebase knows an iOS app. */
export async function bundleId(id, country = 'us') {
  const data = await get(`https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&country=${country}&entity=software`);
  return data.results?.[0]?.bundleId || null;
}

export async function reviews(id, country = 'us', pages = 3) {
  const out = [];
  for (let page = 1; page <= pages; page++) {
    let data;
    try {
      data = await get(`https://itunes.apple.com/${country}/rss/customerreviews/page=${page}/id=${id}/sortby=mostrecent/json`);
    } catch {
      break;
    }
    let entries = data.feed?.entry || [];
    if (!Array.isArray(entries)) entries = [entries];
    const reviews = entries.filter((e) => e['im:rating']);
    if (!reviews.length) break;
    for (const e of reviews) {
      out.push({
        review_id: e.id?.label,
        author: e.author?.name?.label,
        rating: Number(e['im:rating'].label),
        title: e.title?.label,
        body: e.content?.label,
        version: e['im:version']?.label,
        reviewed_at: e.updated?.label ? new Date(e.updated.label).toISOString() : null,
      });
    }
    if (reviews.length < 50) break;
  }
  return out;
}

export async function suggest(term, country = 'us') {
  const sf = STOREFRONTS[country] || STOREFRONTS.us;
  const xml = await get(
    `https://search.itunes.apple.com/WebObjects/MZSearchHints.woa/wa/hints?clientApplication=Software&term=${encodeURIComponent(term)}`,
    { as: 'text', headers: { 'X-Apple-Store-Front': `${sf}-1,29` } },
  );
  return [...xml.matchAll(/<key>term<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => decodeEntities(m[1]));
}
