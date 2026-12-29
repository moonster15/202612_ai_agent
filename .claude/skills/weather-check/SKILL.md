---
name: weather-check
description: 날씨, 기상, 일기예보, 미세먼지, 복장·우산 추천, 외부 공사 기상, LG트윈스 잠실 경기 날씨, 데일리 날씨 브리핑을 요청받았을 때 사용한다. 규칙은 ai_agent/workspace/01_Daily_Briefing/skill/weather_check.md를 따른다.
---

# Weather Check — 실행 절차

실행 전 `ai_agent/workspace/01_Daily_Briefing/skill/weather_check.md`를 읽고 따른다. 명령은 프로젝트 루트에서 실행한다. 모든 조회는 읽기 전용이며 OpenWeatherMap 무료 API만 사용한다 (사용자 결정 2026-12-24: 유료 구독·공공데이터 API 미사용).

1. **일정 확인 (읽기 전용):** `node .claude/skills/calendar-manager/scripts/list.js <YYYY-MM-DD>` — 장소·이동·정장 필요 여부 파악. 캘린더는 변경하지 않는다.
2. **날씨 조회:**
   * 서울(기본): `node .claude/skills/weather-check/scripts/weather.js`
   * 서울 외 지역 일정: `node .claude/skills/weather-check/scripts/weather.js --place <지역명>` (예: 부산). 좌표를 알면 `--lat <위도> --lon <경도> --name <이름>`
   * 전체 데이터: `--json`
   * 종료 코드: 0 정상 · 2 일부 API 실패(오류 항목 보고) · 3 지역 조회 실패(지역을 임의로 정하지 않음) · 1 실패
3. **LG트윈스 잠실 경기:** KBO 공식 일정을 웹 검색으로 확인한다. 경기가 없으면 생략하고, 확인하지 못하면 `미확인`.
4. **기상특보:** 무료 API에 없다. 기상청 공식 발표를 웹 검색으로 확인한 경우에만 출처와 함께 쓰고, 아니면 `미확인`.
5. **보고서 작성:** weather_check.md 4장 순서. 위험은 `⚠️ **내용**`, 정보 구분 `[관측] [예보] [공식] [권장]`.
6. **저장:** `ai_agent/workspace/01_Daily_Briefing/weather/YYYY-MM-DD_weather_briefing.md`. 같은 이름이 있으면 `_HHMM`을 붙인다 (덮어쓰기 금지).

## 제한

* 시간별 예보는 3시간 간격만 가능하다. 1시간 단위로 보간하지 않는다.
* 6~7일째 예보, 오늘 지난 시간대 날씨, 기상특보는 `조회 불가`로 표시한다.
* 미세먼지는 모델 추정값임을 표시한다.
* API 키를 출력하지 않는다. 401 등 인증 오류는 설정을 바꾸지 않고 보고한다.
