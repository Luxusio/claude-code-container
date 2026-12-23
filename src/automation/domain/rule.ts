import { AutomationError, isObject, type Json, type JsonObject } from "./json.js";
import { inferred, mismatches, schemaAt, type Schema } from "./schema.js";
import { schedule } from "./schedule.js";
import { sentText, type Sent } from "./trigger.js";
import { pick, references, validReference, type Test } from "./template.js";

export interface Trigger { type: string; settings: JsonObject }
export interface StepDefinition {
    id: string;
    /** A control step, `code`, or `<extension>/<step>`. */
    type: string;
    title?: string;
    input: JsonObject;
    /** Otherwise the step is skipped. */
    when?: Test[];
    /** `code` steps only. Kept exactly as written. */
    code?: string;
    /** Operations this code may ask for. */
    grants?: string[];
    /** Declared output of a `code` step. */
    output?: Schema;
}
/** One document for the visual editor and the code view. */
export interface Definition {
    trigger: Trigger;
    when?: Test[];
    steps: StepDefinition[];
    /** Runs of this rule that may be open at the same time. */
    limit: number;
    /** Tells the Inbox when a run is done. */
    notify?: boolean;
}
export interface Version { version: number; at: number; definition: Definition }
export interface Rule {
    id: string;
    name: string;
    project?: string;
    enabled: boolean;
    /** Raised by every change. The page sends the value it edited. */
    revision: number;
    draft?: Definition;
    active?: number;
    /** Never changed after they are added. */
    versions: Version[];
    /** Hashes of what the user has read: code with its grants, and values that go out with secrets. */
    reviewed: string[];
    /** Events before this time do not count. */
    since: number;
    deleted?: boolean;
}
export const activeVersion = (rule: Rule) => rule.versions.find(v => v.version === rule.active);
export const codeSteps = (d: Definition) => d.steps.filter(s => s.type === "code");

export interface OperationInfo { id: string; title: string; effect: "read" | "write"; input: Schema; output: Schema; /** It works in the project of the run. */ project?: boolean }
export interface TriggerInfo {
    id: string;
    title: string;
    output: Schema;
    /** What is wrong with its settings. */
    problems?: string[];
    /** Values that go out with secrets. The user confirms them before the rule is turned on. */
    sent?: Sent[];
    /** Its events can name a project. */
    project?: boolean;
    /** Why it may never fire. */
    doubt?: string;
}
export interface Catalog { operation(id: string): OperationInfo | undefined; trigger(type: string, settings: JsonObject): TriggerInfo | undefined }
/** `warning`: the rule can be turned on all the same. */
export interface Problem { step?: string; text: string; warning?: boolean }

const eventSchema: Schema = {type:"object",properties:{id:{type:"string"},type:{type:"string"},at:{type:"integer"},data:{}}};

/** Steps that cannot work in a rule for every project unless its event names one. */
export const needsProject = (d: Definition, catalog: Pick<Catalog,"operation">) => d.steps.filter(s => (s.type === "code" ? s.grants ?? [] : [s.type]).some(id => catalog.operation(id)?.project));

const valueTypes: Record<string,Schema> = {text:{type:"string"},number:{type:"number"},boolean:{type:"boolean"}};
/** What a step gives to later ones. One that asks for named values gives exactly those. */
function outputOf({input}: StepDefinition, {output}: OperationInfo): Schema {
    if (!output.properties?.fields) return output;
    const wanted = Array.isArray(input.fields) ? input.fields.filter(isObject) : [];
    const properties = Object.fromEntries(wanted.map(({name,title,type,choices}) => [String(name),
        {...(valueTypes[String(type)] ?? {type:"string",...(Array.isArray(choices) ? {enum:choices} : {})}),title:String(title)}]));
    return {...output,properties:{...output.properties,fields:{...output.properties.fields,properties,additionalProperties:false}}};
}

/** Finds everything that would stop this rule, without running any of it. */
export function check(d: Definition, catalog: Catalog, codeError: (source: string) => string | undefined, project?: string): Problem[] {
    const problems: Problem[] = [], outputs = new Map<string,Schema>();
    const trigger = catalog.trigger(d.trigger.type,d.trigger.settings);
    if (!trigger) problems.push({text:"시작 조건을 찾을 수 없습니다: " + d.trigger.type});
    if (trigger?.doubt) problems.push({text:trigger.doubt,warning:true});
    if (!project && trigger && !trigger.project) for (const {id} of needsProject(d,catalog)) problems.push({step:id,text:"이 단계에는 프로젝트가 필요합니다. 이 시작 조건은 프로젝트를 정하지 않으므로 자동화의 프로젝트를 선택하세요."});
    for (const text of trigger?.problems ?? []) problems.push({text});
    if (d.trigger.type === "schedule") try { schedule(d.trigger.settings); }
    catch (error) { if (!(error instanceof AutomationError)) throw error; problems.push({text:error.message}); }
    const at = (path: string[]): Schema | undefined => {
        if (path[0] === "event") return path[1] === "data" ? schemaAt(trigger?.output ?? {},path.slice(2)) : schemaAt(eventSchema,path.slice(1));
        if (path[0] === "project") return {type:"string"};
        if (path[0] !== "steps") return schemaAt(trigger?.output ?? {},path);
        const output = outputs.get(path[1] ?? "");
        return output && schemaAt(output,path.slice(2));
    };
    const connections = (value: Json, step?: string) => {
        for (const name of references(value)) {
            if (!validReference(name)) problems.push({step,text:"잘못된 연결입니다: " + name.slice(0,100)});
            else if (!at(name.split("."))) problems.push({step,text:"앞 단계나 이벤트에 없는 값입니다: " + name});
        }
    };
    const tests = (list: Test[] = [], step?: string) => { for (const t of list) { connections(t.value,step); connections(t.to ?? null,step); } };
    tests(d.when);
    if (!d.steps.length) problems.push({text:"단계를 하나 이상 추가하세요."});
    for (const step of d.steps) {
        const add = (text: string) => problems.push({step:step.id,text});
        if (outputs.has(step.id)) add("단계 ID가 겹칩니다.");
        tests(step.when,step.id);
        connections(step.input,step.id);
        const info = catalog.operation(step.type);
        if (step.type === "code") {
            if (!step.code?.trim()) add("코드를 작성하세요.");
            else { const error = codeError(step.code); if (error) add(error); }
            for (const grant of step.grants ?? []) if (!catalog.operation(grant)) add("허용한 작업을 찾을 수 없습니다: " + grant);
            outputs.set(step.id,step.output ?? {});
            continue;
        }
        if (step.code !== undefined || step.grants) add("코드는 코드 단계에만 둘 수 있습니다.");
        if (!info) { add("단계를 찾을 수 없습니다. 확장이 켜져 있는지 확인하세요: " + step.type); outputs.set(step.id,{}); continue; }
        for (const text of mismatches(step.input,info.input,at)) add(text);
        outputs.set(step.id,step.type === "transform" ? inferred(step.input,at) : outputOf(step,info));
    }
    return problems;
}

/** Text whose hash the user reviews: the code together with what it may do. */
export const reviewText = (step: StepDefinition) => JSON.stringify([step.code ?? "",[...step.grants ?? []].sort()]);
/** Either a code step or the values of the trigger that go out with secrets. */
export type Review = {step: string; sent?: undefined} | {step?: undefined; sent: Sent[]};
/** Everything that the user has to read, with the text whose hash is stored. */
export function reviews(d: Definition, catalog: Pick<Catalog,"trigger">): {of: Review; text: string}[] {
    const code = codeSteps(d).map(s => ({of:{step:s.id},text:reviewText(s)}));
    const {sent = []} = catalog.trigger(d.trigger.type,d.trigger.settings) ?? {};
    return sent.length ? [...code,{of:{sent},text:sentText(d.trigger.type,sent)}] : code;
}

/** `event` and `steps` are reserved. Other names read the event data, so `{{issue.key}}` works. */
export function scope(event: {id: string; type: string; at: number; data: Json}, project: string | undefined, output: (step: string) => Json | undefined) {
    return (path: string[]): Json | undefined => {
        if (path[0] === "steps") return pick(output(path[1] ?? ""),path.slice(2));
        if (path[0] === "event") return pick({id:event.id,type:event.type,at:event.at,data:event.data},path.slice(1));
        if (path[0] === "project" && path.length === 1) return project;
        return pick(event.data,path);
    };
}
