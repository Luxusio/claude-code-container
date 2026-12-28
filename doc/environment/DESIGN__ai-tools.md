# 이 컴퓨터의 AI 도구 찾기

Claude, Codex, Antigravity, Gemini, OpenCode를 찾는 곳은 `src/tool` 하나다. 세션 시작, 설치 여부 표시, 설치 안내, 보관, 설정의 "AI 도구"가 모두 `localTools`에 묻는다. 플러그인이 이름으로 부르는 프로그램만 `src/server/adapters/program.ts`가 PATH에서 찾는다.

## 순서

1. 사용자가 고른 파일. 고르면 다른 곳은 묻지 않는다. 없어졌거나 고장 났으면 그렇게 말한다.
2. PATH. Windows에서는 레지스트리의 지금 값을 다시 읽으므로 앱을 켠 뒤 설치한 것도 보인다.
3. 버전 관리 도구. `mise which <명령>`을 세션의 폴더에서 실행한다. 다른 관리 도구는 `managers`에 한 줄을 더한다. 폴더를 뒤지지 않는다.
4. 공식 설치 프로그램이 쓰는 폴더(`official.ts`, 2026-12-28에 설치 스크립트를 읽고 적음).

## 쓸 수 있는 것

- `--version`으로 실제로 실행되어야 한다. Windows의 npm 명령 파일은 그 안의 프로그램을 직접 실행한다. 실행되지 않으면 이유를 적고 다음 곳으로 간다.
- 결과는 경로, 버전, 찾은 곳이고, 세션은 바로 그 파일로 시작한다.
- 쓸 때마다 다시 찾는다. 파일(크기, 시각, 번호)이 그대로면 다시 실행하지는 않는다. 실패는 기억하지 않는다.
- 못 찾으면 `runtime-missing`에 찾아본 곳(`looked`)이 들어 있다. 화면은 설치와 파일 고르기를 함께 권한다. 찾아본 곳을 늘어놓지는 않고, 실행되지 않는 것이 있으면 그 이유만 한 줄로 말한다 ("찾아본 곳 <- 이거 굳이 보여주지 말고", 2026-12-28).

## 설치

만든 곳이 안내하는 명령을 `web/app/installs.ts`에 적고, 사용자가 누르면 명령을 보여 준 뒤 셸 세션에서 실행한다. Gemini CLI와 Windows의 OpenCode는 npm 패키지다. 그때는 `toolNpm`이 npm을 PATH와 mise에서 찾는다. mise에만 있으면 `mise exec --`로 실행하고, 없으면 Node.js를 받는 곳을 열어 주고 다시 확인한다. 명령은 2026-12-28에 각 문서를 읽고 적었다: geminicli.com, opencode.ai/docs.

고른 파일은 `~/.ccc/server/tools/chosen.json`에 있다. 이 컴퓨터에만 맞는 값이라 내보내는 설정에는 넣지 않는다.

시험에서는 `CCC_PROGRAM_FOLDERS=given`이면 PATH를 그대로 쓰고 흉내 낸 도구를 미리 실행하지 않는다.
