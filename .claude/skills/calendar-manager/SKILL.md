---
name: calendar-manager
description: 구글 캘린더(기본 캘린더) 또는 노션 캘린더("일정 관리" DB) 일정을 조회·등록·수정·삭제하거나, 이메일에서 추출한 일정을 캘린더에 반영하거나, 캘린더 연동을 확인할 때 사용한다. 규칙은 ai_agent/workspace/01_Daily_Briefing/skill/Calender_Manager.md를 따른다.
---

# Calendar Manager — 실행 스크립트

실행 전 `ai_agent/workspace/01_Daily_Briefing/skill/Calender_Manager.md`를 읽고 따른다. 상위 규칙(README 2-2 등)과 충돌하면 상위 규칙이 우선이다. 명령은 프로젝트 루트에서 실행하고, 입력 JSON 등 임시 파일은 세션 scratchpad에 둔다.

| 작업 | 명령 | 승인 |
| --- | --- | --- |
| 연동 확인 | `node .claude/skills/calendar-manager/scripts/check.js` | 불필요 (읽기 전용) |
| 일정 조회 | `node .claude/skills/calendar-manager/scripts/list.js <YYYY-MM-DD> [종료일]` | 불필요 (읽기 전용) |
| 일정 등록 | `node .claude/skills/calendar-manager/scripts/add.js <event.json> [--allow-conflict] [--dry-run]` | 사용자 직접 요청 또는 승인 |
| 일정 수정 | `node .claude/skills/calendar-manager/scripts/update.js <eventId> <patch.json> [--allow-conflict] [--dry-run]` | 사용자 직접 요청 또는 승인 |
| 일정 삭제 | `node .claude/skills/calendar-manager/scripts/delete.js <eventId> "<승인 근거>" [--dry-run]` | 사용자 직접 요청 또는 승인 |
| 재인증 | `node .claude/skills/calendar-manager/scripts/auth.js <scratchpad>/gcal_auth_url.txt` (백그라운드) | **사용자 승인 필수** |
| 양방향 동기화 | `node .claude/skills/calendar-manager/scripts/sync.js` (계획) → `--apply` (반영) | 일반 변경은 승인됨 (사용자 지시 2026-12-23). 특이 사항은 확인 후 |
| 노션 캘린더 | `node .claude/skills/calendar-manager/scripts/notion.js check \| list \| add \| update \| delete ...` (Calender_Manager.md 16장) | check·list 불필요, 나머지 직접 요청 또는 승인 |

* **기본: 일정 등록·수정·삭제는 구글 기본 캘린더와 노션 "일정 관리" DB 두 곳에 모두 반영한다** (사용자 지시 2026-12-23). 사용자가 한쪽만 지정하면 그쪽만 처리한다.
* 수정·삭제는 양쪽에서 같은 일정(일정명 + 날짜·시작 시각)을 각각 찾아 `update.js`/`delete.js`와 `notion.js update`/`delete`를 모두 실행한다. 결과는 캘린더별로 나눠 보고한다 (Calender_Manager.md 16.2).
* **일정 관련 요청을 처리하기 전에 먼저 `sync.js`로 두 캘린더를 맞춘다.** 사용자가 각 캘린더에서 직접 수정하기 때문이다. 특이 사항(코드 12)은 보고하고 확인받는다 (Calender_Manager.md 16.7).
* 노션 카테고리는 DB에 있는 선택지만 쓴다. 노션 삭제는 휴지통 이동이다.

## event.json (add.js)

```json
{ "title": "현장 미팅", "date": "2026-12-29", "start": "14:00", "end": "15:00",
  "location": "현장 회의실", "category": "업무", "status": "확정",
  "attendees": "시공사 담당자", "summary": "공정 협의", "source": "<원본 Message-ID>",
  "note": "종료 시간 임시 설정(1시간)", "approval": "사용자 승인 2026-12-23 10:00" }
```

* `title`, `date`는 필수. `start`가 없으면 종일 일정. `start`만 있고 `end`가 없으면 거부된다(승인된 임시값을 `end`에 넣는다).
* `status: "일정확인필요"`면 제목 앞에 `[일정확인필요]`가 붙는다. 사용자가 "나머지 내용은 필요 없다"고 하면 `title`, `date`, 시간, `approval`만 넣는다.
* 해외 일정은 `timeZone`(예: `America/New_York`)을 지정한다. 기본 `Asia/Seoul`.
* 매주 반복: `"repeat": { "weekly": true, "until": "YYYY-MM-DD" }` (종료일 필수). 구글은 반복 일정 1건, 노션은 `notion.js add`를 회차별로 실행한다 (Calender_Manager.md 16.6).

## patch.json (update.js)

`title`, `date`, `start`, `end`, `endDate`, `allDay`, `timeZone`, `location`, `status`, `note`, `approval` 중 바꿀 항목만 넣는다. `status: "확정"`이면 `[일정확인필요]` 표시가 제거된다.

## 종료 코드

`0` 완료 · `10` 중복제외(등록 안 함) · `11` 충돌(승인대기, 등록·수정 안 함) · `3` 입력 오류 · `4` 대상 없음 · `1` 실패.
충돌 승인을 받은 뒤에만 `--allow-conflict`로 다시 실행한다.

## 제한

* 참석자 초대 필드를 쓰지 않고 `sendUpdates=none`으로 호출한다. 외부로 초대·알림을 보내지 않는다.
* 모든 등록·수정·삭제·중복·충돌·재인증은 `ai_agent/workspace/01_Daily_Briefing/calendar_log/YYYY-MM-DD_calendar_log.md`에 자동 기록된다. 로그는 덧붙이기만 하고 수정·삭제하지 않는다.
* 재조회로 확인된 경우에만 완료로 보고한다. 실패 시 같은 명령을 바로 반복하지 말고 `list.js`로 반영 여부를 먼저 확인한다.
* 인증정보 값을 출력하거나 기록하지 않는다. 인증·권한 오류는 설정을 바꾸지 않고 사용자에게 보고한다.
