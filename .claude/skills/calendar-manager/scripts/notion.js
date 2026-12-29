// 노션 "일정 관리" DB (calender.env의 NOTION_TOKEN, NOTION_DATABASE_ID)
//   node notion.js check
//   node notion.js list <YYYY-MM-DD> [YYYY-MM-DD]
//   node notion.js add <event.json> [--allow-conflict] [--dry-run]
//   node notion.js update <pageId> <patch.json> [--allow-conflict] [--dry-run]
//   node notion.js delete <pageId> "<승인 근거>" [--dry-run]      (노션 휴지통으로 이동, 30일 내 복구 가능)
// 종료 코드: 0 완료 / 10 중복제외 / 11 충돌(승인대기) / 3 입력 오류 / 4 대상 없음 / 1 실패
// DB 속성: 일정(title) · 날짜(date) · 카테고리(select) · 완료(checkbox). DB 구조(속성·선택지)는 바꾸지 않는다.
const L = require('./lib');
const TOKEN = L.env.NOTION_TOKEN, DB = (L.env.NOTION_DATABASE_ID || '').replace(/-/g, '');
const mask = s => L.mask(String(s)).split(TOKEN || '\u0000').join('****');
const fail = (m, c = 1) => { console.log('ERROR ' + mask(m)); process.exit(c); };
if (!TOKEN || !DB) fail('calender.env에 NOTION_TOKEN 또는 NOTION_DATABASE_ID 없음');
const P = { title: '일정', date: '날짜', cat: '카테고리', done: '완료' };

async function n(p, body, method) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://api.notion.com/v1/' + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body) });
    const j = await r.json();
    if (r.status === 429 && i < 5) { await new Promise(s => setTimeout(s, 2000 * (i + 1))); continue; }
    if (!r.ok) { const e = Error(`Notion ${r.status} ${j.code}: ${mask(j.message || '').slice(0, 200)}`); e.status = r.status; throw e; }
    return j;
  }
}
const txt = a => (a || []).map(x => x.plain_text).join('');
const row = r => ({ id: r.id.replace(/-/g, ''), title: txt(r.properties[P.title].title), date: r.properties[P.date].date,
  category: r.properties[P.cat].select?.name || '', done: !!r.properties[P.done].checkbox, archived: !!r.archived });
const when = d => !d ? '(날짜 없음)' : !d.start.includes('T') ? d.start + ' 종일' + (d.end && d.end !== d.start ? ` ~ ${d.end}` : '')
  : `${d.start.slice(0, 10)} ${d.start.slice(11, 16)}` + (d.end ? `~${d.end.slice(0, 10) === d.start.slice(0, 10) ? '' : d.end.slice(0, 10) + ' '}${d.end.slice(11, 16)}` : '');
const ep = s => s.includes('T') ? Date.parse(s) : Date.parse(s + 'T00:00:00+09:00');
const kstIso = epoch => new Date(epoch + 9 * 3600e3).toISOString().slice(0, 19) + '.000+09:00';
const base = t => L.baseTitle(t);

async function rowsBetween(from, to) {
  const out = []; let cursor;
  do {
    const j = await n(`databases/${DB}/query`, { page_size: 100, ...(cursor && { start_cursor: cursor }),
      filter: { and: [{ property: P.date, date: { on_or_after: from } }, { property: P.date, date: { on_or_before: to } }] } });
    out.push(...j.results.map(row)); cursor = j.has_more && j.next_cursor;
  } while (cursor);
  return out;
}
async function options() { return (await n(`databases/${DB}`)).properties[P.cat].select.options.map(o => o.name); }

// event.json → 노션 날짜. 시간은 KST(+09:00)로 저장, 해외 시간대는 변환하고 원래 시간대를 본문에 남긴다.
function toDate(x) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date || '')) fail('date(YYYY-MM-DD) 필수', 3);
  if (!x.start) return { start: x.date, ...(x.endDate && x.endDate !== x.date && { end: x.endDate }) };
  if (!x.end) fail('END_REQUIRED: 종료 시간 없음 — 승인된 임시값(기본 1시간)을 end에 지정', 3);
  const tz = x.timeZone || L.TZ, s = L.toEpoch(x.date, x.start, tz), e = L.toEpoch(x.endDate || x.date, x.end, tz);
  if (e <= s) fail('종료 시간이 시작 시간보다 빠름', 3);
  return { start: kstIso(s), end: kstIso(e) };
}
function overlaps(d, rows, selfId) {
  if (!d.start.includes('T')) return []; // 종일 일정은 충돌로 보지 않는다
  const s = ep(d.start), e = ep(d.end);
  return rows.filter(r => r.id !== selfId && r.date && r.date.start.includes('T')).filter(r => {
    const a = ep(r.date.start), b = r.date.end ? ep(r.date.end) : a; return a < e && s < (b > a ? b : a + 1); });
}
const para = t => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: String(t).slice(0, 1900) } }] } });
const pub = r => ({ id: r.id, title: r.title, when: when(r.date), category: r.category, done: r.done });
const logN = o => L.log({ ...o, op: '노션 ' + o.op, basis: ['노션 일정 관리 DB', o.basis].filter(Boolean).join(' · ') });

const [cmd, a1, a2, ...rest] = process.argv.slice(2);
const flags = [a1, a2, ...rest].filter(v => v && v.startsWith('--')), dry = flags.includes('--dry-run'), allow = flags.includes('--allow-conflict');

(async () => {
  if (cmd === 'check') {
    const me = await n('users/me'); console.log('token: OK (' + me.type + ')');
    const d = await n(`databases/${DB}`);
    console.log('database: OK, props=' + Object.entries(d.properties).map(([k, v]) => k + ':' + v.type).join(', '));
    const miss = Object.values(P).filter(k => !d.properties[k]); if (miss.length) fail('필수 속성 없음: ' + miss.join(', '));
    console.log('카테고리 선택지: ' + d.properties[P.cat].select.options.map(o => o.name).join(', '));
    const q = await n(`databases/${DB}/query`, { page_size: 100 }); console.log('rows(first page): ' + q.results.length + (q.has_more ? '+' : ''));
    return;
  }
  if (cmd === 'list') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a1 || '')) fail('사용법: node notion.js list <YYYY-MM-DD> [YYYY-MM-DD]', 3);
    const rs = await rowsBetween(a1, a2 && !a2.startsWith('--') ? a2 : a1);
    console.log(`COUNT ${rs.length} (${a1}${a2 ? ' ~ ' + a2 : ''}, 노션 일정 관리, KST)`);
    for (const r of rs.sort((x, y) => ep(x.date.start) - ep(y.date.start))) console.log(JSON.stringify(pub(r)));
    return;
  }
  if (cmd === 'add') {
    if (!a1 || a1.startsWith('--')) fail('사용법: node notion.js add <event.json> [--allow-conflict] [--dry-run]', 3);
    const x = L.readJson(a1); if (!x.title) fail('title 필수', 3);
    const title = (x.status === '일정확인필요' ? L.PENDING + ' ' : '') + base(x.title), date = toDate(x);
    if (x.category && !(await options()).includes(x.category)) fail(`카테고리 '${x.category}'는 DB 선택지에 없음 — 선택지 추가는 DB 구조 변경이므로 사용자 승인 필요`, 3);
    const day = date.start.slice(0, 10), near = await rowsBetween(L.addDays(day, -1), L.addDays(day, 1));
    const dup = near.find(r => base(r.title) === base(title) && r.date && (r.date.start.includes('T') ? ep(r.date.start) : r.date.start) === (date.start.includes('T') ? ep(date.start) : date.start));
    if (dup) { console.log('DUPLICATE ' + JSON.stringify(pub(dup))); if (!dry) logN({ op: '등록', result: '중복제외', id: dup.id, title, when: when(date), basis: '동일 일정 존재' }); process.exit(10); }
    const cf = overlaps(date, near);
    if (cf.length && !allow) { console.log('CONFLICT ' + JSON.stringify(cf.map(pub))); if (!dry) logN({ op: '등록', result: '승인대기', title, when: when(date), basis: `기존 일정 ${cf.length}건과 시간 겹침` }); process.exit(11); }
    if (dry) { console.log('DRY-RUN OK ' + JSON.stringify({ title, when: when(date), category: x.category || '', conflicts: cf.length })); return; }
    const lines = [['상태', x.status], ['장소', x.location], ['참석자', x.attendees], ['요약', x.summary],
      ['원래 시간대', x.timeZone && x.timeZone !== L.TZ ? `${x.timeZone} ${x.date} ${x.start || ''}~${x.end || ''}` : ''], ['출처', x.source], ['참고', x.note]]
      .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
    if (x.history !== false) lines.push(`처리 이력: ${L.kstNow()} 등록 (승인: ${x.approval || '미기재'})`);
    const pg = await n('pages', { parent: { database_id: DB }, properties: { [P.title]: { title: [{ text: { content: title } }] }, [P.date]: { date },
      ...(x.category && { [P.cat]: { select: { name: x.category } } }), [P.done]: { checkbox: false } }, ...(lines.length && { children: lines.map(para) }) });
    const g = row(await n('pages/' + pg.id)), ok = g.title === title && when(g.date) === when(date);
    logN({ op: '등록', result: ok ? '등록완료' : '검증실패', id: g.id, title, when: when(date), basis: [x.approval, cf.length ? `충돌 ${cf.length}건 승인` : ''].filter(Boolean).join(' · ') });
    console.log((ok ? 'ADDED ' : 'VERIFY_FAILED ') + JSON.stringify(pub(g))); process.exit(ok ? 0 : 1);
  }
  if (cmd === 'update') {
    if (!a1 || !a2) fail('사용법: node notion.js update <pageId> <patch.json> [--allow-conflict] [--dry-run]', 3);
    const p = L.readJson(a2);
    let cur; try { cur = row(await n('pages/' + a1)); } catch (e) { fail('대상 없음 ' + e.message, 4); }
    if (cur.archived) fail('대상이 휴지통에 있음', 4);
    const props = {}, changes = [];
    if (p.date || p.start || p.end || p.endDate || p.allDay) {
      const d0 = cur.date || { start: p.date };
      const x = { date: p.date || d0.start.slice(0, 10), timeZone: p.timeZone, endDate: p.endDate,
        start: p.allDay ? undefined : p.start || (d0.start.includes('T') ? d0.start.slice(11, 16) : undefined),
        end: p.allDay ? undefined : p.end || (!p.start && d0.end && d0.end.includes('T') ? d0.end.slice(11, 16) : undefined) };
      const date = toDate(x); props[P.date] = { date }; changes.push(`${when(cur.date)} → ${when(date)}`);
      const day = date.start.slice(0, 10), cf = overlaps(date, await rowsBetween(L.addDays(day, -1), L.addDays(day, 1)), cur.id);
      if (cf.length && !allow) { console.log('CONFLICT ' + JSON.stringify(cf.map(pub))); if (!dry) logN({ op: '수정', result: '승인대기', id: cur.id, title: cur.title, when: changes.join('; '), basis: `기존 일정 ${cf.length}건과 시간 겹침` }); process.exit(11); }
    }
    const pending = p.status ? p.status === '일정확인필요' : cur.title.includes(L.PENDING);
    const title = (pending ? L.PENDING + ' ' : '') + base(p.title || cur.title);
    if (title !== cur.title) { props[P.title] = { title: [{ text: { content: title } }] }; changes.push(`제목 ${cur.title} → ${title}`); }
    if (p.category && p.category !== cur.category) {
      if (!(await options()).includes(p.category)) fail(`카테고리 '${p.category}'는 DB 선택지에 없음`, 3);
      props[P.cat] = { select: { name: p.category } }; changes.push(`카테고리 ${cur.category || '-'} → ${p.category}`);
    }
    if (typeof p.done === 'boolean' && p.done !== cur.done) { props[P.done] = { checkbox: p.done }; changes.push(`완료 ${cur.done} → ${p.done}`); }
    if (!changes.length && !p.note) fail('변경 사항 없음', 3);
    if (dry) { console.log('DRY-RUN OK ' + JSON.stringify({ id: cur.id, changes })); return; }
    if (Object.keys(props).length) await n('pages/' + a1, { properties: props }, 'PATCH');
    const hist = [p.note && `참고(추가): ${p.note}`, `처리 이력: ${L.kstNow()} 수정 — ${changes.join('; ') || '참고 추가'} (승인: ${p.approval || '미기재'})`].filter(Boolean);
    await n(`blocks/${a1}/children`, { children: hist.map(para) }, 'PATCH');
    const g = row(await n('pages/' + a1)), ok = g.title === title && (!props[P.date] || when(g.date) === when(props[P.date].date));
    logN({ op: '수정', result: ok ? '수정완료' : '검증실패', id: g.id, title: g.title, when: changes.join('; '), basis: p.approval || '' });
    console.log((ok ? 'UPDATED ' : 'VERIFY_FAILED ') + JSON.stringify({ ...pub(g), changes })); process.exit(ok ? 0 : 1);
  }
  if (cmd === 'delete') {
    if (!a1 || !a2 || a2.startsWith('--')) fail('사용법: node notion.js delete <pageId> "<승인 근거>" [--dry-run]', 3);
    let cur; try { cur = row(await n('pages/' + a1)); } catch (e) { fail('대상 없음 ' + e.message, 4); }
    if (cur.archived) fail('이미 휴지통에 있음', 4);
    if (dry) { console.log('DRY-RUN OK ' + JSON.stringify(pub(cur))); return; }
    await n('pages/' + a1, { archived: true }, 'PATCH');
    const g = row(await n('pages/' + a1));
    logN({ op: '삭제', result: g.archived ? '삭제완료(휴지통)' : '실패', id: cur.id, title: cur.title, when: when(cur.date), basis: a2 });
    if (!g.archived) fail('삭제 확인 실패');
    console.log('DELETED ' + JSON.stringify(pub(cur))); return;
  }
  fail('명령: check | list | add | update | delete', 3);
})().catch(e => fail(e.message));
