import type { Outcome, References, Request, Status } from "../../src/git/domain/model";
import type { Git } from "./git";
import { toward } from "./words";

/** What takes one action back. */
interface Step {
    label: string;
    request: Request;
    /** Where the branch has to be. Undefined: anywhere. */
    at?: {head: string; branch: string};
    /** Created from simple mode, where stash represents revert rather than an explicit stash. */
    plain?: boolean;
}
const local = "refs/heads/";
/** Undefined for what this panel cannot take back. */
export function backOf(request: Request, before: Status, {head,branch,upstream}: Outcome, plain = false): Step | undefined {
    const {branch:old,detached} = before;
    const back = !detached && old ? {label:old + " 브랜치로 돌아가기",request:{kind:"switch" as const,branch:local + old}} : undefined;
    switch (request.kind) {
        // The first commit has nothing before it, and one that ends a merge cannot be taken back alone.
        case "commit": return request.amend || !before.head || before.operation || !head ? undefined
            : {label:"마지막 커밋 취소 (내용은 스테이징에 남음)",request:{kind:"uncommit",commit:head},at:{head,branch:old}};
        case "switch": return back && head ? {...back,at:{head,branch:branch ?? ""}} : undefined;
        case "branch-create":
            if (request.switch) return back && head ? {...back,at:{head,branch:request.name}} : undefined;
            return {label:"새 브랜치 " + request.name + " 삭제",request:{kind:"branch-delete",branch:local + request.name}};
        case "branch-delete": return head && branch ? {label:"삭제한 브랜치 " + branch + " 되살리기",request:{kind:"branch-create",name:branch,from:head,...(upstream ? {restore:upstream} : {})}} : undefined;
        case "branch-rename": return {label:"브랜치 이름을 " + toward(request.branch.slice(local.length)) + " 되돌리기",
            request:{kind:"branch-rename",branch:local + request.name,name:request.branch.slice(local.length)}};
        case "stash": return head ? {label:"Stash에 넣은 변경 다시 꺼내기",request:{kind:"stash-apply",stash:head,drop:true},...(plain ? {plain:true} : {})} : undefined;
        default: return undefined;
    }
}
/** The same thing was asked for, whatever else was said with it. */
const asks = (request: Request, wanted: Request) => Object.entries(wanted).every(([key,value]) => JSON.stringify((request as unknown as Record<string,unknown>)[key]) === JSON.stringify(value));
/** What the step is about is still there, as far as the lists of now tell. Not every branch is in a long one. */
function possible(request: Request, refs: References | undefined) {
    if (!refs) return true;
    const has = (ref: string) => refs.truncated || refs.branches.some(b => b.ref === ref);
    switch (request.kind) {
        case "stash-apply": return refs.stashes.some(s => s.sha === request.stash);
        case "switch": case "branch-delete": case "branch-rename": return has(request.branch);
        case "branch-create": return !refs.branches.some(b => b.name === request.name);
        default: return true;
    }
}
const kept = 30;

/** The last actions made here that can be taken back, for each folder. Taking one back is a request like any other: it is looked at
 *  first, and refused if the repository has moved on. */
export class Undo {
    private readonly steps = new Map<string,Step[]>();
    constructor(private readonly git: Git) {}
    /** Something was done, from the state `before`. What takes back the last action also removes it, whoever asked for it. */
    note(checkout: string | undefined, request: Request, before: Status | undefined, outcome: Outcome, plain = false) {
        if (!checkout || !before) return;
        const steps = this.steps.get(checkout) ?? [], last = steps.at(-1);
        this.steps.set(checkout,steps);
        if (request.kind === "stash-apply") {
            // The changes are out again. So they are where they met others and Git has kept the stash.
            this.steps.set(checkout,steps.filter(step => step.request.kind !== "stash-apply" || step.request.stash !== request.stash));
            return;
        }
        if (outcome.state !== "done") return;
        if (last && asks(request,last.request)) {
            steps.pop();
            return;
        }
        const step = backOf(request,before,outcome,plain);
        if (step) steps.push(step);
        if (steps.length > kept) steps.shift();
    }
    private get step() {
        const {checkout,status,refs} = this.git.folder, step = checkout && this.steps.get(checkout)?.at(-1);
        if (!step || !status || status.operation || !possible(step.request,refs)) return undefined;
        return !step.at || (step.at.head === status.head && step.at.branch === status.branch) ? step : undefined;
    }
    get label() { return this.step?.label; }
    /** The same for who does not see Git. Undefined for what was done with all of Git in view. */
    get plain() {
        const {step} = this;
        if (!step) return undefined;
        const {kind} = step.request;
        return kind === "uncommit" ? "마지막 저장 취소" : kind === "stash-apply" && step.plain ? "되돌린 변경 다시 가져오기" : undefined;
    }
    run() {
        const {step} = this;
        if (!step) return undefined;
        const {request,label} = step;
        if (request.kind === "uncommit") return this.git.commit.takeBack(request.commit);
        const title = !this.git.full && step.plain ? "되돌린 변경 다시 가져오기" : label;
        return this.git.ask({title,action:"되돌리기",quick:true,plain:!this.git.full,request:() => request});
    }
}
