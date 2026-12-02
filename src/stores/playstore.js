// Google Play via the google-play-scraper package (no API key needed).
import gplay from 'google-play-scraper';

const lang = process.env.ASO_PLAY_LANG || 'en';

export async function search(term, country = 'us', num = 250) {
  const results = await gplay.search({ term, num: Math.min(num, 250), country, lang });
  return results.map((r) => ({
    id: r.appId,
    name: r.title,
    developer: r.developer,
    icon: r.icon,
    rating: r.score ?? null,
    ratingCount: null, // not included in Play search results
  }));
}

export async function lookup(appId, country = 'us') {
  const r = await gplay.app({ appId, country, lang });
  return {
    store_id: r.appId,
    name: r.title,
    developer: r.developer,
    icon: r.icon,
    url: r.url,
    snapshot: {
      title: r.title,
      subtitle: r.summary, // Play "short description"
      description: r.description,
      version: r.version,
      rating: r.score ?? null,
      rating_count: r.ratings ?? null,
      installs: r.installs,
      price: r.price ?? null,
      genre: r.genre,
      release_notes: r.recentChanges,
      store_updated: r.updated ? new Date(r.updated).toISOString() : null,
      screenshots: r.screenshots?.length || 0,
    },
  };
}

export async function reviews(appId, country = 'us', num = 150) {
  const { data } = await gplay.reviews({ appId, country, lang, sort: gplay.sort.NEWEST, num });
  return data.map((r) => ({
    review_id: r.id,
    author: r.userName,
    rating: r.score,
    title: r.title,
    body: r.text,
    version: r.version,
    reviewed_at: r.date ? new Date(r.date).toISOString() : null,
  }));
}

export async function suggest(term, country = 'us') {
  return gplay.suggest({ term, country, lang });
}

// Rating counts for difficulty scoring (Play search results don't include them).
export async function ratingCount(appId, country = 'us') {
  const r = await gplay.app({ appId, country, lang });
  return { ratingCount: r.ratings ?? 0, rating: r.score ?? null };
}
