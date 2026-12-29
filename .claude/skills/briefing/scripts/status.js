// 사용법: node status.js [--unlock]
// 실행 상태 조회 (읽기 전용): 당일 브리핑 완료 여부, 마지막 실행, 계정별 마지막 정상 메일 조회, 이전 브리핑 파일, 잠금 상태.
const fs = require('fs'), path = require('path'), C = require('./common');
if (process.argv.includes('--unlock')) { C.unlock(); console.log('잠금 해제'); process.exit(0); }
const st = C.readState(), d = C.today();
console.log(`현재 ${C.kst().slice(0, 16)} KST · 오늘 ${d}`);
console.log(`오늘 노션 브리핑: ${st.notion?.[d] ? '완료 ' + st.notion[d].updated.slice(11, 16) : '없음'}`);
const last = (st.runs || []).slice(-1)[0]; console.log(`마지막 실행: ${last ? `${last.at.slice(0, 16)} (${last.type}, 노션 ${last.notion})` : '기록 없음'}`);
for (const a of ['naver', 'google']) console.log(`메일 ${a} 마지막 정상 조회: ${st.mail?.[a]?.last_ok?.slice(0, 16) || '없음 (최초 실행 → 최근 24시간)'}`);
let files = []; try { files = fs.readdirSync(C.OUTDIR).filter(f => /_daily_briefing.*\.md$/.test(f)).sort(); } catch {}
console.log(`이전 브리핑 파일: ${files.length ? path.join('ai_agent/workspace/01_Daily_Briefing/daily_briefing', files[files.length - 1]) : '없음'}`);
const name = `${d}_daily_briefing.md`, exists = files.includes(name);
console.log(`오늘 저장 파일명: ${exists ? `${d}_daily_briefing_${C.hhmm().replace(':', '')}.md (기존 파일 있음, 덮어쓰기 금지)` : name}`);
console.log(`잠금: ${C.locked() ? '실행 중 (30분 이내)' : '없음'}`);
