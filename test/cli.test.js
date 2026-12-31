// The Claude Code login: what the `claude` command receives, using a stand-in for it. No Claude, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aso cli-')); // a space, like many Windows user folders
const script = path.join(tmp, 'claude.mjs');
const got = path.join(tmp, 'got.json');
fs.writeFileSync(script, `#!${process.execPath}
import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') process.exit(0);
let stdin = '';
process.stdin.on('data', (d) => { stdin += d; }).on('end', () => {
  fs.writeFileSync(${JSON.stringify(got)}, JSON.stringify({ args, stdin }));
  console.log(JSON.stringify({ result: 'Fine.', usage: { input_tokens: 5, output_tokens: 1 } }));
});
`);
let bin = script;
if (process.platform === 'win32') { // npm installs claude.cmd there, which only runs in a shell
  bin = path.join(tmp, 'claude.cmd');
  fs.writeFileSync(bin, `@"${process.execPath}" "%~dp0claude.mjs" %*\r\n`);
} else fs.chmodSync(script, 0o755);
Object.assign(process.env, { ASO_DB_PATH: path.join(tmp, 'test.db'), ASO_AI_PROVIDER: 'cli', ASO_CLAUDE_CLI: bin });

const { q } = await import('../src/db.js');
const { tasks } = await import('../src/ai.js');

test('Claude Code gets every instruction and option in one piece', async () => {
  const appId = q.insertApp('Test App', null);
  q.insertMarket(appId, 'us');
  q.insertListing(appId, { store: 'ios', store_id: '1', name: 'Test App' });
  const { result, run } = await tasks.ask(appId, {}, { question: 'Is "this" 100% & fine?' });
  assert.equal(result, 'Fine.');
  assert.equal(run.input_tokens, 5);
  const { args, stdin } = JSON.parse(fs.readFileSync(got, 'utf8'));
  const option = (name) => args[args.indexOf(name) + 1];
  assert.equal(option('--output-format'), 'json');
  assert.equal(option('--tools'), '', 'no tools');
  assert.equal(option('--effort'), 'low', 'the last option arrives too');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.match(`${option('--system-prompt')}\n${stdin}`, /ASO consultant[\s\S]*Be concise: no preamble/, 'all of the instructions');
  assert.match(stdin, /Is "this" 100% & fine\?/);
});
