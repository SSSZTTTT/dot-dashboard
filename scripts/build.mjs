import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const file = name => new URL('../' + name, import.meta.url);
const load = name => readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n');
const check = process.argv.includes('--check');
function output(name, content) {
  if (check) {
    if (load(name) !== content) throw new Error(name + ' is stale. Run node scripts/build.mjs');
    return;
  }
  mkdirSync(new URL('.', file(name)), {recursive: true});
  writeFileSync(file(name), content);
}

const source = load('src/Index.html');
const demo = load('src/demo.js');
const marker = '/* DEMO_BRANCH */';
if (!source.includes(marker)) throw new Error('Missing demo insertion point');
output('preview/index.html', source
  .replace('data-mode="production"', 'data-mode="demo"')
  .replace(marker, () => `if (document.documentElement.dataset.mode === 'demo') {
  document.getElementById('mode').textContent = 'ダミーデータ';
  ${demo.trim()}
} else`));
output('gas/Index.html', source.replace(marker + '\n', ''));

const read = load('src/Read.gs');
output('gas/Code.gs', read + '\n' + load('src/Direct.gs'));
const pages = ['src/spending.js', 'src/snapshot.js', 'src/pages.js'].map(load).join('\n');
const template = load('src/Pages.html');
if (!template.includes('/* APP */')) throw new Error('Missing Pages insertion point');
output('pages/index.html', template.replace('/* APP */', () => pages + '\ninitPages();'));
