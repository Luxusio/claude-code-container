import { PluginError } from "./errors.js";

type Data = Record<string,unknown>;
const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

/** What the person who uses it chooses from: things of their own CCC, a list `<plugin>/<id>`, or a text that they write. */
export const ownChoices = ["checkouts","repositories","profiles","accounts","connection","text"] as const;
/** What belongs to a project, so that has to be chosen first. */
export const ofProject: readonly string[] = ["checkouts","repositories"];
/** A value that is different for everybody. The document names it as `{{blank.<id>}}`. */
export interface Blank { id: string; title: string; type: string; description?: string; /** Left empty, the field is left out. */ optional?: true }
/** An automation that a plugin carries. Using it makes a copy that belongs to the user. */
export interface Prepared { id: string; title: string; description?: string; blanks: Blank[]; definition: Data }
/** Another plugin without which the automations do not work, and the Git repository it comes from. Without one it comes with CCC or a marketplace. */
export interface Need { plugin: string; from?: string }

const hole = /\{\{\s*blank\.([^{}\s]*)\s*\}\}/g, whole = /^\s*\{\{\s*blank\.([^{}\s]*)\s*\}\}\s*$/;
function texts(value: unknown): string[] {
    if (typeof value === "string") return [value];
    return Array.isArray(value) ? value.flatMap(texts) : isObject(value) ? Object.values(value).flatMap(texts) : [];
}
export const blanksIn = (value: unknown) => new Set(texts(value).flatMap(text => [...text.matchAll(hole)].map(m => m[1])));

const stepsOf = ({steps,failed}: Data) => [steps,failed].flatMap(list => Array.isArray(list) ? list.filter(isObject) : []);
const pluginOf = (id: unknown) => typeof id === "string" && id.includes("/") ? [id.slice(0,id.indexOf("/"))] : [];
const skillOf = ({input}: Data) => isObject(input) && isObject(input.skill) ? input.skill as {plugin?: unknown; skill?: unknown} : undefined;
/** The plugins whose starts, steps and skills a definition uses. */
export function pluginsIn(definition: Data): string[] {
    const {trigger} = definition;
    return [...new Set([...(isObject(trigger) ? pluginOf(trigger.type) : []),...stepsOf(definition).flatMap(step => [...pluginOf(step.type),
        ...(Array.isArray(step.grants) ? step.grants.flatMap(pluginOf) : []),...(typeof skillOf(step)?.plugin === "string" ? [skillOf(step)!.plugin as string] : [])])])].sort();
}
/** Every plugin without which it does not work, also for the lists that its blanks choose from. */
export const pluginsOf = ({blanks,definition}: Pick<Prepared,"blanks" | "definition">) => [...new Set([...pluginsIn(definition),...blanks.flatMap(b => pluginOf(b.type))])].sort();
/** Skills that only the author has. */
export const ownSkills = (definition: Data) => stepsOf(definition).flatMap(step => { const skill = skillOf(step); return skill && skill.plugin === undefined ? [String(skill.skill)] : []; });
export const skillsOf = (definition: Data, plugin: string) => stepsOf(definition).flatMap(step => { const skill = skillOf(step); return skill?.plugin === plugin ? [String(skill.skill)] : []; });

const pluginName = /^[a-z0-9]([a-z0-9.-]{0,62}[a-z0-9])?$/, listName = /^[a-z0-9][a-z0-9.-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const automationId = /^[a-z0-9][a-z0-9-]{0,63}$/, blankId = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export function readNeeds(value: unknown, wrong: (reason: string) => never): Need[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 20) return wrong("needs 목록을 확인하세요.");
    const needs = value.map((item: unknown): Need => {
        if (!isObject(item) || Object.keys(item).some(key => key !== "plugin" && key !== "from") || typeof item.plugin !== "string" || !pluginName.test(item.plugin)) return wrong("needs의 plugin 이름을 확인하세요.");
        const {plugin,from} = item;
        // A login in the address would go to everybody.
        if (from !== undefined && (typeof from !== "string" || from.length > 1000 || /[\s\u0000-\u001f\u007f]/.test(from) || /^\w+:\/\/[^/]*:[^/]*@/.test(from))) return wrong("needs의 " + plugin + ": from에는 로그인 정보가 없는 Git 저장소 주소를 쓰세요.");
        return {plugin,...(from === undefined ? {} : {from})};
    });
    return new Set(needs.map(n => n.plugin)).size === needs.length ? needs : wrong("needs의 plugin이 겹칩니다.");
}
/** Reads one automation of a package. Whether its steps exist is known only where it is used. */
export function readPrepared(file: string, value: unknown): Prepared {
    const wrong = (reason: string): never => { throw new PluginError("manifest-invalid",file + ": " + reason); };
    const text = (from: unknown, name: string, limit: number) => typeof from === "string" && from.trim() && from.length <= limit && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(from) ? from : wrong(name + " 값을 확인하세요.");
    if (!isObject(value)) return wrong("객체가 필요합니다.");
    const unknown = Object.keys(value).find(key => !["id","title","description","blanks","definition"].includes(key));
    if (unknown !== undefined) return wrong("모르는 항목입니다: " + unknown.slice(0,60));
    const id = text(value.id,"id",64), {definition,blanks:listed = []} = value;
    if (!automationId.test(id)) return wrong("id는 소문자, 숫자, 줄표로 작성하세요.");
    const isStep = (step: unknown) => isObject(step) && typeof step.id === "string" && typeof step.type === "string" && isObject(step.input);
    if (!isObject(definition) || !isObject(definition.trigger) || typeof definition.trigger.type !== "string" || !isObject(definition.trigger.settings)
        || !Array.isArray(definition.steps) || !definition.steps.length || ![definition.steps,definition.failed ?? []].every(list => Array.isArray(list) && list.every(isStep)))
        return wrong("definition이 자동화 문서가 아닙니다.");
    if (!Array.isArray(listed) || listed.length > 50) return wrong("blanks 목록을 확인하세요.");
    const blanks = listed.map((item: unknown): Blank => {
        if (!isObject(item) || Object.keys(item).some(key => !["id","title","type","description","optional"].includes(key))) return wrong("blanks의 항목을 확인하세요.");
        const own = text(item.id,"blanks.id",40), type = text(item.type,"blanks.type",150);
        if (!blankId.test(own)) wrong("blanks.id를 확인하세요: " + own);
        if (!(ownChoices as readonly string[]).includes(type) && !listName.test(type)) wrong("blanks의 " + own + ": 모르는 type입니다: " + type);
        if (item.optional !== undefined && item.optional !== true) wrong("blanks의 " + own + ": optional 값을 확인하세요.");
        return {id:own,title:text(item.title,"blanks.title",120),type,...(item.description === undefined ? {} : {description:text(item.description,"blanks.description",500)}),...(item.optional ? {optional:true} : {})};
    });
    const known = blanks.map(b => b.id), used = blanksIn(definition);
    if (new Set(known).size !== known.length) return wrong("blanks.id가 겹칩니다.");
    const missing = [...used].find(name => !known.includes(name)), idle = known.find(name => !used.has(name));
    if (missing !== undefined) return wrong("blanks에 없는 빈칸을 씁니다: " + missing.slice(0,60));
    if (idle !== undefined) return wrong("쓰지 않는 빈칸입니다: " + idle);
    const [skill] = ownSkills(definition);
    if (skill !== undefined) return wrong("플러그인이 없는 스킬은 받는 사람에게 없습니다: " + skill.slice(0,60));
    return {id,title:text(value.title,"title",200),...(value.description === undefined ? {} : {description:text(value.description,"description",1000)}),blanks,definition};
}

/** The fields beside a blank, with what is chosen so far. A list may depend on them, such as the authors of a channel. */
export function beside({blanks,definition}: Pick<Prepared,"blanks" | "definition">, id: string, values: Readonly<Record<string,string>>): Data {
    const find = (value: unknown): Data | undefined => {
        if (Array.isArray(value)) return value.map(find).find(Boolean);
        if (!isObject(value)) return undefined;
        return Object.values(value).some(v => typeof v === "string" && whole.exec(v)?.[1] === id) ? value : Object.values(value).map(find).find(Boolean);
    };
    return filled({blanks:blanks.map(b => ({...b,optional:true})),definition:find(definition) ?? {}},values);
}

/** The document with the values of one person. A field that consists of an empty optional blank is left out. */
export function filled({blanks,definition}: Pick<Prepared,"blanks" | "definition">, values: Readonly<Record<string,string>>): Data {
    const given = (id: string) => Object.hasOwn(values,id) ? values[id].trim() : "";
    const missing = blanks.find(b => !b.optional && !given(b.id));
    if (missing) throw new PluginError("invalid","먼저 채우세요: " + missing.title);
    const away = Symbol();
    const put = (value: unknown): unknown => {
        if (typeof value === "string") {
            const alone = whole.exec(value)?.[1];
            if (alone !== undefined) return given(alone) || away;
            return value.replace(hole,(_,id: string) => given(id));
        }
        if (Array.isArray(value)) return value.map(put).filter(v => v !== away);
        if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key,v]) => [key,put(v)] as const).filter(([,v]) => v !== away));
        return value;
    };
    return put(definition) as Data;
}
