// Checks every public/_locales/<code>/messages.json against the English one:
// same keys, same placeholders, every $TOKEN$ kept, store length limits.
//   node scripts/check-locales.mjs            → all locales
//   node scripts/check-locales.mjs de fr ja   → only these
// Exits with 1 if anything is wrong.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = resolve(fileURLToPath(new URL('..', import.meta.url)), 'public/_locales');
const en = JSON.parse(readFileSync(join(dir, 'en/messages.json'), 'utf8'));
const keys = Object.keys(en);
const tokens = (s) => (s.match(/\$[A-Za-z0-9_@]+\$/g) ?? []).map((t) => t.toUpperCase()).sort();
// Manifest limits: name 75 characters, description 132.
const LIMITS = { appName: 75, appDesc: 132 };

const codes = process.argv.length > 2 ? process.argv.slice(2) : readdirSync(dir).sort();
let failed = 0;
for (const code of codes) {
  const problems = [];
  const file = join(dir, code, 'messages.json');
  if (!existsSync(file)) {
    console.log(`${code}: MISSING`);
    failed++;
    continue;
  }
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`${code}: invalid JSON — ${e.message}`);
    failed++;
    continue;
  }
  for (const k of keys) if (!(k in data)) problems.push(`missing key ${k}`);
  for (const k of Object.keys(data)) if (!(k in en)) problems.push(`unknown key ${k}`);
  for (const k of keys) {
    const entry = data[k];
    if (!entry) continue;
    if (typeof entry.message !== 'string' || !entry.message.trim()) problems.push(`${k}: empty message`);
    else {
      if (JSON.stringify(tokens(entry.message)) !== JSON.stringify(tokens(en[k].message))) {
        problems.push(`${k}: placeholder tokens differ (${tokens(entry.message).join(' ') || 'none'} vs ${tokens(en[k].message).join(' ') || 'none'})`);
      }
      if (LIMITS[k] && [...entry.message].length > LIMITS[k]) problems.push(`${k}: ${[...entry.message].length} characters, limit ${LIMITS[k]}`);
    }
    if (JSON.stringify(entry.placeholders ?? null) !== JSON.stringify(en[k].placeholders ?? null)) problems.push(`${k}: "placeholders" object must be copied unchanged`);
    for (const extra of Object.keys(entry)) if (extra !== 'message' && extra !== 'placeholders') problems.push(`${k}: unexpected field ${extra}`);
  }
  if (problems.length) {
    failed++;
    console.log(`${code}: ${problems.length} problem(s)\n  ${problems.slice(0, 25).join('\n  ')}`);
  } else {
    console.log(`${code}: ok`);
  }
}
process.exit(failed ? 1 : 0);
