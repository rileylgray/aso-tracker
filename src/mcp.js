// MCP server: lets Claude Code / Claude Desktop read and drive your ASO data
// directly. Registered for Claude Code in .mcp.json; see README for Desktop.
// Talks over stdio, so nothing is exposed on the network.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { q, appDetail } from './db.js';
import * as tracker from './tracker.js';
import { buildContext, contextText, pickScope } from './ai.js';
import { RULES, checkListing } from './listing.js';
import * as google from './google.js';
import { performance } from './performance.js';

const server = new McpServer({ name: 'aso-tracker', version: '2.0.0' });
// Compact JSON (no indentation) keeps tool results small in Claude's context.
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] });
const appId = z.number().int().describe('App id from list_apps');
const store = z.enum(['ios', 'android']).describe('ios = App Store, android = Google Play');
const country = z.string().describe('2-letter country code, e.g. us, gb, de');
const summary = (id) => {
  const a = appDetail(id);
  return {
    id: a.id, name: a.name, countries: a.markets,
    platforms: a.listings.map((l) => ({ store: l.store, store_id: l.store_id, rating: l.snapshots[a.markets[0]]?.rating ?? null })),
    keywords_by_country: a.keywords_by_country, competitors: a.competitor_count,
  };
};

server.registerTool('list_apps', {
  description: 'List my tracked apps with their platforms (ios/android), countries, keyword counts per country and competitor count.',
  inputSchema: {},
}, async () => text(q.apps().map((a) => summary(a.id))));

server.registerTool('overview', {
  description: 'One row per app × platform × country: keywords tracked, how many rank top 10 / top 50, and 7-day risers and fallers.',
  inputSchema: {},
}, async () => text(tracker.overview().map(({ icon, movers, ...r }) => ({ ...r, top_movers: movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 5) }))));

server.registerTool('get_app_overview', {
  description: 'Full ASO picture for one app on one platform in one country: metadata, tracked keywords with rank/popularity/difficulty, competitors, recent reviews. Defaults to the first platform and country.',
  inputSchema: { app_id: appId, store: store.optional(), country: country.optional(), review_limit: z.number().int().optional().describe('Recent reviews to include (default 15)') },
}, async ({ app_id, store, country, review_limit }) => text(contextText(buildContext(app_id, { store, country: country?.toLowerCase() }, {
  reviews: { max: review_limit ?? 15, chars: 220, budget: 6000 },
}))));

server.registerTool('keyword_rank_history', {
  description: 'Rank history as [date, rank] pairs (default 30 days; rank null = not in results) and the current top 10 for one tracked keyword.',
  inputSchema: { app_id: appId, term: z.string(), country, store: store.optional(), days: z.number().int().optional() },
}, async ({ app_id, term, country, store, days }) => {
  const kw = q.findKeyword(app_id, country.toLowerCase(), term.toLowerCase().trim());
  if (!kw) return text(`"${term}" is not tracked in ${country.toUpperCase()} for app ${app_id}`);
  const { listing } = pickScope(app_id, { store, country: kw.country });
  const top = q.latestRanking(kw.id, listing.id);
  return text({ term: kw.term, store: listing.store, country: kw.country, history: q.rankHistory(kw.id, listing.id, days ?? 30).map((h) => [h.checked_at.slice(0, 10), h.rank]),
    current_top_10: JSON.parse(top?.top_apps || '[]').map((a) => ({ name: a.name, ratings: a.ratingCount, rating: a.rating })) });
});

server.registerTool('performance', {
  description: 'New users and activity (Firebase) and/or ad revenue (AdMob) for one listing in one country, next to its keywords in the top 10: totals, previous period, daily rows, countries (tracked or not), listing changes, and a projection (next 28 days and this month, assuming things carry on; real totals land in low-high about 4 times in 5). Only the sources the user connected are present.',
  inputSchema: { app_id: appId, store: store.optional(), country: country.optional(), days: z.number().int().min(7).max(90).optional().describe('Default 28') },
}, async ({ app_id, store, country, days }) => {
  if (!google.status().connected) return text('Firebase / AdMob aren\'t connected. The user can connect them in the dashboard: any app → Performance tab.');
  const s = pickScope(app_id, { store, country: country?.toLowerCase() });
  const p = performance(s.listing, s.country, days ?? 28);
  if (!p.sources.length) return text(`No Firebase or AdMob numbers for ${s.app.name} on ${s.store} yet`);
  const cols = ['date', 'top10', ...(p.sources.includes('firebase') ? ['new_users', 'active_users'] : []), ...(p.sources.includes('admob') ? ['revenue', 'impressions'] : [])];
  const short = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]));
  return text({
    store: s.store, country: s.country, from: p.from, to: p.to, ...(p.sources.includes('admob') ? { currency: p.currency } : {}),
    totals: short(p.totals), previous_period: short(p.previous), changes: p.changes.map((c) => [c.date, c.label]),
    countries: p.countries.map(({ position, ...c }) => short(c)),
    projection: p.projection && Object.fromEntries(Object.entries(p.projection.figures).map(([k, f]) => [k, f.value == null ? 'not enough steady history yet'
      : { next_28d: short({ value: f.value, low: f.low, high: f.high }), ...(f.shift ? { recent_shift: f.shift } : {}), ...(f.month ? { month: short(f.month) } : {}) }])),
    daily: [cols, ...p.series.map((d) => cols.map((c) => (typeof d[c] === 'number' ? Math.round(d[c] * 100) / 100 : d[c])))],
  });
});

server.registerTool('search_store', {
  description: 'Live search of the App Store or Google Play for a term in a country, returning results in rank order.',
  inputSchema: { store, term: z.string(), country: country.optional(), limit: z.number().int().optional() },
}, async ({ store, term, country, limit }) => text((await tracker.storeApi(store).search(term, tracker.normCountry(country || 'us')))
  .slice(0, limit ?? 25).map(({ icon, ...a }, i) => ({ rank: i + 1, ...a }))));

server.registerTool('add_keywords', {
  description: "Track keywords for an app in the given countries (default: all of the app's countries) and check their rank on every platform.",
  inputSchema: { app_id: appId, terms: z.array(z.string()), countries: z.array(z.string()).optional() },
}, async ({ app_id, terms, countries }) => text({ added: (await tracker.addKeywords(app_id, terms, countries)).length }));

server.registerTool('remove_keyword', {
  description: 'Stop tracking a keyword in one country (deletes its history).',
  inputSchema: { app_id: appId, term: z.string(), country },
}, async ({ app_id, term, country }) => {
  const kw = q.findKeyword(app_id, country.toLowerCase(), term.toLowerCase().trim());
  if (!kw) return text('Not tracked');
  q.deleteKeyword(kw.id);
  return text(`Removed "${kw.term}" (${kw.country.toUpperCase()})`);
});

server.registerTool('add_app', {
  description: 'Track a new app from its App Store and/or Google Play links (or iOS id / Android package), in one or more countries.',
  inputSchema: { links: z.array(z.string()).describe('One per platform'), countries: z.array(z.string()).optional(), name: z.string().optional() },
}, async ({ links, countries, name }) => text(summary((await tracker.createApp({ inputs: links, countries: countries ?? ['us'], name })).id)));

server.registerTool('add_platform', {
  description: "Add an app's listing on the other store (App Store or Google Play link).",
  inputSchema: { app_id: appId, link: z.string() },
}, async ({ app_id, link }) => text(summary((await tracker.addListing(app_id, link)).id)));

server.registerTool('add_country', {
  description: 'Start tracking an app in another country, optionally copying the keywords tracked in an existing country.',
  inputSchema: { app_id: appId, country, copy_keywords_from: z.string().optional() },
}, async ({ app_id, country, copy_keywords_from }) => text(summary((await tracker.addMarket(app_id, country, { copyKeywordsFrom: copy_keywords_from })).id)));

server.registerTool('add_competitor', {
  description: "Track a competitor app (App Store or Google Play link / id). It's compared on that platform in all of the app's countries.",
  inputSchema: { app_id: appId, link: z.string(), store: store.optional() },
}, async ({ app_id, link, store }) => text(await tracker.addCompetitor(app_id, { input: link, store })));

server.registerTool('listing_opportunities', {
  description: "For rewriting a store listing: the platform's field limits and policy rules, plus tracked keywords ranked by opportunity (status win = rank 1-3, push = 4-10, gap = 11+/unranked; higher score = more to gain).",
  inputSchema: { app_id: appId, store: store.optional(), country: country.optional() },
}, async ({ app_id, store, country }) => {
  const s = pickScope(app_id, { store, country: country?.toLowerCase() });
  const snap = q.latestListingSnapshot(s.listing.id, s.country) || {};
  return text({
    store: s.store, country: s.country,
    current: { title: snap.title, [s.store === 'ios' ? 'subtitle' : 'short_description']: snap.subtitle },
    fields: RULES[s.store].fields.map(({ key, limit, indexed }) => ({ key, limit, indexed })),
    rules: RULES[s.store].guidance,
    opportunities: tracker.keywordOpportunities(app_id, s.store, s.country).slice(0, 30),
  });
});

server.registerTool('check_listing', {
  description: 'Check proposed listing text against the platform limits and policy (length, claims like "best"/"free", emojis, caps, competitor names). Pass only the fields you want checked.',
  inputSchema: {
    app_id: appId, store,
    fields: z.object({ title: z.string().optional(), subtitle: z.string().optional(), keywords: z.string().optional(), promotional_text: z.string().optional(), short_description: z.string().optional(), description: z.string().optional() }),
  },
}, async ({ app_id, store, fields }) => text(checkListing(store, fields, { competitorNames: q.competitors(app_id, store).map((c) => c.name) })
  .map(({ key, count, limit, issues }) => ({ key, count, limit, issues }))));

server.registerTool('keyword_ideas', {
  description: 'Untracked keyword ideas from your own title/subtitle/description, store autocomplete and competitor titles/subtitles, for one platform and country. Long-tail picks are flagged niche.',
  inputSchema: { app_id: appId, store: store.optional(), country: country.optional() },
}, async ({ app_id, store, country }) => {
  const s = pickScope(app_id, { store, country: country?.toLowerCase() });
  return text(await tracker.keywordIdeas(app_id, s.store, s.country));
});

server.registerTool('refresh', {
  description: 'Re-fetch metadata, keyword ranks and reviews now (one app, or all if app_id omitted). Can take several minutes.',
  inputSchema: { app_id: appId.optional() },
}, async ({ app_id }) => text(await tracker.refreshAll({ onlyAppId: app_id })));

await server.connect(new StdioServerTransport());
