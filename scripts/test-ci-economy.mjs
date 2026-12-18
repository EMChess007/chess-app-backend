/**
 * CI ECONOMY (command #71, CHECKLIST.md K14). The GitHub account was suspended for three weeks over the volume of Actions runs (emulators on every push, nightly runs that
 * failed every night, reruns). This pins the cheap shape of the backend's workflows: no schedule except the weekly security-audit, the nightly fuzz only by hand, every
 * push / pull-request workflow cancels its previous run, and a branch is tested by its pull request (push runs only on main). Literals on purpose.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, '.github', 'workflows');
const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed++;
  console.log(`  ok  ${message}`);
}

const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
ok(JSON.stringify(files) === JSON.stringify(['ci.yml', 'nightly.yml', 'security-audit.yml']), 'the three known workflows (a new one is added here on purpose)');
const wf = Object.fromEntries(files.map((f) => [f, parse(read(f))]));

for (const f of files) {
  if (f === 'security-audit.yml') continue;
  ok(wf[f].on.schedule === undefined, `${f} has no schedule`);
  const code = read(f).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  ok(!/\bcron:/.test(code), `${f} names no cron`);
}
ok(wf['security-audit.yml'].on.schedule.length === 1 && /^[0-6]$/.test(wf['security-audit.yml'].on.schedule[0].cron.split(' ')[4]), 'security-audit keeps its ONE weekly schedule (a short npm audit)');
ok(JSON.stringify(Object.keys(wf['nightly.yml'].on)) === JSON.stringify(['workflow_dispatch']), 'the nightly fuzz runs only by hand');

for (const f of files) {
  const on = wf[f].on;
  if (!('push' in on) && !('pull_request' in on)) continue;
  ok(wf[f].concurrency?.['cancel-in-progress'] === true && String(wf[f].concurrency?.group).includes('${{ github.ref }}'), `${f}: a new commit cancels the previous run of the same ref`);
  ok(JSON.stringify(on.push?.branches) === JSON.stringify(['main']), `${f}: push runs only on main (a branch is tested by its pull request)`);
  ok(JSON.stringify(on.pull_request?.branches) === JSON.stringify(['main']), `${f}: every pull request to main runs it`);
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
ok(pkg.scripts['test:ciEconomy'] === 'node scripts/test-ci-economy.mjs', 'it is an npm script');
ok(read('ci.yml').includes('npm run test:ciEconomy'), 'and ci.yml runs it');

console.log(`\ntest-ci-economy: ${passed} checks passed.`);
