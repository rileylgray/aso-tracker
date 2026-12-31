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
import { keywordOpportunities } from './tracker.js';
import { bothStores, performanceLine, projectionData, projectionTable, projectionAsk, buildProjection, projectionQuestionData, projectionQuestionTable } from './performance.js';
import { RULES, normalizeKeywordField, fitText, checkListing } from './listing.js';

const MODEL = process.env.ASO_CLAUDE_MODEL || 'claude-opus-5-5';
const CLI_BIN = process.env.ASO_CLAUDE_CLI || 'claude';
const CACHE_HOURS = Number(process.env.ASO_AI_CACHE_HOURS ?? 24);

let cliAvailable;
let cliShell = false; // only for npm's claude.cmd on Windows, which can't be started without one
function hasCli() {
  if (cliAvailable === undefined) {
    cliAvailable = spawnSync(CLI_BIN, ['--version'], { encoding: 'utf8' }).status === 0;
    if (!cliAvailable && process.platform === 'win32') cliAvailable = cliShell = spawnSync(`"${CLI_BIN}" --version`, { encoding: 'utf8', shell: true }).status === 0;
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
  hasCli(); // finds out whether a shell is needed
  // A Windows shell cuts the command off at the first line break, so there the system prompt goes in with the prompt.
  const args = [
    '-p', '--output-format', 'json', '--system-prompt', cliShell ? 'Follow the instructions in the message.' : system,
    '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--disable-slash-commands',
    '--no-session-persistence', '--effort', effort,
  ];
  if (process.env.ASO_CLAUDE_CLI_MODEL) args.push('--model', process.env.ASO_CLAUDE_CLI_MODEL);
  return new Promise((resolve, reject) => {
    const opts = { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] };
    const child = cliShell ? spawn([CLI_BIN, ...args].map((a) => `"${a}"`).join(' '), { ...opts, shell: true }) : spawn(CLI_BIN, args, opts);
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
    child.stdin.end(cliShell ? `${system}\n\n${fullPrompt}` : fullPrompt);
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
Data notes: rank 1 = top, "-" = not in the results checked; pop = search popularity 0-100 and diff = ranking difficulty 0-100 for this app vs the current top 10 (both estimates).
Platform rules: iOS title 30, subtitle 30, keyword field 100 chars (comma-separated, no repeats of title/subtitle words). Google Play title 30, short description 80; the full description is indexed.
Favour relevant keywords with high pop and low diff. Be concise: no preamble, no recap.`;

/** Resolve which listing + country Claude should look at (defaults: first platform, first country). `all`: store and country can be 'all' too. */
export function pickScope(appId, { store, country } = {}, all = false) {
  const app = q.getApp(appId);
  if (!app) throw new Error('App not found');
  const listings = q.listings(appId);
  const markets = q.markets(appId);
  const listing = all && store === 'all' && listings.length > 1 ? bothStores(listings) : listings.find((l) => l.store === store) || listings[0];
  const c = markets.includes(country) || (all && country === 'all' && markets.length) ? country : markets[0];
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
  const p = { description: 800, keywords: true, competitors: true, reviews: { max: 15, chars: 220, budget: 3000 }, performance: true, ...parts };
  const { app, listing, store, country, listings, markets } = pickScope(appId, scope, p.all);
  // With both stores or all countries: the first one's name and category, and the best-ranked keywords of them all.
  const both = store === 'all', all = country === 'all', first = both ? listings[0] : listing;
  const snap = q.latestListingSnapshot(first.id, all ? markets[0] : country) || {};
  const ctx = {
    app: {
      name: app.name,
      store: both ? 'App Store + Google Play' : store === 'ios' ? 'App Store' : 'Google Play',
      country: all ? 'all countries' : country.toUpperCase(),
      other_platforms: listings.filter((l) => !both && l.store !== store).map((l) => l.store).join(', ') || undefined,
      other_countries: markets.filter((m) => m !== country).map((m) => m.toUpperCase()).join(', ') || undefined,
      title: snap.title || first.name,
      [first.store === 'ios' ? 'subtitle' : 'short_description']: snap.subtitle || undefined,
      description: p.description ? squash(snap.description, p.description) || undefined : undefined,
      category: snap.genre || undefined,
      rating: snap.rating != null && !both && !all ? Number(snap.rating.toFixed(2)) : undefined,
      ratings: both || all ? undefined : snap.rating_count ?? undefined,
      installs: both || all ? undefined : snap.installs || undefined,
    },
  };
  if (p.performance) ctx.performance = performanceLine(listing, country);
  if (p.keywords) {
    const list = (both ? listings : [listing]).flatMap((l) => (all ? markets : [country]).flatMap((m) => q.keywords(appId, m, l.id, l.store)
      .map((k) => ({ ...k, where: [all && m.toUpperCase(), both && (l.store === 'ios' ? 'iOS' : 'Android')].filter(Boolean).join(', ') }))));
    if (both || all) list.sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999)).splice(30);
    ctx.keywords = list.map((k) => ({
      term: k.where ? `${k.term} (${k.where})` : k.term, rank: k.rank, rank_7d: k.rank_7d_at ? k.rank_7d : undefined, pop: k.popularity ?? undefined, diff: k.difficulty ?? undefined,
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
  if (ctx.performance) lines.push(ctx.performance);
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

/** One line placing the app's size (rating count) against its tracked competitors, for keyword ambition. */
export function appSizeLine(ctx) {
  const n = ctx.app.ratings;
  const tier = n == null ? 'unknown size' : n < 100 ? 'new/tiny app' : n < 1000 ? 'small app' : n < 10000 ? 'mid-size app' : n < 100000 ? 'large app' : 'very large app';
  const comp = (ctx.competitors || []).map((c) => c.ratings).filter((r) => r != null).sort((a, b) => a - b);
  const median = comp.length ? comp[Math.floor(comp.length / 2)] : null;
  return `APP SIZE: ${tier}${n != null ? ` (${n} ratings)` : ''}${median != null ? `; tracked competitors' median ${median} ratings` : ''}.`;
}

function projectionSchema(keys) {
  const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const figure = object(Object.fromEntries(['week1', 'week2', 'week3', 'week4', 'low', 'high'].map((k) => [k, { type: 'number' }])));
  return object({ why: { type: 'string' }, watch: { type: 'array', items: { type: 'string' } }, figures: object(Object.fromEntries(keys.map((k) => [k, figure]))) });
}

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
          competition: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
        required: ['term', 'reason', 'priority', 'competition'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string' },
    avoid: {
      type: 'array',
      items: {
        type: 'object',
        properties: { term: { type: 'string' }, reason: { type: 'string' } },
        required: ['term', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'keywords', 'avoid'],
  additionalProperties: false,
};

// What each task sends, how hard Claude thinks, and the output ceiling.
// Effort is the biggest lever on output (thinking) tokens: creative/analytical
// tasks get "medium", summarising and Q&A get "low".
const TASKS = {
  keywords: {
    effort: 'medium', maxTokens: 8000, schema: KEYWORD_SCHEMA,
    parts: { description: 1200, performance: false, reviews: { max: 12, chars: 160, budget: 1600 } },
    prompt: (c) => `${appSizeLine(c)}
Suggest 20 NEW keywords (not in KEYWORDS) to target on ${c.app.store} ${c.app.country}, in the language people there search in.
Match ambition to the app's size: a small app can't outrank apps with 10-100x its ratings, so favour specific long-tail phrases and niches
the big apps ignore; only a large app should get mostly head terms. Calibrate with KEYWORDS: where it already ranks (and those diffs) shows what it can win.
Use review and competitor wording as signals. Lowercase, 1-4 words.
competition: how strong the apps ranking for the term likely are (high = big established apps). priority: worth targeting for THIS app now,
weighing demand against competition for its size (a high-competition head term is low priority for a small app).
summary: 2-3 sentences on the strategy behind this list (what kind of terms and why, given the app's size and competition).
avoid: 3-6 tempting terms you deliberately left out (obvious head terms, competitor brands, off-topic), not ones in KEYWORDS.
Keep each reason under 12 words.`,
  },
  rewrite: {
    effort: 'medium', maxTokens: 10000,
    schema: (store, opts) => rewriteSchema(store, opts),
    // Keywords go in as the scored opportunity table instead of the plain list.
    parts: (store) => ({ description: store === 'android' ? 3500 : 1500, keywords: false, performance: false, reviews: { max: 6, chars: 140, budget: 700 } }),
    extra: (s) => opportunityTable(keywordOpportunities(s.app.id, s.store, s.country)),
    prompt: (c, _q, opts) => {
      const ios = c.app.store === 'App Store';
      return `${RULES[ios ? 'ios' : 'android'].guidance}

Write a complete, ready-to-paste ${c.app.store} listing for ${c.app.country}, in the language people there search in.
- Keep "win" keywords. Put the highest-score "push" and "gap" opportunities into the most heavily weighted fields (name > ${ios ? 'subtitle > keywords' : 'short description > full description'}).
- Stay truthful to what the app does (see DESCRIPTION) and keep the brand name. It must read naturally to a person.
- Count characters: every field must be within its limit.${ios && !opts.includeDescription ? '\n- Skip the description.' : ''}
targets: each keyword you used and the field it's in. alternatives: 2 other ${ios ? 'name + subtitle' : 'name + short description'} pairs. notes: at most 2 sentences on trade-offs.`;
    },
    post: postRewrite,
  },
  reviews: {
    effort: 'low', maxTokens: 6000,
    parts: { description: 0, competitors: false, performance: false, reviews: { max: 120, chars: 280, budget: 14000, lowFirst: true } },
    prompt: () => `Analyse REVIEWS (1-3★ are listed first). Markdown bullets under these headings: Sentiment (one line), Top complaints
(ranked, with count and a short quote), What people love, Feature requests, Keyword ideas from reviewers' words, 3 next actions. Under 300 words.`,
  },
  projection: {
    effort: 'medium', maxTokens: 8000,
    parts: { all: true, description: 0, competitors: false, performance: false, reviews: false },
    load: (s) => projectionData(s.listing, s.country),
    schema: (_store, _opts, data) => projectionSchema(data.ready),
    extra: (_s, data) => projectionTable(data),
    prompt: (_c, _q, _opts, data) => {
      const { from, until, figures } = projectionAsk(data);
      return `Project the next 28 days (${from} to ${until}) of: ${figures}.
week1-week4: that week's number in the unit shown. low, high: the range the whole 28 days (same unit) should land in about 4 times in 5.
SIMPLE CALCULATION extends the recent level, weekday pattern and trend; its range is how far off it was on this app's own past.
Start from it and move away only for a reason in the data: a recent jump that is holding or fading, keyword ranks moving, a listing change,
users driving ad revenue. You may also allow for well-known yearly patterns (e.g. ad prices drop in January). Only narrow its range with good reason.
The last 3 days can still rise as Google completes them, so don't read a dip there as a drop.
why: 2-3 short plain sentences to the app's owner on what drives this projection, with the numbers behind it. Don't mention the calculation or these tables.
watch: 2-3 things that could push it up or down, under 14 words each.`;
    },
    post: (out, { data }) => buildProjection(data, out),
  },
  projection_ask: {
    effort: 'low', maxTokens: 4000,
    parts: { all: true, description: 0, competitors: false, performance: false, reviews: false },
    load: (s, question) => projectionQuestionData(s.listing, s.country, question),
    extra: (_s, data) => projectionQuestionTable(data),
    prompt: (_c, question) => `Question about the PROJECTION: ${question}
Answer the app's owner directly in plain Markdown without headings, under 150 words, with the numbers behind it. Keep the projection as it is; for a
"what if", give a rough effect and say it's rough. If this data can't answer it, say so; only name another report or tool if you're sure it shows that.
Don't mention the calculation or these tables.`,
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
async function run(task, appId, scope, { question, force = false, options = {} } = {}) {
  const p = provider();
  if (p === 'none') throw new Error(aiStatus().help);
  const def = TASKS[task];
  const s = pickScope(appId, scope, def.parts.all);
  const parts = typeof def.parts === 'function' ? def.parts(s.store) : def.parts;
  const ctx = buildContext(appId, { store: s.store, country: s.country }, parts);
  if (task === 'reviews' && !ctx.reviews?.length) {
    throw new Error(`No ${ctx.app.store} reviews stored yet for ${ctx.app.country}. Run a refresh first, or pick another country/platform.`);
  }
  const data = def.load?.(s, question);
  const schema = typeof def.schema === 'function' ? def.schema(s.store, options, data) : def.schema;
  const extra = def.extra ? `\n\n${def.extra(s, data)}` : '';
  const prompt = `<aso_data>\n${contextText(ctx)}${extra}\n</aso_data>\n\n${def.prompt(ctx, question, options, data)}`;
  const effort = effortFor(task);
  const model = p === 'api' ? MODEL : `cli:${process.env.ASO_CLAUDE_CLI_MODEL || 'default'}`;
  const hash = createHash('sha256').update(JSON.stringify([task, model, effort, SYSTEM, prompt])).digest('hex');
  const where = { store: s.store, country: s.country };

  if (!force && CACHE_HOURS > 0) {
    const hit = q.cachedAiRun(appId, hash, CACHE_HOURS);
    if (hit) return { result: schema ? JSON.parse(hit.output) : hit.output, cached: true, run: hit };
  }
  const call = (args) => (p === 'api' ? callApi({ system: SYSTEM, ...args }) : callCli({ system: SYSTEM, ...args }));
  const res = await call({ prompt, schema, effort, maxTokens: def.maxTokens });
  let result = schema ? parseJson(res.text) : res.text;
  const usage = { ...res.usage };
  if (def.post) {
    result = await def.post(result, { scope: s, ctx, options, call, usage, data });
  }
  const output = schema ? JSON.stringify(result) : result;
  const id = q.insertAiRun(appId, where, task, question ?? null, output, p, { hash, ...usage });
  return { result, cached: false, run: q.getAiRun(id) };
}

// ---- listing rewrite ---------------------------------------------------------------

function opportunityTable(opps) {
  if (!opps.length) return 'KEYWORD OPPORTUNITIES: none tracked yet. Infer the best keywords from the description, competitors and reviews.';
  const v = (x) => (x == null ? '-' : x);
  return `KEYWORD OPPORTUNITIES, best first (term|rank|pop|diff|status|score):\n${opps.slice(0, 30)
    .map((o) => `${o.term}|${v(o.rank)}|${v(o.pop)}|${v(o.diff)}|${o.status}|${o.score}`).join('\n')}`;
}

function rewriteSchema(store, { includeDescription } = {}) {
  const fields = RULES[store].fields.filter((f) => !(f.optional && !includeDescription)).map((f) => f.key);
  const str = { type: 'string' };
  const pairKeys = store === 'ios' ? ['title', 'subtitle'] : ['title', 'short_description'];
  return {
    type: 'object',
    properties: {
      ...Object.fromEntries(fields.map((k) => [k, str])),
      targets: { type: 'array', items: { type: 'object', properties: { term: str, field: str }, required: ['term', 'field'], additionalProperties: false } },
      alternatives: { type: 'array', items: { type: 'object', properties: Object.fromEntries(pairKeys.map((k) => [k, str])), required: pairKeys, additionalProperties: false } },
      notes: str,
    },
    required: [...fields, 'targets', 'alternatives', 'notes'],
    additionalProperties: false,
  };
}

/**
 * Make the rewrite paste-ready: fix what code can fix (keyword field, long
 * description), ask Claude once, cheaply, to shorten any short field that's
 * over its limit, then attach per-field checks.
 */
async function postRewrite(out, { scope, options, call, usage }) {
  const { app, store, listing, country } = scope;
  const rules = RULES[store];
  const limit = Object.fromEntries(rules.fields.map((f) => [f.key, f.limit]));
  const fixes = [];

  const shortKeys = store === 'ios' ? ['title', 'subtitle'] : ['title', 'short_description'];
  const over = shortKeys.filter((k) => out[k] && out[k].length > limit[k]);
  if (over.length) {
    const ask = over.map((k) => `${k} (max ${limit[k]}, now ${out[k].length}): ${out[k]}`).join('\n');
    const schema = { type: 'object', properties: Object.fromEntries(over.map((k) => [k, { type: 'string' }])), required: over, additionalProperties: false };
    try {
      const r = await call({
        prompt: `Shorten each field to fit its character limit. Keep the same keywords and meaning, and keep the brand name.\n${ask}`,
        schema, effort: 'low', maxTokens: 2000,
      });
      usage.input += r.usage.input;
      usage.output += r.usage.output;
      const fixed = parseJson(r.text);
      for (const k of over) {
        if (fixed[k] && fixed[k].length <= limit[k]) { out[k] = fixed[k]; fixes.push(`Shortened the ${k.replace('_', ' ')} to fit ${limit[k]} characters.`); }
      }
    } catch { /* leave as-is; the check below flags it */ }
  }

  if (store === 'ios' && out.keywords != null) {
    const k = normalizeKeywordField(out.keywords, { title: out.title, subtitle: out.subtitle, appName: app.name, limit: 100 });
    if (k.removed.length) fixes.push(`Removed from keywords because they're already in the name/subtitle: ${k.removed.join(', ')}.`);
    if (k.dropped.length) fixes.push(`Dropped to fit 100 characters: ${k.dropped.join(', ')}.`);
    out.keywords = k.value;
  }
  for (const key of ['promotional_text', 'description']) {
    if (out[key] && out[key].length > limit[key]) { out[key] = fitText(out[key], limit[key]); fixes.push(`Trimmed the ${key.replace('_', ' ')} to ${limit[key]} characters.`); }
  }

  const snap = q.latestListingSnapshot(listing.id, country) || {};
  const current = { title: snap.title, subtitle: snap.subtitle, short_description: snap.subtitle, description: snap.description };
  const competitorNames = q.competitors(app.id, store, country).map((c) => c.title || c.name);
  const targets = (out.targets || []).map((t) => t.term);
  const fields = checkListing(store, out, { current, competitorNames, targets });
  const alternatives = (out.alternatives || []).map((a) => checkListing(store, a, { competitorNames }));
  return {
    store, country, where: rules.where, fields, alternatives, targets: out.targets || [], notes: out.notes || '', fixes,
    opportunities: keywordOpportunities(app.id, store, country).slice(0, 12), include_description: !!options.includeDescription,
  };
}

function askTask(task, appId, scope, opts) {
  if (!opts?.question?.trim()) throw new Error('Ask a question');
  return run(task, appId, scope, { ...opts, question: opts.question.trim() });
}

export const tasks = {
  keywords: (appId, scope, opts) => run('keywords', appId, scope, opts),
  rewrite: (appId, scope, opts) => run('rewrite', appId, scope, opts),
  reviews: (appId, scope, opts) => run('reviews', appId, scope, opts),
  projection: (appId, scope, opts) => run('projection', appId, scope, opts),
  ask: (appId, scope, opts) => askTask('ask', appId, scope, opts),
  projection_ask: (appId, scope, opts) => askTask('projection_ask', appId, scope, opts),
};
