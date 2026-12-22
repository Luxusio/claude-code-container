import { register } from "../app/errors";

/** Both the settings section and the frames of extensions load this. The server names every other failure itself, in Korean. */
register("extension",{
    "extension-stopped":{text:"이 확장은 꺼져 있습니다. 설정에서 켜세요.",next:{label:"확장 설정 열기",panel:"extensions"}},
    "extension-replaced":"확장이 업데이트되었습니다. 페이지를 새로고침하세요.",
});

const permissions: Record<string,string> = {
    "project.read":"프로젝트 이름과 연결된 폴더 목록 보기", "session.read":"세션 목록과 상태 보기", "session.events":"세션이 시작되고 끝날 때 알림 받기",
    "session.start":"새 세션을 시작하고 첫 지시 보내기", "session.provide":"새 세션에서 실행할 명령 정하기", "git.read":"브랜치와 변경 여부 보기",
    "notice.write":"알림 남기기", "automation.start":"자동화 실행하기",
};
export const permissionText = (name: string) => permissions[name] ?? name;
const kinds: Record<string,string> = {
    settings:"설정", widgets:"대시보드 위젯", panels:"화면", steps:"자동화 단계", triggers:"자동화 시작 조건", issueTrackers:"이슈 연동",
    repositoryProviders:"원격 저장소 연동", sessionListeners:"세션이 바뀔 때 하는 일", gitActions:"Git 작업", runtimes:"세션 도구", environments:"실행 위치",
};
export const kindText = (kind: string) => kinds[kind] ?? kind;
/** What the user meets. A query only serves the pages of its own extension. */
export const kindsText = (list: string[]) => list.filter(kind => kind !== "queries").map(kindText).join(", ");
