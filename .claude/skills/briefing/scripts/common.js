// Daily Briefing 공통 모듈: 경로, 상태 파일, 잠금, 로그. 인증정보는 다루지 않는다(각 스크립트가 필요한 env만 읽는다).
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../../../..');
const BASE = path.join(ROOT, 'ai_agent/workspace/01_Daily_Briefing');
const LOGS = path.join(BASE, 'logs'), OUTDIR = path.join(BASE, 'daily_briefing');
const STATE = path.join(LOGS, 'briefing_state.json'), LOCK = path.join(LOGS, '.briefing.lock');
const LOCK_TTL = 30 * 60e3;

const kst = (d = new Date()) => new Date(+d + 9 * 36e5).toISOString().slice(0, 19) + '+09:00';
const today = () => kst().slice(0, 10);
const hhmm = () => kst().slice(11, 16);

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { mail: {}, notion: {}, runs: [] }; }
}
function writeState(s) {
  fs.mkdirSync(LOGS, { recursive: true });
  const tmp = STATE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(s, null, 1)); fs.renameSync(tmp, STATE);
}
function log(line) {
  fs.mkdirSync(LOGS, { recursive: true });
  const f = path.join(LOGS, `${today()}_briefing_log.md`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, `# Daily Briefing 실행 로그 — ${today()}\n\n`);
  fs.appendFileSync(f, `* ${hhmm()} ${line}\n`);
}
function lock() {
  fs.mkdirSync(LOGS, { recursive: true });
  try { const st = fs.statSync(LOCK); if (Date.now() - st.mtimeMs < LOCK_TTL) return false; } catch {}
  fs.writeFileSync(LOCK, kst()); return true;
}
const unlock = () => { try { fs.unlinkSync(LOCK); } catch {} };
const locked = () => { try { return Date.now() - fs.statSync(LOCK).mtimeMs < LOCK_TTL; } catch { return false; } };

function readEnv(file) {
  const env = {};
  for (const l of fs.readFileSync(path.join(ROOT, 'ai_agent/config', file), 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([^#=\s][^=]*?)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return env;
}
module.exports = { ROOT, BASE, LOGS, OUTDIR, STATE, kst, today, hhmm, readState, writeState, log, lock, unlock, locked, readEnv };
