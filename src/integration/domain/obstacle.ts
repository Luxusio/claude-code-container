import { blockedBy, blockedText, type Blocked, type BlockedReason } from "../../account/domain/index.js";
import { refusal } from "../../automation/domain/index.js";
import type { IssueRecord, StartPlan, WaitReason } from "./issue.js";

export interface Obstacle { reason: Extract<WaitReason,"mapping" | "copy" | "environment" | "account">; text: string;
    account?: BlockedReason; bases?: IssueRecord["bases"]; onlyNew?: boolean }
/** What the mapping can correct. Everything else is told in the words of the shared table. */
const mapping: Record<string,string> = {
    "unknown-repository":"매핑의 저장소가 이 프로젝트에 연결되어 있지 않습니다. 매핑을 확인하세요.",
    "unknown-project":"매핑의 프로젝트가 없습니다. 매핑을 확인하세요.",
    archived:"매핑의 프로젝트를 보관했습니다. 프로젝트를 복원하거나 매핑을 고치세요.",
    unsupported:"이 방법으로는 시작할 수 없습니다. 매핑의 AI 도구, 실행 위치, 프로필을 확인하세요.",
    "default-missing":"원격 저장소의 기본 브랜치를 알 수 없습니다. 서버에서 기본 브랜치를 지정하거나, 매핑에서 작업 폴더를 이슈마다 따로 만들고 기준 브랜치를 정하세요.",
    "no-shared":"저장소의 원래 폴더가 연결되어 있지 않습니다. 저장소 화면에서 다시 연결하거나, 매핑에서 작업 폴더를 이슈마다 따로 만들도록 바꾸세요.",
};
/** The issue waits for an account of its profile. */
export const accountObstacle = (blocked: Blocked): Pick<Obstacle,"text"> & {reason: "account"; account: BlockedReason} =>
    ({reason:"account",text:blockedText(blocked,"매핑의 프로필에 연결된 계정"),account:blocked.reason});
const text = (value: unknown) => typeof value === "string" ? value : undefined;
/** The shortest name that stands for exactly this ref. */
const exact = (ref: string) => ref.startsWith("refs/remotes/") ? ref.slice(13) : ref;

/** What the user can do about a refused start. Nothing when only a new attempt or a repair of CCC helps. */
export function obstacle(code: string | undefined, details: unknown, plan: StartPlan, branch: string): Obstacle | undefined {
    const {base,candidates,repository,path,project,checkout} = (details ?? {}) as Record<string,unknown>;
    if (code === "base-missing") return {reason:"mapping",text:(text(base) ? "기준 브랜치 \"" + text(base) + "\"을(를) 저장소에서 찾을 수 없습니다." : "기준으로 삼을 커밋이 없습니다.") + " 저장소를 fetch하거나 매핑을 고치세요."};
    if (code === "base-ambiguous") {
        const choices = (Array.isArray(candidates) ? candidates : []).flatMap(c => text((c as {ref?: unknown})?.ref) ?? []).map(exact).slice(0,6);
        const known = plan.repositories.some(r => r.base === base && (repository === undefined || r.repository === repository)) && choices.length > 1;
        return {reason:"mapping",text:"기준 브랜치 \"" + (text(base) ?? "") + "\"이(가) 서로 다른 커밋을 가리킵니다. 사용할 브랜치를 고르세요.",...(known ? {bases:{base:text(base)!,choices,...(text(repository) ? {repository:text(repository)!} : {})}} : {})};
    }
    if (code === "branch-exists") return {reason:"copy",text:branch + " 브랜치가 이미 있고 지금 기준 브랜치를 포함하지 않습니다. 그 브랜치로 계속하거나 새 브랜치를 만드세요."};
    // A folder that this project knows can be continued. Any other one belongs to somebody else.
    if (code === "branch-in-use" && project === plan.project && text(checkout)) return {reason:"copy",text:branch + "의 작업 폴더가 이미 있습니다: " + text(path) + " 그 폴더에서 계속하거나 새 사본을 만드세요."};
    if (code === "branch-in-use" || code === "folder-in-way") return {reason:"copy",onlyNew:true,text:(text(path) ? branch + "의 작업 폴더를 만들 수 없습니다. 이 위치를 이미 쓰고 있습니다: " + text(path) : branch + "의 작업 폴더를 만들 수 없습니다.") + " 그 폴더를 정리하고 다시 확인하거나 새 사본을 만드세요."};
    if (code === "environment-not-ready") return {reason:"environment",text:"작업 폴더의 컨테이너가 실행 중이 아닙니다. " + (text(path) ? text(path) + " 폴더" : "그 폴더") + "에서 ccc를 실행해 컨테이너를 시작하세요."};
    const account = blockedBy(code,details);
    if (account) return accountObstacle(account);
    if (code !== undefined && Object.hasOwn(mapping,code)) return {reason:"mapping",text:mapping[code]};
    const known = refusal(code);
    return known?.about === "environment" || known?.about === "container" ? {reason:"environment",text:known.text} : undefined;
}
