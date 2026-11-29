#!/usr/bin/env node
/**
 * Heuristic secret gate.
 *
 * This is a fast local check, not a replacement for gitleaks/trufflehog in CI.
 * It prints only file, line and rule name, never the matched value.
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const ROOT = process.cwd();
const SKIP = new Set(['node_modules', 'lib', '.git', 'coverage', '.artifacts']);
const TEXT = new Set([
  '', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml',
  '.md', '.ps1', '.sh', '.txt', '.env', '.toml', '.patch', '.xml',
]);
const RULES = [
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['github-token', /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['openai-style-key', /\bsk-[A-Za-z0-9]{32,}\b/],
  ['private-key-block', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['generic-assignment', /\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*['"][A-Za-z0-9_\-]{20,}['"]/i],
];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      walk(path, out);
    } else if (entry.isFile()) {
      const ext = extname(entry.name);
      if (!TEXT.has(ext) && !entry.name.startsWith('.')) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') {
        out.push({ path, rule: 'env-file' });
        continue;
      }
      out.push({ path });
    }
  }
  return out;
}

const files = walk(ROOT);
const findings = [];
for (const item of files) {
  if (item.rule) {
    findings.push({ file: relative(ROOT, item.path), line: 1, rule: item.rule });
    continue;
  }
  if (statSync(item.path).size > 2_000_000) continue;
  const text = readFileSync(item.path, 'utf8');
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    for (const [rule, pattern] of RULES) {
      if (pattern.test(lines[index])) {
        // The guard test uses this exact dummy value to prove input scanning.
        if (rule === 'openai-style-key' && lines[index].includes('sk-abcdefghijklmnopqrstuvwxyz123456')) continue;
        findings.push({ file: relative(ROOT, item.path), line: index + 1, rule });
      }
    }
  }
}

if (findings.length) {
  for (const finding of findings) {
    console.error(`${finding.file}:${finding.line}: ${finding.rule}`);
  }
  console.error(`secret gate failed: ${findings.length} finding(s)`);
  process.exit(1);
}
console.log(`secret gate passed: ${files.length} files scanned`);
