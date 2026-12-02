// "Your own Claude": two ways to connect, chosen automatically.
//
//  1. Anthropic API (pay-as-you-go)   → set ANTHROPIC_API_KEY in .env
//  2. Claude Code CLI (your Claude subscription) → have `claude` installed and
//     logged in. Used when no API key is set. No key ever touches this repo.
//
// Force one with ASO_AI_PROVIDER=api|cli.
//
// Token budget: every task sends only the data it needs, in a compact text
// format, asks for short answers, uses the lowest effort that keeps quality,
// and reuses an earlier answer when its input hasn't changed. See README §5.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import Anthropic from '@anthropic-ai/sdk';
import { q } from './db.js';

const MODEL = process.env.ASO_CLAUDE_MODEL || 'claude-opus-5-5';
const CLI_BIN = process.env.ASO_CLAUDE_CLI || 'claude';
const CACHE_HOURS = Number(process.env.ASO_AI_CACHE_HOURS ?? 24);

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

const effortFor = (task) => process.env.ASO_CLAUDE_EFFORT || TASKS[task].effort;

let client;
async function callApi({ system, prompt, schema, effort, maxTokens }) {
  client ??= new Anthropic();
  const res = await client.beta.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    // If a safety classifier declines, the API retries on a fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
    system,
    messages: [{ role: 'user', content: prompt }],
  });
  if (res.stop_reason === 'refusal') {
    throw new Error(`Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`);
  }
  if (res.stop_reason === 'max_tokens') throw new Error('Claude hit the output limit; try a narrower question.');
  const u = res.usage || {};
  return {
    text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join(''),
    usage: { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 },
  };
}

// Claude Code adds its own context (CLAUDE.md files, MCP tool lists, skills,
// settings) to every call. Running from the temp dir with those switched off
// cuts ~4k input tokens per call.
function callCli({ system, prompt, schema, effort }) {
  const fullPrompt = schema
    ? `${prompt}\n\nReply with ONLY JSON matching this schema (no prose, no code fences): ${JSON.stringify(schema)}`
    : prompt;
  const args = [
    '-p', '--output-format', 'json', '--system-prompt', system,
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
    '--no-session-persistence', '--effort', effort,
  ];
  if (process.env.ASO_CLAUDE_CLI_MODEL) args.push('--model', process.env.ASO_CLAUDE_CLI_MODEL);
  return new Promise((resolve, reject) => {
    const child = spawn(CLI_BIN, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Claude Code CLI timed out after 5 minutes')); }, 5 * 60e3);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Couldn't run "${CLI_BIN}": ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let data;
      try { data = JSON.parse(out); } catch { data = null; }
      if (code !== 0 || !data || data.is_error) {
        return reject(new Error(`Claude Code CLI failed${code ? ` (exit ${code})` : ''}: ${(data?.result || err || out).toString().trim().slice(0, 500)}`));
      }
      const u = data.usage || {};
      resolve({
        text: String(data.result || '').trim(),
        usage: { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 },
      });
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

// ---- context ------------------------------------------------------------------

const SYSTEM = `You are an expert ASO consultant for indie app developers. Base advice only on the data given; never invent numbers.
Data notes: rank 1 = top, "-" = not in the results checked; pop = search popularity 0-100 and diff = ranking difficulty 0-100 (both estimates).
Platform rules: iOS title 30, subtitle 30, keyword field 100 chars (comma-separated, no repeats of title/subtitle words). Google Play title 30, short description 80; the full description is indexed.
Favour relevant keywords with high pop and low diff. Be concise: no preamble, no recap.`;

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

const squash = (s, max) => {
  if (!s) return '';
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * Pick reviews within a character budget: newest first, skipping empty and
 * duplicate texts. With `lowFirst`, 1-3★ reviews are taken before 4-5★ ones
 * because they carry most of the actionable signal.
 */
function pickReviews(listingId, country, { max, chars, budget, lowFirst = false }) {
  if (!max) return [];
  const all = q.reviews(listingId, country, 500);
  const seen = new Set();
  const pool = [];
  for (const r of all) {
    const body = squash([r.title, r.body].filter(Boolean).join(' – '), chars);
    const key = body.toLowerCase();
    if (body.length < 3 || seen.has(key)) continue;
    seen.add(key);
    pool.push({ rating: r.rating, version: r.version, text: body });
  }
  const ordered = lowFirst ? [...pool.filter((r) => r.rating <= 3), ...pool.filter((r) => r.rating > 3)] : pool;
  const out = [];
  let used = 0;
  for (const r of ordered) {
    if (out.length >= max || used + r.text.length > budget) break;
    out.push(r);
    used += r.text.length;
  }
  return out;
}

/**
 * Structured context for one listing in one country. `parts` controls how much
 * goes in; defaults suit a general question. Null/empty fields are dropped.
 */
export function buildContext(appId, scope = {}, parts = {}) {
  const p = { description: 800, keywords: true, competitors: true, reviews: { max: 15, chars: 220, budget: 3000 }, ...parts };
  const { app, listing, store, country, listings, markets } = pickScope(appId, scope);
  const snap = q.latestListingSnapshot(listing.id, country) || {};
  const ctx = {
    app: {
      name: app.name,
      store: store === 'ios' ? 'App Store' : 'Google Play',
      country: country.toUpperCase(),
      other_platforms: listings.filter((l) => l.store !== store).map((l) => l.store).join(', ') || undefined,
      other_countries: markets.filter((m) => m !== country).map((m) => m.toUpperCase()).join(', ') || undefined,
      title: snap.title || listing.name,
      [store === 'ios' ? 'subtitle' : 'short_description']: snap.subtitle || undefined,
      description: p.description ? squash(snap.description, p.description) || undefined : undefined,
      category: snap.genre || undefined,
      rating: snap.rating != null ? Number(snap.rating.toFixed(2)) : undefined,
      ratings: snap.rating_count ?? undefined,
      installs: snap.installs || undefined,
    },
  };
  if (p.keywords) {
    ctx.keywords = q.keywords(appId, country, listing.id, store).map((k) => ({
      term: k.term, rank: k.rank, rank_7d: k.rank_7d_at ? k.rank_7d : undefined, pop: k.popularity ?? undefined, diff: k.difficulty ?? undefined,
    }));
  }
  if (p.competitors) {
    ctx.competitors = q.competitors(appId, store, country).map((c) => ({
      name: c.title || c.name, subtitle: squash(c.subtitle, 90) || undefined, rating: c.rating != null ? Number(c.rating.toFixed(2)) : undefined, ratings: c.rating_count ?? undefined,
    }));
  }
  if (p.reviews) ctx.reviews = pickReviews(listing.id, country, p.reviews);
  return JSON.parse(JSON.stringify(ctx)); // drops undefined
}

/** Compact, table-style rendering of a context for prompts (far fewer tokens than JSON). */
export function contextText(ctx) {
  const a = ctx.app;
  const v = (x) => (x == null ? '-' : x);
  const lines = [`APP: ${a.name} | ${a.store} ${a.country}${a.category ? ` | ${a.category}` : ''}${a.rating != null ? ` | ★${a.rating} (${v(a.ratings)} ratings)` : ''}${a.installs ? ` | ${a.installs} installs` : ''}`];
  if (a.other_platforms || a.other_countries) lines.push(`ALSO TRACKED: ${[a.other_platforms, a.other_countries].filter(Boolean).join('; ')}`);
  lines.push(`TITLE: ${a.title}`);
  if (a.subtitle) lines.push(`SUBTITLE: ${a.subtitle}`);
  if (a.short_description) lines.push(`SHORT DESCRIPTION: ${a.short_description}`);
  if (a.description) lines.push(`DESCRIPTION: ${a.description}`);
  if (ctx.keywords) {
    lines.push(`\nKEYWORDS (term|rank|rank 7d ago|pop|diff):`);
    lines.push(...(ctx.keywords.length ? ctx.keywords.map((k) => `${k.term}|${v(k.rank)}|${v(k.rank_7d)}|${v(k.pop)}|${v(k.diff)}`) : ['(none tracked)']));
  }
  if (ctx.competitors?.length) {
    lines.push(`\nCOMPETITORS (name|subtitle|rating|ratings):`);
    lines.push(...ctx.competitors.map((c) => `${c.name}|${v(c.subtitle)}|${v(c.rating)}|${v(c.ratings)}`));
  }
  if (ctx.reviews?.length) {
    lines.push(`\nREVIEWS (stars|version|text):`);
    lines.push(...ctx.reviews.map((r) => `${r.rating}|${v(r.version)}|${r.text}`));
  }
  return lines.join('\n');
}

// ---- tasks --------------------------------------------------------------------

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

// What each task sends, how hard Claude thinks, and the output ceiling.
// Effort is the biggest lever on output (thinking) tokens: creative/analytical
// tasks get "medium", summarising and Q&A get "low".
const TASKS = {
  keywords: {
    effort: 'medium', maxTokens: 8000, schema: KEYWORD_SCHEMA,
    parts: { description: 1200, reviews: { max: 12, chars: 160, budget: 1600 } },
    prompt: (c) => `Suggest 20 NEW keywords (not in KEYWORDS) to target on ${c.app.store} ${c.app.country}, in the language people there search in.
Mix head terms and long-tail phrases real users type; use review and competitor wording as signals. Lowercase, 1-4 words.
Keep each reason under 12 words.`,
  },
  metadata: {
    effort: 'medium', maxTokens: 8000,
    parts: (store) => ({ description: store === 'android' ? 2500 : 1000, reviews: { max: 8, chars: 160, budget: 1000 } }),
    prompt: (c) => (c.app.store === 'App Store'
      ? `Write 3 options for title (≤30) + subtitle (≤30) and one keyword field (≤100), each with its character count.
Under each option, one line on which keywords it targets. Then list tracked keywords not worth the space. Markdown, under 250 words.`
      : `Write 3 options for title (≤30) + short description (≤80), each with its character count, and up to 8 phrases to work into the full description.
Under each option, one line on which keywords it targets. Then list tracked keywords not worth the space. Markdown, under 250 words.`),
  },
  reviews: {
    effort: 'low', maxTokens: 6000,
    parts: { description: 0, competitors: false, reviews: { max: 120, chars: 280, budget: 14000, lowFirst: true } },
    prompt: () => `Analyse REVIEWS (1-3★ are listed first). Markdown bullets under these headings: Sentiment (one line), Top complaints
(ranked, with count and a short quote), What people love, Feature requests, Keyword ideas from reviewers' words, 3 next actions. Under 300 words.`,
  },
  ask: {
    effort: 'low', maxTokens: 6000,
    parts: {},
    prompt: (c, question) => `Question: ${question}\nAnswer directly in Markdown, under 200 words unless the question needs more.`,
  },
};

/**
 * Run a task. Reuses the latest answer for the identical input (same data,
 * question, model and effort) from the last ASO_AI_CACHE_HOURS unless `force`.
 */
async function run(task, appId, scope, { question, force = false } = {}) {
  const p = provider();
  if (p === 'none') throw new Error(aiStatus().help);
  const def = TASKS[task];
  const s = pickScope(appId, scope);
  const parts = typeof def.parts === 'function' ? def.parts(s.store) : def.parts;
  const ctx = buildContext(appId, { store: s.store, country: s.country }, parts);
  if (task === 'reviews' && !ctx.reviews?.length) {
    throw new Error(`No ${ctx.app.store} reviews stored yet for ${ctx.app.country}. Run a refresh first, or pick another country/platform.`);
  }
  const prompt = `<aso_data>\n${contextText(ctx)}\n</aso_data>\n\n${def.prompt(ctx, question)}`;
  const effort = effortFor(task);
  const model = p === 'api' ? MODEL : `cli:${process.env.ASO_CLAUDE_CLI_MODEL || 'default'}`;
  const hash = createHash('sha256').update(JSON.stringify([task, model, effort, SYSTEM, prompt])).digest('hex');
  const where = { store: s.store, country: s.country };

  if (!force && CACHE_HOURS > 0) {
    const hit = q.cachedAiRun(appId, hash, CACHE_HOURS);
    if (hit) return { result: task === 'keywords' ? JSON.parse(hit.output) : hit.output, cached: true, run: hit };
  }
  const res = p === 'api'
    ? await callApi({ system: SYSTEM, prompt, schema: def.schema, effort, maxTokens: def.maxTokens })
    : await callCli({ system: SYSTEM, prompt, schema: def.schema, effort });
  const result = def.schema ? parseJson(res.text) : res.text;
  const output = def.schema ? JSON.stringify(result) : result;
  const id = q.insertAiRun(appId, where, task, question ?? null, output, p, { hash, ...res.usage });
  return { result, cached: false, run: q.getAiRun(id) };
}

export const tasks = {
  keywords: (appId, scope, opts) => run('keywords', appId, scope, opts),
  metadata: (appId, scope, opts) => run('metadata', appId, scope, opts),
  reviews: (appId, scope, opts) => run('reviews', appId, scope, opts),
  ask: (appId, scope, opts) => {
    if (!opts?.question?.trim()) throw new Error('Ask a question');
    return run('ask', appId, scope, opts);
  },
};
