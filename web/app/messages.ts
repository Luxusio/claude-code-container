import { blockedBy, blockedReasons } from "../../src/account/domain/index.js";
import { accountProblem, accountsNext } from "../accounts/parts/blocked";
import { common, steps, titlesByCode, type Next } from "./errors";

/** Loaded with the first refusal of the server. */
Object.assign(common,{
    "conversation-gone":"컨테이너가 교체되어 이 대화를 이어갈 수 없습니다. 새 세션을 여세요.",
    "conversation-unverified":"이 대화가 남아 있는지 확인할 기록이 없습니다. 컨테이너가 교체되었다면 대화도 함께 삭제되었습니다.",
    "unknown-project":"등록된 프로젝트를 선택하세요.",
    "unknown-checkout":"이 프로젝트에 연결된 폴더를 선택하세요.",
    "folder-missing":"폴더를 찾을 수 없습니다. 옮겼다면 새 위치를 연결하세요.",
    remains:"정리가 중간에 끊겨 일부 파일만 남았습니다. 저장소 패널에서 남은 폴더를 확인하고 직접 지운 뒤 다시 정리하세요.",
    "extension-replaced":"확장이 업데이트되었습니다. 화면을 다시 불러옵니다.",
    "folder-replaced":"같은 경로에 다른 폴더가 있습니다. 사용하려면 다시 연결하세요.",
    "folder-outside":"프로젝트 안의 폴더를 선택하세요.",
    "folder-taken":"이미 다른 프로젝트에 연결된 폴더입니다.",
    "folder-connected":"이미 이 프로젝트에 연결된 폴더입니다. 다른 폴더를 고르세요.",
    "folder-invalid":"폴더의 전체 경로를 입력하세요.",
    "folder-unreadable":"이 폴더를 읽을 수 없습니다. 시스템 설정에서 접근 권한을 확인하세요.",
    archived:"보관한 프로젝트입니다. 먼저 복원하세요.",
    "in-use":"이 폴더에서 실행 중인 세션을 먼저 종료하세요. 마지막 폴더는 연결을 해제할 수 없습니다.",
    "state-newer":"더 새로운 CCC가 저장한 상태입니다. CCC를 업데이트하세요.",
    "environment-not-ready":"이 프로젝트의 Docker 컨테이너가 실행 중이 아닙니다. 설정의 실행 환경에서 준비하거나 터미널에서 ccc로 시작한 뒤 다시 시도하세요. CCC는 컨테이너를 만들거나 시작하지 않았습니다.",
    "replace-needed":"기존 컨테이너가 이 컴퓨터의 Docker를 제어할 수 있거나 현재 CCC와 맞지 않아 시작하지 않았습니다. 그대로 두었습니다. 계속하려면 실행 환경에서 교체하세요.",
    "engine-missing":"Docker가 설치되어 있지 않습니다. Docker를 설치하고 실행한 뒤 다시 시도하세요. Docker 없이 시작하려면 실행 위치로 '이 컴퓨터'를 고르세요.",
    "engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 시도하세요. Docker 없이 시작하려면 실행 위치로 '이 컴퓨터'를 고르세요.",
    "engine-unsupported":"웹에서는 Docker 컨테이너만 쓸 수 있습니다. 지금은 Podman이 선택돼 있습니다. Docker가 없으면 먼저 설치하고, CCC_RUNTIME=docker로 CCC 서버를 다시 시작하거나, 실행 위치로 '이 컴퓨터'를 고르세요.",
    "environment-running":"이 폴더의 Docker 컨테이너가 계속 실행되도록 설정돼 있습니다. 실행 환경에서 먼저 중지하세요.",
    "environment-unknown":"이 폴더의 Docker 컨테이너가 아직 실행 중인지 확인하지 못해 폴더를 지우지 않았습니다. Docker가 응답하는지 확인한 뒤 다시 시도하세요.",
    "agents-unavailable":"지금은 이 프로젝트에서 에이전트를 시작할 수 없습니다. 서버 출력에서 원인을 확인하세요.",
    "unknown-account":"선택한 계정이 이 프로필에 연결되어 있지 않습니다. 계정을 다시 고르세요.",
    "not-protected":"세션은 이미 실행 중입니다. 다만 다른 ccc 명령이 컨테이너를 멈추지 않도록 보호하지 못했습니다. 다시 누르면 같은 세션의 보호만 다시 시도합니다. 취소해도 세션은 실행 중이며 왼쪽 목록에 있습니다.",
    "runtime-missing":"선택한 도구가 이 컴퓨터에 설치되어 있지 않습니다.",
    "older-server":"이전 버전의 CCC 서버가 이 프로젝트를 맡고 있습니다. 그 서버를 종료한 뒤 다시 시도하세요.",
    limit:"열린 터미널이 너무 많습니다. 사용하지 않는 세션을 먼저 종료하세요.",
    "history-full":"이 프로젝트의 세션 기록 16개가 모두 보관했거나 실행 중이거나 확인되지 않은 세션입니다. 필요 없는 세션을 제거한 뒤 다시 시도하세요. 보관한 기록은 자동으로 지우지 않습니다.",
    "request-used":"이미 처리한 요청이고 그 결과는 더 이상 보관하지 않습니다. 이번에는 아무것도 하지 않았습니다. 현재 상태를 확인한 뒤 필요하면 새로 시작하세요.",
    conflict:"같은 요청이 다른 내용으로 이미 처리되었습니다.",
    "not-owner":"다른 창이 입력권을 가지고 있습니다.",
    "stale-lease":"다른 창이 입력권을 가져갔습니다.",
    exited:"이미 종료된 세션입니다.",
    "not-found":"대상을 찾을 수 없습니다. 목록을 새로고침하세요.",
    "input-order":"앞선 입력이 전달되지 않았습니다. 화면을 확인한 뒤 다시 입력하세요.",
    closing:"서버가 종료되는 중입니다. 다시 연결된 뒤 시도하세요.",
    undelivered:"터미널 프로세스에 연결하지 못했습니다. 실행되지 않았으니 다시 시도하세요.",
    unsupported:"선택한 도구, 실행 위치, 프로필, 폴더 조합은 지원하지 않습니다. 이 컴퓨터에서 직접 실행하면 컴퓨터의 로그인을 사용하고, CCC 프로필은 Docker에서만 쓸 수 있습니다.",
    "state-unreadable":({file}: Record<string,unknown>) => "CCC가 저장한 상태를 읽을 수 없습니다. 파일은 바꾸지 않았습니다."
        + (typeof file === "string" ? "\n파일: " + file : ""),
    "not-responding":"실행 중인 CCC 서버가 응답하지 않습니다.",
    changed:"그 사이 내용이 바뀌었습니다. 현재 상태를 확인한 뒤 다시 시도하세요.",
    invalid:"요청을 처리하지 못했습니다. 입력한 내용과 현재 상태를 확인하세요.",
    "owner-absent":"이 세션을 실행하던 터미널 프로세스가 없습니다.",
    "owner-not-started":"터미널 프로세스를 시작하지 못했습니다. 원인은 ~/.ccc/server/pty/owner.log에 있습니다.",
    "owner-unresponsive":"터미널 프로세스가 응답하지 않습니다. 셸은 아직 실행 중일 수 있습니다.",
    "owner-incompatible":"열려 있는 터미널은 이 서버와 연결할 수 없는 다른 버전의 CCC에 속합니다. 그 버전에서 세션을 끝낸 뒤 다시 시도하세요.",
    "restart-needed":"새로 설치한 CCC를 쓰려면 서버를 다시 시작해야 합니다. 설정의 서버에서 다시 시작한 뒤 시도하세요.",
    "file-missing":"파일이 없습니다. 목록을 새로 읽으세요.",
    "file-readonly":"쓰기가 금지된 파일입니다. 저장하지 않았습니다. 권한을 바꾼 뒤 다시 저장하세요.",
    "file-shared":"다른 이름의 파일과 내용을 공유하는 파일(하드 링크)입니다. 여기서 저장하면 연결이 끊어지므로 저장하지 않았습니다.",
    "file-link":"링크는 따라가지 않습니다. 대상이 속한 프로젝트에서 여세요.",
    "file-outside":"이 폴더 안의 파일을 선택하세요.",
    "file-refused":"여기서 열 수 없는 파일입니다.",
    "file-large":"2 MB 이하의 텍스트 파일만 편집할 수 있습니다.",
    "file-binary":"UTF-8 텍스트 파일만 편집할 수 있습니다.",
    "image-type":"PNG, JPEG, GIF, WebP 이미지만 붙여넣을 수 있습니다.",
    "image-large":"20 MB 이하의 이미지만 붙여넣을 수 있습니다.",
    "request-large":"요청이 너무 큽니다. 한 번에 20 MB까지 보낼 수 있습니다.",
    unavailable:"CCC가 상태를 저장하지 못해 시작하지 않았습니다. 남은 디스크 공간과 폴더 권한을 확인한 뒤 다시 시도하세요.",
    disk:"디스크에 저장하지 못했습니다. 남은 공간과 폴더 권한을 확인하세요.",
    busy:"다른 CCC 작업이 끝나지 않았습니다. 잠시 뒤 다시 시도하세요.",
    "image-undelivered":"이미지를 컨테이너로 복사하지 못했습니다. 컨테이너가 실행 중인지 확인하세요.",
});
titlesByCode.push(["engine-","Docker를 사용할 수 없습니다"],["account-","계정 로그인을 사용할 수 없습니다"],["git-","Git이 작업을 끝내지 못했습니다"],
    ["remote-","원격 저장소에 연결하지 못했습니다"],
    ["login-","원격 저장소에 로그인하지 못했습니다"],["host-","원격 저장소에 연결하지 못했습니다"],["push-","원격 저장소가 받지 않았습니다"],["fetch-","원격 저장소에서 가져오지 못했습니다"],["disk","디스크 문제로 끝내지 못했습니다"],
    ["owner-","터미널 프로세스를 사용할 수 없습니다"],["provider-","저장소 서비스가 응답하지 않습니다"],["extension-","확장이 요청을 끝내지 못했습니다"]);

for (const code of blockedReasons.map(reason => "account-" + reason)) {
    common[code] = details => accountProblem(blockedBy(code,details)!,"이 프로필에 연결된 계정").text + " 이 프로필에 다른 계정을 연결해도 됩니다.";
    steps[code] = accountsNext;
}
const environments: Next = {label:"실행 환경 열기",panel:"environments"};
Object.assign(steps,{"environment-not-ready":environments,
    "replace-needed":environments,"restart-needed":{label:"서버 설정 열기",panel:"system"}} satisfies Record<string,Next>);
