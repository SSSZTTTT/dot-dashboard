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
writeFileSync(file('gas-pages/Read.gs'), read);
const pages = readFileSync(file('src/pages.js'), 'utf8');
const pagesHtml = source
  .replace('data-mode="production"', 'data-mode="pages"')
  .replace('<span id="mode">本人専用</span>', '<span id="mode">ダミー版</span>')
  .replace('content="no-referrer"', 'content="strict-origin-when-cross-origin"')
  .replace('</head>', '<script src="./config.js"></script>\n</head>')
  .replace('<p id="message" role="status">本人確認を待っています。</p>',
    '<p id="message" role="status">本人確認を待っています。</p>\n' +
    '    <button id="login" type="button" hidden>Google でログイン</button>\n' +
    '    <button id="clear" type="button" hidden>表示を閉じる</button>')
  .replace('h3{', 'button{margin-top:12px;padding:10px 14px;min-height:44px;border:1px solid var(--line);border-radius:8px;background:var(--cyan);color:var(--bg);font:inherit;font-weight:700;cursor:pointer}\nbutton:disabled{opacity:.6}\nh3{')
  .split(marker)[0] + pages + '\ninitPages();\n</script>\n</body>\n</html>\n';
writeFileSync(file('pages/index.html'), pagesHtml);
