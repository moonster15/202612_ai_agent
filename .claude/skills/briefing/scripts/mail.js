// 사용법: node mail.js <출력.json> [--hours N]
// 브리핑용 메일 수집 (읽기 전용). 기존 email-summary-daily/collect.js를 재사용하고 노션 메일 DB 중복 제외는 끈다.
// 조회 범위: 계정별 마지막 정상 조회 시점 이후 (최초 24시간, --hours로 지정 가능, 최대 7일).
// 이미 브리핑에 반영한 Message-ID는 제외한다. 조회 기록 갱신은 publish.js --mail 이 한다(분석 결과 저장 후).
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const C = require('./common');
const out = process.argv[2]; if (!out) { console.log('usage: node mail.js <out.json> [--hours N]'); process.exit(3); }
const hi = process.argv.indexOf('--hours'), hours = hi > 0 ? Number(process.argv[hi + 1]) : null;
if (!C.lock()) { console.log('ERR 다른 브리핑 작업이 실행 중입니다 (잠금 30분 이내).'); process.exit(9); }

const st = C.readState(), now = Date.now(), MAXH = 7 * 24;
const since = {};
for (const a of ['naver', 'google']) {
  const last = st.mail?.[a]?.last_ok ? Date.parse(st.mail[a].last_ok) : null;
  since[a] = hours ? now - hours * 36e5 : last ? Math.max(last, now - MAXH * 36e5) : now - 24 * 36e5;
}
const days = (now - Math.min(...Object.values(since))) / 864e5 + 1 / 1440;
const dir = path.resolve(__dirname, '../../email-summary-daily/scripts');
const tmp = out + '.raw.json', stub = path.join(path.dirname(path.resolve(out)), 'nostub_' + process.pid + '.js');
fs.writeFileSync(stub, `const l=require(${JSON.stringify(path.join(dir, 'lib.js'))}); l.listRows=async()=>[];`);
let stdout = '', code = 0;
try { stdout = execFileSync(process.execPath, ['-r', stub, path.join(dir, 'collect.js'), tmp, String(days)], { encoding: 'utf8', timeout: 300e3 }); }
catch (e) { stdout = e.stdout || ''; code = e.status ?? 1; }
fs.unlinkSync(stub);
if (code === 1 || !fs.existsSync(tmp)) { console.log(stdout.trim()); console.log('ERR 메일 수집 실패'); process.exit(1); }

const raw = JSON.parse(fs.readFileSync(tmp, 'utf8')); fs.unlinkSync(tmp);
const done = new Set(st.mail?.seen || []), status = {};
for (const a of ['naver', 'google']) {
  const line = stdout.split(/\r?\n/).find(l => l.startsWith(a + ':')) || '';
  status[a] = { ok: !!line && !/오류:/.test(line), since: C.kst(since[a]), note: line.replace(/^\w+:\s*/, '') || '결과 없음' };
}
const mails = raw.mails.filter(m => Date.parse(m.date) >= since[m.account] && !done.has(m.messageId));
mails.forEach((m, i) => { m.id = 'M' + String(i + 1).padStart(3, '0'); });
fs.writeFileSync(out, JSON.stringify({ queried: C.kst(new Date(now)), status, mails }, null, 1));
for (const [a, s] of Object.entries(status)) console.log(`${a}: ${s.ok ? '정상' : '일부 실패'} | ${s.since.slice(0, 16)} 이후 | ${s.note}`);
console.log(`브리핑 대상 신규 ${mails.length}건 (기반영 제외 ${raw.mails.length - mails.length}건)`);
if (Object.values(status).some(s => !s.ok)) process.exitCode = 2;
