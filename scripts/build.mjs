import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const file = name => new URL('../' + name, import.meta.url);
const source = readFileSync(file('src/Index.html'), 'utf8');
const demo = readFileSync(file('src/demo.js'), 'utf8');
const marker = '/* DEMO_BRANCH */';
if (!source.includes(marker)) throw new Error('Missing demo insertion point');
mkdirSync(file('preview'), {recursive: true});
writeFileSync(file('preview/index.html'), source
  .replace('data-mode="production"', 'data-mode="demo"')
  .replace(marker, () => `if (document.documentElement.dataset.mode === 'demo') {
  document.getElementById('mode').textContent = 'ダミーデータ';
  ${demo.trim()}
} else`));
writeFileSync(file('gas/Index.html'), source.replace(marker + '\n', ''));

const read = readFileSync(file('src/Read.gs'), 'utf8');
writeFileSync(file('gas/Code.gs'), read + '\n' + readFileSync(file('src/Direct.gs'), 'utf8'));
const pages = readFileSync(file('src/pages.js'), 'utf8');
const template = readFileSync(file('src/Pages.html'), 'utf8');
if (!template.includes('/* APP */')) throw new Error('Missing Pages insertion point');
writeFileSync(file('pages/index.html'), template.replace('/* APP */', () => pages + '\ninitPages();'));
