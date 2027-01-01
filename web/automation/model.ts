import type { Json, JsonObject } from "../../src/automation/domain/json.js";
import type { Definition, Problem, Review, Rule, StepDefinition } from "../../src/automation/domain/rule.js";
import type { Activity, RunEvent, Status, Wait } from "../../src/automation/domain/run.js";
import type { Sent } from "../../src/automation/domain/trigger.js";
import { fits, inferred, schemaAt, type Schema } from "../../src/automation/domain/schema.js";
import { references } from "../../src/automation/domain/template.js";
import { clipText } from "../app/text";
import type { Option } from "../ui";
import type { Names } from "./names";

export type { Activity, Definition, Json, JsonObject, Problem, Schema, Sent, Status, StepDefinition, Wait };
export interface OperationInfo { id: string; title: string; effect: "read" | "write"; input: Schema; output: Schema; project?: boolean }
export interface Catalog {
    operations: OperationInfo[];
    triggers: {id: string; title: string; output: Schema; project?: boolean; settings?: {key: string; title: string; type: string; choices?: string[]; choicesFrom?: string; description?: string}[]}[];
    events: {type: string; title: string; output: Schema; note?: string}[];
    codeError: string | null;
    /** What the user knows the values of plugins by. */
    names?: Names;
}
export type Choice = {id: string; label: string};
export type Choices = Record<"checkouts" | "repositories" | "profiles" | "accounts",Choice[]>;
export interface RuleSummary { id: string; name: string; project?: string; enabled: boolean; active?: number; changed: boolean; trigger?: string; /** Its latest run. */ last?: {id: string; /** When it began. */ at: number; status: Status; wait?: Wait}; next?: number; open: number; failed: number;
    /** Why it cannot start by itself now. */
    trouble?: string;
    /** A step needs a project, and only the user can name it at the start. */
    needsProject?: boolean;
    /** Only a list of issues can start it. */
    needsIssue?: boolean }
export interface RuleDetail extends Rule { definition?: Definition; problems: Problem[]; unread: (Review & {hash: string})[]; next?: number; needsProject?: boolean; webhook?: {url: string; ready: boolean; /** Address that the sender was told, when the server had to change it. */ before?: string} }
export interface RunSummary { id: string; rule: string; name: string; version: number; project?: string; createdAt: number; event: {type: string}; subject?: {key: string; title?: string}; status: Status; step?: string; wait?: Wait; endedAt?: number; message?: string }
export interface RunDetail extends Omit<RunSummary,"event"> {
    event: Omit<RunEvent,"id">;
    retried: boolean;
    steps: {id: string; type: string; title?: string; activity?: Activity}[];
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const isTest = (v: unknown): boolean => isObject(v) && (typeof v.is === "string" || Object.keys(v).length === 1 && ["all","any","not"].some(k => { const inside = v[k]; return Array.isArray(inside) && inside.every(isTest); }));
const isTests = (v: unknown) => v === undefined || Array.isArray(v) && v.every(isTest);
function isStep(s: unknown) {
    if (!isObject(s) || typeof s.id !== "string" || typeof s.type !== "string" || !isObject(s.input)) return false;
    const {code,grants,output,when} = s;
    return isTests(when) && (code === undefined || typeof code === "string") && (output === undefined || isObject(output))
        && (grants === undefined || Array.isArray(grants));
}
const isSetting = (s: unknown) => isObject(s) && typeof s.name === "string" && typeof s.title === "string"
    && (typeof s.value === "string" || typeof s.value === "number" || typeof s.value === "boolean");
/** Has the shape that the form can draw. The server checks everything else. Nothing for any other document. */
export function parsed(source: string): Definition | undefined {
    let value: unknown;
    try { value = JSON.parse(source); } catch { return undefined; }
    if (!isObject(value) || !isObject(value.trigger) || !isObject(value.trigger.settings) || typeof value.trigger.type !== "string") return undefined;
    const fits = Array.isArray(value.steps) && value.steps.every(isStep) && isTests(value.when)
        && (value.failed === undefined || Array.isArray(value.failed) && value.failed.every(isStep))
        && (value.settings === undefined || Array.isArray(value.settings) && value.settings.every(isSetting));
    return fits ? value as unknown as Definition : undefined;
}

export const comparisons: Option[] = [["equals","같음"],["not-equals","다름"],["contains","포함"],["one-of","다음 중 하나"],["exists","값이 있음"],["missing","값이 없음"],["above","초과"],["below","미만"]].map(([value,label]) => ({value,label}));

const valueTypes: Record<string,Schema> = {text:{type:"string"},number:{type:"number"},boolean:{type:"boolean"}};
/** What a step gives to later ones. An agent that was asked for named values gives exactly these. */
function outputOf(step: StepDefinition, catalog: Catalog): Schema {
    const output = catalog.operations.find(o => o.id === step.type)?.output ?? {};
    if (!output.properties?.fields) return output;
    const wanted = Array.isArray(step.input.fields) ? step.input.fields.filter(isObject) : [], {fields,...others} = output.properties;
    const properties = Object.fromEntries(wanted.map(({name,title,type,choices}) => [String(name),
        {...(valueTypes[String(type)] ?? {type:"string",...(Array.isArray(choices) ? {enum:choices} : {})}),title:String(title)}]));
    return {...output,properties:{...others,...(wanted.length ? {fields:{...fields,properties,additionalProperties:false}} : {})}};
}
/** Hands work to an agent. */
export const job = "session.delegate";
/** What the user knows a block by, where the name of the operation says less. */
export const blockNames: Record<string,string> = {[job]:"AI에게 맡기기",approve:"나에게 물어보기",ask:"나에게 답 받기",code:"TypeScript 코드"};
/** The words of the user name a job better than its kind does. */
function firstLine({type,input}: StepDefinition) {
    const skill = input.skill as {plugin?: string; skill: string} | undefined;
    if (type === job && skill) return "/" + (skill.plugin ? skill.plugin + ":" : "") + skill.skill;
    if (type !== job || typeof input.prompt !== "string") return "";
    const line = input.prompt.split("\n")[0].replace(/\{\{[^{}]*\}\}/g,"…").replace(/[\s…:]+$/,"").trim();
    return line.length > 60 ? clipText(line,59).trimEnd() + "…" : line;
}
export const titleOf = (catalog: Pick<Catalog,"operations">, s: StepDefinition) => s.title || firstLine(s) || blockNames[s.type] || (catalog.operations.find(o => o.id === s.type)?.title ?? s.type);
export const without = (title: string) => title.replace(/\s*\([^()]*\)$/,"");
/** What a button of 홈 gives to the automation behind it. Its own trigger, a start by hand, says nothing about that. */
const anIssue: Schema = {type:"object",properties:{issue:{type:"object",title:"이슈",properties:{key:{type:"string",title:"이슈 키"},title:{type:"string",title:"제목"},url:{type:"string",title:"주소"}}}}};
const anApp: Schema = {type:"object",properties:{app:{type:"object",title:"앱",properties:{ask:{type:"string",title:"입력한 내용"},input:{type:"string",title:"입력한 내용"}}}}};
/** The place on 홈 that starts this automation, if it needs what only that place knows. */
export function startedFrom(d: Definition): "issue" | "app" | undefined {
    if (d.trigger.type !== "manual") return undefined;
    const used = [...d.steps,...d.failed ?? []].flatMap(s => references(s.input)).concat(references(d.when as unknown as Json ?? null));
    return used.some(path => path.startsWith("issue.")) ? "issue" : used.some(path => path.startsWith("app.")) ? "app" : undefined;
}
export interface Source { path: string; label: string; schema: Schema }
/** Values a step may connect to: the event and the steps before it. */
export function sources(d: Definition, before: number, catalog: Catalog): Source[] {
    const from = startedFrom(d);
    const event = from === "issue" ? catalog.triggers.find(t => t.id === "issue.assigned")?.output ?? anIssue : from === "app" ? anApp
        : d.trigger.type === "event" ? catalog.events.find(e => e.type === d.trigger.settings.event)?.output : catalog.triggers.find(t => t.id === d.trigger.type)?.output;
    const found: Source[] = [], outputs = new Map<string,Schema>();
    const leaves = (schema: Schema, path: string, label: string, depth = 0) => {
        found.push({path,label,schema});
        if (depth < 3) for (const [key,child] of Object.entries(schema.properties ?? {})) if (child) leaves(child,path ? path + "." + key : key,label + " › " + (child.title ?? key),depth + 1);
        if (depth < 3 && schema.items) leaves(schema.items,path + ".0",label + " › 첫 항목",depth + 1);
    };
    for (const [key,child] of Object.entries(event?.properties ?? {})) leaves(child,key,"이벤트 › " + (child.title ?? key));
    found.push({path:"event.id",label:"이벤트 › ID",schema:{type:"string"}},{path:"event.data",label:"이벤트 › 전체 내용",schema:event ?? {}},{path:"project",label:"프로젝트",schema:{type:"string"}});
    const at = (path: string[]) => path[0] === "steps" ? schemaAt(outputs.get(path[1]) ?? {},path.slice(2)) : schemaAt(event ?? {},path);
    d.steps.slice(0,before).forEach((step,i) => {
        const output = step.type === "transform" ? inferred(step.input,at) : step.type === "code" ? step.output ?? {} : outputOf(step,catalog);
        outputs.set(step.id,output);
        leaves(output,"steps." + step.id,`${i + 1}. ${titleOf(catalog,step)}`);
    });
    for (const {name,title,value} of d.settings ?? []) found.push({path:"settings." + name,label:"설정값 › " + title,schema:{type:Number.isInteger(value) ? "integer" : typeof value}});
    return found;
}
export const compatible = (list: Source[], target: Schema) => list.filter(s => fits(s.schema,target));
