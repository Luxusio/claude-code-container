# 대시보드, 화면 배치, Graph, Inbox

[설계](../architecture/DESIGN__dashboard-git.md)와 [기능 연결 규약](../architecture/GUIDE__feature-contract.md)의 구현 설명이다.

## 화면 설정

대시보드와 화면 배치는 각각 문서 하나다. 끌어서 편집한 내용과 코드로 편집한 내용은 같은 문서에 저장한다. 서버는 `~/.ccc/server/dashboard/documents.json`에 받은 그대로 저장한다.

| 항목 | 대시보드 | 화면 배치 |
| --- | --- | --- |
| 필수 | `schemaVersion`, `id`, `columns`, `widgets[].id/type/rect` | `schemaVersion`, `id`, `root` |
| 구조 | `rect`는 `[열, 행, 너비, 높이]` | `{split, children, sizes}` 또는 `{tabs, active}` |
| 거절 | ID 중복, 범위 이탈, 겹침, 새로 추가한 없는 참조, 비밀 값 | 패널 중복, 개수가 다른 `sizes`, 과도한 분할 |
| 보관 | 모르는 항목과 위젯 종류 | 모르는 항목과 패널 |

- 저장 요청에는 편집을 시작한 `revision`을 보낸다. 다른 화면이 먼저 저장했으면 `changed`와 차이를 돌려주고 쓰지 않는다. 같은 내용을 다시 보내면 새로 쓰지 않는다.
- 이미 저장된 대시보드의 참조가 나중에 사라지면 경고로 표시한다. 다른 변경은 저장할 수 있다.
- 편집, 코드, 가져오기 미리보기는 예시 데이터를 표시한다. 조회와 실행을 요청하지 않는다.
- JSON에는 주석을 쓸 수 없고 같은 항목을 두 번 쓸 수 없다. 메모는 임의의 항목에 남긴다.
- `web/dashboard/arrangement.ts`는 Dockview와 화면 배치 문서를 연결한다. 탭을 끌면 0.6초 뒤 저장하고, 문서를 바꾸면 화면에 적용한다.

- Extension 위젯은 `<extension>/<id>`로 저장한다. `source.query`는 `extensionQuery`로 읽어 글자로만 표시하고, `source.page`는 격리된 프레임에 연다. 페이지는 `ccc.onRefresh` 안에서 `ccc.settings`를 읽어야 한다. 첫 실행 때는 설정이 아직 비어 있다.
- 이슈 위젯은 토큰을 저장한 연결이 있을 때만 추가할 수 있다. 연결과 조건을 비우면 연동 설정에서 켜 둔 첫 조건을 사용한다.

## 설정 파일

`version: 2`는 기본 도구, Inbox 표시, 갱신 주기, 잔여량 경고에 `dashboards`와 `layouts`를 더한다. 모든 항목은 선택 사항이다. `version: 1`도 읽는다. 내보낼 때 토큰, 환경 변수, 로컬 경로로 보이는 값을 빼고 빠진 위치를 알린다. 형태로 판별하므로 임의의 이름에 적은 비밀번호까지 찾아내지는 못한다. 가져오기는 검토한 `revision`이 그대로일 때 한 번에 적용한다. Extension 설치와 자동화 실행은 하지 않는다.

## Graph

세션 ID마다 노드 하나를 둔다. 여러 저장소를 쓰는 세션도 노드 하나에서 작업 사본 여러 개로 연결한다. 관계는 생성, 통신, 작업 사본으로 나눈다. 통신은 두 세션 사이에 메시지 연결이 있다는 뜻이며 실제 메시지 수가 아니다.

보조 에이전트는 CLI가 직접 알린 것만 표시한다. 현재 Claude의 `SubagentStart`와 `SubagentStop` 훅을 사용한다. ID, 종류, 상태만 받고 작업 내용은 읽지 않는다. 서버를 다시 시작하면 이전 상태를 추측하지 않는다.

## Inbox

알림은 `~/.ccc/server/inbox/notices.json`에 저장한다. 질문 본문은 답변하거나 닫을 때, 답변 본문은 전달한 뒤 지운다. 이벤트에는 ID, 종류, 상태만 넣는다.

| 상태 | 뜻 |
| --- | --- |
| `open` | 확인하거나 답변할 수 있다. |
| `answered` | 답변을 저장했다. 받을 기능을 기다리거나 다시 시도한다. |
| `delivering` | 기능에 넘겼다. 에이전트는 아직 읽지 않았다. |
| `delivered` | 전달을 확인했다. |
| `undelivered` | 받을 세션이 먼저 끝났다. |
| `unconfirmed` | 전달 여부를 알 수 없다. 사용자가 다시 보낼지 정한다. |

에이전트의 답변은 에이전트가 읽기 직전에 전달됨으로 저장한다. 읽기 전에 서버가 끝나면 다음 서버가 다시 대기열에 넣는다. 저장 직후 응답이 나가기 전에 서버가 강제 종료되면 답변을 잃을 수 있다. 중복 전달보다 이 경우를 택했다.

다른 기능은 `onAnswer(feature, handle, reconcile)`을 등록한다. `handle` 도중 서버가 끝났다면 `reconcile`의 `done` 또는 `not-done`으로 판정한다. 같은 답변을 반복해도 안전한 기능은 `not-done`을 돌려주면 된다. 판정이 없으면 자동으로 다시 보내지 않는다.

## 검사

```bash
npx vitest run src/__tests__/inbox-delivery.test.ts src/__tests__/dashboard-documents.test.ts src/__tests__/dashboard-arrange.test.ts
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/dashboard-panels.mjs
```

브라우저 검사는 임시 HOME의 실제 서버, 터미널, Git 폴더와 실제 Chromium을 사용한다. 페이지 틀, Claude CLI, Jira, 자동화 기능, 세션 200개는 대역이다.
