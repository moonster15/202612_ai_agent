// 연동 확인 (읽기 전용): node check.js
// 설정 키 존재, client.json 일치, 토큰 갱신, 캘린더 목록, 오늘 일정 개수만 출력한다. 값·일정 내용은 출력하지 않는다.
const fs = require('fs'), path = require('path');
const L = require('./lib');
(async () => {
  const keys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'GOOGLE_REFRESH_TOKEN'];
  console.log('calender.env keys: ' + keys.map(k => `${k}=${L.env[k] ? 'OK' : 'MISSING'}`).join(', '));
  try {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../ai_agent/config/client.json'), 'utf8')).installed || {};
    console.log(`client.json: id ${c.client_id === L.env.GOOGLE_CLIENT_ID ? '일치' : '불일치'}, secret ${c.client_secret === L.env.GOOGLE_CLIENT_SECRET ? '일치' : '불일치'}`);
  } catch { console.log('client.json: 읽기 실패'); }
  await L.token(); console.log('token refresh: OK');
  const cl = await L.api('GET', 'users/me/calendarList');
  if (!cl.ok) L.fail('calendarList ' + cl.err);
  const items = cl.json.items || [], p = items.find(i => i.primary);
  console.log(`calendars: ${items.length} (primary=${!!p}, primary accessRole=${p?.accessRole}, timeZone=${p?.timeZone})`);
  const day = L.kstNow().slice(0, 10);
  console.log(`today ${day} KST events: ${(await L.eventsAround(day, 0)).length}`);
})().catch(e => L.fail(e.message));
