// 마크다운 보고서를 PDF로 변환한다. (설치된 Edge/Chrome 사용, 추가 패키지 없음)
// 사용법: node md_to_pdf.js <입력.md> <출력.pdf>
// 기존 PDF는 덮어쓰지 않는다.
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const [input, output] = process.argv.slice(2).map(p => path.resolve(p));
if (!input || !output) { console.error('사용법: node md_to_pdf.js <입력.md> <출력.pdf>'); process.exit(1); }
if (fs.existsSync(output)) { console.error('이미 있는 파일이라 중단: ' + output); process.exit(2); }

const browser = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find(p => fs.existsSync(p));
if (!browser) { console.error('Edge 또는 Chrome을 찾지 못함'); process.exit(3); }

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = s => esc(s)
  .replace(/&lt;(https?:\/\/.+?)&gt;/g, '<a class="url" href="$1">$1</a>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>')
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()).replace(/^(\d{4}-\d{2}-\d{2})$/, `<span class="nw">$1</span>`));

function toHtml(md) {
  const lines = md.split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length;) {
    const l = lines[i], h = l.match(/^(#{1,4}) (.+)/);
    if (!l.trim()) { i++; continue; }
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (l.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(cells(lines[i++]));
      const n = rows[0].length;
      rows.forEach(r => { if (r.length !== n) throw new Error('표의 열 수가 다름: ' + r.join(' | ')); });
      out.push(`<table class="c${n}"><thead><tr>${rows[0].map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>` +
        rows.slice(2).map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('') + '</tbody></table>');
      continue;
    }
    const list = [['ul', /^- /], ['ol', /^\d+\. /]].find(([, re]) => re.test(l));
    if (list) {
      const items = [];
      while (i < lines.length && list[1].test(lines[i])) items.push(`<li>${inline(lines[i++].replace(list[1], ''))}</li>`);
      out.push(`<${list[0]}>${items.join('')}</${list[0]}>`);
      continue;
    }
    if (l.startsWith('> ')) { out.push(`<blockquote>${inline(l.slice(2))}</blockquote>`); i++; continue; }
    out.push(`<p>${inline(l)}</p>`); i++;
  }
  return out.join('\n');
}

const css = `
@page { size: A4 landscape; margin: 14mm 13mm 15mm; @bottom-center { content: counter(page) " / " counter(pages); font: 8pt "Malgun Gothic"; color: #666; } }
body { font: 9.5pt/1.55 "Malgun Gothic", sans-serif; color: #1c232b; word-break: keep-all; overflow-wrap: anywhere; }
h1 { font-size: 20pt; margin: 0 0 10pt; padding-bottom: 7pt; border-bottom: 2pt solid #1f3a56; }
h2 { font-size: 14pt; color: #1f3a56; margin: 20pt 0 7pt; padding-bottom: 3pt; border-bottom: .7pt solid #b8c3ce; }
h3 { font-size: 11pt; margin: 13pt 0 5pt; }
h2, h3 { break-after: avoid; }
p, ul, ol { margin: 5pt 0 7pt; } ul, ol { padding-left: 16pt; } li { margin: 2pt 0; }
table { width: 100%; border-collapse: collapse; margin: 6pt 0 10pt; font-size: 8.5pt; line-height: 1.45; }
th, td { border: .6pt solid #c5ced7; padding: 4pt 6pt; text-align: left; vertical-align: top; }
th { background: #e9eef3; } thead { display: table-header-group; } tr { break-inside: avoid; }
th:first-child, td:first-child { min-width: 42pt; }
.c7 th:last-child, .c7 td:last-child, .nw { white-space: nowrap; }
p:has(+ table) { break-after: avoid; }
blockquote { margin: 8pt 0; padding: 6pt 9pt; background: #f3f5f7; font-size: 8.5pt; }
a { color: #1b5a92; text-decoration: none; } .url { word-break: break-all; }`;

const md = fs.readFileSync(input, 'utf8');
const title = (md.match(/^# (.+)/m) || [, path.basename(input)])[1];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2pdf-'));
try {
  const html = path.join(tmp, 'report.html');
  fs.writeFileSync(html, `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style><body>${toHtml(md)}</body></html>`);
  spawnSync(browser, ['--headless', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${path.join(tmp, 'profile')}`,
    `--print-to-pdf=${output}`, pathToFileURL(html).href], { timeout: 60000 });
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
}
if (!fs.existsSync(output) || fs.readFileSync(output).subarray(0, 5).toString() !== '%PDF-') { console.error('PDF 생성 실패'); process.exit(4); }
console.log(`생성 완료: ${output} (${Math.round(fs.statSync(output).size / 1024)} KB)`);
