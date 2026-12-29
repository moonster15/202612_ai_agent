// 일정 조회 (읽기 전용): node list.js <YYYY-MM-DD> [YYYY-MM-DD 종료일, 포함]
// 기본 캘린더의 일정을 한 줄에 하나씩 JSON으로 출력한다. 로그는 남기지 않는다.
const L = require('./lib');
const [from, to] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '')) L.fail('사용법: node list.js <YYYY-MM-DD> [YYYY-MM-DD]', 3);
(async () => {
  const q = new URLSearchParams({ timeMin: from + 'T00:00:00+09:00', timeMax: L.addDays(to || from, 1) + 'T00:00:00+09:00',
    singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeZone: L.TZ });
  const r = await L.api('GET', `calendars/${L.CAL}/events?` + q);
  if (!r.ok) L.fail('조회 실패 ' + r.err);
  const items = (r.json.items || []).filter(e => e.status !== 'cancelled');
  console.log(`COUNT ${items.length} (${from}${to ? ' ~ ' + to : ''}, 기본 캘린더, KST)`);
  for (const ev of items) console.log(JSON.stringify(L.brief(ev)));
})().catch(e => L.fail(e.message));
