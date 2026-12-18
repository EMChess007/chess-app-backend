/**
 * THE LICENSE GUARD (command #71, CHECKLIST.md K13), backend copy. Reads package-lock.json (npm writes every installed package's `license` field into it) and fails
 * when a package's licence is outside the allow-list. No install, no network, no new dependency (the SPDX expression is parsed here: OR / AND / WITH / brackets).
 *
 * The backend is NOT GPL ("All rights reserved", LICENSE): it must not take in GPL code, so its allow-list is permissive licences only - unlike the app's copy
 * (scripts/check-licenses.mjs in EM-Chess), which also allows GPL-3.0-compatible ones because the app bundles Stockfish.
 * A package whose lock entry has no `license` field is decided by hand in REVIEWED_WITHOUT_FIELD, with the licence read from the package's own files.
 *
 * Usage: `npm run check:licenses` (exit 1 on a problem), `--list` prints every licence with its package count, `--notices` writes THIRD_PARTY_NOTICES.md.
 * `npm run test:licenses` (scripts/test-licenses.mjs) proves the parser and that the notices file is up to date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALLOWED = ['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'BlueOak-1.0.0'];

/** Lock entries without a `license` field, decided from the package's own files. Key = the lock path. */
export const REVIEWED_WITHOUT_FIELD = {
  // package.json has only the old `licenses` array (pointing at "MIT"); its LICENSE file is the MIT text, "Copyright (c) 2010 passive.ly LLC". Dev only (socket.io-client in tests).
  'node_modules/xmlhttprequest-ssl': { license: 'MIT', reason: 'LICENSE file = MIT text (Copyright (c) 2010 passive.ly LLC); package.json uses the old `licenses` array' },
};

/** Evaluates an SPDX expression against the allow-list: `A OR B` passes when either passes, `A AND B` when both do, `X WITH exception` as X. */
export function spdxAllowed(expression, allowed = ALLOWED) {
  const tokens = String(expression).replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/).filter(Boolean);
  let i = 0;
  const peek = () => tokens[i];
  function primary() {
    const t = tokens[i++];
    if (t === undefined || t === ')' || t === 'AND' || t === 'OR') throw new Error(`incomplete licence expression "${expression}"`);
    if (t === '(') {
      const v = orExpr();
      if (tokens[i++] !== ')') throw new Error(`unbalanced brackets in "${expression}"`);
      return v;
    }
    if (peek() === 'WITH') i += 2;
    return allowed.includes(t);
  }
  function andExpr() {
    let v = primary();
    while (peek() === 'AND') {
      i++;
      v = primary() && v;
    }
    return v;
  }
  function orExpr() {
    let v = andExpr();
    while (peek() === 'OR') {
      i++;
      v = andExpr() || v;
    }
    return v;
  }
  const v = orExpr();
  if (i !== tokens.length) throw new Error(`unexpected "${tokens[i]}" in licence expression "${expression}"`);
  return v;
}

/** Every installed package of the lock: { path, name, version, license, dev, reviewed }. */
export function lockPackages(lock, reviewed = REVIEWED_WITHOUT_FIELD) {
  const out = [];
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (path === '' || entry.link) continue;
    const name = path.replace(/^.*node_modules\//, '');
    const own = typeof entry.license === 'string' ? entry.license : undefined;
    out.push({ path, name, version: entry.version, license: own ?? reviewed[path]?.license, dev: entry.dev === true, reviewed: !own && Boolean(reviewed[path]) });
  }
  return out;
}

export function lockProblems(lock, allowed = ALLOWED, reviewed = REVIEWED_WITHOUT_FIELD) {
  const problems = [];
  for (const p of lockPackages(lock, reviewed)) {
    if (!p.license) {
      problems.push(`${p.name}@${p.version}: no licence in the lock (read the package's own files and add it to REVIEWED_WITHOUT_FIELD with the reason)`);
      continue;
    }
    try {
      if (!spdxAllowed(p.license, allowed)) problems.push(`${p.name}@${p.version}: licence "${p.license}" is not on the allow-list`);
    } catch (e) {
      problems.push(`${p.name}@${p.version}: ${e.message}`);
    }
  }
  return problems;
}

/** The generated part of THIRD_PARTY_NOTICES.md: one table row per package of the lock, sorted by name. */
export function noticesTable(lock) {
  const rows = lockPackages(lock)
    .map((p) => ({ ...p }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.path < b.path ? -1 : 1));
  const seen = new Set();
  const lines = ['| Package | Version | Licence | Used | Source |', '| --- | --- | --- | --- | --- |'];
  for (const p of rows) {
    const key = `${p.name}@${p.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`| ${p.name} | ${p.version} | ${p.license ?? 'NONE'}${p.reviewed ? ' (reviewed)' : ''} | ${p.dev ? 'development' : 'production'} | https://www.npmjs.com/package/${p.name} |`);
  }
  return lines.join('\n');
}

export const NOTICES_BEGIN = '<!-- BEGIN GENERATED npm list (npm run notices) -->';
export const NOTICES_END = '<!-- END GENERATED npm list -->';

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  if (process.argv.includes('--notices')) {
    const file = join(root, 'THIRD_PARTY_NOTICES.md');
    const text = readFileSync(file, 'utf8');
    const a = text.indexOf(NOTICES_BEGIN);
    const b = text.indexOf(NOTICES_END);
    if (a < 0 || b < a) throw new Error('THIRD_PARTY_NOTICES.md has no generated-section markers');
    writeFileSync(file, `${text.slice(0, a + NOTICES_BEGIN.length)}\n${noticesTable(lock)}\n${text.slice(b)}`);
    console.log('THIRD_PARTY_NOTICES.md: npm list written');
  }
  if (process.argv.includes('--list')) {
    const counts = {};
    for (const p of lockPackages(lock)) counts[p.license ?? 'NONE'] = (counts[p.license ?? 'NONE'] ?? 0) + 1;
    for (const [l, n] of Object.entries(counts).sort((x, y) => y[1] - x[1])) console.log(`${String(n).padStart(5)}  ${l}`);
  }
  const problems = lockProblems(lock);
  if (problems.length > 0) {
    console.error(`check-licenses: ${problems.length} package(s) outside the allow-list (CHECKLIST.md K13):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`check-licenses: every one of ${lockPackages(lock).length} packages in package-lock.json has an allowed licence`);
}
