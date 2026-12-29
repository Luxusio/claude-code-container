# CCC 웹 화면 시작하기

Claude, Codex, Antigravity와 셸을 내 컴퓨터에서 실행하고 Chrome 한 화면에서 이어서 씁니다. 세션은 이 컴퓨터에서 바로 실행하거나 프로젝트별 컨테이너 안에서 실행합니다.

## 설치

macOS와 Node.js 24.15 이상이 필요합니다. 25는 지원하지 않습니다. 컨테이너를 쓰려면 Docker 또는 Podman도 설치하세요.

```bash
git clone <저장소 주소> ccc
cd ccc
npm install
npm run install:global
```

`/usr/local/bin`에 쓸 권한이 없다고 나오면 함께 나온 `sudo` 명령을 그대로 실행하세요. Docker나 Podman이 있으면 컨테이너 이미지도 만들기 때문에 처음에는 오래 걸립니다. 지금 만들지 않으려면 `npm run install:global -- --skip-image`를 쓰세요.

설치만으로 시작되는 프로그램은 없습니다.

## 열기

작업할 폴더에서 한 번 실행하고, 출력된 주소를 Chrome으로 엽니다.

```bash
cd ~/내-프로젝트
ccc agent serve
```

**이 주소를 아는 사람은 내 계정으로 명령을 실행할 수 있습니다.** 공유하지 마세요.

서버는 사용자마다 하나입니다. 주소를 다시 보려면 프로젝트 폴더나 홈 폴더에서 같은 명령을 실행하세요. 홈 폴더 자체는 프로젝트로 추가되지 않습니다. 서버를 끄려면 실행한 터미널에서 Ctrl+C를 누르거나 **계정 및 설정 → 서버**에서 **서버 끄기**를 누르세요.

로그인할 때마다 서버를 시작하려면 **계정 및 설정 → 서버**에서 **로그인할 때 시작**을 켜세요. 처음에는 꺼져 있습니다. Linux에는 systemd가 필요합니다. 아무도 로그인하지 않은 Linux에서도 계속 실행하려면 `loginctl enable-linger`를 한 번 실행하세요. 자동으로 시작된 서버의 주소도 `ccc agent serve`로 확인합니다.

## 폴더 연결

화면 왼쪽의 **＋**에서 이름만 적고 새로 시작하거나 가지고 있는 폴더를 고릅니다. 새로 시작하면 `~/.ccc/projects`에 빈 폴더를 만들고, 프로젝트 메뉴의 **Finder에서 열기**로 볼 수 있습니다. 폴더에서 `ccc agent serve`를 실행해도 실행 중인 서버에 프로젝트로 추가됩니다. 가지고 있는 폴더를 옮기거나 복사하지 않습니다.

## 무엇이 유지되나

| 상황 | 실행 중인 세션 | 저장된 설정과 프로젝트 목록 |
| --- | --- | --- |
| 탭이나 Chrome을 닫음 | 계속 실행 | 유지 |
| 서버를 끄거나 다시 시작 | 계속 실행 | 유지 |
| CCC 업데이트 | 계속 실행 | 유지 |
| 로그아웃하거나 컴퓨터를 다시 켬 | 종료 | 유지 |

CCC의 데이터는 `~/.ccc`에 있습니다. 프로젝트 파일은 원래 폴더에 그대로 있습니다.

## 업데이트

새 소스를 받아 `npm install`과 `npm run install:global`을 다시 실행합니다. 이미 있는 컨테이너 이미지는 그대로 둡니다. 새 이미지로 바꾸려면 `npm run install:global -- --image`를 쓰세요. **계정 및 설정 → 서버**에 새 버전이 표시되면 **다시 시작해서 적용**을 누르세요.

새 버전이 시작되지 않거나 실행 중인 세션에 연결할 수 없으면 CCC는 서버를 바꾸지 않고 이유와 먼저 끝내야 할 세션을 알려 줍니다.

Windows에서는 버전마다 `%LOCALAPPDATA%\Programs\ccc\releases` 안에 따로 설치합니다. 열려 있는 세션은 쓰던 버전으로 계속 실행하고, 아무도 쓰지 않는 이전 버전은 다음에 설치할 때 지웁니다.

이전 버전이 만든 컨테이너는 이 컴퓨터의 Docker를 제어할 수 있어서, 업데이트한 뒤 컨테이너마다 첫 시작이 거절됩니다. 실행 중인 컨테이너도 새 세션은 거절하고 이미 열린 세션은 계속 실행합니다. 기존 컨테이너는 그대로 있습니다. 필요한 파일을 옮긴 뒤 교체하는 방법은 [README](../../README.md#after-updating-from-an-older-version)에 있습니다.

## 되돌리기

- 이전 버전: 이전 소스로 바꾼 뒤 업데이트와 같은 방법으로 설치하고 다시 시작합니다. 이전 버전이 지금 저장된 데이터를 읽을 수 없으면 서버를 바꾸지 않고 알려 줍니다.
- 삭제: **로그인할 때 시작**을 끄고 서버를 종료한 뒤 `npm run uninstall:global`을 실행합니다. `~/.ccc`는 남습니다.

## 더 보기

- [명령, 컨테이너, Profile, 기기](../../README.md)
- [프로필과 계정](../account/GUIDE__profiles-and-accounts.md) · [실행 환경](../environment/GUIDE__execution-environments.md)
- [Git 화면](../git/GUIDE__git-panel.md) · [저장소와 작업 사본](../repository/GUIDE__working-copies.md)
- [대시보드와 알림](../dashboard/GUIDE__screens-and-inbox.md) · [자동화](../automation/GUIDE__automation-engine.md)
- [플러그인](../plugin/GUIDE__plugins.md) · [Jira, GitHub, GitLab 연동](../integration/GUIDE__integrations.md)
- [서버와 업데이트의 동작](GUIDE__server-lifecycle.md)
