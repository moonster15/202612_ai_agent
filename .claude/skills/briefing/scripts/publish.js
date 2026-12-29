// 사용법: node publish.js <브리핑.md> [--type 수동] [--mail <mails.json>] [--dry-run] [--force]
// 노션 "Daily Briefing" DB(Briefing.env)에 날짜별 한 줄(페이지)로 업로드한다.
// * 같은 날짜 줄이 있으면 JARVIS 구역(시작·끝 표시 블록 사이)만 교체하고, 구역 밖의 사용자 메모는 보존한다.
// * 조회·업데이트 시각만 다른 경우는 갱신하지 않는다(--force로 강제).
// * --mail: 브리핑을 로컬에 저장한 뒤 메일 조회 기록(계정별 마지막 정상 조회 시점, 반영한 Message-ID)을 갱신한다.
// 종료 코드: 0 반영·변경 없음 · 5 같은 날짜 줄 여러 개 · 6 JARVIS 구역 식별 불가 · 3 입력 오류 · 1 실패
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const C = require('./common');
const A = process.argv.slice(2), file = A[0];
const opt = k => { const i = A.indexOf(k); return i > 0 ? A[i + 1] : null; }, flag = k => A.includes(k);
if (!file || !fs.existsSync(file)) { console.log('usage: node publish.js <briefing.md> [--type 수동] [--mail mails.json] [--dry-run] [--force]'); process.exit(3); }
const md = fs.readFileSync(file, 'utf8'), date = (path.basename(file).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1];
if (!date) { console.log('ERR 파일명이 YYYY-MM-DD_ 로 시작해야 합니다'); process.exit(3); }
const type = opt('--type') || '수동', DRY = flag('--dry-run');
const START = 'JARVIS DAILY BRIEFING — 자동 생성 구역 (이 구역은 브리핑 때 교체됩니다. 메모는 구역 밖에 작성하십시오)';
const END = '— JARVIS 브리핑 끝 —';

// ---------- markdown → notion blocks ----------
function rich(s) {
  const out = [], re = /(\*\*([^*]+)\*\*)|(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))|(`([^`]+)`)/g; let i = 0, m;
  const push = (t, a = {}, link) => { for (let k = 0; k < t.length; k += 1900) out.push({ type: 'text', text: { content: t.slice(k, k + 1900), ...(link ? { link: { url: link } } : {}) }, annotations: { bold: !!a.b, code: !!a.c } }); };
  while ((m = re.exec(s))) { if (m.index > i) push(s.slice(i, m.index)); if (m[2]) push(m[2], { b: 1 }); else if (m[4]) push(m[4], {}, m[5]); else push(m[7], { c: 1 }); i = re.lastIndex; }
  if (i < s.length) push(s.slice(i)); return out.length ? out : [{ type: 'text', text: { content: '' } }];
}
const blk = (type, text, extra = {}) => ({ object: 'block', type, [type]: { rich_text: rich(text), ...extra } });
function toBlocks(src) {
  const L = src.replace(/\r/g, '').split('\n'), out = []; let i = 0;
  while (i < L.length) {
    const l = L[i];
    if (!l.trim()) { i++; continue; }
    if (/^\s*\|/.test(l)) { // table
      const rows = []; while (i < L.length && /^\s*\|/.test(L[i])) { if (!/^\s*\|[\s:|-]+\|\s*$/.test(L[i])) rows.push(L[i].trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())); i++; }
      const w = Math.max(...rows.map(r => r.length));
      out.push({ object: 'block', type: 'table', table: { table_width: w, has_column_header: true, has_row_header: false,
        children: rows.map(r => ({ object: 'block', type: 'table_row', table_row: { cells: Array.from({ length: w }, (_, k) => rich(r[k] || '')) } })) } });
      continue;
    }
    let m;
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) out.push(blk('heading_' + m[1].length, m[2]));
    else if (/^\s*(---|\*\*\*)\s*$/.test(l)) out.push({ object: 'block', type: 'divider', divider: {} });
    else if ((m = l.match(/^(\s*)([-*]|\d+\.)\s+(.*)/))) {
      const t = /\d/.test(m[2]) ? 'numbered_list_item' : 'bulleted_list_item', b = blk(t, m[3]);
      if (m[1].length >= 2 && out.length && /list_item$/.test(out[out.length - 1].type)) { const p = out[out.length - 1][out[out.length - 1].type]; (p.children ||= []).push(b); }
      else out.push(b);
    } else if ((m = l.match(/^>\s?(.*)/))) out.push(blk('quote', m[1]));
    else out.push(blk('paragraph', l.trim()));
    i++;
  }
  return out;
}

// ---------- notion api ----------
const env = C.readEnv('Briefing.env'), DB = env.NOTION_DATABASE_ID;
const H = { Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(method, p, body, tries = 3) {
  for (let t = 1; ; t++) {
    try {
      const r = await fetch('https://api.notion.com/v1/' + p, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (r.ok) return j;
      if ((r.status === 429 || r.status >= 500) && t < tries) { await sleep(1500 * t); continue; }
      throw Error(`${method} ${p.split('/')[0]} ${r.status} ${j.code || ''} ${(j.message || '').slice(0, 160)}`);
    } catch (e) { if (t >= tries || /^\w+ \w+ \d{3}/.test(e.message)) throw e; await sleep(1500 * t); }
  }
}
async function children(id) { const all = []; let c; do { const j = await api('GET', `blocks/${id}/children?page_size=100${c ? '&start_cursor=' + c : ''}`); all.push(...j.results); c = j.has_more ? j.next_cursor : null; } while (c); return all; }
const plain = b => (b[b.type]?.rich_text || []).map(t => t.plain_text).join('');

// ---------- main ----------
const norm = s => s.replace(/\r/g, '').split('\n').filter(l => !/최종 업데이트|실행 유형|조회 시각|조회 시간/.test(l)).join('\n').trim();
const hash = crypto.createHash('sha256').update(norm(md)).digest('hex');
const title = `${date} (${'일월화수목금토'[new Date(Date.parse(date + 'T12:00:00+09:00')).getUTCDay()]}) Daily Briefing`;
const oneLine = (() => { const L = md.split(/\r?\n/), k = L.findIndex(l => /^#+\s*3\.\s*한 줄 브리핑/.test(l)); if (k < 0) return ''; for (let j = k + 1; j < L.length && !/^#/.test(L[j]); j++) if (L[j].trim()) return L[j].replace(/^[-*>\s]+/, '').replace(/\*\*/g, '').trim(); return ''; })();
const props = { '제목': { title: [{ text: { content: title } }] }, '날짜': { date: { start: date } }, '요약내용': { rich_text: [{ text: { content: oneLine.slice(0, 1900) } }] } };

(async () => {
  const st = C.readState(); st.notion ||= {}; st.runs ||= [];
  // 1) 메일 조회 기록 갱신 (브리핑 파일이 로컬에 저장된 뒤에만)
  const mf = opt('--mail');
  if (mf && !DRY) {
    const mj = JSON.parse(fs.readFileSync(mf, 'utf8')); st.mail ||= {};
    for (const [a, s] of Object.entries(mj.status || {})) if (s.ok) st.mail[a] = { last_ok: mj.queried };
    st.mail.seen = [...new Set([...(st.mail.seen || []), ...mj.mails.map(m => m.messageId)])].slice(-1000);
    C.writeState(st); C.log(`메일 조회 기록 갱신 (${mj.mails.length}건 반영, 계정 ${Object.entries(mj.status || {}).map(([a, s]) => a + (s.ok ? ' 정상' : ' 실패')).join(', ')})`);
  }
  const blocks = [blk('callout', START, { icon: { type: 'emoji', emoji: '🤖' } }), ...toBlocks(md), blk('paragraph', END)];
  // 2) 같은 날짜 줄 찾기
  const q = await api('POST', `databases/${DB}/query`, { filter: { property: '날짜', date: { equals: date } } });
  const rows = q.results.filter(r => !r.archived);
  if (rows.length > 1) { console.log(`ERR ${date} 날짜 줄이 ${rows.length}개입니다. 대상을 특정할 수 없어 중단합니다.`); C.log(`노션 업로드 중단: 같은 날짜 줄 ${rows.length}개`); C.unlock(); process.exit(5); }
  if (!rows.length) {
    if (DRY) { console.log(`DRY 신규 줄 생성 예정: ${title} · 블록 ${blocks.length}개`); return; }
    const page = await api('POST', 'pages', { parent: { database_id: DB }, properties: props, children: blocks.slice(0, 100) });
    for (let k = 100; k < blocks.length; k += 100) await api('PATCH', `blocks/${page.id}/children`, { children: blocks.slice(k, k + 100) });
    return finish(st, page.id, '신규 생성', blocks.length);
  }
  const page = rows[0], prev = st.notion[date];
  if (prev && prev.hash === hash && prev.page === page.id && !flag('--force')) {
    console.log('변경 없음: 조회·업데이트 시각 외 내용이 같아 노션 갱신을 생략합니다.');
    st.runs.push({ at: C.kst(), date, type, notion: '변경 없음' }); st.runs = st.runs.slice(-200); if (!DRY) { C.writeState(st); C.log(`노션 갱신 생략 (내용 동일, ${type})`); } C.unlock(); return;
  }
  const kids = await children(page.id);
  const s = kids.findIndex(b => b.type === 'callout' && plain(b).startsWith('JARVIS DAILY BRIEFING')), e = kids.findIndex((b, k) => k > s && b.type === 'paragraph' && plain(b) === END);
  if (s < 0 && kids.length) { console.log('ERR 기존 줄에 JARVIS 구역 표시가 없습니다. 사용자 내용 보호를 위해 덮어쓰지 않고 중단합니다.'); C.log('노션 업로드 중단: JARVIS 구역 식별 불가'); C.unlock(); process.exit(6); }
  if (s >= 0 && e < 0) { console.log('ERR JARVIS 구역 끝 표시가 없습니다. 구역 범위를 확정할 수 없어 중단합니다.'); C.log('노션 업로드 중단: 구역 끝 표시 없음'); C.unlock(); process.exit(6); }
  const old = s < 0 ? [] : kids.slice(s + 1, e);
  if (DRY) { console.log(`DRY 기존 줄 갱신 예정: 구역 내 기존 블록 ${old.length}개 삭제 → 새 블록 ${blocks.length - 2}개, 구역 밖 블록 ${kids.length - old.length - (s < 0 ? 0 : 2)}개 보존`); return; }
  await api('PATCH', `pages/${page.id}`, { properties: props });
  if (s < 0) { for (let k = 0; k < blocks.length; k += 100) await api('PATCH', `blocks/${page.id}/children`, { children: blocks.slice(k, k + 100) }); }
  else {
    for (const b of old) await api('DELETE', `blocks/${b.id}`);
    let after = kids[s].id; const inner = blocks.slice(1, -1);
    for (let k = 0; k < inner.length; k += 100) { const r = await api('PATCH', `blocks/${page.id}/children`, { children: inner.slice(k, k + 100), after }); after = r.results[r.results.length - 1].id; }
  }
  return finish(st, page.id, '갱신', blocks.length);
})().catch(e => { console.log('ERR 노션 업로드 실패: ' + e.message.replace(/secret_\w+|ntn_\w+/g, '[masked]')); C.log('노션 업로드 실패: ' + e.message.slice(0, 120)); C.unlock(); process.exit(1); });

async function finish(st, pageId, what, n) {
  // 3) 검증: 줄 속성과 JARVIS 구역 블록 수 재확인
  const p = await api('GET', `pages/${pageId}`), kids = await children(pageId);
  const s = kids.findIndex(b => b.type === 'callout' && plain(b).startsWith('JARVIS DAILY BRIEFING')), e = kids.findIndex((b, k) => k > s && b.type === 'paragraph' && plain(b) === END);
  const t = p.properties['제목'].title.map(x => x.plain_text).join(''), d = p.properties['날짜'].date?.start;
  const ok = s >= 0 && e > s && e - s + 1 === n && t === title && d === date;
  console.log(`${ok ? '반영 확인' : 'ERR 반영 검증 실패'}: ${what} · ${title} · 구역 블록 ${e - s + 1}/${n} · 사용자 블록 ${kids.length - (e - s + 1)}개 보존`);
  console.log('URL ' + p.url);
  st.runs.push({ at: C.kst(), date, type, notion: ok ? what : '검증 실패' }); st.runs = st.runs.slice(-200);
  if (ok) st.notion[date] = { page: pageId, hash, updated: C.kst() };
  C.writeState(st); C.log(`노션 ${what} ${ok ? '완료(검증)' : '검증 실패'} — ${type}, 블록 ${n}`); C.unlock();
  if (!ok) process.exit(1);
}
