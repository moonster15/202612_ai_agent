// 재인증 (사용자 승인 후에만 실행): node auth.js <URL 저장 파일 경로>
// 브라우저에서 구글 로그인 → calender.env의 GOOGLE_REFRESH_TOKEN 한 줄만 교체. 토큰·주소는 출력하지 않는다.
// 백그라운드로 실행하고, 사용자가 허용할 때까지 최대 10분 대기한다.
const fs = require('fs'), http = require('http'), crypto = require('crypto'), path = require('path');
const { execFile } = require('child_process');
const L = require('./lib');
const ENV = path.join(__dirname, '../../../../ai_agent/config/calender.env');
const URLFILE = process.argv[2];
if (!URLFILE) L.fail('사용법: node auth.js <URL 저장 파일 경로(scratchpad)>', 3);
const SCOPE = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly';
const verifier = crypto.randomBytes(48).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const state = crypto.randomBytes(16).toString('hex');
let redirect;
const server = http.createServer(async (rq, resp) => {
  const u = new URL(rq.url, 'http://localhost');
  if (!u.searchParams.has('code') && !u.searchParams.has('error')) { resp.end(); return; }
  if (u.searchParams.get('state') !== state) { resp.end('state mismatch'); return; }
  if (u.searchParams.get('error')) { resp.end('Denied.'); L.fail('사용자 거부: ' + u.searchParams.get('error')); }
  resp.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  resp.end('<h3>JARVIS: 인증이 완료되었습니다. 이 탭을 닫으셔도 됩니다.</h3>');
  server.close();
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: u.searchParams.get('code'), client_id: L.env.GOOGLE_CLIENT_ID, client_secret: L.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }) });
  const j = await r.json();
  if (!r.ok) L.fail(`토큰 발급 실패 ${r.status} ${j.error || ''}`);
  if (!/calendar\.events/.test(j.scope || '') || !j.refresh_token) L.fail('쓰기 권한 또는 갱신 토큰 없음 — 기존 토큰 유지');
  const lines = fs.readFileSync(ENV, 'utf8').split(/\r?\n/); let done = false;
  const out = lines.map(l => /^\s*GOOGLE_REFRESH_TOKEN\s*=/.test(l) ? (done = true, `GOOGLE_REFRESH_TOKEN="${j.refresh_token}"`) : l);
  if (!done) out.splice(out[out.length - 1] === '' ? out.length - 1 : out.length, 0, `GOOGLE_REFRESH_TOKEN="${j.refresh_token}"`);
  fs.writeFileSync(ENV, out.join('\n'));
  fs.rmSync(URLFILE, { force: true });
  L.log({ op: '재인증', result: '완료', basis: 'scope=' + j.scope.replace(/https:\/\/www\.googleapis\.com\/auth\//g, '') });
  console.log('AUTH OK; scope=' + j.scope + '; calender.env token ' + (done ? 'replaced' : 'added'));
  process.exit(0);
});
server.listen(0, '127.0.0.1', () => {
  redirect = 'http://localhost:' + server.address().port;
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: L.env.GOOGLE_CLIENT_ID, redirect_uri: redirect,
    response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256' });
  fs.writeFileSync(URLFILE, url);
  execFile('rundll32', ['url.dll,FileProtocolHandler', url]);
  console.log('listening; browser opened');
});
setTimeout(() => L.fail('timeout 10분 — 기존 토큰 유지'), 600000);
