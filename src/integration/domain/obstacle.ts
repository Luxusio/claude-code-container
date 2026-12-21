import type { IssueRecord, StartPlan, WaitReason } from "./issue.js";

export interface Obstacle { reason: Extract<WaitReason,"mapping" | "copy" | "environment" | "account">; text: string; bases?: IssueRecord["bases"]; onlyNew?: boolean }
const mapping: Record<string,string> = {
    "unknown-repository":"매핑의 저장소가 이 프로젝트에 연결되어 있지 않습니다. 매핑을 확인하세요.",
    "unknown-project":"매핑의 프로젝트가 없습니다. 매핑을 확인하세요.",
    archived:"매핑의 프로젝트를 보관했습니다. 프로젝트를 복원하거나 매핑을 고치세요.",
    unsupported:"이 방법으로는 시작할 수 없습니다. 매핑의 CLI, 실행 위치, 프로필을 확인하세요.",
    "default-missing":"원격 저장소의 기본 브랜치를 알 수 없습니다. 서버에서 기본 브랜치를 지정하거나, 매핑에서 작업 폴더를 이슈마다 따로 만들고 기준 브랜치를 정하세요.",
    "no-shared":"저장소의 원래 폴더가 연결되어 있지 않습니다. 저장소 화면에서 다시 연결하거나, 매핑에서 작업 폴더를 이슈마다 따로 만들도록 바꾸세요.",
};
const environment: Record<string,string> = {
    "runtime-missing":"매핑의 CLI가 이 컴퓨터에 없습니다. 설치하세요.",
    "engine-missing":"Docker가 설치되어 있지 않습니다. 설치하고 실행하면 시작합니다.",
    "engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. 실행하면 시작합니다.",
    "engine-unsupported":"웹에서는 Docker 컨테이너만 쓸 수 있습니다. 지금은 Podman이 선택돼 있습니다. CCC_RUNTIME=docker로 CCC 서버를 다시 시작하세요.",
    "git-missing":"Git을 실행할 수 없습니다. 설치와 작업 폴더를 확인하세요.",
    "filter-local":"이 저장소에만 정의된 Git 필터가 필요합니다. CCC는 저장소 설정의 프로그램을 실행하지 않습니다. 필터를 내 Git 전역 설정에 등록하세요.",
    "remote-unreachable":"원격 저장소에 연결할 수 없습니다. 네트워크를 확인하세요.",
    "login-required":"원격 저장소의 Git 로그인이 필요합니다. 평소 쓰는 방법으로 로그인하세요.",
    "host-unknown":"원격 저장소의 SSH 서버를 아직 모릅니다. 터미널에서 한 번 연결해 서버 키를 확인하세요.",
    "folder-missing":"연결된 폴더를 찾을 수 없습니다. 저장소 화면에서 새 위치를 연결하세요.",
    "links-broken":"연결된 폴더의 Git 연결이 경로와 맞지 않습니다. 저장소 화면에서 확인하세요.",
    "source-missing":"CCC가 관리하는 원본 저장소가 없습니다. 저장소 화면에서 확인하세요.",
    "history-full":"이 프로젝트의 세션 기록이 가득 찼습니다. 보관한 세션 중 필요 없는 세션을 제거하면 시작합니다.",
    busy:"다른 작업이 이 저장소를 사용 중입니다.",
    "owner-not-started":"터미널을 여는 프로그램이 시작되지 않았습니다.",
    "owner-incompatible":"열려 있는 터미널이 이 서버와 연결할 수 없는 다른 버전의 CCC에 속합니다. 그 세션을 끝내세요.",
    "restart-needed":"새로 설치한 CCC를 쓰려면 설정의 서버에서 서버를 다시 시작하세요.",
    undelivered:"터미널을 여는 프로그램에 연결할 수 없습니다.",
    "older-server":"이전 버전의 CCC 서버가 이 프로젝트를 쓰고 있습니다. 그 서버를 끝내세요.",
};
const account = {limit:"계정 사용 한도가 풀리면 시작합니다.",login:"계정에 다시 로그인하세요.",renewal:"계정 로그인을 갱신하지 못했습니다. 잠시 뒤 다시 시도합니다."};
/** With a time for the next attempt the login itself is still good, only its renewal failed. */
export const accountText = (reason: "limit" | "login", retryAt?: number) => account[reason === "login" && retryAt !== undefined ? "renewal" : reason];
const text = (value: unknown) => typeof value === "string" ? value : undefined;
/** The shortest name that stands for exactly this ref. */
const exact = (ref: string) => ref.startsWith("refs/remotes/") ? ref.slice(13) : ref;

/** What the user can do about a refused start. Nothing when only a new attempt or a repair of CCC helps. */
export function obstacle(code: string | undefined, details: unknown, plan: StartPlan, branch: string): Obstacle | undefined {
    const {base,candidates,path,project,checkout} = (details ?? {}) as Record<string,unknown>;
    if (code === "base-missing") return {reason:"mapping",text:(text(base) ? "기준 브랜치 \"" + text(base) + "\"을(를) 저장소에서 찾을 수 없습니다." : "기준으로 삼을 커밋이 없습니다.") + " 저장소를 fetch하거나 매핑을 고치세요."};
    if (code === "base-ambiguous") {
        const choices = (Array.isArray(candidates) ? candidates : []).flatMap(c => text((c as {ref?: unknown})?.ref) ?? []).map(exact).slice(0,6);
        const known = plan.repositories.some(r => r.base === base) && choices.length > 1;
        return {reason:"mapping",text:"기준 브랜치 \"" + (text(base) ?? "") + "\"이(가) 서로 다른 커밋을 가리킵니다. 사용할 브랜치를 고르세요.",...(known ? {bases:{base:text(base)!,choices}} : {})};
    }
    if (code === "branch-exists") return {reason:"copy",text:branch + " 브랜치가 이미 있고 지금 기준 브랜치를 포함하지 않습니다. 그 브랜치로 계속하거나 새 브랜치를 만드세요."};
    // A folder that this project knows can be continued. Any other one belongs to somebody else.
    if (code === "branch-in-use" && project === plan.project && text(checkout)) return {reason:"copy",text:branch + "의 작업 폴더가 이미 있습니다: " + text(path) + " 그 폴더에서 계속하거나 새 사본을 만드세요."};
    if (code === "branch-in-use" || code === "folder-in-way") return {reason:"copy",onlyNew:true,text:(text(path) ? branch + "의 작업 폴더를 만들 수 없습니다. 이 위치를 이미 쓰고 있습니다: " + text(path) : branch + "의 작업 폴더를 만들 수 없습니다.") + " 그 폴더를 정리하고 다시 확인하거나 새 사본을 만드세요."};
    if (code === "environment-not-ready") return {reason:"environment",text:"작업 폴더의 컨테이너가 실행 중이 아닙니다. " + (text(path) ? text(path) + " 폴더" : "그 폴더") + "에서 ccc를 실행해 컨테이너를 시작하세요."};
    if (code === "account-login" || code === "account-limit" || code === "account-renewal") return {reason:"account",text:account[code.slice(8) as keyof typeof account]};
    if (code === undefined) return undefined;
    if (Object.hasOwn(mapping,code)) return {reason:"mapping",text:mapping[code]};
    if (Object.hasOwn(environment,code)) return {reason:"environment",text:environment[code]};
}
