#!/usr/bin/env node
/**
 * Dependency license gate.
 *
 * Reads sbom.json (CycloneDX), resolves each component's package.json in the
 * local install, falls back to the npm registry for lockfile-only components,
 * and fails on copyleft or unreviewed licenses.
 *
 * Usage:
 *   node scripts/check-licenses.mjs
 *   node scripts/check-licenses.mjs --offline
 *   node scripts/check-licenses.mjs --write docs/licenses.md
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const OFFLINE = process.argv.includes('--offline');
const ALLOWED = new Set([
  '0BSD', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'CC0-1.0',
  'ISC', 'MIT', 'MIT-0', 'Unlicense', 'BlueOak-1.0.0', 'Python-2.0',
  'WTFPL', 'Zlib', 'CC-BY-4.0',
]);
const WEAK = new Set([
  'MPL-2.0', 'EPL-1.0', 'EPL-2.0', 'LGPL-2.1', 'LGPL-3.0',
  'CDDL-1.0', 'CDDL-1.1', 'Artistic-2.0',
]);
const FORBIDDEN = new Set([
  'GPL-1.0', 'GPL-2.0', 'GPL-3.0', 'AGPL-1.0', 'AGPL-3.0',
  'SSPL-1.0', 'BUSL-1.1', 'Commons-Clause', 'CPAL-1.0', 'OSL-3.0',
]);

let storeDirs;
function packagePath(component) {
  if (!component.purl || !component.purl.startsWith('pkg:npm/')) return null;
  const raw = decodeURIComponent(component.purl.slice('pkg:npm/'.length));
  const at = raw.lastIndexOf('@');
  if (at < 0) return null;
  const name = raw.slice(0, at);
  const version = raw.slice(at + 1);

  const direct = join(ROOT, 'node_modules', name, 'package.json');
  if (existsSync(direct)) return direct;

  storeDirs ??= readdirSync(join(ROOT, 'node_modules', '.pnpm'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const prefix = `${name.replace('/', '+')}@`;
  for (const dir of storeDirs.filter((entry) => entry.startsWith(prefix))) {
    const file = join(ROOT, 'node_modules', '.pnpm', dir, 'node_modules', name, 'package.json');
    if (!existsSync(file)) continue;
    if (JSON.parse(readFileSync(file, 'utf8')).version === version) return file;
  }
  return null;
}

function licenseFromJson(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses.map((item) => item.type || item).filter(Boolean).join(' OR ');
  }
  return null;
}

function componentRef(component) {
  if (!component.purl || !component.purl.startsWith('pkg:npm/')) return null;
  const raw = decodeURIComponent(component.purl.slice('pkg:npm/'.length));
  const at = raw.lastIndexOf('@');
  return at < 0 ? null : { name: raw.slice(0, at), version: raw.slice(at + 1) };
}

async function registryLicense(component) {
  if (OFFLINE) return null;
  const ref = componentRef(component);
  if (!ref) return null;
  const url = `https://registry.npmjs.org/${encodeURIComponent(ref.name)}/${encodeURIComponent(ref.version)}`;
  try {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) return null;
    return licenseFromJson(await response.json());
  } catch {
    return null;
  }
}

async function declaredLicense(component) {
  const fromSbom = component.licenses || [];
  const expressions = fromSbom
    .map((entry) => (entry.expression ? entry.expression : entry.license?.id || entry.license?.name))
    .filter(Boolean);
  if (expressions.length) return expressions.join(' OR ');

  const file = packagePath(component);
  if (file) {
    const local = licenseFromJson(JSON.parse(readFileSync(file, 'utf8')));
    if (local) return local;
  }
  return registryLicense(component);
}

function classify(expression) {
  if (!expression) return 'unknown';
  if (/^SEE LICENSE IN/i.test(expression)) return 'unknown';
  const tokens = expression.match(/[A-Za-z0-9.+-]+/g) || [];
  if (tokens.some((token) => FORBIDDEN.has(token))) return 'forbidden';
  if (tokens.some((token) => WEAK.has(token))) return 'weak';
  if (tokens.every((token) => ALLOWED.has(token) || token === 'OR' || token === 'AND')) return 'allowed';
  return 'unknown';
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const sbomFile = join(ROOT, 'sbom.json');
if (!existsSync(sbomFile)) {
  console.error('sbom.json is missing. Run: pnpm sbom --sbom-format cyclonedx --lockfile-only > sbom.json');
  process.exit(1);
}
const sbom = JSON.parse(readFileSync(sbomFile, 'utf8'));
const components = sbom.components || [];
const licenses = await mapLimit(components, 8, declaredLicense);
const rows = components.map((component, index) => ({
  name: component.group ? `${component.group}/${component.name}` : component.name,
  version: component.version,
  license: licenses[index],
  verdict: classify(licenses[index]),
}));

const count = (verdict) => rows.filter((row) => row.verdict === verdict).length;
const forbidden = rows.filter((row) => row.verdict === 'forbidden');
const unknown = rows.filter((row) => row.verdict === 'unknown');
const weak = rows.filter((row) => row.verdict === 'weak');

const lines = [
  '# Dependency licenses',
  '',
  `Generated from \`sbom.json\` (CycloneDX ${sbom.specVersion || '1.7'}) by \`node scripts/check-licenses.mjs --write docs/licenses.md\`.`,
  '',
  `- components: ${rows.length}`,
  `- allowed: ${count('allowed')}`,
  `- weak / file-level copyleft: ${weak.length}`,
  `- forbidden: ${forbidden.length}`,
  `- unknown: ${unknown.length}`,
  '',
  'Allowed: MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, CC0-1.0, Unlicense, BlueOak-1.0.0, Python-2.0, WTFPL, Zlib, CC-BY-4.0.',
  'Forbidden: GPL, AGPL, SSPL, BUSL, Commons Clause and other strong copyleft or non-competing licenses.',
  '',
];
if (weak.length) {
  lines.push('## Review: weak / file-level copyleft', '');
  for (const row of weak) lines.push(`- \`${row.name}@${row.version}\` — ${row.license}`);
  lines.push('');
}
if (forbidden.length) {
  lines.push('## Blocked: forbidden licenses', '');
  for (const row of forbidden) lines.push(`- \`${row.name}@${row.version}\` — ${row.license}`);
  lines.push('');
}
if (unknown.length) {
  lines.push('## Blocked: unreviewed licenses', '');
  for (const row of unknown) lines.push(`- \`${row.name}@${row.version}\` — ${row.license || 'no license field'}`);
  lines.push('');
}

if (process.argv.includes('--write')) {
  const out = process.argv[process.argv.indexOf('--write') + 1];
  if (!out) {
    console.error('--write needs a path');
    process.exit(1);
  }
  writeFileSync(join(ROOT, out), `${lines.join('\n')}\n`);
  console.log(`wrote ${out}`);
}

console.log(`components=${rows.length} allowed=${count('allowed')} weak=${weak.length} forbidden=${forbidden.length} unknown=${unknown.length}`);
if (forbidden.length || unknown.length) {
  console.error('license gate failed: forbidden or unreviewed licenses found');
  process.exit(1);
}
