// 일정 등록: node add.js <event.json> [--allow-conflict] [--dry-run]
// 매주 반복: event.json에 "repeat": { "weekly": true, "until": "YYYY-MM-DD" } (until 포함, 종료일 필수). 모든 회차의 충돌을 확인한다.
// 종료 코드: 0 등록완료(또는 dry-run 통과) / 10 중복제외 / 11 충돌(승인대기) / 3 입력 오류 / 1 실패
const L = require('./lib');
const [file, ...flags] = process.argv.slice(2);
if (!file) L.fail('사용법: node add.js <event.json> [--allow-conflict] [--dry-run]', 3);
const x = L.readJson(file), dry = flags.includes('--dry-run'), allow = flags.includes('--allow-conflict');
(async () => {
  const res = L.buildResource(x);
  let dates = [x.date];
  if (x.repeat) {
    if (!x.repeat.weekly || !/^\d{4}-\d{2}-\d{2}$/.test(x.repeat.until || '') || x.repeat.until < x.date) L.fail('repeat: { weekly: true, until: YYYY-MM-DD } 형식 필요 (종료일 필수)', 3);
    for (let d = L.addDays(x.date, 7); d <= x.repeat.until; d = L.addDays(d, 7)) dates.push(d);
    const untilUtc = new Date(Date.parse(x.repeat.until + 'T23:59:59+09:00')).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    res.recurrence = [`RRULE:FREQ=WEEKLY;UNTIL=${untilUtc}`];
  }
  const rep = dates.length > 1 ? ` (매주 ${dates.length}회, ~${x.repeat.until})` : '';
  const items = await L.eventsAround(x.date);
  const startKey = r => r.start.date || r.start.dateTime.slice(0, 16);
  const dup = items.find(ev => (res.extendedProperties && ev.extendedProperties?.private?.jarvisSource === res.extendedProperties.private.jarvisSource)
    || (L.baseTitle(ev.summary) === L.baseTitle(res.summary) && (ev.start.date || ev.start.dateTime.slice(0, 16)) === startKey(res)));
  if (dup) {
    console.log('DUPLICATE ' + JSON.stringify(L.brief(dup)));
    if (!dry) L.log({ op: '등록', result: '중복제외', id: dup.id, title: res.summary, when: L.fmtWhen(dup), basis: '동일 일정 존재' });
    process.exit(10);
  }
  let cf = L.conflicts(res, items);
  for (const d of dates.slice(1)) { // 반복 회차별 충돌 확인
    const shift = o => o.date ? { date: L.addDays(o.date, Math.round((Date.parse(d) - Date.parse(x.date)) / 864e5)) } : { ...o, dateTime: d + o.dateTime.slice(10) };
    cf = cf.concat(L.conflicts({ start: shift(res.start), end: shift(res.end) }, await L.eventsAround(d, 0)));
  }
  if (cf.length && !allow) {
    console.log('CONFLICT ' + JSON.stringify(cf.map(L.brief)));
    if (!dry) L.log({ op: '등록', result: '승인대기', title: res.summary, when: L.fmtWhen(res) + rep, basis: `기존 일정 ${cf.length}건과 시간 겹침` });
    process.exit(11);
  }
  if (dry) { console.log('DRY-RUN OK ' + JSON.stringify({ title: res.summary, when: L.fmtWhen(res) + rep, occurrences: dates.length, conflicts: cf.length, ...(res.recurrence && { recurrence: res.recurrence }) })); return; }
  if (x.history !== false) res.description = L.withHistory(res.description, L.historyLine('등록', x.approval));
  const r = await L.api('POST', `calendars/${L.CAL}/events?sendUpdates=none`, res);
  if (!r.ok) {
    // 실패해도 실제 반영 여부를 재조회로 확인한다 (중복 등록 방지)
    const again = (await L.eventsAround(x.date)).find(ev => L.baseTitle(ev.summary) === L.baseTitle(res.summary) && (ev.start.date || ev.start.dateTime.slice(0, 16)) === startKey(res));
    L.log({ op: '등록', result: again ? '등록완료(오류 후 확인)' : '실패', id: again?.id || '', title: res.summary, when: L.fmtWhen(res), basis: r.err });
    if (again) { console.log('ADDED_AFTER_ERROR ' + JSON.stringify(L.brief(again))); return; }
    L.fail('등록 실패 ' + r.err);
  }
  const g = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(r.json.id)}`);
  let ok = g.ok && g.json.summary === res.summary && L.fmtWhen(g.json) === L.fmtWhen(r.json);
  if (ok && res.recurrence) { // 반복 회차 수 확인
    const ins = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(r.json.id)}/instances?maxResults=2500`);
    const n = (ins.json.items || []).filter(e => e.status !== 'cancelled').length;
    ok = ins.ok && n === dates.length; console.log('instances ' + n + '/' + dates.length);
  }
  L.log({ op: '등록', result: ok ? '등록완료' : '검증실패', id: r.json.id, title: res.summary, when: L.fmtWhen(r.json) + rep,
    basis: [x.approval, cf.length ? `충돌 ${cf.length}건 승인` : ''].filter(Boolean).join(' · ') });
  console.log((ok ? 'ADDED ' : 'VERIFY_FAILED ') + JSON.stringify(L.brief(r.json)));
  process.exit(ok ? 0 : 1);
})().catch(e => L.fail(e.message));
