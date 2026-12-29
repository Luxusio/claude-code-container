import { AutomationError, isObject, type Json, type JsonObject } from "./json.js";
import { inferred, mismatches, schemaAt, type Schema } from "./schema.js";
import { schedule } from "./schedule.js";
import { sentText, type Sent } from "./trigger.js";
import { compared, pick, references, validReference, type Test } from "./template.js";

export interface Trigger { type: string; settings: JsonObject }
export interface StepDefinition {
    id: string;
    /** A control step, `code`, or `<plugin>/<step>`. */
    type: string;
    title?: string;
    input: JsonObject;
    /** Otherwise the step is skipped. */
    when?: Test[];
    /** Steps that are shown together under one condition. Each of them has that condition in its own `when`. */
    group?: {id: string; title: string};
    /** `code` steps only. Kept exactly as written. */
    code?: string;
    /** Operations this code may ask for. */
    grants?: string[];
    /** Declared output of a `code` step. */
    output?: Schema;
}
/** A value that the user may want to change without changing the rule. Texts and tests name it as `{{settings.<name>}}`. */
export interface NamedSetting { name: string; title: string; value: string | number | boolean }
/** One document for the visual editor and the code view. */
export interface Definition {
    trigger: Trigger;
    when?: Test[];
    steps: StepDefinition[];
    /** Run once when a step has failed. They can name the failure as `{{failure.message}}`. A failure among them starts nothing. */
    failed?: StepDefinition[];
    settings?: NamedSetting[];
    /** Used by steps that need an account in a container and name no profile themselves. */
    profile?: string;
    /** Runs of this rule that may be open at the same time. */
    limit: number;
    /** Tells the Inbox when a run is done. */
    notify?: boolean;
}
export interface Version { version: number; at: number; definition: Definition }
/** The automation of a plugin that a rule was copied from. The rule belongs to the user and no longer follows the plugin. */
export interface Origin { plugin: string; automation: string; version: string }
/** Changed only by `nextRule`. */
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
    /** Since when it has been on with its present start condition. Saving another step does not change it. */
    on?: number;
    /** While the clock is behind `since` or `on`: it was ahead when they were noted, or it is wrong now. See `clockBehind`. */
    behind?: {/** When it was noticed, by the clock of then, the latest first. A clock that falls behind the last one adds another. */ at: number[];
        /** The newest date that a service told and that the clock has not reached. It is certainly wrong until then. */ told?: number};
    /** An agent made or changed it last, for these words of the user. `before`: how it was, for taking that back. Missing if there was nothing.
     *  `wrote`: it changed the content as well, so a draft that waits is its own. */
    by?: {session: string; words: string; at: number; before?: {active?: number; enabled: boolean; name: string; draft?: Definition}; wrote?: true};
    /** Why CCC turned it off by itself. */
    stopped?: string;
    /** Its project is archived, so nothing starts it by itself. What comes meanwhile does not count later. */
    resting?: true;
    origin?: Origin;
    deleted?: boolean;
}
/** So far the clock of a service may be ahead of one that is right. */
const skew = 60000;
/** A rule counts from the earliest time at which a clock that may be right stood after it was turned on. The time is the clock, or the newest date that a
 *  service told if that is later: then the clock is wrong, and what was noted by it goes. A noted time that has passed ends those that were noted after it,
 *  because the clock had only fallen behind for a while. `newest`: the newest date told now. */
export function clockBehind({since,on = since,behind}: Pick<Rule,"since" | "on" | "behind">, now: number, newest = 0): Rule["behind"] {
    const from = Math.max(since,on), told = Math.max(behind?.told ?? 0,newest > now + skew ? newest : 0), noted = behind?.at ?? [];
    if (from <= now) return undefined;
    if (told <= now) return {at:[...noted.filter(at => at > now),noted.find(at => at <= now) ?? now]};
    const passed = noted.find(at => at <= told && at > now);
    return {at:from <= told ? [] : [...noted.filter(at => at > told),...(passed === undefined ? [] : [passed])],told};
}
/** `from`, one of the times of the rule, or the time that stands for it while the clock is behind it. */
export const countsFrom = ({behind}: Pick<Rule,"behind">, from: number) => Math.min(from,...behind?.at ?? []);
export const activeVersion = (rule: Rule) => rule.versions.find(v => v.version === rule.active);
export const allSteps = (d: Definition) => [...d.steps,...d.failed ?? []];
export const codeSteps = (d: Definition) => allSteps(d).filter(s => s.type === "code");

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

/** Steps that open sessions or run commands in a project, so the user has to trust it first. */
/** Steps that begin work on the issue of their run. */
export const opensWork: ReadonlySet<string> = new Set(["issue.start","session.start","session.delegate"]);
const working = new Set(["session.start","session.delegate","repository.prepare"]);
export const needsTrust = (d: Definition) => allSteps(d).some(s => (s.type === "code" ? s.grants ?? [] : [s.type]).some(id => working.has(id)));
export const trustText = (name: string) => `‘${name}’ 프로젝트를 신뢰해야 자동화가 AI와 명령을 실행할 수 있습니다.`;

/** Steps that touch nothing outside of their run, or only read the clock and the earlier events of their own rule. */
const ownBusiness: ReadonlySet<string> = new Set(["condition","transform","delay","ask","approve","session.wait","time.check","events.count","events.since"]);
const opensSession: ReadonlySet<string> = new Set(["session.start","session.delegate"]);
/** Whether its steps may work outside of every container: on this computer, or with the sign-ins that CCC keeps there. Every step counts that is not
 *  known to stay inside, those of plugins too, and a session whose place is not certainly Docker. What a code step asks for is known only when it runs. */
export const reachesComputer = (d: Definition) => allSteps(d).some(s => s.type === "code" ? (s.grants ?? []).some(id => !ownBusiness.has(id))
    : !ownBusiness.has(s.type) && !(opensSession.has(s.type) && s.input.environment === "docker"));
/** Steps that cannot work in a rule for every project unless its event names one. */
export const needsProject = (d: Definition, catalog: Pick<Catalog,"operation">) => allSteps(d).filter(s => (s.type === "code" ? s.grants ?? [] : [s.type]).some(id => catalog.operation(id)?.project));

const failureSchema: Schema = {type:"object",properties:{step:{type:"string",title:"실패한 단계"},title:{type:"string",title:"실패한 단계의 이름"},message:{type:"string",title:"실패한 이유"}}};
/** An agent on this computer has the login of the computer, whatever the profile. */
export const withProfile = ({profile}: Pick<Definition,"profile">, input: JsonObject, {input:{properties}}: OperationInfo): JsonObject =>
    profile !== undefined && properties?.profile && input.profile === undefined && input.account === undefined && input.environment === "docker" ? {...input,profile} : input;

const valueTypes: Record<string,Schema> = {text:{type:"string"},number:{type:"number"},boolean:{type:"boolean"}};
/** What a step gives to later ones. One that asks for named values gives exactly those. */
function outputOf({input}: StepDefinition, {output}: OperationInfo): Schema {
    if (!output.properties?.fields) return output;
    const wanted = Array.isArray(input.fields) ? input.fields.filter(isObject) : [];
    const properties = Object.fromEntries(wanted.map(({name,title,type,choices}) => [String(name),
        {...(valueTypes[String(type)] ?? {type:"string",...(Array.isArray(choices) ? {enum:choices} : {})}),title:String(title)}]));
    return {...output,properties:{...output.properties,fields:{...output.properties.fields,properties,additionalProperties:false}}};
}

/** They can end the whole run, which has failed already and may still go on. */
const stops = new Set(["condition","approve"]);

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
    /** The steps after a failure are checked now. */
    let after = false;
    const at = (path: string[]): Schema | undefined => {
        if (path[0] === "event") return path[1] === "data" ? schemaAt(trigger?.output ?? {},path.slice(2)) : schemaAt(eventSchema,path.slice(1));
        if (path[0] === "project") return {type:"string"};
        if (path[0] === "settings" && d.settings) return schemaAt({type:"object",properties:Object.fromEntries(d.settings.map(s => [s.name,{type:Number.isInteger(s.value) ? "integer" : typeof s.value}]))},path.slice(1));
        if (path[0] === "failure" && after) return schemaAt(failureSchema,path.slice(1));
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
    const tests = (list: Test[] = [], step?: string) => { for (const t of compared(list)) { connections(t.value,step); connections(t.to ?? null,step); } };
    tests(d.when);
    if (!d.steps.length) problems.push({text:"단계를 하나 이상 추가하세요."});
    if (new Set(d.settings?.map(s => s.name)).size < (d.settings?.length ?? 0)) problems.push({text:"설정의 이름이 겹칩니다."});
    if (d.profile !== undefined && !allSteps(d).some(s => { const info = catalog.operation(s.type); return info && withProfile(d,{...s.input,profile:undefined!,account:undefined!},info).profile; }))
        problems.push({text:"이 자동화의 계정을 쓰는 단계가 없습니다. 이 컴퓨터에서 실행하는 에이전트는 이 컴퓨터의 로그인을 씁니다.",warning:true});
    for (const step of allSteps(d)) {
        after = !d.steps.includes(step);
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
        if (after && stops.has(step.type)) add("실패하면 실행할 단계에는 둘 수 없습니다: " + (info?.title ?? step.type));
        if (!info) { add("단계를 찾을 수 없습니다. 플러그인이 켜져 있는지 확인하세요: " + step.type); outputs.set(step.id,{}); continue; }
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

export type Failure = {step: string; title: string; message: string};
/** `event` and `steps` are reserved, and `settings` in a rule that has some. Other names read the event data, so `{{issue.key}}` works. */
export function scope(event: {id: string; type: string; at: number; data: Json}, project: string | undefined, output: (step: string) => Json | undefined,
    {settings}: Pick<Definition,"settings">, failure?: Failure) {
    return (path: string[]): Json | undefined => {
        if (path[0] === "steps") return pick(output(path[1] ?? ""),path.slice(2));
        if (path[0] === "event") return pick({id:event.id,type:event.type,at:event.at,data:event.data},path.slice(1));
        if (path[0] === "project" && path.length === 1) return project;
        if (path[0] === "settings" && settings) return pick(settings.find(s => s.name === path[1])?.value,path.slice(2));
        if (path[0] === "failure" && failure) return pick(failure,path.slice(1));
        return pick(event.data,path);
    };
}
