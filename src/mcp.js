// MCP server: lets Claude Code / Claude Desktop read and drive your ASO data
// directly. Registered for Claude Code in .mcp.json; see README for Desktop.
// Talks over stdio, so nothing is exposed on the network.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { q } from './db.js';
import * as tracker from './tracker.js';
import { buildContext } from './ai.js';

const server = new McpServer({ name: 'aso-tracker', version: '1.0.0' });
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const appId = z.number().int().describe('App id from list_apps');

server.registerTool('list_apps', {
  description: 'List my tracked apps (id, store, country, name, rating, keyword and competitor counts).',
  inputSchema: {},
}, async () => text(q.listApps().map(({ id, store, store_id, country, name, rating, rating_count, version, keyword_count, competitor_count }) =>
  ({ id, store, store_id, country, name, rating, rating_count, version, keyword_count, competitor_count }))));

server.registerTool('get_app_overview', {
  description: 'Full ASO picture for one app: current metadata, tracked keywords with rank/popularity/difficulty, competitors and recent reviews.',
  inputSchema: { app_id: appId, review_limit: z.number().int().optional().describe('Recent reviews to include (default 40)') },
}, async ({ app_id, review_limit }) => text(buildContext(app_id, { reviews: review_limit ?? 40 })));

server.registerTool('keyword_rank_history', {
  description: 'Rank history for one tracked keyword of an app (rank null = not found in results checked).',
  inputSchema: { app_id: appId, term: z.string(), days: z.number().int().optional() },
}, async ({ app_id, term, days }) => {
  const kw = q.keywords(app_id).find((k) => k.term === term.toLowerCase().trim());
  if (!kw) return text(`"${term}" is not tracked for app ${app_id}`);
  const top = q.latestRanking(kw.id);
  return text({ term: kw.term, history: q.rankHistory(kw.id, days ?? 90), current_top_10: JSON.parse(top?.top_apps || '[]') });
});

server.registerTool('search_store', {
  description: 'Live search of the App Store (ios) or Google Play (android) for a term, returning results in rank order.',
  inputSchema: { store: z.enum(['ios', 'android']), term: z.string(), country: z.string().optional(), limit: z.number().int().optional() },
}, async ({ store, term, country, limit }) => text((await tracker.storeApi(store).search(term, (country || 'us').toLowerCase())).slice(0, limit ?? 25)));

server.registerTool('add_keywords', {
  description: 'Start tracking keywords for an app and check their current rank.',
  inputSchema: { app_id: appId, terms: z.array(z.string()) },
}, async ({ app_id, terms }) => {
  const ids = await tracker.addKeywords(app_id, terms);
  return text({ added: ids.length, keywords: q.keywords(app_id).filter((k) => ids.includes(k.id)).map(({ term, rank, difficulty }) => ({ term, rank, difficulty })) });
});

server.registerTool('remove_keyword', {
  description: 'Stop tracking a keyword for an app (deletes its history).',
  inputSchema: { app_id: appId, term: z.string() },
}, async ({ app_id, term }) => {
  const kw = q.keywords(app_id).find((k) => k.term === term.toLowerCase().trim());
  if (!kw) return text('Not tracked');
  q.deleteKeyword(kw.id);
  return text(`Removed "${kw.term}"`);
});

server.registerTool('add_app', {
  description: 'Track a new app (or a competitor of an existing app) from an App Store/Play URL, iOS id or Android package name.',
  inputSchema: { input: z.string(), country: z.string().optional(), competitor_of: z.number().int().optional() },
}, async ({ input, country, competitor_of }) => text(await tracker.addApp({ input, country, competitorOf: competitor_of ?? null })));

server.registerTool('keyword_ideas', {
  description: 'Untracked keyword ideas from store autocomplete and competitor titles/subtitles.',
  inputSchema: { app_id: appId },
}, async ({ app_id }) => text(await tracker.keywordIdeas(app_id)));

server.registerTool('refresh', {
  description: 'Re-fetch metadata, keyword ranks and reviews now (one app, or all if app_id omitted). Can take a few minutes.',
  inputSchema: { app_id: appId.optional() },
}, async ({ app_id }) => text(await tracker.refreshAll({ onlyAppId: app_id })));

await server.connect(new StdioServerTransport());
