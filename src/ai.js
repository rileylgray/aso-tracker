// "Your own Claude": two ways to connect, chosen automatically.
//
//  1. Anthropic API (pay-as-you-go)   → set ANTHROPIC_API_KEY in .env
//  2. Claude Code CLI (your Claude subscription) → have `claude` installed and
//     logged in. Used when no API key is set. No key ever touches this repo.
//
// Force one with ASO_AI_PROVIDER=api|cli.
import { spawn, spawnSync } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { q } from './db.js';

const MODEL = process.env.ASO_CLAUDE_MODEL || 'claude-opus-5-5';
const CLI_BIN = process.env.ASO_CLAUDE_CLI || 'claude';

let cliAvailable;
function hasCli() {
  if (cliAvailable === undefined) {
    const r = spawnSync(CLI_BIN, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
    cliAvailable = r.status === 0;
  }
  return cliAvailable;
}

export function provider() {
  const forced = (process.env.ASO_AI_PROVIDER || '').toLowerCase();
  if (forced === 'api' || forced === 'cli') return forced;
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return 'api';
  if (hasCli()) return 'cli';
  return 'none';
}

export function aiStatus() {
  const p = provider();
  return {
    provider: p,
    model: p === 'api' ? MODEL : p === 'cli' ? (process.env.ASO_CLAUDE_CLI_MODEL || 'Claude Code default') : null,
    help: p === 'none'
      ? 'No Claude connection found. Either install Claude Code and run `claude` once to log in, or put ANTHROPIC_API_KEY in .env, then restart.'
      : null,
  };
}

let client;
async function callApi({ system, prompt, schema }) {
  client ??= new Anthropic();
  const res = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    // If a safety classifier declines, the API retries on a fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: {
      effort: process.env.ASO_CLAUDE_EFFORT || 'medium',
      ...(schema ? { format: { type: 'json_schema', schema } } : {}),
    },
    system,
    messages: [{ role: 'user', content: prompt }],
  });
  if (res.stop_reason === 'refusal') {
    throw new Error(`Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`);
  }
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  if (res.stop_reason === 'max_tokens') throw new Error('Claude hit the output limit; try a narrower question.');
  return text;
}

function callCli({ system, prompt, schema }) {
  const fullPrompt = schema
    ? `${prompt}\n\nRespond with ONLY a JSON object matching this JSON Schema, no prose, no code fences:\n${JSON.stringify(schema)}`
    : prompt;
  const args = ['-p', '--output-format', 'text', '--system-prompt', system, '--tools', ''];
  if (process.env.ASO_CLAUDE_CLI_MODEL) args.push('--model', process.env.ASO_CLAUDE_CLI_MODEL);
  return new Promise((resolve, reject) => {
    const child = spawn(CLI_BIN, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude Code CLI timed out after 5 minutes')); }, 5 * 60e3);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Couldn't run "${CLI_BIN}": ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`Claude Code CLI exited with ${code}: ${(err || out).trim().slice(0, 500)}`));
      resolve(out.trim());
    });
    child.stdin.end(fullPrompt);
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
  if (m) { try { return JSON.parse(m[1]); } catch {} }
  throw new Error('Claude returned something that was not valid JSON');
}

export async function ask({ system, prompt, schema }) {
  const p = provider();
  if (p === 'none') throw new Error(aiStatus().help);
  const text = p === 'api' ? await callApi({ system, prompt, schema }) : await callCli({ system, prompt, schema });
  return schema ? parseJson(text) : text;
}

// ---- context + tasks -------------------------------------------------------

const SYSTEM = `You are an expert App Store Optimization (ASO) consultant for indie mobile developers.
You give specific, actionable advice grounded in the data you're given: current metadata, tracked keywords with
their rank (1 = top; null = not in the results checked), popularity (0-100, estimated from store autocomplete;
higher = more searched) and difficulty (0-100, from how entrenched the top 10 results are), competitors, and reviews.
Know the platform rules: iOS title 30 chars, subtitle 30 chars, hidden keyword field 100 chars (comma separated,
no spaces needed, don't repeat words already in title/subtitle, singular forms are usually enough). Google Play
title 30 chars, short description 80 chars, and the full description (4000 chars) is indexed for search.
Prefer keywords with a good popularity-to-difficulty ratio that are relevant to what the app actually does.
Never invent numbers that aren't in the data. Be concise.`;

/** Resolve which listing + country Claude should look at (defaults: first platform, first country). */
export function pickScope(appId, { store, country } = {}) {
  const app = q.getApp(appId);
  if (!app) throw new Error('App not found');
  const listings = q.listings(appId);
  const markets = q.markets(appId);
  const listing = listings.find((l) => l.store === store) || listings[0];
  const c = markets.includes(country) ? country : markets[0];
  if (!listing || !c) throw new Error('This app has no platform or country yet');
  return { app, listing, store: listing.store, country: c, listings, markets };
}

export function buildContext(appId, scope = {}, { reviews = 40 } = {}) {
  const { app, listing, store, country, listings, markets } = pickScope(appId, scope);
  const snap = q.latestListingSnapshot(listing.id, country) || {};
  const kws = q.keywords(appId, country, listing.id, store).map((k) => ({
    term: k.term, rank: k.rank, rank_7_days_ago: k.rank_7d, popularity: k.popularity, difficulty: k.difficulty,
  }));
  const comps = q.competitors(appId, store, country).map((c) => ({
    name: c.title || c.name, subtitle_or_short_description: c.subtitle, rating: c.rating, ratings: c.rating_count, installs: c.installs,
  }));
  const revs = q.reviews(listing.id, country, reviews).map((r) => ({ rating: r.rating, title: r.title, text: r.body?.slice(0, 600), version: r.version, date: r.reviewed_at?.slice(0, 10) }));
  return {
    app: {
      name: app.name,
      store: store === 'ios' ? 'Apple App Store' : 'Google Play',
      country: country.toUpperCase(),
      also_tracked: { platforms: listings.map((l) => l.store), countries: markets.map((m) => m.toUpperCase()) },
      title: snap.title || listing.name,
      [store === 'ios' ? 'subtitle' : 'short_description']: snap.subtitle,
      description: snap.description?.slice(0, 4000),
      category: snap.genre,
      rating: snap.rating, ratings: snap.rating_count, installs: snap.installs, version: snap.version,
    },
    tracked_keywords: kws,
    competitors: comps,
    recent_reviews: revs,
  };
}

const ctxBlock = (ctx) => `<aso_data>\n${JSON.stringify(ctx, null, 1)}\n</aso_data>`;

const KEYWORD_SCHEMA = {
  type: 'object',
  properties: {
    keywords: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          term: { type: 'string' },
          reason: { type: 'string' },
          priority: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['term', 'reason', 'priority'],
        additionalProperties: false,
      },
    },
  },
  required: ['keywords'],
  additionalProperties: false,
};

const scopeOf = (ctx) => ({ store: ctx.app.store.includes('Apple') ? 'ios' : 'android', country: ctx.app.country.toLowerCase() });

export const tasks = {
  async keywords(appId, scope) {
    const ctx = buildContext(appId, scope, { reviews: 25 });
    const prompt = `${ctxBlock(ctx)}

Suggest 20 NEW keywords (not already tracked) this app should track and target in ${ctx.app.country} on ${ctx.app.store}.
Write them in the language people search in for that country. Mix short head terms and long-tail phrases real
users would type. Use the words in reviews and competitors' metadata as signals. Lowercase, 1-4 words each.`;
    const out = await ask({ system: SYSTEM, prompt, schema: KEYWORD_SCHEMA });
    q.insertAiRun(appId, scopeOf(ctx), 'keywords', null, JSON.stringify(out), provider());
    return out;
  },

  async metadata(appId, scope) {
    const ctx = buildContext(appId, scope, { reviews: 25 });
    const ios = ctx.app.store.includes('Apple');
    const prompt = `${ctxBlock(ctx)}

Rewrite this app's ${ctx.app.store} metadata for ${ctx.app.country} to rank better for the keywords that matter most.
Give ${ios ? '3 options for title (≤30 chars) + subtitle (≤30 chars), and one 100-char keyword field' : '3 options for title (≤30 chars) + short description (≤80 chars), and a list of phrases to work into the full description'}.
Show the character count next to each line. Then briefly explain which tracked keywords each option targets and why,
and list any tracked keywords that are a waste of space. Use Markdown.`;
    const out = await ask({ system: SYSTEM, prompt });
    q.insertAiRun(appId, scopeOf(ctx), 'metadata', null, out, provider());
    return out;
  },

  async reviews(appId, scope) {
    const ctx = buildContext(appId, scope, { reviews: 150 });
    if (!ctx.recent_reviews.length) throw new Error(`No ${ctx.app.store} reviews stored yet for ${ctx.app.country}. Run a refresh first, or pick another country/platform.`);
    const prompt = `${ctxBlock(ctx)}

Analyse the recent reviews. Use Markdown with these sections: Overall sentiment (one line), Top complaints
(ranked, with how many reviews mention each and one short quote), What people love, Feature requests,
Keyword ideas from the words reviewers use, and 3 concrete next actions.`;
    const out = await ask({ system: SYSTEM, prompt });
    q.insertAiRun(appId, scopeOf(ctx), 'reviews', null, out, provider());
    return out;
  },

  async ask(appId, scope, question) {
    if (!question?.trim()) throw new Error('Ask a question');
    const ctx = buildContext(appId, scope);
    const prompt = `${ctxBlock(ctx)}\n\nQuestion: ${question}\n\nAnswer in Markdown.`;
    const out = await ask({ system: SYSTEM, prompt });
    q.insertAiRun(appId, scopeOf(ctx), 'ask', question, out, provider());
    return out;
  },
};
