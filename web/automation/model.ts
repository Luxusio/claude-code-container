import type { Json, JsonObject } from "../../src/automation/domain/json.js";
import type { Definition, Problem, Review, Rule, StepDefinition } from "../../src/automation/domain/rule.js";
import type { Activity, RunEvent, Status, Wait } from "../../src/automation/domain/run.js";
import type { Sent } from "../../src/automation/domain/trigger.js";
import { fits, inferred, schemaAt, type Schema } from "../../src/automation/domain/schema.js";

export type { Activity, Definition, Json, JsonObject, Problem, Schema, Sent, Status, StepDefinition, Wait };
export interface OperationInfo { id: string; title: string; effect: "read" | "write"; input: Schema; output: Schema }
export interface Catalog {
    operations: OperationInfo[];
    triggers: {id: string; title: string; output: Schema; settings?: {key: string; title: string; type: string; choices?: string[]}[]}[];
    events: {type: string; title: string; output: Schema; note?: string}[];
    codeError: string | null;
}
export type Choice = {id: string; label: string};
export type Choices = Record<"checkouts" | "repositories" | "profiles" | "accounts",Choice[]>;
export interface RuleSummary { id: string; name: string; project?: string; enabled: boolean; active?: number; changed: boolean; trigger?: string; next?: number; open: number; failed: number;
    /** Why it cannot start by itself now. */
    trouble?: string }
export interface RuleDetail extends Rule { definition?: Definition; problems: Problem[]; unread: (Review & {hash: string})[]; next?: number; needsProject?: boolean; webhook?: {url: string; ready: boolean; /** Address that the sender was told, when the server had to change it. */ before?: string} }
export interface RunSummary { id: string; rule: string; name: string; version: number; project?: string; createdAt: number; event: {id: string; type: string}; subject?: {key: string; title?: string}; status: Status; step?: string; wait?: Wait; endedAt?: number; message?: string }
export interface RunDetail extends Omit<RunSummary,"event"> { event: RunEvent; retried: boolean; steps: {id: string; type: string; title?: string; activity?: Activity}[] }

export const states: Record<Status,string> = {queued:"동시 실행 한도로 대기",running:"실행 중",resumed:"실패 후 다시 실행 중",paused:"일시정지",failed:"실패",done:"완료",stopped:"조건에 따라 종료",cancelled:"취소됨",
    answer:"답변 대기",approval:"승인 대기",limit:"한도 대기",time:"시간 대기",event:"이벤트 대기",unconfirmed:"실행 여부 확인 필요"};
export const comparisons: Choice[] = [["equals","같음"],["not-equals","다름"],["contains","포함"],["one-of","다음 중 하나"],["exists","값이 있음"],["missing","값이 없음"],["above","초과"],["below","미만"]].map(([id,label]) => ({id,label}));

const causes: Record<NonNullable<Wait["cause"]>,string> = {account:"계정 한도 대기",login:"로그인 대기",places:"동시 개발 한도 대기",setup:"설정 대기",container:"실행 환경 대기",job:"맡긴 작업 대기"};
/** A wait may say more exactly what is missing. */
export const stateText = (status: Status, wait?: Wait) => wait?.cause && status === wait.reason ? causes[wait.cause] : states[status];

export interface Source { path: string; label: string; schema: Schema }
/** Values a step may connect to: the event and the steps before it. */
export function sources(d: Definition, before: number, catalog: Catalog): Source[] {
    const event = d.trigger.type === "event" ? catalog.events.find(e => e.type === d.trigger.settings.event)?.output : catalog.triggers.find(t => t.id === d.trigger.type)?.output;
    const found: Source[] = [], outputs = new Map<string,Schema>();
    const leaves = (schema: Schema, path: string, label: string, depth = 0) => {
        found.push({path,label,schema});
        if (depth < 3) for (const [key,child] of Object.entries(schema.properties ?? {})) leaves(child,path ? path + "." + key : key,label + " › " + (child.title ?? key),depth + 1);
        if (depth < 3 && schema.items) leaves(schema.items,path + ".0",label + " › 첫 항목",depth + 1);
    };
    for (const [key,child] of Object.entries(event?.properties ?? {})) leaves(child,key,"이벤트 › " + (child.title ?? key));
    found.push({path:"event.id",label:"이벤트 › ID",schema:{type:"string"}},{path:"event.data",label:"이벤트 › 전체 내용",schema:event ?? {}},{path:"project",label:"프로젝트",schema:{type:"string"}});
    const at = (path: string[]) => path[0] === "steps" ? schemaAt(outputs.get(path[1]) ?? {},path.slice(2)) : schemaAt(event ?? {},path);
    d.steps.slice(0,before).forEach((step,i) => {
        const output = step.type === "transform" ? inferred(step.input,at) : step.type === "code" ? step.output ?? {} : catalog.operations.find(o => o.id === step.type)?.output ?? {};
        outputs.set(step.id,output);
        leaves(output,"steps." + step.id,`${i + 1}. ${step.title || step.id}`);
    });
    return found;
}
export const compatible = (list: Source[], target: Schema) => list.filter(s => fits(s.schema,target));
