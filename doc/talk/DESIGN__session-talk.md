# 세션을 대화로 보기

세션을 열면 대화가 먼저 나온다. 같은 세션의 터미널은 버튼 하나로 연다. 사용자가 12-24에 정했다("세션은 대화 기반으로 돌아가야지", "대화형 세션 1차에 바로 넣어줘").

## 지키는 것

- **실행은 하나다.** 대화는 터미널에서 도는 바로 그 CLI를 보여 준다. 대화 화면을 위해 CLI를 하나 더 띄우지 않는다. 그래서 언제든 터미널로 바꿔 이어 갈 수 있다.
- **CCC는 대화를 저장하지 않는다.** CLI가 자기 파일에 남긴 것을 읽어 보여 준다(`src/agent/adapters/past.ts`가 찾는 파일).
- **터미널에 글자와 Enter를 넣지 않고, 화면의 글자를 읽어 판단하지 않는다.** CLI마다 정식 통로만 쓴다.
- **보낸 말의 상태를 속이지 않는다.** 차례를 기다림, 전달됨, 확인 안 됨을 구분하고, 확인 안 된 말은 사용자만 다시 보낸다.
- **못 알아본 내용은 세어서 알린다.** CLI의 파일 형식은 공개된 약속이 아니라 업데이트로 바뀔 수 있다.
- 세션이 CCC의 말을 듣지 않으면 터미널이 먼저 나오고, 대화 화면에는 보낼 수 없는 까닭이 나온다.

## 구조

```
화면 ── talkRead · talkSay · talkAnswer · talkStop ── 서버 ── /link/* · /asking ── CLI 옆의 통로 ── CLI
                                                      │
                               said(보낸 말, 디스크) · asks(열린 물음, 메모리) · transcript(CLI의 기록 파일)
```

통로는 엔진마다 하나이고, 서버와 화면은 어느 통로인지 모른다. 새 통로는 아래 약속만 지키면 된다.

| 요청 | 뜻 |
| --- | --- |
| `/link/next {busy}` | 할 일을 기다린다. 답은 `prompt`(`ids`, `text`), `stop`, `none` |
| `/link/entered`, `/link/refused {ids}` | 그 말이 대화에 들어갔는지 |
| `/asking {id, tool, about, choices?, use?}` | 사용자에게 묻는다. 답은 `decision`, 터미널에서 이미 답했으면 `over` |

보낸 말은 `~/.ccc/server/said/<프로젝트>.json`에 있어 서버를 다시 시작해도 남는다. 열린 물음은 저장하지 않는다. 통로가 다시 묻기 때문이다.

CLI가 죽거나 세션이 끝나도 CLI가 받지 않은 말은 지우지 않는다. 차례를 기다리던 말은 `kept`, 넘겼지만 대화에서 확인되지 않은 말은 `unsure`가 된다. 그 대화를 이어 연 세션이 이 말들을 한 번의 저장으로 넘겨받는다(`carry`). 앞의 일이 끊겼으므로 CCC가 스스로 보내지 않고, 사용자가 "보내기"나 "지우기"를 고른다. 서버만 죽었으면 CLI가 살아 있으므로 전처럼 차례가 오면 전달한다. 세션을 지우면 함께 사라진다.

## 엔진마다

| | 읽기 | 통로 | 물음에 답하기 |
| --- | --- | --- | --- |
| Claude | `projects/<폴더>/<대화 ID>.jsonl` | `scripts/claude-link` 플러그인 | 공식 `PermissionRequest` 훅. 터미널의 물음과 나란히 있고 먼저 답한 쪽이 통한다. 터미널에서 답하면 Claude가 훅을 끝내지 않으므로, 기록에 그 단계의 결과가 생기면 닫는다 |
| Codex | `sessions/<날짜>/rollout-*.jsonl` | `scripts/codex-link/run.mjs`가 `codex app-server`와 `codex --remote`를 함께 띄우고 둘째 클라이언트로 붙는다. 토큰을 아는 클라이언트만 받는다. 안 되면 평소처럼 `codex`만 띄운다. 컨테이너에서 이어 열 때 권한 옵션은 화면이 아니라 app-server에 설정으로 준다. Codex 0.180은 화면이 말하면 거절한다. 터미널에서 `/resume`으로 다른 대화를 열면 그 대화를 따라간다. 단, 아직 메모리에 남아 있는 이전 대화로 돌아가기만 하면 Codex가 알리지 않으므로, 거기서 말을 시작할 때까지 CCC의 메시지는 직전 대화로 간다 | app-server의 승인 요청. 비밀을 묻는 것은 터미널에서만 답한다 |
| OpenCode | `~/.local/share/opencode`의 SQLite. 버전 1은 `message`와 `part`, 2는 `session_message`와 `session_part` | `scripts/opencode-link` 플러그인 | 플러그인이 듣는 물음에 페이지와 터미널에서 답한다. 먼저 답한 쪽이 통한다 |
| Antigravity | `brain/<대화 ID>`의 기록 파일 | 쉬는 동안 터미널에 붙여 넣는다. 상태는 상태 줄이 알린다 | 터미널에서만 답한다 |

컨테이너에는 새 폴더를 붙일 수 없으므로 통로의 파일을 프로필 폴더의 `claude/ccc-link`, `codex/ccc-link`에 둔다. Docker Desktop은 바꿔 쓴 파일을 컨테이너에 수십 초까지 늦게 보여 주지만 새 파일은 바로 보여 주므로(2026-12-24에 잼), 내용마다 새 폴더를 쓴다. Codex는 `ccc` 명령이 준비를 마친 뒤 마지막에 이 프로그램으로 바꿔 띄운다(`CCC_LINKED_CODEX`).

플러그인이나 훅이 꺼져 있으면(`disableAllHooks`, 회사의 관리 설정) Claude에는 여기서 보낼 수 없다.

## 첨부

파일은 `~/.ccc/server/attachments/<프로젝트>/`에 두고, 말 끝에 `Attached files:` 목록으로 경로를 적는다. 컨테이너에는 `docker exec`의 입력으로 `/tmp/ccc-files/`에 복사한다. Claude에는 그 폴더의 읽기만 허락해 둔다. 폴더로 더하면 세션을 열 때마다 믿을지 묻는다. 프로젝트 안의 파일은 복사하지 않고 `@경로`로 적는다.

## 나중에

Orca처럼 CLI를 구조화된 모드로 띄우는 방식은 같은 약속을 지키는 두 번째 통로로 더할 수 있다. 1차 출시에는 넣지 않는다.

## 확인

모델만 흉내 내고 나머지는 실제인 시험이다. `scripts/real-tests/session-talk.mjs`(화면의 모든 상태), `session-talk-claude.mjs`, `session-talk-codex.mjs`, `session-talk-container.mjs`(컨테이너 안의 두 CLI), `crash-recovery.mjs`와 `crash-recovery-container.mjs`(강제종료 뒤에 남는 것).

## 프로그램이 감싼 메시지 (2026-12-28)

대화 파일의 "사용자 메시지"에는 사용자가 치지 않은 것도 있다. 다른 세션이 전한 말, 백그라운드 작업 알림, 슬래시 명령, 붙여 넣은 글이 태그로 싸여 들어온다.

- `src/talk/domain/wrapped.ts`의 `piecesOf`가 원문을 조각으로 나눈다. 대화에는 원문(`wrapped`)만 두고, 서버와 화면이 같은 함수로 읽는다.
- 누가 보냈는지는 CLI가 메시지 옆에 적은 기록(`origin`, `promptSource`)만 증명한다. 태그는 누구나 칠 수 있다. 기록이 없으면 모양은 같게 보여 주되 "확인 안 됨"을 붙이고, 기록이 "직접 쳤다"고 하면 다른 곳에서 온 것으로 보지 않는다.
- 모르는 태그는 글자 그대로 남는다. 모든 조각 아래에 "원문 보기"가 있어 빠지는 내용이 없다.
- 일하는 중에 들어온 메시지는 Claude가 `queued_command` 첨부로만 남긴다. 이것도 대화에 넣는다.
- 새 형식이 나오면 `piecesOf`에 뜻을 더하고 `web/gallery`에 지어낸 예를 넣는다. 실제 대화 내용은 시험에 넣지 않는다.
