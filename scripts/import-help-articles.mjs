#!/usr/bin/env node
// Copies the main app's help articles (wealth-quest: inertia/content/help/*.md) into kb/support,
// applies our corrections, and rebuilds kb/support/index.md.
//
//   node scripts/import-help-articles.mjs [path-to-wealth-quest] [git-ref]   (default: ../wealth-quest origin/main)
//
// It reads the articles with `git show`, so the main app's checkout is never touched. Run `git fetch` there first.
// Settings per article (folder, search phrases, corrections, held for review): scripts/help-articles.config.mjs
// Rewritten articles (the main app's text is older than the app): scripts/help-overrides/<number>.md.
// Articles marked `hold` go to kb/support-review/ instead, which Athena cannot read.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../src/kb.js';
import { ARTICLES, SECTIONS } from './help-articles.config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAULT = path.join(ROOT, 'kb/support');
const REVIEW = path.join(ROOT, 'kb/support-review');
const repo = path.resolve(process.argv[2] || path.join(ROOT, '../wealth-quest'));
const ref = process.argv[3] || 'origin/main';
const OVERRIDES = path.join(ROOT, 'scripts/help-overrides');
const SOURCE_DIR = 'inertia/content/help';
const GENERATED = 'main-app-help';

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const q = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
const list = (key, items) => `${key}:\n${items.map((x) => `  - ${q(x)}`).join('\n')}`;
const problems = [];

// ---- 1. Read the source articles ----
const updated = git('log', '-1', '--format=%cs', ref).trim();
const sources = new Map();
for (const file of git('ls-tree', '--name-only', ref, `${SOURCE_DIR}/`).trim().split('\n').filter((f) => f.endsWith('.md'))) {
  const { meta, body } = parseFrontmatter(git('show', `${ref}:${file}`));
  if (meta.state === 'draft') continue;
  const id = git('rev-parse', '--short=12', `${ref}:${file}`).trim();
  const related = String(meta.related || '').match(/\d+/g) || [];
  sources.set(Number(meta.number), { slug: path.basename(file, '.md'), id, meta, body, related: related.map(Number) });
}
for (const n of sources.keys()) if (!ARTICLES[n]) problems.push(`new article no. ${n} (${sources.get(n).slug}): add it to help-articles.config.mjs`);
for (const n of Object.keys(ARTICLES)) if (!sources.has(Number(n))) problems.push(`article no. ${n} is gone from the main app: remove it from help-articles.config.mjs`);

// ---- 2. Convert ----
const pathOf = (n) => `${ARTICLES[n].folder}/${sources.get(n).slug}`;
const out = [];
for (const [n, src] of [...sources].sort((a, b) => a[0] - b[0])) {
  const cfg = ARTICLES[n];
  if (!cfg) continue;
  const section = SECTIONS[cfg.folder];
  let body = src.body.replace(/\r\n/g, '\n').trim();
  let summary = src.meta.summary;
  const overrideFile = path.join(OVERRIDES, `${n}.md`);
  if (fs.existsSync(overrideFile)) {
    const own = parseFrontmatter(fs.readFileSync(overrideFile, 'utf8').replace(/\r\n/g, '\n'));
    if (own.meta.based_on !== src.id) problems.push(`no. ${n} (${src.slug}): the main app changed this article (now ${src.id}). Compare it with scripts/help-overrides/${n}.md: delete the override if the new text is right, else update it and its based_on`);
    body = own.body.trim();
    summary = own.meta.summary;
  }
  for (const [find, replace] of cfg.edits || []) {
    const inSummary = summary.includes(find);
    if (body.split(find).length !== (inSummary ? 1 : 2)) problems.push(`no. ${n} (${src.slug}): correction must match exactly once: "${find.slice(0, 70)}"`);
    if (inSummary) summary = summary.replace(find, () => replace);
    else body = body.replace(find, () => replace);
  }
  // `> [!NOTE]` callouts → `> **Note:** …`
  body = body.replace(/^> \[!(\w+)\]\n> ?/gm, (_, k) => `> **${k[0]}${k.slice(1).toLowerCase()}:** `);
  const related = [...new Set([
    ...src.related.filter((r) => r !== n && ARTICLES[r] && sources.has(r) && !ARTICLES[r].hold).map(pathOf),
    ...(cfg.related || []),
  ])].slice(0, 4);
  const text = `---
title: ${q(src.meta.title)}
category: ${q(section.category)}
subcategory: ${section.subcategory ? q(section.subcategory) : 'null'}
summary: ${q(summary)}
${list('aliases', cfg.aliases)}
${list('related', related.map((r) => `[[${r}]]`))}
${list('escalate_if', cfg.escalate)}
cta:
  label: ${q(cfg.cta[0])}
  url: ${q(cfg.cta[1])}
${cfg.members ? 'audience: "members"\n' : ''}source: ${GENERATED}
source_number: ${n}
updated: ${updated}
---

# ${src.meta.title}

${body}

## Related articles

${related.map((r) => `- [[${r}]]`).join('\n')}
`;
  out.push({ n, path: pathOf(n), hold: cfg.hold, title: src.meta.title, text });
}
if (problems.length) {
  console.error(`Nothing was written:\n${problems.map((p) => `✗ ${p}`).join('\n')}`);
  process.exit(1);
}

// ---- 3. Write (only files this script generated before are replaced) ----
const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : e.name.endsWith('.md') ? [p] : [];
});
const metaOf = (f) => parseFrontmatter(fs.readFileSync(f, 'utf8')).meta;
for (const f of [...walk(VAULT), ...walk(REVIEW)]) if (metaOf(f).source === GENERATED) fs.rmSync(f);
for (const a of out) {
  const f = path.join(a.hold ? REVIEW : VAULT, `${a.path}.md`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, a.text);
}
const held = out.filter((a) => a.hold);
if (!held.length) fs.rmSync(REVIEW, { recursive: true, force: true });
else fs.mkdirSync(REVIEW, { recursive: true });
if (held.length) fs.writeFileSync(path.join(REVIEW, 'README.md'), `# Articles waiting for a decision

Generated by \`scripts/import-help-articles.mjs\`. Athena cannot read this folder.
These articles are in the main app's help center, but something in them must be decided first.
To release one, remove its \`hold\` line in \`scripts/help-articles.config.mjs\` (correct the text there first if needed) and run the script again.

| Article | What must be decided |
|---|---|
${held.map((a) => `| [${a.title}](${a.path}.md) | ${a.hold} |`).join('\n')}
`);

// ---- 4. Rebuild index.md from every article in the vault ----
const articles = walk(VAULT)
  .map((f) => ({ path: path.relative(VAULT, f).split(path.sep).join('/').replace(/\.md$/, ''), meta: metaOf(f) }))
  .filter((a) => a.meta.category)
  .sort((a, b) => (Number(a.meta.source_number) || 999) - (Number(b.meta.source_number) || 999) || a.path.localeCompare(b.path));
const categories = [...new Set(Object.values(SECTIONS).map((s) => s.category))];
const lines = [];
for (const c of categories) {
  lines.push('', `## ${c}`);
  for (const sub of Object.values(SECTIONS).filter((s) => s.category === c).map((s) => s.subcategory)) {
    if (sub) lines.push(`### ${sub}`);
    for (const a of articles.filter((x) => x.meta.category === c && (x.meta.subcategory || null) === (sub || null))) {
      lines.push(`- [[${a.path}]] — ${a.meta.summary} · aka: ${a.meta.aliases.join('; ')}`);
    }
  }
}
const newest = articles.map((a) => a.meta.updated).sort().at(-1);
fs.writeFileSync(path.join(VAULT, 'index.md'), `# WealthQuest Support KB — index

Read this file first. Each line is one article: wikilink to its path, then — summary · aka: phrasings users type. Match the user's question to summaries and aliases, then open at most 3 articles by path (\`<slug>.md\`) and answer only from them.
If no line fits, or the article's \`escalate_if\` applies, offer a support ticket (email reply within 24 hours). Never promise income; for compensation rules no article covers, point to [[membership/compensation-plan-guide]].

${articles.length} articles · ${categories.length} categories · updated ${newest}
${lines.join('\n')}
`);
console.log(`Imported ${out.length - held.length} articles from ${ref} (${updated}); ${held.length} held in kb/support-review; index has ${articles.length} articles.`);
