import { IntegrationError, type Issue, type PlannedRepository, type Runtime, type StartPlan } from "./issue.js";

export interface RepositoryRule {
    repository: string;
    mode: "shared" | "fork";
    /** Base branch per value of the cycle field. Without `cycle` it applies to every other value. */
    bases: {cycle?: string; branch: string}[];
}
interface Choices { runtime?: Runtime; profile?: string; environment?: "local" | "docker"; prompt?: string }
export interface SolutionRule extends Choices {
    id: string;
    name: string;
    /** Values of the solution field, for example fix versions. `*` stands for any text. */
    match: string[];
    project: string;
    /** The main session opens in the first one. */
    repositories: RepositoryRule[];
}
export interface MappedFields { solutionField: string; cycleField: string }
/** `fields`: other field names for one connection, because Jira and Git services name theirs differently. */
export interface Mapping extends Required<Choices>, MappedFields { fields?: (MappedFields & {connection: string})[]; solutions: SolutionRule[] }
export const emptyMapping = (): Mapping => ({solutionField:"fixVersions",cycleField:"Release Cycle",runtime:"claude",profile:"default",environment:"local",prompt:"",solutions:[]});
export const fieldsOf = (mapping: Mapping, connection?: string): MappedFields => mapping.fields?.find(f => f.connection === connection) ?? mapping;

type Problem = "missing" | "ambiguous" | "unsupported";
type Subject = "solution" | "cycle" | "base" | "environment";
export type Decision =
    | {state: "ready"; plan: StartPlan; prompt?: string; explanation: string[]}
    | {state: "waiting"; problem: Problem; about: Subject; explanation: string[]};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function matches(pattern: string, value: string) {
    const parts = pattern.trim().toLowerCase().split("*"), text = value.trim().toLowerCase();
    if (parts.length === 1) return parts[0] === text;
    const last = parts.pop()!, first = parts.shift()!;
    if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
    let at = first.length;
    for (const part of parts) {
        const found = text.indexOf(part,at);
        if (found < 0 || found + part.length > text.length - last.length) return false;
        at = found + part.length;
    }
    return true;
}
const placeholders = {"issue.key":(i: Pick<Issue,"key">) => i.key,"issue.url":(i: Pick<Issue,"url">) => i.url};
/** Title and description are left out on purpose: whoever writes an issue must not write the command. */
export function expandPrompt(template: string, issue: Pick<Issue,"key" | "url">) {
    return template.replace(/\{\{([^{}]*)\}\}/g,(_all,inner: string) => {
        const name = inner.trim();
        if (!Object.hasOwn(placeholders,name)) throw new IntegrationError("invalid","시작 명령에는 {{issue.key}}와 {{issue.url}}만 쓸 수 있습니다.");
        return placeholders[name as keyof typeof placeholders](issue);
    });
}
export function checkMapping(mapping: Mapping) {
    const sample = {key:"A-1",url:"https://x/A-1"};
    for (const prompt of [mapping.prompt,...mapping.solutions.map(s => s.prompt ?? "")]) {
        expandPrompt(prompt,sample);
        if (prompt.trim().startsWith("-")) throw new IntegrationError("invalid","시작 명령은 -로 시작할 수 없습니다.");
    }
    for (const solution of mapping.solutions) {
        if (new Set(solution.repositories.map(r => r.repository)).size !== solution.repositories.length)
            throw new IntegrationError("invalid","\"" + solution.name + "\"에 같은 저장소가 두 번 있습니다.");
    }
    if (new Set(mapping.solutions.map(s => s.id)).size !== mapping.solutions.length) throw new IntegrationError("invalid","같은 솔루션이 두 번 있습니다.");
}

/** The only place that decides where an issue is developed. Manual start, automation and preview all use it. */
export function decide(mapping: Mapping, issue: Pick<Issue,"key" | "url" | "fields">, connection?: string): Decision {
    const {solutionField,cycleField} = fieldsOf(mapping,connection);
    const explanation: string[] = [];
    const waiting = (problem: Problem, about: Subject, text: string): Decision => {
        explanation.push(text);
        return {state:"waiting",problem,about,explanation};
    };
    const read = (field: string) => [...new Set((Object.hasOwn(issue.fields,field) ? issue.fields[field] : []).map(v => v.trim()).filter(Boolean))];

    const values = read(solutionField);
    if (!values.length) return waiting("missing","solution",solutionField + " 값이 없습니다.");
    const found = new Set<SolutionRule>();
    for (const value of values) {
        const rules = mapping.solutions.filter(s => s.match.some(pattern => matches(pattern,value)));
        explanation.push(solutionField + " \"" + value + "\" → " + (rules.map(r => r.name).join(", ") || "맞는 솔루션 없음"));
        for (const rule of rules) found.add(rule);
    }
    // Written by whoever writes issues, so not all of a long text.
    const named = solutionField + " " + values.slice(0,5).map(v => "\"" + v.slice(0,100) + "\"").join(", ");
    if (!found.size) return waiting("missing","solution","이 값에 연결된 솔루션이 없습니다: " + named + ".");
    if (found.size > 1) return waiting("ambiguous","solution","솔루션이 여러 개라 하나로 정할 수 없습니다: " + named + " → " + [...found].map(s => s.name).join(", ") + ".");
    const [solution] = found;
    if (!solution.repositories.length) return waiting("missing","base","\"" + solution.name + "\"에 저장소가 없습니다.");

    const cycles = read(cycleField);
    const perCycle = solution.repositories.some(r => r.bases.some(b => b.cycle !== undefined));
    if (perCycle && cycles.length > 1) return waiting("ambiguous","cycle",cycleField + " 값이 여러 개입니다: " + cycles.join(", "));
    const cycle = cycles.length === 1 ? cycles[0] : undefined;
    const repositories: PlannedRepository[] = [];
    for (const {repository,mode,bases} of solution.repositories) {
        const own = cycle === undefined ? [] : bases.filter(b => b.cycle !== undefined && same(b.cycle,cycle));
        const branches = [...new Set((own.length ? own : bases.filter(b => b.cycle === undefined)).map(b => b.branch))];
        if (branches.length > 1) return waiting("ambiguous","base","저장소 하나에 기준 브랜치가 여러 개입니다: " + branches.join(", "));
        if (!branches.length) {
            if (bases.length && cycle === undefined) return waiting("missing","cycle",cycleField + " 값이 없습니다.");
            if (bases.length) return waiting("missing","base",cycleField + " \"" + cycle + "\"의 기준 브랜치가 없습니다.");
            if (mode === "fork") return waiting("missing","base","따로 작업할 저장소에는 기준 브랜치가 필요합니다.");
            explanation.push("기준 브랜치 없음 → 연결된 폴더의 현재 브랜치에서 작업");
        } else explanation.push((own.length ? cycleField + " \"" + cycle + "\"" : "모든 값") + (mode === "fork" ? " → 기준 브랜치 " + branches[0]
            : " → 병합 대상 " + branches[0] + ", 연결된 폴더의 현재 브랜치에서 작업"));
        repositories.push({repository,mode,...(branches.length ? {base:branches[0]} : {})});
    }

    const plan: StartPlan = {solution:solution.id,project:solution.project,repositories,runtime:solution.runtime ?? mapping.runtime,
        profile:solution.profile ?? mapping.profile,environment:solution.environment ?? mapping.environment};
    // A container sees only the folder it was created with.
    if (plan.environment === "docker" && repositories.length > 1) return waiting("unsupported","environment",
        "Docker에서는 저장소 하나만 쓸 수 있습니다. \"" + solution.name + "\"의 실행 위치를 이 컴퓨터로 바꾸거나 저장소를 하나로 줄이세요.");
    if (plan.environment === "local" && plan.runtime !== "shell" && plan.profile !== "default") return waiting("unsupported","environment",
        "이 컴퓨터에서는 default 프로필만 쓸 수 있습니다. 실행 위치나 프로필을 바꾸세요.");
    const prompt = startPrompt(mapping,plan,issue);
    if (!prompt && (solution.prompt ?? mapping.prompt).trim()) explanation.push("이 AI 도구에는 시작 명령을 전달하지 않습니다.");
    return {state:"ready",plan,explanation,...(prompt ? {prompt} : {})};
}
/** First input of the main session. Computed when it starts, so it is never stored with the issue. */
export function startPrompt(mapping: Mapping, plan: StartPlan, issue: Pick<Issue,"key" | "url">): string | undefined {
    const template = (mapping.solutions.find(s => s.id === plan.solution)?.prompt ?? mapping.prompt).trim();
    return template && (plan.runtime === "claude" || plan.runtime === "codex") ? expandPrompt(template,issue) : undefined;
}
/** Branch of a separate working copy. Git takes no part that begins with a dot or ends with one or with `.lock`, and no two dots in a row,
 *  but a repository can have such a name. The key contains no other special characters. */
export const issueBranch = (key: string, copy = 1) => "feature/" + key.replaceAll("#","-").split("/").map(part => part.replace(/^\.|\.(?=\.|$|lock$)/g,"_")).join("/")
    + (copy > 1 ? "-" + copy : "");
