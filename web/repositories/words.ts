import { register } from "../app/errors";

export const some = (names: string[]) => names.slice(0,5).join(", ") + (names.length > 5 ? " 등" : "");
/** What helps when a folder and the repository it belongs to do not find each other. */
export const linkRepairs = {
    "source-missing":"이 작업 폴더의 원본 저장소가 옮겨졌거나 없어졌습니다. 옮겼다면 원본 저장소 폴더에서 git worktree repair를 실행하세요.",
    "path-mismatch":"작업 폴더가 옮겨져 Git이 아는 위치와 다릅니다. 이 폴더에서 git worktree repair를 실행하세요."};
/** What a failed request left behind or stumbled over. */
function traces({files,lock,left}: {files?: string[]; lock?: string; left?: string[]}) {
    return (files?.length ? "\n파일: " + some(files) : "") + (lock ? "\n실행 중인 Git이 없으면 이 파일을 지우고 이어서 준비하세요: " + lock : "")
        + (left?.length ? "\n작업이 있을 수 있어 남겨 둔 폴더: " + left.join(", ") : "");
}
/** Making a copy can end with any refusal and leave a folder, so every text can name what is left. */
const withTraces = (texts: Record<string,string>) => Object.fromEntries(Object.entries(texts).map(([code,text]) =>
    [code,(details: Record<string,unknown>) => text + traces(details)]));
// The message of the server holds the name of the other project.
const folders = register("checkout",{"folder-taken":"이미 다른 프로젝트에 연결된 폴더입니다. 그 프로젝트에서 쓰거나 다른 폴더를 고르세요.",
    "folder-missing":"폴더를 찾을 수 없습니다. 경로를 확인하세요.",
    "folder-invalid":"폴더의 전체 경로를 입력하세요. 파일은 연결할 수 없습니다."});
register("repository",{...folders,...withTraces({
    "base-missing":"기준 브랜치나 커밋을 찾을 수 없습니다. 이름을 확인하세요.",
    "base-ambiguous":"같은 이름의 기준이 서로 다른 커밋을 가리킵니다. 하나를 고르세요.",
    "default-missing":"원격 저장소의 기본 브랜치를 알 수 없습니다. 기준 브랜치를 입력하거나 서버에서 기본 브랜치를 지정하세요.",
    "branch-in-use":"이 브랜치는 다른 폴더에서 사용 중입니다. 다른 이름을 쓰세요.",
    "branch-exists":"같은 이름의 브랜치가 이미 있고 이 기준을 포함하지 않습니다. 다른 이름을 쓰세요.",
    "folder-in-way":"만들 위치에 이미 폴더가 있습니다. 폴더를 옮기거나 다른 브랜치 이름을 쓰세요.",
    "folder-missing":"폴더를 찾을 수 없습니다. 경로를 확인하세요. 이미 연결된 폴더라면 새 위치를 연결하거나 정리한 뒤 다시 시도하세요.",
    "links-broken":"폴더 위치와 Git 연결 정보가 다릅니다. CCC는 이 정보를 고치지 않습니다. 그 폴더에서 git worktree repair를 실행한 뒤 다시 시도하세요.",
    "different-repository":"같은 저장소가 아닙니다. 기존 연결을 해제하고 새 폴더로 연결하세요.",
    "url-invalid":"저장소 주소를 확인하세요. 예: https://host/group/name.git. 주소에 로그인 정보는 넣지 않습니다.",
    "address-other":"이 주소에는 다른 저장소가 있습니다. 주소를 확인하세요. 다른 저장소를 쓰려면 원격 저장소 추가를 누르세요.",
    "address-taken":"CCC가 이 주소의 저장소를 이미 따로 복제해 두었습니다. 그 저장소를 쓰려면 원격 저장소 추가를 누르고 이 주소를 입력하세요.",
    "login-required":"이 컴퓨터의 Git 로그인으로 저장소를 열 수 없습니다. 평소 쓰는 Git 또는 SSH 로그인을 확인하세요.",
    "host-unknown":"SSH가 아직 이 서버를 모릅니다. 터미널에서 한 번 접속해 서버 키를 확인하세요.",
    "remote-unreachable":"원격 저장소를 읽을 수 없습니다. 주소와 네트워크를 확인하세요.",
    "source-missing":"CCC가 복제한 원본 폴더가 없어졌습니다. ~/.ccc/repositories에 되돌려 놓은 뒤 다시 시도하세요.",
    "git-missing":"Git을 찾을 수 없습니다. Git을 설치한 뒤 다시 시도하세요.",
    "files-changed":"시작 커밋과 내용이 다른 파일이 있습니다. 그대로 이어서 준비하면 덮어쓰게 됩니다. 파일을 옮기거나 지운 뒤 다시 시도하세요.",
    "no-shared":"함께 쓰는 폴더가 연결되어 있지 않습니다. 원래 폴더를 다시 연결하거나 작업 사본을 만드세요.",
    "repository-empty":"아직 커밋이 없는 저장소입니다. 첫 커밋을 만든 뒤 다시 시도하세요. 원격 저장소라면 Push까지 해야 합니다.",
    "in-use":"이 폴더를 쓰는 세션이나 컨테이너를 먼저 종료하세요.",
    "files-open":"다른 프로그램이 이 폴더나 안의 파일을 사용하고 있습니다. 그 폴더를 연 터미널과 프로그램을 닫은 뒤 다시 시도하세요.",
    dirty:"커밋하지 않은 변경이 있습니다. 커밋하거나 버린 뒤 다시 시도하세요.",
    unpushed:"다른 곳에 없는 커밋이 있습니다. 먼저 Push하거나 로컬에서 합치세요.",
    "submodule-work":"서브모듈에 다른 곳에 없는 작업이 있습니다. 그 서브모듈에서 커밋하고 Push한 뒤 다시 시도하세요.",
    "used-elsewhere":"다른 폴더가 이 사본 안의 저장소를 사용합니다. 정리하면 그 폴더를 Git으로 쓸 수 없습니다. 그 폴더를 먼저 정리하세요.",
    "not-readable":"Git이 읽지 못하는 저장소가 안에 있어 무엇이 사라지는지 알 수 없어 정리하지 않습니다. 폴더를 열어 내용을 확인하고 필요 없으면 직접 지우세요.",
    locked:"Git에서 잠근 작업 사본입니다. 그 폴더에서 git worktree unlock을 실행한 뒤 다시 시도하세요.",
    operation:"진행 중인 Git 작업을 먼저 끝내거나 중단하세요.",
    unfinished:"아직 준비 중인 작업 사본입니다. 끝난 뒤 다시 시도하세요. 계속 이 상태면 이어서 준비를 누르세요.",
    "not-ours":"CCC가 만든 폴더가 아니어서 정리하지 않습니다. 필요 없으면 직접 지우세요.",
    nested:"다른 작업 폴더가 안에 있습니다. 먼저 정리하거나 옮기세요.",
    "last-folder":"프로젝트의 마지막 폴더입니다. 계속 쓰려면 다른 폴더를 먼저 연결한 뒤 정리하세요. 더 쓰지 않으면 프로젝트를 보관하세요.",
    changed:"확인한 뒤 내용이 바뀌었습니다. 다시 확인하세요.",
    remains:"정리가 중간에 끊겨 Git 연결은 지워지고 일부 파일만 남았습니다. 남은 파일을 확인하고 이 폴더를 직접 지운 뒤 다시 정리하세요. 나머지는 CCC가 마칩니다.",
    "environment-unknown":"이 폴더의 Docker 컨테이너가 아직 실행 중인지 확인하지 못해 폴더를 지우지 않았습니다. Docker가 응답하는지 확인한 뒤 다시 시도하세요.",
    "no-target":"되돌아갈 기준 브랜치를 알 수 없습니다. 변경 화면에서 브랜치를 직접 고르세요.",
    busy:"다른 작업이 이 저장소를 사용 중입니다. 잠시 뒤 다시 시도하세요.",
    "unknown-repository":"이 프로젝트에 연결되지 않은 저장소입니다. 목록을 새로고침하세요.",
    "unknown-checkout":"연결이 해제된 폴더입니다. 목록을 새로고침하세요.",
    "unknown-copy":"이미 정리된 작업 사본입니다. 더 할 일은 없습니다.",
    "unknown-provider":"이 저장소 서비스는 지금 사용할 수 없습니다. 설정에서 연결을 확인하세요.",
    unconfirmed:"끝났는지 확인하지 못했습니다. 목록에서 현재 상태를 확인하세요.",
}),
    "branch-invalid":details => (details.obstacle ? "‘" + details.obstacle + "’ 브랜치가 있어 이 이름을 함께 쓸 수 없습니다. 다른 이름을 쓰세요." : details.long ? "브랜치 이름이 너무 깁니다. 더 짧은 이름을 쓰세요." : "브랜치 이름으로 쓸 수 없습니다. 글자, 숫자, /, -를 사용하세요.") + traces(details),
    // `to`: where a link in the Git folder leads. The Git panel can allow it. Anything else there has to go.
    "not-permitted":{next:{label:"변경 열기",panel:"git"},text:({path,to}) => !path ? "이 저장소에서 Git이 안전하게 쓸 수 없는 항목을 찾았습니다. 바꾼 것은 없습니다. 저장소의 .git 폴더를 확인하세요."
        : to ? "이 저장소의 .git 안에 있는 링크 때문에 Git이 저장소 밖의 파일을 바꾸게 됩니다. 바꾼 것은 없습니다. 변경 화면에서 아무 작업이나 실행해 링크를 확인하고 허용하거나, 링크를 지운 뒤 다시 시도하세요.\n링크: " + path + " → " + to
        : "이 저장소의 .git 안에 Git이 안전하게 쓸 수 없는 항목이 있습니다. 바꾼 것은 없습니다. 지우거나 실제 파일로 바꾼 뒤 다시 시도하세요.\n항목: " + path},
    "git-failed":details => "원인을 해결한 뒤 다시 시도하세요." + (details.reason ? "\nGit의 답: " + details.reason : "") + traces(details),
    "provider-failed":({service}) => (service ? service + "에서 답을 받지 못했습니다. " : "") + "설정에서 연결을 확인하세요.",
    "filter-local":{next:{label:"변경 열기",panel:"git"},text:details => "이 저장소에만 정의된 Git 필터가 필요합니다. CCC는 허용하지 않은 프로그램을 실행하지 않습니다. "
        + "변경 화면에서 명령을 확인해 허용하거나 필터를 내 Git 전역 설정에 등록한 뒤 다시 시도하세요." + traces(details)},
});
