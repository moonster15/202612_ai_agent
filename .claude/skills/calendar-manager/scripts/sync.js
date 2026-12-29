// 구글 기본 캘린더 ↔ 노션 "일정 관리" DB 양방향 동기화 (사용자 지시 2026-12-23)
//   node sync.js            계획만 출력 (변경 없음)
//   node sync.js --apply    일반 변경은 반영, 특이 사항은 보류하고 목록 출력
// 종료 코드: 0 완료(특이 사항 없음) / 12 특이 사항 있음(보류) / 1 실패
// 범위: 오늘(KST) 이후 일정. 구글 반복 일정은 종료일이 있으면 전 회차(최대 2년), 종료일이 없으면 8주 이내 회차.
// 동기화 항목: 일정명, 날짜·시간. (장소·설명·카테고리는 새로 만들 때만 옮긴다)
// 상태: calendar_log/sync_state.json (짝 정보와 마지막 동기화 시점의 지문). 인증정보는 기록하지 않는다.
const fs = require('fs'), path = require('path');
const L = require('./lib');
const APPLY = process.argv.includes('--apply');
const TOKEN = L.env.NOTION_TOKEN, DB = (L.env.NOTION_DATABASE_ID || '').replace(/-/g, '');
if (!TOKEN || !DB) L.fail('calender.env에 NOTION_TOKEN 또는 NOTION_DATABASE_ID 없음');
const STATE = path.join(L.LOGDIR, 'sync_state.json');
const MAX_DELETE = 5; // 한 번에 이보다 많이 삭제되면 특이 사항으로 보류
const today = L.kstNow().slice(0, 10), horizon = L.addDays(today, 730), openEnd = L.addDays(today, 56);

// ---------- Notion ----------
async function n(p, body, method) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://api.notion.com/v1/' + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const j = await r.json();
    if (r.status === 429 && i < 5) { await new Promise(s => setTimeout(s, 2000 * (i + 1))); continue; }
    if (!r.ok) { const e = Error(`Notion ${r.status} ${j.code}`); e.status = r.status; throw e; }
    return j;
  }
}
const txt = a => (a || []).map(x => x.plain_text).join('');
const nrow = r => ({ id: r.id.replace(/-/g, ''), title: txt(r.properties['일정'].title), date: r.properties['날짜'].date,
  category: r.properties['카테고리'].select?.name || '', archived: !!r.archived || !!r.in_trash });
async function notionRows() {
  const out = []; let cursor;
  do {
    const j = await n(`databases/${DB}/query`, { page_size: 100, ...(cursor && { start_cursor: cursor }), filter: { property: '날짜', date: { on_or_after: today } } });
    out.push(...j.results.map(nrow)); cursor = j.has_more && j.next_cursor;
  } while (cursor);
  return out.filter(r => r.date);
}
const para = t => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: String(t).slice(0, 1900) } }] } });

// ---------- 정규화 ----------
const kst = ep => new Date(ep + 9 * 3600e3).toISOString().slice(0, 16);
function fpG(ev) {
  if (ev.start.date) return { t: ev.summary || '', ad: true, s: ev.start.date, e: L.addDays(ev.end.date, -1) };
  return { t: ev.summary || '', ad: false, s: kst(Date.parse(ev.start.dateTime)), e: kst(Date.parse(ev.end.dateTime)) };
}
function fpN(r) {
  const d = r.date, ad = !d.start.includes('T');
  if (ad) return { t: r.title, ad, s: d.start, e: d.end ? d.end.slice(0, 10) : d.start };
  return { t: r.title, ad, s: kst(Date.parse(d.start)), e: d.end ? kst(Date.parse(d.end)) : null };
}
const key = f => JSON.stringify([f.t, f.ad, f.s, f.e]);
const show = f => `${f.t} / ${f.ad ? f.s + (f.e !== f.s ? ' ~ ' + f.e : '') + ' 종일' : f.s.replace('T', ' ') + '~' + (f.e ? (f.e.slice(0, 10) === f.s.slice(0, 10) ? f.e.slice(11) : f.e.replace('T', ' ')) : '(종료 없음)')}`;
const same = (a, b) => L.baseTitle(a.t) === L.baseTitle(b.t) && a.s === b.s;
const toNDate = f => f.ad ? { start: f.s, ...(f.e && f.e !== f.s && { end: f.e }) } : { start: f.s + ':00.000+09:00', end: f.e + ':00.000+09:00' };
const toGTime = f => f.ad ? { start: { date: f.s }, end: { date: L.addDays(f.e, 1) } }
  : { start: { dateTime: f.s + ':00+09:00', timeZone: L.TZ }, end: { dateTime: f.e + ':00+09:00', timeZone: L.TZ } };

// ---------- Google ----------
const masters = {};
async function master(id) {
  if (!(id in masters)) { const r = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(id)}`); masters[id] = r.ok ? r.json : null; }
  return masters[id];
}
async function googleEvents() {
  const out = []; let pageToken;
  do {
    const q = new URLSearchParams({ timeMin: today + 'T00:00:00+09:00', timeMax: horizon + 'T00:00:00+09:00', singleEvents: 'true',
      orderBy: 'startTime', maxResults: '2500', timeZone: L.TZ, ...(pageToken && { pageToken }) });
    const r = await L.api('GET', `calendars/${L.CAL}/events?` + q);
    if (!r.ok) L.fail('구글 조회 실패 ' + r.err);
    out.push(...r.json.items.filter(e => e.status !== 'cancelled')); pageToken = r.json.nextPageToken;
  } while (pageToken);
  const keep = [];
  for (const ev of out) {
    if (ev.eventType === 'birthday') continue; // 연락처 생일 일정은 동기화하지 않는다
    if (ev.recurringEventId) {
      const m = await master(ev.recurringEventId), rule = (m?.recurrence || []).join(';');
      const bounded = /UNTIL=|COUNT=/.test(rule);
      if (!bounded && (ev.start.date || ev.start.dateTime.slice(0, 10)) > openEnd) continue;
    }
    keep.push(ev);
  }
  return keep;
}
const gGet = async id => { const r = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(id)}`); return r.ok && r.json.status !== 'cancelled' ? r.json : null; };
const nGet = async id => { try { const r = nrow(await n('pages/' + id)); return r.archived || !r.date ? null : r; } catch (e) { if (e.status === 404) return null; throw e; } };

(async () => {
  const st = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { pairs: [] };
  const options = (await n(`databases/${DB}`)).properties['카테고리'].select.options.map(o => o.name);
  const G = await googleEvents(), N = await notionRows();
  const gMap = new Map(G.map(e => [e.id, e])), nMap = new Map(N.map(r => [r.id, r]));
  const actions = [], special = [], pairedG = new Set(), pairedN = new Set();

  // 1) 기존 짝: 어느 쪽이 바뀌었는지 비교
  for (const p of st.pairs) {
    const g = gMap.get(p.g) || await gGet(p.g), r = nMap.get(p.n) || await nGet(p.n);
    pairedG.add(p.g); pairedN.add(p.n);
    if (!g && !r) { actions.push({ type: 'forget', p }); continue; }
    const gf = g && fpG(g), nf = r && fpN(r);
    const gCh = g && key(gf) !== p.gfp, nCh = r && key(nf) !== p.nfp;
    if (!g) { nCh ? special.push({ issue: '구글에서 삭제됐는데 노션에서 내용이 바뀜', notion: show(nf), p }) : actions.push({ type: 'delN', p, r, f: nf }); continue; }
    if (!r) {
      if (gCh) special.push({ issue: '노션에서 삭제됐는데 구글에서 내용이 바뀜', google: show(gf), p });
      else if (g.organizer && g.organizer.self === false) special.push({ issue: '노션에서 삭제됨 — 구글 일정이 다른 사람이 만든 초대 일정이라 삭제 확인 필요', google: show(gf), p });
      else actions.push({ type: 'delG', p, g, f: gf });
      continue;
    }
    if (gCh && nCh && key(gf) !== key(nf)) { special.push({ issue: '양쪽에서 서로 다르게 수정됨', google: show(gf), notion: show(nf), p }); continue; }
    if (gCh && key(gf) !== key(nf)) actions.push({ type: 'updN', p, g, r, f: gf, from: nf });
    else if (nCh && key(gf) !== key(nf)) {
      if (!nf.ad && !nf.e) special.push({ issue: '노션 일정의 종료 시간이 없음 — 구글에 반영하려면 종료 시간 필요', notion: show(nf), p });
      else if (g.organizer && g.organizer.self === false) special.push({ issue: '노션에서 수정됨 — 구글 일정이 다른 사람이 만든 초대 일정이라 수정 확인 필요', google: show(gf), notion: show(nf), p });
      else actions.push({ type: 'updG', p, g, r, f: nf, from: gf });
    } else if (gCh || nCh) actions.push({ type: 'refresh', p, gf, nf });
  }

  // 2) 짝이 없는 일정: 같은 일정명(상태 표시 제외) + 같은 시작이면 짝짓기, 없으면 반대쪽에 생성
  const freeN = N.filter(r => !pairedN.has(r.id));
  for (const g of G.filter(e => !pairedG.has(e.id))) {
    const gf = fpG(g), cands = freeN.filter(r => !pairedN.has(r.id) && same(gf, fpN(r)));
    if (cands.length > 1) { special.push({ issue: `노션에 같은 일정 후보가 ${cands.length}건 있음 — 짝을 정할 수 없음`, google: show(gf) }); continue; }
    if (cands.length === 1) {
      const r = cands[0], nf = fpN(r); pairedN.add(r.id); pairedG.add(g.id);
      if (key(gf) !== key(nf)) special.push({ issue: '같은 일정으로 보이나 내용이 다름 (최초 짝짓기)', google: show(gf), notion: show(nf), link: { g: g.id, n: r.id } });
      else actions.push({ type: 'link', g, r, gf, nf });
      continue;
    }
    actions.push({ type: 'createN', g, f: gf });
  }
  for (const r of freeN.filter(r => !pairedN.has(r.id))) {
    const nf = fpN(r);
    if (!nf.ad && !nf.e) { special.push({ issue: '노션 일정의 종료 시간이 없음 — 구글에 만들려면 종료 시간 필요', notion: show(nf) }); continue; }
    actions.push({ type: 'createG', r, f: nf });
  }

  // 3) 대량 삭제 보호
  const dels = actions.filter(a => a.type === 'delN' || a.type === 'delG');
  if (dels.length > MAX_DELETE) for (const a of dels) { actions.splice(actions.indexOf(a), 1); special.push({ issue: `한 번에 ${dels.length}건 삭제 감지 — 일괄 삭제 확인 필요`, [a.type === 'delN' ? 'notion' : 'google']: show(a.f), p: a.p }); }

  const label = { createN: '노션에 생성', createG: '구글에 생성', updN: '노션 수정', updG: '구글 수정', delN: '노션 삭제', delG: '구글 삭제' };
  const visible = actions.filter(a => label[a.type]);
  console.log(`SCAN 구글 ${G.length}건 · 노션 ${N.length}건 · 기존 짝 ${st.pairs.length}건 (기준 ${today} 이후)`);
  for (const a of visible) console.log(`PLAN ${label[a.type]}: ${a.from ? show(a.from) + ' → ' : ''}${show(a.f)}`);
  for (const s of special) console.log('SPECIAL ' + JSON.stringify({ issue: s.issue, ...(s.google && { google: s.google }), ...(s.notion && { notion: s.notion }) }));
  console.log(`SUMMARY 반영 ${visible.length}건 · 짝 연결 ${actions.filter(a => a.type === 'link').length}건 · 특이 사항 ${special.length}건`);
  if (!APPLY) { console.log('(계획만 출력 — 변경 없음. 반영하려면 --apply)'); process.exit(special.length ? 12 : 0); }

  // 4) 반영
  const pairs = st.pairs.filter(p => !actions.some(a => a.type === 'forget' && a.p === p));
  const setPair = (g, nid, gf, nf) => { const i = pairs.findIndex(p => p.g === g || p.n === nid); const v = { g, n: nid, gfp: key(gf), nfp: key(nf) }; i >= 0 ? pairs[i] = v : pairs.push(v); };
  const dropPair = p => { const i = pairs.indexOf(p); if (i >= 0) pairs.splice(i, 1); };
  const save = () => { fs.mkdirSync(L.LOGDIR, { recursive: true }); fs.writeFileSync(STATE + '.tmp', JSON.stringify({ updated: L.kstNow(), pairs }, null, 1)); fs.renameSync(STATE + '.tmp', STATE); };
  const log = (op, result, a, basis = '') => L.log({ op: '동기화 ' + op, result, id: a.g?.id || a.r?.id || a.p?.g || '', title: a.f?.t || '', when: a.f ? show(a.f).split(' / ').slice(1).join(' / ') : '', basis: ['사용자 지시 2026-12-23 (두 캘린더 일치 유지)', basis].filter(Boolean).join(' · ') });
  let done = 0, failed = 0;
  for (const a of actions) {
    try {
      if (a.type === 'link' || a.type === 'refresh') { a.type === 'link' ? setPair(a.g.id, a.r.id, a.gf, a.nf) : (a.p.gfp = key(a.gf), a.p.nfp = key(a.nf)); continue; }
      if (a.type === 'forget') continue;
      if (a.type === 'createN') {
        const cat = (a.g.description || '').match(/^구분: (.+)$/m)?.[1];
        const lines = [a.g.location && '장소: ' + a.g.location, '출처: 구글 캘린더 동기화', `처리 이력: ${L.kstNow()} 구글 → 노션 생성`].filter(Boolean);
        const pg = await n('pages', { parent: { database_id: DB }, properties: { '일정': { title: [{ text: { content: a.f.t } }] }, '날짜': { date: toNDate(a.f) },
          ...(cat && options.includes(cat) && { '카테고리': { select: { name: cat } } }), '완료': { checkbox: false } }, children: lines.map(para) });
        const r = await nGet(pg.id); if (!r || key(fpN(r)) !== key(a.f)) throw Error('생성 후 확인 불일치');
        setPair(a.g.id, r.id, a.f, fpN(r)); log('노션 생성', '등록완료', { ...a, r });
      } else if (a.type === 'createG') {
        const desc = [a.r.category && '구분: ' + a.r.category, '출처: 노션 캘린더 동기화', '--- 처리 이력 ---', `${L.kstNow()} 노션 → 구글 생성`].filter(Boolean).join('\n');
        const c = await L.api('POST', `calendars/${L.CAL}/events?sendUpdates=none`, { summary: a.f.t, ...toGTime(a.f), description: desc });
        if (!c.ok) throw Error(c.err);
        const g = await gGet(c.json.id); if (!g || key(fpG(g)) !== key(a.f)) throw Error('생성 후 확인 불일치');
        setPair(g.id, a.r.id, fpG(g), a.f); log('구글 생성', '등록완료', { ...a, g });
      } else if (a.type === 'updN') {
        await n('pages/' + a.r.id, { properties: { '일정': { title: [{ text: { content: a.f.t } }] }, '날짜': { date: toNDate(a.f) } } }, 'PATCH');
        await n(`blocks/${a.r.id}/children`, { children: [para(`처리 이력: ${L.kstNow()} 구글 변경 반영 — ${show(a.from)} → ${show(a.f)}`)] }, 'PATCH');
        const r = await nGet(a.r.id); if (!r || key(fpN(r)) !== key(a.f)) throw Error('수정 후 확인 불일치');
        setPair(a.g.id, r.id, a.f, fpN(r)); log('노션 수정', '수정완료', a, show(a.from) + ' → 구글 변경 반영');
      } else if (a.type === 'updG') {
        const c = await L.api('PATCH', `calendars/${L.CAL}/events/${encodeURIComponent(a.g.id)}?sendUpdates=none`, { summary: a.f.t, ...toGTime(a.f) });
        if (!c.ok) throw Error(c.err);
        const g = await gGet(a.g.id); if (!g || key(fpG(g)) !== key(a.f)) throw Error('수정 후 확인 불일치');
        setPair(g.id, a.r.id, fpG(g), a.f); log('구글 수정', '수정완료', a, show(a.from) + ' → 노션 변경 반영');
      } else if (a.type === 'delN') {
        await n('pages/' + a.r.id, { archived: true }, 'PATCH');
        if (await nGet(a.r.id)) throw Error('삭제 후 확인 불일치');
        dropPair(a.p); log('노션 삭제', '삭제완료(휴지통)', a, '구글에서 삭제됨');
      } else if (a.type === 'delG') {
        const c = await L.api('DELETE', `calendars/${L.CAL}/events/${encodeURIComponent(a.g.id)}?sendUpdates=none`);
        if (await gGet(a.g.id)) throw Error('삭제 후 확인 불일치 ' + (c.err || ''));
        dropPair(a.p); log('구글 삭제', '삭제완료', a, '노션에서 삭제됨');
      }
      done++; save();
    } catch (e) { failed++; console.log(`FAILED ${label[a.type] || a.type}: ${a.f ? show(a.f) : ''} — ${L.mask(e.message)}`); log(label[a.type] || a.type, '실패', a, L.mask(e.message)); }
  }
  save();
  for (const s of special) L.log({ op: '동기화 보류', result: '특이 사항', title: (s.google || s.notion || '').split(' / ')[0], when: [s.google && 'G: ' + s.google.split(' / ').slice(1).join(' / '), s.notion && 'N: ' + s.notion.split(' / ').slice(1).join(' / ')].filter(Boolean).join(' · '), basis: s.issue });
  console.log(`APPLIED 반영 ${done}건 · 실패 ${failed}건 · 특이 사항 보류 ${special.length}건`);
  process.exit(failed ? 1 : special.length ? 12 : 0);
})().catch(e => L.fail(e.message));
