// 조사 보고서(md)를 노션 "자료조사" DB에 새 줄로 올린다. (config/trend.env 사용, 추가 패키지 없음)
// 사용법: node publish_notion.js <YYYY-MM-DD_주제.md> <키워드> [--dry-run]
// - 키워드·날짜는 속성에, Executive Summary는 '내용'에, 보고서 전문은 페이지 본문에 넣는다.
// - 같은 날짜·키워드 줄이 있으면 올리지 않는다. 기존 줄은 수정·삭제하지 않는다.
// 종료 코드: 0 완료 · 1 실패 · 3 입력 오류 · 5 이미 있음
const fs = require('fs'), path = require('path');
const [file, keyword] = process.argv.slice(2), DRY = process.argv.includes('--dry-run');
const date = file && (path.basename(file).match(/^(\d{4}-\d{2}-\d{2})_/) || [])[1];
if (!date || !keyword || keyword.startsWith('--') || !fs.existsSync(file)) { console.log('사용법: node publish_notion.js <YYYY-MM-DD_주제.md> <키워드> [--dry-run]'); process.exit(3); }

const env = Object.fromEntries(fs.readFileSync(path.join(__dirname, '../../../config/trend.env'), 'utf8').split(/\r?\n/)
  .map(l => l.match(/^\s*(\w+)\s*=\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim().replace(/^["']|["']$/g, '')]));

async function api(method, p, body) {
  const r = await fetch('https://api.notion.com/v1/' + p, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
  });
  const j = await r.json();
  if (!r.ok) throw Error(`${method} ${p.split('/')[0]} ${r.status} ${j.code} ${(j.message || '').slice(0, 200)}`);
  return j;
}

const text = (content, bold, url) => ({ type: 'text', text: { content, ...(url && { link: { url } }) }, annotations: { bold: !!bold } });
function rich(s) {
  const out = [], re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:[^)\s]+)\)|<(https?:[^>\s]+)>/g;
  let i = 0, m;
  while ((m = re.exec(s))) {
    if (m.index > i) out.push(text(s.slice(i, m.index)));
    out.push(m[1] ? text(m[1], true) : m[2] ? text(m[2], false, m[3]) : text(m[4], false, m[4]));
    i = re.lastIndex;
  }
  if (i < s.length) out.push(text(s.slice(i)));
  return out;
}
const block = (type, s) => ({ object: 'block', type, [type]: { rich_text: rich(s) } });

function toBlocks(md) {
  const L = md.split(/\r?\n/), out = [];
  for (let i = 0; i < L.length; i++) {
    const l = L[i]; let m;
    if (!l.trim() || /^# /.test(l)) continue; // 문서 제목은 본문에서 생략
    if (l.startsWith('|')) {
      const rows = [];
      for (; i < L.length && L[i].startsWith('|'); i++) if (!/^\|[\s:|-]+\|$/.test(L[i].trim())) rows.push(L[i].trim().replace(/^\||\|$/g, '').split('|').map(c => rich(c.trim())));
      i--;
      out.push({ object: 'block', type: 'table', table: { table_width: rows[0].length, has_column_header: true, has_row_header: false,
        children: rows.map(cells => ({ object: 'block', type: 'table_row', table_row: { cells } })) } });
    } else if ((m = l.match(/^(#{2,3}) (.+)/))) out.push(block('heading_' + m[1].length, m[2]));
    else if ((m = l.match(/^- (.+)/))) out.push(block('bulleted_list_item', m[1]));
    else if ((m = l.match(/^\d+\. (.+)/))) out.push(block('numbered_list_item', m[1]));
    else if ((m = l.match(/^> (.+)/))) out.push(block('quote', m[1]));
    else out.push(block('paragraph', l));
  }
  return out;
}
async function children(id) {
  const all = []; let c;
  do { const j = await api('GET', `blocks/${id}/children?page_size=100${c ? '&start_cursor=' + c : ''}`); all.push(...j.results); c = j.has_more && j.next_cursor; } while (c);
  return all;
}

(async () => {
  const md = fs.readFileSync(file, 'utf8'), blocks = toBlocks(md);
  const summary = ((md.match(/## 01\. Executive Summary\s+([\s\S]*?)\n## /) || [])[1] || '').replace(/\*\*/g, '').trim();
  if (!summary || summary.length > 2000) throw Error('Executive Summary를 찾지 못했거나 2000자를 넘음');
  const dup = await api('POST', `databases/${env.NOTION_DATABASE_ID}/query`, { filter: { and: [{ property: '날짜', date: { equals: date } }, { property: '키워드', title: { equals: keyword } }] } });
  if (dup.results.length) { console.log('이미 있음, 올리지 않음: ' + dup.results[0].url); process.exitCode = 5; return; }
  console.log(`키워드: ${keyword}\n날짜: ${date}\n본문 블록: ${blocks.length}개 (표 ${blocks.filter(b => b.type === 'table').length}개)\n내용:\n${summary}`);
  if (DRY) return;
  const page = await api('POST', 'pages', {
    parent: { database_id: env.NOTION_DATABASE_ID },
    properties: { '키워드': { title: [text(keyword)] }, '날짜': { date: { start: date } }, '내용': { rich_text: [text(summary)] } },
    children: blocks.slice(0, 100),
  });
  for (let k = 100; k < blocks.length; k += 100) await api('PATCH', `blocks/${page.id}/children`, { children: blocks.slice(k, k + 100) });
  // 검증: 다시 읽어 블록 종류·글자·표 행 수를 비교
  const kids = await children(page.id), p = await api('GET', `pages/${page.id}`);
  const str = b => (b[b.type].rich_text || []).map(t => t.plain_text ?? t.text.content).join('');
  let bad = kids.length === blocks.length ? 0 : 1;
  for (let i = 0; i < Math.min(kids.length, blocks.length); i++) if (kids[i].type !== blocks[i].type || str(kids[i]) !== str(blocks[i])) bad++;
  const tables = kids.filter(b => b.type === 'table'), want = blocks.filter(b => b.type === 'table');
  const rows = await Promise.all(tables.map(t => children(t.id)));
  const cell = r => r.table_row.cells.map(c => c.map(t => t.plain_text ?? t.text.content).join('')).join('|');
  rows.forEach((r, i) => { if (r.map(cell).join('\n') !== want[i]?.table.children.map(cell).join('\n')) bad++; });
  if (p.properties['내용'].rich_text.map(t => t.plain_text).join('') !== summary) bad++;
  console.log(`${bad ? '검증 실패 ' + bad + '건' : '검증 완료'}: 블록 ${kids.length}/${blocks.length}, 표 ${tables.length}/${want.length}\nURL ${p.url}`);
  if (bad) process.exitCode = 1;
})().catch(e => { console.log('실패: ' + e.message.replace(/(secret|ntn)_\w+/g, '[masked]')); process.exitCode = 1; });
