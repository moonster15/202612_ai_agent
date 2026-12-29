// 공통: 환경변수 로드, 비밀값 마스킹, 노션 조회. 인증정보 값은 출력하지 않는다.
const fs = require('fs'), path = require('path');
const ENV = path.resolve(__dirname, '../../../../ai_agent/config/email.env');
const env = {};
for (const line of fs.readFileSync(ENV, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2').trim();
}
const secrets = Object.entries(env).filter(([k, v]) => /EMAIL|PASSWORD|TOKEN/.test(k) && v).map(([, v]) => v);
const mask = s => secrets.reduce((a, v) => a.split(v).join('****'), String(s));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function notion(p, body) {
  for (let i = 0; ; i++) {
    const r = await fetch('https://api.notion.com/v1/' + p, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + env.NOTION_TOKEN, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body) });
    const j = await r.json();
    if (r.status === 429 && i < 5) { await sleep(2000 * (i + 1)); continue; }
    if (!r.ok) throw Error(`Notion ${r.status} ${j.code}: ${mask(j.message)}`);
    return j;
  }
}
const text = a => (a || []).map(x => x.plain_text).join('');
async function listRows() {
  const out = []; let cursor;
  do {
    const j = await notion(`databases/${env.NOTION_DATABASE_ID}/query`, { page_size: 100, ...(cursor && { start_cursor: cursor }) });
    for (const r of j.results) { const p = r.properties;
      out.push({ title: text(p['제목'].title), sender: text(p['발신자'].rich_text), company: text(p['회사명'].rich_text), date: p['날짜'].date?.start, summary: text(p['내용 요약'].rich_text) }); }
    cursor = j.has_more && j.next_cursor;
  } while (cursor);
  return out;
}
// 중복 판단 키: 제목 + 수신 시각(분). 제목 없는 메일은 '(제목 없음)'으로 통일.
const NO = '(제목 없음)';
const key = (title, date) => (!title || title.startsWith(NO) ? NO : title.replace(/\s+/g, ' ').trim()) + '|' + Math.floor(Date.parse(date) / 60000);
module.exports = { env, mask, sleep, notion, listRows, key, NO };
