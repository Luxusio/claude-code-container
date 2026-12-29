import type { Permission, Provided } from "../../src/plugin/domain/index.js";
import { register } from "../app/errors";

/** Both the settings section and the views load this. The server names every other failure itself, in Korean. */
const next = {label:"플러그인 설정 열기",panel:"plugins"};
const all = {"plugin-stopped":{text:"이 플러그인은 꺼져 있습니다. 설정에서 켜세요.",next}};
register("plugin",all);
register("pluginOpen",{...all,"manifest-invalid":{next},"activation-failed":{next},crashed:{next}});

const permissions: Record<Permission,string> = {
    "project.read":"프로젝트 이름과 연결된 폴더 목록 보기", "session.read":"세션 목록과 상태 보기", "session.events":"세션이 시작되고 끝날 때 알림 받기",
    "session.start":"새 세션을 시작하고 첫 지시 보내기", "session.provide":"새 세션에서 실행할 명령 정하기", "git.read":"브랜치와 변경 여부 보기",
    "notice.write":"알림 남기기", "automation.start":"자동화 실행하기",
};
export const permissionText = (name: Permission) => permissions[name] ?? name;
const kinds: Record<Provided,string> = {
    steps:"자동화 단계", triggers:"자동화 시작 조건", issueTrackers:"이슈 연동", repositoryProviders:"원격 저장소 연동",
    sessionListeners:"세션이 바뀔 때 하는 일", gitActions:"Git 작업", runtimes:"세션 도구", environments:"실행 위치", choices:"이름으로 고르는 목록",
};
export const kindText = (kind: string) => kinds[kind as Provided] ?? kind;
