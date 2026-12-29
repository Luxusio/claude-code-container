# 여러 AI에게 함께 묻기

기획할 때 세 회사의 AI에게 같은 요구사항을 따로 묻고 답을 손으로 모으던 일을 CCC가 대신한다. 2026-12-29에 사용자가 부탁했다.
Google 쪽은 Antigravity(`agy`)만 지원한다(사용자, 2026-12-29).

## 화면

- 메인 대화의 AI 메뉴에서 "여러 AI에게 함께 묻기"를 고르고, 물어볼 AI를 둘 이상 켠다. 이 컴퓨터에 없는 AI는 고를 수 없다.
- 물음은 메인 대화에 카드로 남는다. 메인 대화의 AI는 이 물음을 받지 않는다.
- 카드를 열면 "한눈에 비교"와 "답변 나란히 보기"가 있다. 비교에는 추천, 의견이 다른 부분, 한 AI만 언급한 점, 모두 같은 의견이 있다.
- 고른 내용을 "메인 대화로 보내기"로 넘기거나 복사한다. 고르지 않은 차이는 "아직 정하지 않은 것"으로 넘어간다.
- "더 묻기"는 답한 AI 모두에게, 각자의 대화에서 이어서 묻는다.
- "따로 대화하기"는 그 AI와 나눈 대화를 스레드로 연다. 그 전에는 목록에 없다.

## 일을 맡기는 길은 하나다

사용자는 다른 세션에 맡기는 일이 모두 한 구현을 지나기를 바란다(2026-12-29). 그래서 `src/several`은 직접 아무것도 실행하지 않고, 이어 주는 `src/server/composition/several.ts`가
`context.services.delegation`에 맡긴다. 자동화와 위젯이 일을 맡기는 곳과 같다. 켜져 있는 세션끼리의 메시지는 A2A로 오간다([세션 위임](../agent/REQ__session-delegation.md)).

이 기능을 위해 `answers`가 늘었다. 답만 필요한 일이라는 뜻이다.

- 어느 CLI든 터미널 없이 실행되고 답으로 끝난다. Antigravity는 메시지를 받을 통로가 없어서 셋을 같게 다룰 수 있는 길이 이것뿐이다.
- 파일을 바꾸지 못하게 시작한다. Claude는 `--disallowedTools=Edit,Write,NotebookEdit`, Codex는 `--sandbox=read-only`다. Antigravity에는 그런 옵션이 없지만, 허락이 필요한 일은 스스로 건너뛴다.
  Claude의 `Bash`는 막지 않는다. 사용자가 미리 허락한 명령은 실행될 수 있다.
- `conversation`을 주면 CLI의 그 대화에서 이어진다. 기록이 없으면 `conversation-gone`이고, 그때는 앞의 물음과 답을 새 대화에 함께 준다.
- 목록과 알림함에는 나오지 않는다. 물은 쪽이 보여 준다.
- 끝난 실행의 까닭은 CLI가 쓴 말로 전한다(`failureIn`).

Claude의 확장 `ccc-link`는 이런 실행에 넣지 않는다. CCC의 말을 기다리는 요청이 끝날 때까지 `claude -p`가 20초쯤 끝나지 않았다(실제 Claude Code 2.1.358로 확인).

## 비교

- 모두 답하면 그중 한 AI가 비교한다. 사용자의 기본 도구, Claude, Codex, Antigravity 순서로 고른다.
- 답은 섞어서 A, B, C로만 준다. 누구의 답인지 모르므로 자기 답을 편들기 어렵다.
- 결과는 정해진 JSON이어야 한다. 읽지 못하면 한 번 더 시키고, 그래도 안 되면 "다시 정리하기"를 보여 준다.
- 답하지 못한 AI가 있으면 기다린다. 사용자가 다시 묻거나, 터미널에서 열거나, 빼고 계속한다.

## 저장

`~/.ccc/server/several/<project>.json`에 물음, 답, 비교, CLI의 대화 ID가 있다. 프로젝트마다 최근 40개를 둔다.
모든 단계는 실행하기 전에 적으므로, 서버가 바뀌어도 다음 서버가 이어서 한다. 요청 ID가 같으면 두 번 묻지 않는다.

## 확인한 것과 못 한 것

- `scripts/daily/B16-ask-several.mjs`가 실제 Claude Code와 Codex로 처음부터 끝까지 해 본다. 모델은 대역이다.
- `agy`는 문서대로 만든 대역이다. 실제 `agy`로는 해 보지 않았다.
- 로그인한 `agy -p`를 다른 프로그램이 부르는 것이 Google 약관에 맞는지는 공식 답이 없다([질문](https://discuss.ai.google.dev/t/is-a-local-single-user-orchestrator-allowed-to-invoke-the-official-agy-p-cli/179013)).
