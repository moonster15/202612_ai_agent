// 사용법: node load.js <수집.json> <요약.json> [--dry-run]
// 요약.json: [{ "id": "M001", "sender": "...", "company": "...", "summary": "...", "title": "(제목 없는 메일만)" }]
const fs = require('fs');
const { env, mask, sleep, notion, listRows, key, NO } = require('./lib');
const [, , cf, sf, dry] = process.argv;
(async () => {
  const { mails } = JSON.parse(fs.readFileSync(cf, 'utf8')), sums = JSON.parse(fs.readFileSync(sf, 'utf8')), by = new Map(mails.map(m => [m.id, m])), used = new Set(), bad = [], rows = [];
  for (const s of sums) { const m = by.get(s.id);
    if (!m) { bad.push(`${s.id}: 수집 목록에 없음`); continue; } if (used.has(s.id)) { bad.push(`${s.id}: 중복`); continue; } used.add(s.id);
    const r = { title: m.subject.replace(/\s+/g, ' ') || (s.title?.startsWith(NO) ? s.title : `${NO} ${s.title || ''}`.trim()), sender: s.sender, company: s.company || '미확인', date: m.date, summary: s.summary };
    if (!r.sender || !r.summary) bad.push(`${s.id}: 발신자 또는 요약 없음`);
    if (/[\w.+-]+@[\w-]+\.\w/.test(r.sender + r.company + r.summary)) bad.push(`${s.id}: 이메일 주소 포함`);
    if (Object.values(r).some(v => String(v).length > 2000)) bad.push(`${s.id}: 2000자 초과`);
    rows.push(r); }
  const missing = mails.filter(m => !used.has(m.id)).map(m => m.id); if (missing.length) bad.push('요약 누락: ' + missing.join(', '));
  if (bad.length) { console.log('검증 실패, 적재하지 않음\n' + bad.join('\n')); process.exit(1); }
  // 수집 이후 이미 적재된 행(중단 후 재실행 등)은 발신자까지 같을 때 건너뛴다.
  const same = r => key(r.title, r.date) + '|' + r.sender + '|' + r.summary, have = new Set((await listRows()).map(same)), todo = rows.filter(r => !have.has(same(r)));
  console.log(`대상 ${rows.length}건, 이미 적재 ${rows.length - todo.length}건, 신규 ${todo.length}건`); if (dry) return console.log('dry-run: 적재하지 않음');
  const T = s => [{ text: { content: s } }]; let n = 0;
  try { for (const r of todo) { await notion('pages', { parent: { database_id: env.NOTION_DATABASE_ID }, properties: { '제목': { title: T(r.title) }, '발신자': { rich_text: T(r.sender) }, '회사명': { rich_text: T(r.company) }, '날짜': { date: { start: r.date } }, '내용 요약': { rich_text: T(r.summary) } } }); n++; await sleep(350); } }
  catch (e) { console.log(`적재 중단: ${n}/${todo.length}건 완료 | ${mask(e.message)}`); process.exitCode = 2; }
  const now = new Set((await listRows()).map(same)), lost = rows.filter(r => !now.has(same(r)));
  console.log(`적재 ${n}건, 재조회 확인 ${rows.length - lost.length}/${rows.length}건`); if (lost.length) { console.log('미확인: ' + lost.map(r => r.title).join(' / ')); process.exitCode = 2; }
})().catch(e => { console.log('ERR', mask(e.message)); process.exit(1); });
