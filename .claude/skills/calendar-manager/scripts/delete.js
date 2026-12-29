// 일정 삭제: node delete.js <eventId> "<승인 근거>" [--dry-run]
// 사용자의 직접 요청 또는 승인이 있을 때만 실행한다. 일정 ID로 1건만 삭제한다.
// 종료 코드: 0 삭제완료 / 3 입력 오류 / 4 대상 없음 / 1 실패
const L = require('./lib');
const [id, approval, ...flags] = process.argv.slice(2);
if (!id || !approval) L.fail('사용법: node delete.js <eventId> "<승인 근거>" [--dry-run]', 3);
(async () => {
  const path = `calendars/${L.CAL}/events/${encodeURIComponent(id)}`;
  const cur = await L.api('GET', path);
  if (!cur.ok || cur.json.status === 'cancelled') L.fail('대상 일정 없음 ' + (cur.err || 'cancelled'), 4);
  const b = L.brief(cur.json);
  if (flags.includes('--dry-run')) { console.log('DRY-RUN OK ' + JSON.stringify(b)); return; }
  const r = await L.api('DELETE', path + '?sendUpdates=none');
  const g = await L.api('GET', path);
  const gone = g.status === 404 || g.status === 410 || g.json.status === 'cancelled';
  L.log({ op: '삭제', result: gone ? '삭제완료' : '실패', id, title: b.title, when: b.when, basis: approval + (r.ok ? '' : ' · ' + r.err) });
  if (!gone) L.fail('삭제 확인 실패 ' + r.err);
  console.log('DELETED ' + JSON.stringify(b));
})().catch(e => L.fail(e.message));
