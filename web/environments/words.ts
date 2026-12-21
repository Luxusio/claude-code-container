/** Words that the environments panel and the dialog for a new session share. */
export const engines: Record<string,string> = {
    "engine-missing":"Docker가 설치되어 있지 않습니다. Docker를 설치하고 실행한 뒤 다시 확인하세요.",
    "engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 확인하세요.",
    "engine-unsupported":"웹에서는 Docker 컨테이너만 쓸 수 있습니다. 지금은 Podman이 선택돼 있습니다. Docker가 없으면 먼저 설치하고, CCC_RUNTIME=docker로 CCC 서버를 다시 시작하세요.",
};
export const phases: Record<string,string> = {waiting:"시작하는 중",checking:"컨테이너 확인 중",image:"이미지 준비 중. 처음에는 몇 분 걸릴 수 있습니다",starting:"컨테이너 시작 중",setup:"컨테이너 설정 중",stopping:"중지하는 중",removing:"기존 컨테이너 제거 중"};
export const problems: Record<string,string> = {
    ...engines,
    "replace-needed":"기존 컨테이너가 현재 CCC 설정과 맞지 않아 시작하지 않았습니다. 그대로 두었습니다. 계속하려면 교체하세요.",
    "container-unverified":"이 프로젝트의 컨테이너인지 확인하지 못했습니다. 그대로 두었습니다.",
    changed:"확인하는 사이에 컨테이너나 세션이 바뀌었습니다. 영향받는 항목을 다시 확인하세요.",
    busy:"이 컨테이너의 다른 작업이 진행 중입니다.",
    "not-recreated":"기존 컨테이너는 제거했지만 새 컨테이너를 준비하지 못했습니다.",
    interrupted:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    unconfirmed:"작업이 끝났는지 알 수 없습니다. 아래 현재 상태를 확인하세요.",
    "prepare-failed":"컨테이너를 준비하지 못했습니다.",
    archived:"보관된 프로젝트입니다. 먼저 복원하세요.",
    "folder-missing":"프로젝트 폴더가 이동하거나 삭제됐습니다. 새 위치를 연결하세요.",
    "folder-replaced":"프로젝트 위치에 다른 폴더가 있습니다. 다시 연결하세요.",
};
