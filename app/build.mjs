import { readFile, writeFile, mkdir, rm, readdir, copyFile, cp, stat } from 'node:fs/promises';

import { normalizeStoredContent } from './server/validate.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, 'src');
const out = path.join(here, 'dist');
const dataDir = path.join(here, 'data');

const SKIP_ASSETS = new Set(['seed.json']);
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim();
const SUPABASE_PUBLISHABLE_KEY = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function copyAssets(dir, target) {
  const entries = await readdir(dir, { withFileTypes: true });
  const copied = [];
  for (const entry of entries) {
    if (entry.name.startsWith('_') || SKIP_ASSETS.has(entry.name)) continue;
    const from = path.join(dir, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true });
      copied.push(...(await copyAssets(from, to)));
    } else if (entry.isFile() && !/\.(html|css|js|mjs)$/.test(entry.name)) {
      await copyFile(from, to);
      copied.push(path.relative(src, from).split(path.sep).join('/'));
    }
  }
  return copied;
}

function escapeForScript(json) {
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

async function loadSnapshot() {
  const snapshotFile = path.join(dataDir, 'snapshot.json');
  if (await exists(snapshotFile)) {
    try {
      const raw = await readFile(snapshotFile, 'utf8');
      const normalized = JSON.stringify(normalizeStoredContent(JSON.parse(raw)));
      return { content: normalized, source: 'snapshot' };
    } catch {
      /* fall back to seed */
    }
  }
  const seed = await readFile(path.join(src, 'seed.json'), 'utf8');
  const normalized = JSON.stringify(normalizeStoredContent(JSON.parse(seed)));
  return { content: normalized, source: 'seed' };
}

async function buildPage({ template, styles, script, siteData }) {
  const pageTemplate = template.replace(/__BASE_PATH__/g, '');
  let page = pageTemplate
    .replace('/*__STYLES__*/', () => styles.trim())
    .replace('//__SCRIPT__', () => script.trim())
    .replace(/__BASE_PATH__/g, '')
    .replace(/__SUPABASE_URL__/g, () => SUPABASE_URL)
    .replace(/__SUPABASE_PUBLISHABLE_KEY__/g, () => SUPABASE_PUBLISHABLE_KEY);

  if (page.includes('<!--__SITE_DATA__-->')) {
    const tag = '<template id="site-data">' + escapeForScript(siteData) + '</template>';
    page = page.replace('<!--__SITE_DATA__-->', () => tag);
  }
  return page;
}

async function main() {
  const required = [
    'index.html',
    'styles.css',
    'main.js',
    'admin.html',
    'admin.css',
    'admin.js',
    'seed.json',
    'decision.html',
    'decision.css',
    'decision.js',
  ];
  for (const file of required) {
    if (!(await exists(path.join(src, file)))) {
      throw new Error('ملف المصدر مفقود: app/src/' + file);
    }
  }

  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  const [indexHtml, stylesRaw, fontsCss, mainJs, adminHtml, adminCssRaw, adminJs, decisionHtml, decisionCssRaw, decisionJs, snapshot] = await Promise.all([
    readFile(path.join(src, 'index.html'), 'utf8'),
    readFile(path.join(src, 'styles.css'), 'utf8'),
    readFile(path.join(src, 'fonts.css'), 'utf8'),
    readFile(path.join(src, 'main.js'), 'utf8'),
    readFile(path.join(src, 'admin.html'), 'utf8'),
    readFile(path.join(src, 'admin.css'), 'utf8'),
    readFile(path.join(src, 'admin.js'), 'utf8'),
    readFile(path.join(src, 'decision.html'), 'utf8'),
    readFile(path.join(src, 'decision.css'), 'utf8'),
    readFile(path.join(src, 'decision.js'), 'utf8'),
    loadSnapshot(),
  ]);

  const styles = stylesRaw.replace('/*__FONTS__*/', () => fontsCss.trim());
  const adminCss = adminCssRaw.replace('/*__FONTS__*/', () => fontsCss.trim());
  const decisionCss = decisionCssRaw.replace('/*__FONTS__*/', () => fontsCss.trim());

  const publicPage = await buildPage({
    template: indexHtml,
    styles,
    script: mainJs,
    siteData: snapshot.content,
  });
  const adminPage = await buildPage({
    template: adminHtml,
    styles: adminCss,
    script: adminJs,
    siteData: '',
  });
  const decisionPage = await buildPage({
    template: decisionHtml,
    styles: decisionCss,
    script: decisionJs,
    siteData: '',
  });

  await writeFile(path.join(out, 'index.html'), publicPage, 'utf8');
  await writeFile(path.join(out, 'admin.html'), adminPage, 'utf8');
  await writeFile(path.join(out, '.nojekyll'), '', 'utf8');
  await writeFile(path.join(out, 'decision.html'), decisionPage, 'utf8');

  const assets = await copyAssets(src, out);

  const supabaseBundle = path.join(here, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js');
  await mkdir(path.join(out, 'vendor'), { recursive: true });
  await copyFile(supabaseBundle, path.join(out, 'vendor', 'supabase.js'));

  const uploadsDir = path.join(dataDir, 'uploads');
  let uploadCount = 0;
  if (await exists(uploadsDir)) {
    await cp(uploadsDir, path.join(out, 'uploads'), { recursive: true, force: true });
    const uploads = await readdir(uploadsDir);
    uploadCount = uploads.length;
  }

  console.log(
    'Built dist/index.html (' + (publicPage.length / 1024).toFixed(1) + ' KiB) و ' +
    'dist/admin.html (' + (adminPage.length / 1024).toFixed(1) + ' KiB)' +
    ' و dist/decision.html (' + (decisionPage.length / 1024).toFixed(1) + ' KiB)'
  );
  console.log('Snapshot source: ' + snapshot.source + '؛ assets: ' + assets.length + '؛ uploads: ' + uploadCount);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
