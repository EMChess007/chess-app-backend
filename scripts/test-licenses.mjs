/**
 * The licence guard's own tests (command #71, CHECKLIST.md K13): the SPDX parser, the backend's permissive-only allow-list (no GPL: the backend is not GPL),
 * the real lock passes, and THIRD_PARTY_NOTICES.md lists exactly the lock's packages (run `npm run notices` after a dependency change). Literals on purpose.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED, NOTICES_BEGIN, NOTICES_END, lockProblems, noticesTable, spdxAllowed } from './check-licenses.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed++;
  console.log(`  ok  ${message}`);
}

ok(spdxAllowed('MIT') && spdxAllowed('(MIT OR CC0-1.0)') && spdxAllowed('Apache-2.0 WITH LLVM-exception'), 'plain, OR and WITH expressions of allowed licences pass');
ok(spdxAllowed('(BSD-3-Clause OR GPL-2.0)') && !spdxAllowed('(MIT AND GPL-3.0)'), 'OR needs one allowed side, AND needs both');
for (const bad of ['GPL-3.0', 'GPL-3.0-or-later', 'AGPL-3.0', 'SSPL-1.0', 'CC-BY-NC-SA-4.0', 'FSL-1.1-MIT', 'UNLICENSED', 'LGPL-3.0-only']) ok(!spdxAllowed(bad), `"${bad}" is refused (the backend takes no GPL / non-free code)`);
ok(JSON.stringify(ALLOWED) === JSON.stringify(['MIT', 'MIT-0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'CC0-1.0', 'Unlicense', 'Python-2.0', 'BlueOak-1.0.0']), 'the allow-list is the permissive list of command #71');
let threw = false;
try {
  spdxAllowed('(MIT OR');
} catch {
  threw = true;
}
ok(threw, 'a broken expression is an error, not a pass');
ok(lockProblems({ packages: { 'node_modules/x': { version: '1.0.0', license: 'SSPL-1.0' }, 'node_modules/y': { version: '1.0.0' } } }).length === 2, 'a package outside the list and a package with no licence are both reported');

const lock = JSON.parse(read('package-lock.json'));
ok(lockProblems(lock).length === 0, 'every package of the real lock has an allowed licence');
const notices = read('THIRD_PARTY_NOTICES.md');
const a = notices.indexOf(NOTICES_BEGIN);
const b = notices.indexOf(NOTICES_END);
ok(a >= 0 && b > a && notices.slice(a + NOTICES_BEGIN.length, b).trim() === noticesTable(lock), 'THIRD_PARTY_NOTICES.md lists exactly the lock (else: npm run notices)');
ok(/All rights reserved/.test(read('LICENSE')) && /Copyright \(c\) 2026 Emmanouil Kyriakis/.test(read('LICENSE')), 'LICENSE: All rights reserved, Copyright (c) 2026 Emmanouil Kyriakis');
ok(read('.github/workflows/ci.yml').includes('npm run check:licenses') && read('.github/workflows/ci.yml').includes('npm run test:licenses'), 'ci.yml runs the guard and these tests');

console.log(`\ntest-licenses: ${passed} checks passed.`);
