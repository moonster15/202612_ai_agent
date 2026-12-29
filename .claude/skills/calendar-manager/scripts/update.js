// 일정 수정: node update.js <eventId> <patch.json> [--allow-conflict] [--dry-run]
// patch: { title?, date?, start?, end?, endDate?, allDay?, timeZone?, location?, status?("확정"|"일정확인필요"), note?, approval }
// 종료 코드: 0 수정완료 / 11 충돌(승인대기) / 3 입력 오류 / 4 대상 없음 / 1 실패
const L = require('./lib');
const [id, file, ...flags] = process.argv.slice(2);
if (!id || !file) L.fail('사용법: node update.js <eventId> <patch.json> [--allow-conflict] [--dry-run]', 3);
const p = L.readJson(file), dry = flags.includes('--dry-run'), allow = flags.includes('--allow-conflict');
(async () => {
  const cur = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(id)}`);
  if (!cur.ok || cur.json.status === 'cancelled') L.fail('대상 일정 없음 ' + (cur.err || 'cancelled'), 4);
  const ev = cur.json, before = L.fmtWhen(ev), beforeTitle = ev.summary;
  const body = {};
  // 시간 변경
  if (p.date || p.start || p.end || p.endDate || p.allDay) {
    const curDate = (ev.start.date || ev.start.dateTime.slice(0, 10));
    const tz = p.timeZone || ev.start.timeZone || L.TZ;
    const date = p.date || curDate;
    if (p.allDay || (!p.start && ev.start.date)) {
      body.start = { date }; body.end = { date: L.addDays(p.endDate || date, 1) };
    } else {
      const s = p.start || (ev.start.dateTime && ev.start.dateTime.slice(11, 16));
      const e = p.end || (!p.start && ev.end.dateTime && ev.end.dateTime.slice(11, 16));
      if (!s || !e) L.fail('END_REQUIRED: 시작·종료 시간을 모두 지정', 3);
      const ed = p.endDate || date;
      if (L.toEpoch(ed, e, tz) <= L.toEpoch(date, s, tz)) L.fail('종료 시간이 시작 시간보다 빠름', 3);
      body.start = { dateTime: `${date}T${s}:00`, timeZone: tz }; body.end = { dateTime: `${ed}T${e}:00`, timeZone: tz };
    }
  }
  // 제목·상태 표시
  let title = p.title ? L.baseTitle(p.title) : L.baseTitle(ev.summary);
  const pending = p.status ? p.status === '일정확인필요' : (ev.summary || '').includes(L.PENDING);
  const newTitle = (pending ? L.PENDING + ' ' : '') + title;
  if (newTitle !== ev.summary) body.summary = newTitle;
  if (p.location !== undefined) body.location = p.location;
  let desc = ev.description || '';
  if (p.status) desc = /^상태: .*$/m.test(desc) ? desc.replace(/^상태: .*$/m, '상태: ' + p.status) : desc;
  if (p.note) desc = /^참고: .*$/m.test(desc) ? desc.replace(/^참고: .*$/m, '참고: ' + p.note) : (desc ? desc + '\n' : '') + '참고: ' + p.note;
  const changes = [];
  if (body.start) changes.push(`${before} → ${L.fmtWhen(body)}`);
  if (body.summary) changes.push(`제목 ${beforeTitle} → ${body.summary}`);
  if (body.location !== undefined) changes.push('장소 변경');
  if (!changes.length && !p.note) L.fail('변경 사항 없음', 3);
  if (body.start) {
    const cf = L.conflicts(body, await L.eventsAround(body.start.date || body.start.dateTime.slice(0, 10)), id);
    if (cf.length && !allow) {
      console.log('CONFLICT ' + JSON.stringify(cf.map(L.brief)));
      if (!dry) L.log({ op: '수정', result: '승인대기', id, title: beforeTitle, when: changes.join('; '), basis: `기존 일정 ${cf.length}건과 시간 겹침` });
      process.exit(11);
    }
  }
  if (dry) { console.log('DRY-RUN OK ' + JSON.stringify({ id, changes })); return; }
  body.description = L.withHistory(desc, L.historyLine('수정: ' + (changes.join('; ') || '참고 갱신'), p.approval));
  const r = await L.api('PATCH', `calendars/${L.CAL}/events/${encodeURIComponent(id)}?sendUpdates=none`, body);
  if (!r.ok) { L.log({ op: '수정', result: '실패', id, title: beforeTitle, when: changes.join('; '), basis: r.err }); L.fail('수정 실패 ' + r.err); }
  const g = await L.api('GET', `calendars/${L.CAL}/events/${encodeURIComponent(id)}`);
  const ok = g.ok && (!body.summary || g.json.summary === body.summary) && (!body.start || L.fmtWhen(g.json) === L.fmtWhen(r.json));
  L.log({ op: '수정', result: ok ? '수정완료' : '검증실패', id, title: g.json.summary || beforeTitle, when: changes.join('; '), basis: p.approval || '' });
  console.log((ok ? 'UPDATED ' : 'VERIFY_FAILED ') + JSON.stringify({ ...L.brief(g.json), changes }));
  process.exit(ok ? 0 : 1);
})().catch(e => L.fail(e.message));
