# CCC Extension 전환 계획

[설계 결정](DESIGN__extension-platform.md) · [대시보드와 Git 사용자 흐름](DESIGN__dashboard-git.md) · [기존 코드 계층](GUIDE__feature-modules.md)

이 문서는 구현 순서와 검증 계획이다. 기준은 `codex/ccc-hex-stability`의 d3587b7c 위에 있는 로컬 변경을 포함한다. 계정 라우팅, 위임, 사용량 등 일부 파일은 해당 커밋만으로 재현할 수 없다. 아래의 단계별 완료 조건은 향후 수행할 테스트다.

## 구현 상태 (2026-12-22)

각 단계의 "첫 구현", "현재는"으로 시작하는 설명은 그 단계를 시작할 때의 기록이다. 지금 동작은 아래 안내서를 기준으로 한다.

| 단계 | 상태 | 남은 것 |
| --- | --- | --- |
| 1 SDK와 실행 경로 | 구현. [Extension](../extension/GUIDE__extensions.md) | 외부 패키지 서명, Marketplace |
| 2 서버와 터미널 | 구현. [세션 서버](../terminal/REQ__session-server.md), [서버 수명](../system/GUIDE__server-lifecycle.md) | 실제 macOS 입력기와 실제 로그인 시 자동 시작 확인, Windows |
| 3 인증과 계정 | 일부 미충족. [프로필과 계정](../account/GUIDE__profiles-and-accounts.md) | CCC에 저장한 Claude 계정 두 개를 한 Profile에서 함께 쓰기, 같은 Profile 세션 사이의 단기 인증 분리, 실계정 확인 |
| 4 Project와 Git | 구현. [Git 화면](../git/GUIDE__git-panel.md), [작업 사본](../repository/GUIDE__working-copies.md) | 대화형 rebase, 태그 만들기와 삭제, reset, 파일 변경 버리기, worktree 이동, 실제 SSH·HTTPS 로그인 확인 |
| 5 대시보드와 Automation | 구현. [화면과 Inbox](../dashboard/GUIDE__screens-and-inbox.md), [자동화](../automation/GUIDE__automation-engine.md) | 자동화의 독립 보안 검토, 실제 Jira·GitHub·GitLab 확인 |
| 6 외부 배포와 정리 | 로컬 폴더, Git 저장소, 패키지 파일 설치 구현 | SSH·Podman 환경, 기존 경로 정리 |

검증 방법과 결과는 `scripts/acceptance`의 시나리오 7개와 각 안내서의 근거 절에 있다. 외부 CLI, 계정과 서비스는 대역으로 확인했다.

## 출발점과 이동 경계

| 현재 코드 | 유지할 동작 | 이동할 위치 |
| --- | --- | --- |
| [CLI 조립](../../src/index.ts), [명령 실행](../../src/container/application/container-exec.ts) | 기존 명령, 종료 코드, 신호, 준비 및 정리 순서 | 호출 형태를 공통 요청으로 변환하고 실행 환경 선택을 composition으로 이동 |
| [컨테이너 선택](../../src/runtime/application/container-runtime-selection.ts), [Docker](../../src/docker.ts), [원격 셸](../../src/remote/adapters/remote-shell.ts) | 대상 ID 고정, bind 검증, 컨테이너 보호, 소켓 기본 해제 | Execution Environment 구현. 기존 runtime 디렉터리는 이 의미로 유지하며 일괄 개명하지 않음 |
| [도구 목록](../../src/tooling/domain/tool-registry.ts), [실행 인자](../../src/agent/adapters/native.ts) | 실행 파일 확인, 설치, 공식 CLI 인자 | CLI Runtime 구현. Shell부터 시작 |
| [세션 소유권](../../src/session/application/session-ownership.ts), [위임 레지스트리](../../src/agent/application/registry.ts), [로컬 조정자](../../src/agent/adapters/server.ts) | 호출별 소유권, 부모·자식 관계, 명시적 통신 권한 | 서버의 Session·Communication 기능. OS 프로세스, PTY, 대화 ID, UI 연결 ID를 구별 |
| [다중 저장소 생성](../../src/workspace/application/multi-creation.ts), [worktree 추가](../../src/workspace/application/worktree-addition.ts) | 경로 검사, 소유권 증명, 기존 사본 재사용 | Project가 생성 정책을, Git 구현이 실제 checkout을 담당 |
| [계정 선택](../../src/credentials/domain/account-routing.ts), [맥 인증](../../src/credentials/adapters/mac-login.ts), [사용량](../../src/credentials/presentation/quota-list.ts) | 실제 로그인 기준 부하 계산, 갱신 제어, 제한된 조회 결과 | Profile·Account 정책과 공급자별 인증 어댑터 분리 |
| [기존 실행 계약](GUIDE__container-exec.md), [클립보드](../clipboard/GUIDE__clipboard-bridge.md) | 입력·출력, 한글 조합, 이미지 붙여넣기, 정리 | 터미널 연결과 환경별 지원 기능으로 제공 |

## 기존 실험에서 얻은 제약

- 동일 HOME만 공유하면 인증 파일이 서로 덮인다. Claude 실계정 2개, Codex 모의 인증, AgY 오프라인 실험은 검증 범위가 다르다. 동일 Profile의 대화 공유는 허용하지만 다른 Profile의 대화·인증이 섞이면 실패다.
- [ai-auth-switch 0.6.11 원본](https://github.com/Lixtt/ai-auth-switch/blob/80c9743e2276e48a6668c8f76c954eb79f3ad7d8/ai_auth_switch/wrapper.py)과 임시 CCC 컨테이너 2개에서 Plugin·Skill 공유를 확인했다. 맥 로그인을 자동으로 가져오지 못했다. 호스트가 단기 인증만 넘겼을 때 서로 다른 Claude 실계정 2개와 같은 Codex 계정의 두 로그인으로 동시 응답을 받았다.
- 실제 CLI와 모의 OAuth 서버로 동시 만료를 재현했다. 발급 지연 1.5초에서 Claude는 갱신 2회 중 1회 거절되고 한 세션이 실패했다. Codex는 5회 중 4회 중복 거절 후 두 응답은 성공했다. Codex 사전 갱신 명령은 요청을 단일화했지만 Claude에 대응 명령이 없다. 원본을 갱신 책임자로 채택하지 않는다. 서브모듈은 호스트 조율과 배포·라이선스 검증 후 결정한다.
- AgY 1.6.1은 실행 도중 교체한 파일을 다시 읽지 않았다. 대화 ID를 이용한 재개는 확인했고 맥 토큰의 자연 만료를 거친 무중단 갱신은 미확인이다.
- 맥에서 실제 Claude·Codex가 연속으로 붙여넣은 서로 다른 이미지 두 장을 각각 읽었다. 새 Chrome UI의 입력 경로는 별도 검증한다. 초기 사용량 응답 검증과 통합 대시보드 렌더링 검증을 구분한다.

## 후속 변경과 첫 구현

화면 용어는 Project → Session으로 정리했다. 기존 workspace 모듈은 checkout과 경로 관리에 계속 사용한다. 새 사용자 기능은 웹에서만 제공한다. 기능별 CLI 명령이나 옵션은 추가하지 않는다. 기존 `ccc agent serve`가 표시하는 로컬 주소로 접속해 사이드바에서 Inbox와 설정, 프로젝트별 세션을 연다. 계정 잔여량은 [세션 하단](../ui/REQ__session-tools.md)에 표시한다. 2단계에서는 실행 중 조정자별 목록을 영속 Project ID와 세션에 연결하고 알림 읽음·답변 전달 상태를 복원한다. 5A에서 두 화면을 위젯으로 분리하고 5B에서는 실행 전 준비 결과를 확인한다. 초기 파일 공유 기능은 [현재 범위](DESIGN__dashboard-git.md)를 유지한다.

## 단계별 이행

각 단계는 독립적으로 되돌릴 수 있게 병행 경로를 둔다. 한 요청에 기존 구현과 새 구현이 동시에 쓰기를 실행하지 않는다.

### 0. 기준 동작 고정

- 기존 로컬 변경과 새 설계 문서를 각각 식별할 수 있도록 기준 리비전을 남긴다. [아키텍처 검사](../../src/__tests__/architecture/core-boundary.test.ts)와 [의존성 검사](../../src/__tests__/architecture/module-graph.test.ts)를 CI에 유지한다.
- CLI, worktree 재사용, 소유권 상실, 실행 중인 컨테이너 보존, 다중 계정, 클립보드, 위임을 회귀 목록으로 만든다. 기존 경로와 새 경로 양쪽에 같은 관찰 결과를 요구한다.
- 완료 조건은 기존 환경에서 `npm run typecheck:architecture`, `npm run build` 및 범위별 테스트 결과와 미실행 플랫폼이 기록되는 것이다.

### 1. 가장 작은 실행 경로로 SDK 검증

첫 구현은 [기본 환경 등록](../../src/execution/composition/builtins.ts)과 [Shell 실행 검사](../../scripts/real-tests/extension-shell.mjs)까지 제공한다. Local과 준비된 CCC Docker 컨테이너에서 비대화형 명령의 출력, 작업 디렉터리, 종료 코드, 취소를 대조한다. 이 비대화형 SDK는 웹 RPC에 직접 노출하지 않는다. 웹의 Local 셸은 2단계의 별도 PTY를 사용한다. SDK의 PTY 통합, 영속 실행 기록과 외부 Extension 로드는 후속 작업이다.

- 기존 npm workspaces 아래에 `packages/extension-sdk`, `packages/environment-local`, `packages/runtime-shell`을 먼저 둔다. 매니페스트 등록은 정적으로 시작한다. 모든 내부 Port를 공개하지 않는다.
- 실행 요청은 Project ID, 선택된 checkout ID 목록, Profile ID, 환경 ID, CLI ID, argv 배열, cwd 참조, 요청 ID를 받는다. 결과는 실행 ID, 지원 기능, 재연결 핸들 참조 또는 오류 코드와 가능한 다음 행동을 반환한다.
- 개발자 설치는 웹에서 신뢰한 로컬 폴더를 연결하는 방식으로 시작한다. Hot Reload 성공과 실패, 권한 추가, 기존 세션의 버전 유지, 중복 구독 방지를 검증한다.
- 기존 Docker 실행도 얇은 어댑터 하나로 같은 계약에 연결한다. 기본 환경은 [Local과 Docker](DESIGN__extension-platform.md#실행-환경과-도구-버전)만 등록한다. 기존 CLI 기본 환경은 유지하고 Local은 명시적으로 선택한다. SDK 버전·기능 불일치는 실행 전에 차단한다.
- 완료 조건은 동일 요청으로 Local과 Docker에서 Shell을 실행하고, 정상 종료·취소·실패·출력·작업 경로를 비교하는 것이다. 새 실행 전에는 기존 CLI로 복귀할 수 있다.

### 2. 서버와 실제 터미널

첫 [웹 통합 검사](../../scripts/real-tests/web-local.cjs)는 프로젝트별 서버와 실제 Local 셸 3개에서 한글 조합 입력, 동시 출력, 크기 변경, 숨김 시 조회 중단, 새로고침 후 입력권 전환을 확인한다. 현재는 창을 닫아도 셸이 유지되지만 서버 종료 시 셸도 종료된다. OS 사용자별 서버 통합과 업데이트 중 PTY 보존은 아직 남아 있다.

- `ccc agent serve`의 권한 모델과 위임 레지스트리를 재사용한다. OS 사용자당 단일 서버에서 여러 Project를 관리한다. 서버 동시 시작, 로그인 시 자동 시작 선택, 업데이트 전후 같은 PTY와 프로세스 유지 여부를 검증한다. 서버가 보관하는 운영 상태는 로컬 SQLite를 후보로 둔다. 자격 원본은 저장하지 않는다.
- CLI·Web·MCP가 공통 유스케이스를 호출한다. PTY 소유자와 화면 연결을 분리하고 재연결 시 출력 순번, 화면 크기, 입력 소유권을 복원한다. 살아 있는 세션이 있으면 서버 교체 전에 재연결 가능 여부를 확인한다.
- [사이드바](DESIGN__extension-platform.md#왼쪽-탐색과-작업-수명)는 생성한 세션 ID로 트리를 만든다. 3단계 위임, 사용자가 직접 연 터미널, 부모 종료와 재접속을 검증한다. 통신 연결이나 worktree 변경 후에도 기존 세션의 위치와 개수가 유지돼야 한다.
- 완료 조건은 세션 3개 전환, 한글 조합 중 메시지 도착, 연속 이미지 붙여넣기, 브라우저 강제 종료와 재연결, 서버 장애 중복 생성 방지, 부모 종료 후 자식 유지다. 복구할 수 없는 실행은 상태 미확인으로 남긴다.

### 3. CLI별 인증과 계정 전환

- Claude와 Codex부터 분리하고 AgY는 별도 재개 계약을 사용한다. 기존 Profile을 읽어서 계정 연결을 미리 보여 주고 명시적 적용 전 원본을 수정하지 않는다. 런타임이 추가하는 새 인증 파일이 공유 영역으로 새지 않는지 검사한다.
- 갱신 잠금은 Profile 이름이 아닌 실제 로그인 ID를 기준으로 잡는다. 갱신 후 같은 ID인지 확인한다. 인증 읽기 실패와 한도 초과, 대화 재개 불가를 구분한다.
- 완료 조건은 동시 만료 시 계정당 외부 갱신 1회, 다른 계정 병렬 실행, 로그인 교체 시 기존 세션 고정, 강제 종료 후 임시 인증 정리, 컨테이너 교체 후 설정과 대화 재개다. 실서비스와 모의 검증을 구분해 기록한다.

### 4. Project와 Git

[Git 패널](../../web/git/panel.ts)은 현재 서버의 저장소 루트에서 변경 목록과 선택한 파일의 읽기 전용 diff를 제공한다. 한 번에 최대 1,000개 항목을 표시하고 diff는 128 KiB와 1,500줄 중 먼저 도달한 한도에서 자른다. 이름 변경은 삭제와 추가로 표시한다. 서브모듈 전용 변경, 커밋 그래프와 쓰기 작업은 포함하지 않는다.

- 웹에서 [기존 로컬 저장소와 CCC 관리형 저장소](DESIGN__extension-platform.md#project와-실행-환경)를 한 Project에 함께 연결한다. 로컬 저장소는 연결·해제 전후에 브랜치, index, 미커밋 파일이 그대로인지 확인한다. 관리형 저장소는 수동 실행과 Automation이 동시에 처음 요청해도 clone 1회, 같은 작업의 리뷰 세션은 추가 worktree 0개, 독립 작업은 대상 저장소에만 추가 worktree 1개가 기준이다.
- 4A에서 저장소 선택, 현재 상태, 가상 스크롤 커밋 그래프, 브랜치·태그·worktree, 부모 비교와 파일 diff를 읽기 전용으로 제공한다. 로컬 경로부터 구현해 GitHub·GitLab 없이 검증한다.
- 4B에서 stage·unstage·부분 선택, 커밋, 브랜치, fetch·pull·push를 연다. 변경 전후 SHA와 index를 검증한다. 미선택 변경, 기존 staged 파일, 훅 실패, 외부 CLI 동시 변경을 재현한다.
- 4A에서 Git의 worktree별 세션 목록을 제공한다. 5A의 Graph와 [같은 예시](DESIGN__dashboard-git.md#세션과-작업-사본)로 연결된 세션 ID를 대조한다. 세션 하나가 저장소 둘을 사용해도 사이드바와 Graph의 세션 노드는 하나여야 한다.
- 4C에서 merge·충돌 처리·rebase·worktree 관리, 이후 대화형 rebase와 복구 화면을 추가한다. 환경이 실행 중인 worktree 이동은 [기존 보호 규칙](../workspaces/GUIDE__container-worktree-protection.md)을 지킨다.
- 완료 조건은 [Git 완료 시나리오](DESIGN__dashboard-git.md)를 로컬과 Docker에서 통과하고 외부 Git 클라이언트에서도 동일한 이력과 작업 상태가 보이는 것이다. 쓰기 기능을 끄더라도 진행 중인 Git 작업을 임의로 취소하지 않는다.

### 5. 대시보드와 Automation

초기 [작업 화면](../../web/app/dock.ts)은 탭·분할·배치 초기화와 로컬 텍스트 편집을 지원한다. 배치는 현재 브라우저 origin에 저장하므로 서버 포트가 달라지면 자동 복원되지 않는다. [브라우저 검사](../../scripts/real-tests/web-panels.cjs)는 Chrome의 임시 파일 시스템에서 열기·저장·충돌·150회 전환을 확인한다. 실제 OS 파일 선택은 별도 검증한다. 셸 출력 부하는 2단계 검사에서 다룬다.

- [공통 Panel](DESIGN__dashboard-git.md#작업-화면과-panel)에서 탭·분할·도킹·복구를 먼저 검증한다. 초기 및 편집기 로드 후 전송량과 메모리를 구분한다. 터미널이 연결된 뒤에는 출력 중인 세션 3개 전환과 장시간 백그라운드 부하도 별도로 검증한다.
- 5A는 2단계 후 병행할 수 있다. 기존 사용량 조회와 세션 그래프를 첫 위젯으로 만들고 드래그앤드롭, 설정 파일 왕복, 개인별 저장, 기본값 복구를 구현한다. Git 상태 위젯은 4A부터 연결한다.
- 5B는 수동 실행으로 시작한다. 실행 ID와 상태를 보존하고 중복 클릭을 막는다. 이후 일정과 선택적 Issue Tracker, Repository 이벤트를 같은 실행 경로에 붙인다. Jira 설정은 UI에서 변경하며 JQL·저장소 매핑·기준 브랜치를 미리 볼 수 있게 한다.
- [대기와 재개](DESIGN__extension-platform.md#automation-대기와-재개)는 다음 날 답변, 서버 재시작, 중복 승인, 커밋 및 MR 생성 직후 응답 유실로 검증한다. 기존 결과는 연결하고 판정 불가 시에는 재전송이 없어야 한다.
- 5B에서 [시각적 편집과 TypeScript](DESIGN__dashboard-git.md#automation-편집)를 함께 지원한다. 코드 단계를 포함한 규칙을 화면에서 수정한 뒤에도 코드와 연결 정보가 유지돼야 한다. 같은 입력의 실행 대상, 권한 거절, 중복 방지가 두 방식에서 일치하는지 확인한다.
- 완료 조건은 Jira가 없는 사용자도 쓸 수 있고 같은 이벤트를 두 번 받아도 실행 하나만 생기며, 미리보기에서는 실제 명령이 0건이고, 미설정 이슈는 대기하는 것이다. 사용자 입력 대기 중 서버가 재시작돼도 재실행하지 않는다.

### 6. 외부 Extension 배포와 기존 경로 정리

- [플랫폼 확장](DESIGN__extension-platform.md#플랫폼-전반의-extension) 검증용 Extension 하나로 웹 뷰, 설정, 자동화 단계, 세션 이벤트 구독을 함께 등록한다. 코어 수정이나 새 CLI 명령 없이 동작하고 비활성화하면 등록과 구독이 해제돼야 한다.
- 로컬 폴더 이후에 사내 Git 저장소와 오프라인 패키지 파일로 설치하는 경로를 제공한다. Marketplace는 후속 단계로 둔다.
- Podman·SSH와 공급자별 지원 조합을 계약 테스트로 등록한다. 지원되지 않는 조합은 설치 전에 표시한다. 외부 위젯과 호스트 실행 코드는 별도 권한 등급으로 배포한다.
- 비호환 SDK, 서명 또는 무결성 오류, 취소 무시, 이벤트 폭주, 업그레이드 실패, 이전 버전 복구를 검증한다. 세션은 시작 당시 Extension 버전에 고정한다. 업그레이드는 새 세션부터 적용한다.
- 기존 명령·설정 호환과 데이터 복구를 검증한 기능만 레거시 분기에서 제거한다. CLI 재설치와 컨테이너 교체는 분리한다. 기존 파일·등록·프로필을 자동 삭제하지 않는다.

## 우선 해결할 설계 문제

| 위험 | 권고 | 합격 기준 |
| --- | --- | --- |
| 같은 작업을 UI·MCP·자동화가 중복 실행 | 서버에서 요청 ID별 결과 기록, 재시도 전 실제 상태 대조 | 연결이 끊겨도 중복 세션·커밋·MR 없음 |
| AI가 생성한 위젯이 권한을 확대 | 조회와 실행 권한 분리, 미리보기는 샘플 전용, 실제 명령은 등록된 동작만 | 대시보드 파일을 열어도 외부 효과 없음 |
| 호스트와 컨테이너의 경로 혼동 | 저장소 ID와 checkout ID로 대상 결정, 환경에서만 실제 경로 해석 | 이름이 같은 두 사본의 diff와 쓰기 대상이 일치 |
| 지원 기능이 조합마다 다름 | 실행 전 환경·CLI·위젯의 지원 기능을 교차 검사 | 지원하지 않는 재개·메시지·포트 기능에 이유와 다음 행동 표시 |
| 변경 범위가 너무 큼 | 첫 리뷰 단위를 SDK와 Local Shell, 기존 Docker 래퍼로 제한 | 기존 CLI를 보존하며 한 경로를 처음부터 끝까지 검증 |

아직 확정하지 않은 항목은 외부 패키지 서명 정책, 분기 시 선택한 변경을 복사하는 방식, 유휴 종료 시간, 각 런타임의 세션 재개 가능 범위다. 이 선택이 필요한 단계 전까지 현재 동작을 유지한다.
