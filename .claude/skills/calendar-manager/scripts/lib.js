// 공통: 인증(토큰 갱신), Calendar API 호출, 일정 리소스 생성, 로그 기록. 인증정보 값은 출력·기록하지 않는다.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../../../..');
const ENV = path.join(ROOT, 'ai_agent/config/calender.env');
const LOGDIR = path.join(ROOT, 'ai_agent/workspace/01_Daily_Briefing/calendar_log');
const CAL = 'primary'; // 기본 캘린더 (사용자 지시 2026-12-23)
const TZ = 'Asia/Seoul';
const PENDING = '[일정확인필요]';

const env = {};
for (const line of fs.readFileSync(ENV, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2').trim();
}
const secrets = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'].map(k => env[k]).filter(Boolean);
let access = null;
const mask = s => [...secrets, access].filter(Boolean).reduce((a, v) => a.split(v).join('****'), String(s));
function fail(msg, code = 1) { console.log('ERROR ' + mask(msg)); process.exit(code); }

async function token() {
  if (access) return access;
  if (!env.GOOGLE_REFRESH_TOKEN) fail('GOOGLE_REFRESH_TOKEN 없음 — 재인증 필요 (auth.js, 사용자 승인 후)');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  const j = await r.json();
  if (!r.ok) fail(`토큰 갱신 실패 ${r.status} ${j.error || ''} — 설정 변경 없이 사용자에게 보고`);
  return (access = j.access_token);
}
async function api(method, p, body) {
  const r = await fetch('https://www.googleapis.com/calendar/v3/' + p, { method,
    headers: { Authorization: 'Bearer ' + await token(), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body) });
  const t = await r.text(); let j = {}; try { j = t ? JSON.parse(t) : {}; } catch { j = { raw: t.slice(0, 200) }; }
  return { status: r.status, ok: r.ok, json: j, err: r.ok ? '' : `${r.status} ${(j.error && (j.error.status || '') + ' ' + (j.error.message || '')) || ''}`.trim() };
}

// 날짜·시간
const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().replace('T', ' ').slice(0, 16);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
function tzOffsetMin(epoch, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(epoch)).map(x => [x.type, x.value]));
  return (Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(epoch / 60000) * 60000) / 60000;
}
function toEpoch(date, time, tz = TZ) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  return guess - tzOffsetMin(guess - tzOffsetMin(guess, tz) * 60000, tz) * 60000;
}
function span(ev) { // [startEpoch, endEpoch, allDay]
  if (ev.start.date) return [Date.parse(ev.start.date + 'T00:00:00+09:00'), Date.parse(ev.end.date + 'T00:00:00+09:00'), true];
  return [Date.parse(ev.start.dateTime), Date.parse(ev.end.dateTime), false];
}
const fmtWhen = ev => ev.start.date
  ? `${ev.start.date} 종일` + (addDays(ev.start.date, 1) !== ev.end.date ? ` ~ ${addDays(ev.end.date, -1)}` : '')
  : `${ev.start.dateTime.slice(0, 10)} ${ev.start.dateTime.slice(11, 16)}~${ev.end.dateTime.slice(11, 16)}` + (ev.start.timeZone && ev.start.timeZone !== TZ ? ` (${ev.start.timeZone})` : '');
const baseTitle = t => String(t || '').replace(PENDING, '').trim();

// 입력(JSON) → 일정 리소스. 종료 시간 없는 시간 일정은 거부한다 (임시값은 승인 후 명시적으로 넣는다).
function buildResource(x) {
  if (!x.title || !/^\d{4}-\d{2}-\d{2}$/.test(x.date || '')) fail('title, date(YYYY-MM-DD) 필수', 3);
  const tz = x.timeZone || TZ;
  const r = { summary: (x.status === '일정확인필요' ? PENDING + ' ' : '') + baseTitle(x.title) };
  if (x.start) {
    if (!x.end) fail('END_REQUIRED: 종료 시간 없음 — 승인된 임시값(기본 1시간)을 end에 지정', 3);
    const ed = x.endDate || x.date;
    r.start = { dateTime: `${x.date}T${x.start}:00`, timeZone: tz }; r.end = { dateTime: `${ed}T${x.end}:00`, timeZone: tz };
    if (toEpoch(ed, x.end, tz) <= toEpoch(x.date, x.start, tz)) fail('종료 시간이 시작 시간보다 빠름', 3);
  } else {
    r.start = { date: x.date }; r.end = { date: addDays(x.endDate || x.date, 1) };
  }
  if (x.location) r.location = x.location;
  const lines = [['구분', x.category], ['상태', x.status], ['참석자', x.attendees], ['요약', x.summary], ['출처', x.source], ['참고', x.note]]
    .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
  if (lines.length) r.description = lines.join('\n');
  if (x.source && !/^사용자 직접 요청/.test(x.source)) r.extendedProperties = { private: { jarvisSource: String(x.source).slice(0, 200) } };
  return r;
}
const historyLine = (op, approval) => `${kstNow()} ${op} (승인: ${approval || '미기재'})`;
function withHistory(desc, line) {
  const H = '--- 처리 이력 ---';
  return desc && desc.includes(H) ? desc + '\n' + line : (desc ? desc + '\n' : '') + H + '\n' + line;
}

async function eventsAround(date, days = 1) {
  const q = new URLSearchParams({ timeMin: addDays(date, -days) + 'T00:00:00+09:00', timeMax: addDays(date, days + 1) + 'T00:00:00+09:00',
    singleEvents: 'true', orderBy: 'startTime', maxResults: '250', timeZone: TZ });
  const r = await api('GET', `calendars/${CAL}/events?` + q);
  if (!r.ok) fail('조회 실패 ' + r.err);
  return (r.json.items || []).filter(e => e.status !== 'cancelled');
}
function conflicts(res, items, selfId) {
  if (res.start.date) return []; // 종일 일정은 충돌로 보지 않는다
  const ep = t => /[+-]\d\d:\d\d$|Z$/.test(t.dateTime) ? Date.parse(t.dateTime) : toEpoch(t.dateTime.slice(0, 10), t.dateTime.slice(11, 16), t.timeZone || TZ);
  const s = ep(res.start), e = ep(res.end);
  return items.filter(ev => ev.id !== selfId && ev.transparency !== 'transparent').filter(ev => {
    const [a, b, ad] = span(ev); return !ad && a < e && s < b; });
}

// 로그: calendar_log/YYYY-MM-DD_calendar_log.md 에 한 줄씩 추가 (덮어쓰지 않음)
function log({ op, result, id = '', title = '', when = '', basis = '' }) {
  fs.mkdirSync(LOGDIR, { recursive: true });
  const day = kstNow().slice(0, 10), f = path.join(LOGDIR, `${day}_calendar_log.md`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, `# Calendar Log — ${day}\n\n* 대상: 기본 캘린더 · 시간대: Asia/Seoul\n* 인증정보는 기록하지 않는다.\n\n| 시각 (KST) | 작업 | 결과 | 일정 ID | 일정명 | 일정 일시 | 근거·비고 |\n| --- | --- | --- | --- | --- | --- | --- |\n`);
  const c = v => mask(String(v)).replace(/\|/g, '/').replace(/\r?\n/g, ' ');
  fs.appendFileSync(f, `| ${kstNow().slice(11)} | ${c(op)} | ${c(result)} | ${c(id)} | ${c(title)} | ${c(when)} | ${c(basis)} |\n`);
}
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { fail('입력 파일 읽기 실패: ' + e.message, 3); } };
const brief = ev => ({ id: ev.id, title: ev.summary || '(제목 없음)', when: fmtWhen(ev), location: ev.location || '', status: ev.status,
  source: ev.extendedProperties?.private?.jarvisSource || '', hasAttendees: !!(ev.attendees && ev.attendees.length) });

module.exports = { env, mask, fail, token, api, CAL, TZ, PENDING, kstNow, addDays, toEpoch, span, fmtWhen, baseTitle,
  buildResource, historyLine, withHistory, eventsAround, conflicts, log, readJson, brief, LOGDIR };
