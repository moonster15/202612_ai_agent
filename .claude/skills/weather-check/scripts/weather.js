// 날씨 데이터 조회·계산 (읽기 전용, OpenWeatherMap 무료 API만 사용)
//   node weather.js                         서울(기본) 오늘 브리핑 데이터
//   node weather.js --place 부산            지역명으로 조회 (지오코딩)
//   node weather.js --lat 35.1 --lon 129.0 --name 부산
//   node weather.js --json                  전체 데이터를 JSON으로 출력
// 출력: 현재 관측, 오늘 남은 3시간 예보, 일별 요약(최대 5일), 대기질, 위험 판정(자체 기준), 조회 불가 항목.
// 규칙: ai_agent/workspace/01_Daily_Briefing/skill/weather_check.md. API 키는 출력하지 않는다.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '../../../..');
const env = {};
for (const line of fs.readFileSync(path.join(ROOT, 'ai_agent/config/weather.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2').trim();
}
const KEY = env.OPENWEATHER_API_KEY;
const mask = s => KEY ? String(s).split(KEY).join('****') : String(s);
const fail = (m, c = 1) => { console.log('ERROR ' + mask(m)); process.exit(c); };
if (!KEY) fail('weather.env에 OPENWEATHER_API_KEY 없음');
const arg = n => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : undefined; };
const DEFAULT = { name: '서울', lat: 37.55011, lon: 126.98028 };

async function get(url, label) {
  const r = await fetch(url + (url.includes('?') ? '&' : '?') + 'appid=' + encodeURIComponent(KEY));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { error: `${label} ${r.status} ${mask(j.message || '')}`.slice(0, 160) };
  return j;
}
const O = 'https://api.openweathermap.org';
// 현지 시각 문자열 (tz: 초 단위 UTC 오프셋)
const local = (dt, tz) => new Date((dt + tz) * 1000).toISOString().slice(0, 16).replace('T', ' ');
const r1 = x => x == null ? null : Math.round(x * 10) / 10;
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const pm10Grade = v => v == null ? '조회 불가' : v <= 30 ? '좋음' : v <= 80 ? '보통' : v <= 150 ? '나쁨' : '매우나쁨';
const pm25Grade = v => v == null ? '조회 불가' : v <= 15 ? '좋음' : v <= 35 ? '보통' : v <= 75 ? '나쁨' : '매우나쁨';

(async () => {
  let loc = DEFAULT;
  if (arg('lat') && arg('lon')) loc = { name: arg('name') || `${arg('lat')},${arg('lon')}`, lat: +arg('lat'), lon: +arg('lon') };
  else if (arg('place')) {
    const g = await get(`${O}/geo/1.0/direct?q=${encodeURIComponent(arg('place'))}&limit=3`, 'geocoding');
    if (g.error || !g.length) fail(`지역 '${arg('place')}' 좌표 조회 실패 — 지역을 임의로 지정하지 않음 ${g.error || ''}`, 3);
    loc = { name: (g[0].local_names && g[0].local_names.ko) || g[0].name, lat: g[0].lat, lon: g[0].lon, country: g[0].country, candidates: g.length };
  }
  const q = `lat=${loc.lat}&lon=${loc.lon}`;
  const [cur, fc, air, airF] = await Promise.all([
    get(`${O}/data/2.5/weather?${q}&units=metric&lang=kr`, 'current'),
    get(`${O}/data/2.5/forecast?${q}&units=metric&lang=kr`, 'forecast'),
    get(`${O}/data/2.5/air_pollution?${q}`, 'air'),
    get(`${O}/data/2.5/air_pollution/forecast?${q}`, 'air_forecast')]);
  const tz = cur.timezone ?? fc.city?.timezone ?? 32400;
  const nowLocal = local(Math.floor(Date.now() / 1000), tz), today = nowLocal.slice(0, 10);
  const errors = [cur, fc, air, airF].filter(x => x.error).map(x => x.error);

  const current = cur.error ? null : {
    observed: local(cur.dt, tz), weather: cur.weather?.[0]?.description, temp: r1(cur.main.temp), feels: r1(cur.main.feels_like),
    humidity: cur.main.humidity, wind: r1(cur.wind?.speed), gust: r1(cur.wind?.gust), rain1h: cur.rain?.['1h'] ?? 0, snow1h_cm: r1((cur.snow?.['1h'] ?? 0) / 10),
    visibility_m: cur.visibility };
  const slots = (fc.list || []).map(s => ({ time: local(s.dt, tz), weather: s.weather?.[0]?.description, temp: r1(s.main.temp), feels: r1(s.main.feels_like),
    humidity: s.main.humidity, pop: Math.round((s.pop || 0) * 100), rain3h: r1(s.rain?.['3h'] ?? 0), snow3h_cm: r1((s.snow?.['3h'] ?? 0) / 10), wind: r1(s.wind?.speed), gust: r1(s.wind?.gust) }));
  const todaySlots = slots.filter(s => s.time.slice(0, 10) === today);

  // 대기질: 현재 + 일별 최대
  const aq = air.error ? null : air.list?.[0]?.components;
  const airDaily = {};
  for (const a of airF.list || []) { const d = local(a.dt, tz).slice(0, 10), c = a.components; const x = airDaily[d] ||= { pm10: 0, pm25: 0 }; x.pm10 = Math.max(x.pm10, c.pm10); x.pm25 = Math.max(x.pm25, c.pm2_5); }

  // 일별 요약 (3시간 예보 기준 추정, 오늘은 현재 관측 포함)
  const days = {};
  for (const s of slots) { const d = s.time.slice(0, 10); (days[d] ||= []).push(s); }
  const daily = Object.entries(days).slice(0, 6).map(([d, ss]) => {
    const temps = ss.map(s => s.temp).concat(d === today && current ? [current.temp] : []), feels = ss.map(s => s.feels);
    const desc = Object.entries(ss.reduce((m, s) => (m[s.weather] = (m[s.weather] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1])[0][0];
    const popMax = Math.max(...ss.map(s => s.pop)), rain = r1(ss.reduce((a, s) => a + s.rain3h, 0)), snow = r1(ss.reduce((a, s) => a + s.snow3h_cm, 0));
    return { date: d, dow: DOW[new Date(d + 'T00:00:00Z').getUTCDay()], weather: desc, max_est: Math.max(...temps), min_est: Math.min(...temps),
      feels_min: Math.min(...feels), feels_max: Math.max(...feels), pop_max: popMax, rain_mm: rain, snow_cm: snow,
      umbrella: popMax >= 60 || rain >= 1 || snow > 0 ? '필수' : popMax >= 40 ? '권장' : '불필요', slots: ss.length, partial: ss.length < 8,
      pm10_max: airDaily[d] ? r1(airDaily[d].pm10) : null, pm25_max: airDaily[d] ? r1(airDaily[d].pm25) : null };
  });

  // 위험 판정 (weather_check.md 6.1 자체 기준)
  const hz = [];
  const chk = (s, label) => {
    if (s.temp >= 33 || s.feels >= 33) hz.push(`${label} 고온 ${s.temp}℃(체감 ${s.feels}℃)`);
    if (s.feels <= -10) hz.push(`${label} 한파 체감 ${s.feels}℃`);
    if (s.humidity <= 30) hz.push(`${label} 건조 습도 ${s.humidity}%`);
    if (s.humidity >= 85) hz.push(`${label} 고습 습도 ${s.humidity}%`);
    if ((s.rain3h ?? 0) >= 15) hz.push(`${label} 강한 비 ${s.rain3h}mm/3h`);
    if (/뇌우/.test(s.weather || '')) hz.push(`${label} 뇌우`);
    if ((s.snow3h_cm ?? s.snow1h_cm ?? 0) > 0) hz.push(`${label} 강설 ${s.snow3h_cm ?? s.snow1h_cm}cm`);
    if (s.temp <= 0 && ((s.rain3h ?? s.rain1h ?? 0) > 0)) hz.push(`${label} 결빙 가능 (0℃ 이하 강수)`);
    if (s.wind >= 9 || (s.gust ?? 0) >= 14) hz.push(`${label} 강풍 ${s.wind}m/s${s.gust ? ' (돌풍 ' + s.gust + ')' : ''}`);
  };
  if (current) chk(current, '현재');
  for (const s of todaySlots) chk(s, s.time.slice(11));
  const hzWeek = [];
  for (const d of daily.filter(d => d.date > today)) {
    const tag = `${d.date.slice(5)}(${d.dow})`;
    if (d.feels_min <= -10 || d.min_est <= -12) hzWeek.push(`${tag} 한파 체감 최저 ${d.feels_min}℃`);
    if (d.max_est >= 33 || d.feels_max >= 33) hzWeek.push(`${tag} 고온 ${d.max_est}℃`);
    if (d.snow_cm > 0) hzWeek.push(`${tag} 강설 ${d.snow_cm}cm`);
    if (d.min_est <= 0 && (d.rain_mm > 0 || d.snow_cm > 0)) hzWeek.push(`${tag} 결빙 가능`);
    if ((d.pm10_max ?? 0) > 150 || (d.pm25_max ?? 0) > 75) hzWeek.push(`${tag} 미세먼지 매우나쁨`);
  }
  if (aq && (aq.pm10 > 150 || aq.pm2_5 > 75)) hz.push(`현재 미세먼지 매우나쁨 (PM10 ${r1(aq.pm10)}, PM2.5 ${r1(aq.pm2_5)})`);

  const out = {
    location: { ...loc, timezone_offset_h: tz / 3600 }, queried_local: nowLocal, source: 'OpenWeatherMap 2.5 (weather, forecast 3h/5d, air_pollution) 무료 등급',
    current, air_now: aq ? { pm10: r1(aq.pm10), pm10_grade: pm10Grade(aq.pm10), pm25: r1(aq.pm2_5), pm25_grade: pm25Grade(aq.pm2_5),
      mask: aq.pm10 > 80 || aq.pm2_5 > 35 ? '필요' : '불필요', note: '모델 추정값 (에어코리아 측정값 아님)' } : null,
    today_remaining_3h: todaySlots, daily, hazards: hz, hazards_upcoming: hzWeek,
    unavailable: ['1시간 단위 예보', '오늘 지난 시간대 날씨', `${daily.length ? daily[daily.length - 1].date : '-'} 이후 예보 (오늘 포함 7일 중 마지막 1~2일)`, '기상특보 (OpenWeatherMap 무료 등급 미제공)', '일별 공식 최고·최저 기온 (3시간 예보 기준 추정)'],
    errors };
  if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 1)); process.exit(errors.length ? 2 : 0); }

  console.log(`지역 ${out.location.name} (${loc.lat.toFixed(3)}, ${loc.lon.toFixed(3)}) · 조회 ${nowLocal} (UTC${tz >= 0 ? '+' : ''}${tz / 3600})`);
  if (current) console.log(`[관측 ${current.observed}] ${current.weather} / ${current.temp}℃(체감 ${current.feels}℃) / 습도 ${current.humidity}% / 풍속 ${current.wind}m/s${current.gust ? ' 돌풍 ' + current.gust : ''} / 강수 ${current.rain1h}mm/h`);
  if (out.air_now) console.log(`[대기질] PM10 ${out.air_now.pm10}(${out.air_now.pm10_grade}) · PM2.5 ${out.air_now.pm25}(${out.air_now.pm25_grade}) · 마스크 ${out.air_now.mask} — ${out.air_now.note}`);
  console.log('[오늘 남은 시간 3시간 예보]' + (todaySlots.length ? '' : ' 없음 (오늘 남은 예보 구간 없음)'));
  for (const s of todaySlots) console.log(`  ${s.time.slice(11)} ${s.weather} ${s.temp}℃(체감 ${s.feels}) 습도 ${s.humidity}% 강수확률 ${s.pop}% 강수 ${s.rain3h}mm${s.snow3h_cm ? ' 적설 ' + s.snow3h_cm + 'cm' : ''} 풍속 ${s.wind}m/s`);
  console.log('[일별 요약 — 3시간 예보 기준 추정]');
  for (const d of daily) console.log(`  ${d.date}(${d.dow}) ${d.weather} 최고 ${d.max_est}·최저 ${d.min_est}℃ (체감 ${d.feels_min}~${d.feels_max}) 강수확률 ${d.pop_max}% 강수 ${d.rain_mm}mm${d.snow_cm ? ' 적설 ' + d.snow_cm + 'cm' : ''} 우산 ${d.umbrella} PM10 ${d.pm10_max ?? '조회 불가'}(${pm10Grade(d.pm10_max)}) PM2.5 ${d.pm25_max ?? '조회 불가'}(${pm25Grade(d.pm25_max)})${d.partial ? ' (일부 시간대만)' : ''}`);
  console.log('[위험 판정 — 자체 기준, 오늘] ' + (hz.length ? hz.join(' | ') : '없음'));
  console.log('[위험 판정 — 자체 기준, 이후] ' + (hzWeek.length ? hzWeek.join(' | ') : '없음'));
  console.log('[조회 불가] ' + out.unavailable.join(' · '));
  if (errors.length) console.log('[오류] ' + errors.join(' | '));
  process.exit(errors.length ? 2 : 0);
})().catch(e => fail(e.message));
