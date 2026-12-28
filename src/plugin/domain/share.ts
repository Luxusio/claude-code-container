import { ofProject, ownSkills, pluginsOf, type Blank, type Need, type Prepared } from "./automations.js";
import type { SourceFile } from "./package.js";
import { pluginApi, pluginFile, vendor } from "./plugin.js";

type Data = Record<string,unknown>;
const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);
interface Field { type?: string | string[]; title?: string; properties?: Record<string,Field>; items?: Field; "x-ccc-choices"?: string }
export interface Offers {
    operations: {id: string; input: Field}[];
    triggers: {id: string; settings?: {key: string; title: string; type: string; choicesFrom?: string; address?: boolean}[]}[];
}
/** A value of a rule that somebody else may want to choose differently. */
export interface Candidate {
    /** Where it stands, for example `["steps","2","input","channel"]`. All places with the same value and meaning. A name may contain dots. */
    at: string[][];
    title: string;
    value: string;
    type: string;
    /** It means nothing on another computer, or it says who the author works with. */
    always: boolean;
    optional?: true;
}
/** What stands at a place of a document, such as `["steps","2","input"]`. */
export const at = (value: unknown, path: string[]) => path.reduce<unknown>((v,key) => Array.isArray(v) ? v[Number(key)] : isObject(v) ? v[key] : undefined,value);
const isConstant = (value: unknown): value is string => typeof value === "string" && !!value.trim() && !value.includes("{{");

/** Finds what differs from person to person by what the fields are for, not by what the values look like. */
export function candidates(definition: Data, {operations,triggers}: Offers): Candidate[] {
    const found: Candidate[] = [];
    function add(path: string[], value: unknown, title: string, type: string, always: boolean, optional = false) {
        if (!isConstant(value)) return;
        const same = found.find(c => c.type === type && c.value === value);
        if (same) same.at.push(path);
        else found.push({at:[path],title:title.replace(/\s*\([^()]*\)$/,""),value,type,always,...(optional ? {optional:true} : {})});
    }
    const trigger = definition.trigger as {type: string; settings: Data};
    for (const {key,title,type,choicesFrom,address} of triggers.find(t => t.id === trigger.type)?.settings ?? []) {
        const path = ["trigger","settings",key], value = trigger.settings[key];
        if (key === "connection") add(path,value,"연결",key,true,true);
        else if (choicesFrom && value !== "*") add(path,value,title,choicesFrom,true);
        else if (type === "text" && !choicesFrom) add(path,value,title,"text",!!address);
    }
    function walk(path: string[], value: unknown, field: Field | undefined, name: string) {
        const choice = field?.["x-ccc-choices"];
        if (choice) add(path,value,field.title ?? name,choice,true);
        else if (name === "connection") add(path,value,"연결",name,true,true);
        else if (Array.isArray(value)) value.forEach((v,i) => walk([...path,String(i)],v,field?.items,name));
        else if (isObject(value)) for (const [key,v] of Object.entries(value)) walk([...path,key],v,field?.properties?.[key],key);
    }
    for (const list of ["steps","failed"]) (definition[list] as {type: string; input: Data}[] | undefined)?.forEach((step,i) =>
        walk([list,String(i),"input"],step.input,operations.find(o => o.id === step.type)?.input,""));
    add(["profile"],definition.profile,"계정(프로필)","profiles",true,true);
    (definition.settings as {title: string; value: unknown}[] | undefined)?.forEach(({title,value},i) => add(["settings",String(i),"value"],value,title,"text",false));
    return found;
}
/** Replaces the chosen values by blanks. */
export function blanked(definition: Data, chosen: readonly Candidate[]): Pick<Prepared,"blanks" | "definition"> {
    const next = structuredClone(definition), blanks: Blank[] = [];
    for (const {at:places,title,type,optional} of chosen) {
        const last = places[0].at(-1)!, base = /^[A-Za-z][A-Za-z0-9_-]*$/.test(last) && last !== "value" ? last.slice(0,30) : type.split("/").pop()!.slice(0,30);
        let id = base;
        for (let n = 2; blanks.some(b => b.id === id); n++) id = base + n;
        blanks.push({id,title,type,...(optional ? {optional} : {})});
        for (const place of places) {
            const holder = at(next,place.slice(0,-1)) as Data;
            holder[place.at(-1)!] = "{{blank." + id + "}}";
        }
    }
    return {blanks,definition:next};
}

/** Forms of keys that services give out. A text that only talks about a token has none of them. */
const secrets = [/\bxox[abeoprs]-[A-Za-z0-9-]{8,}/,/\bxapp-[A-Za-z0-9-]{8,}/,/\bgh[pousr]_[A-Za-z0-9]{20,}/,/\bgithub_pat_[A-Za-z0-9_]{20,}/,/\bglpat-[A-Za-z0-9_-]{16,}/,/\bsk-[A-Za-z0-9_-]{20,}/,/\bAKIA[A-Z0-9]{16}\b/,
    /\bAIza[A-Za-z0-9_-]{30,}/,/\bATATT[A-Za-z0-9_=-]{20,}/,/-----BEGIN [A-Z0-9 ]*PRIVATE KEY/,/\bBearer\s+[A-Za-z0-9._~+/-]{20,}/i,/https:\/\/hooks\.slack\.com\/services\/\S+/,/https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/,
    /\w+:\/\/[^/\s:@]+:[^/\s@]+@/,/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/];
const local = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const personal = [/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^\s/\\"']+/,/[\w.+-]+@[\w-]+\.[\w.-]+/];
export interface Finding { text: string; /** It must not leave this computer. */ stops: boolean }
/** What the author has to correct or look at before others get it. */
export function findings({title,description = "",blanks,definition}: Omit<Prepared,"id">): Finding[] {
    const list: Finding[] = [], all: [string,string][] = [];
    const collect = (value: unknown, place: string) => {
        if (typeof value === "string") all.push([place,value]);
        else if (Array.isArray(value)) value.forEach(v => collect(v,place));
        else if (isObject(value)) for (const v of Object.values(value)) collect(v,place);
    };
    const {steps,failed,...rest} = definition as {steps: Data[]; failed?: Data[]};
    collect([title,description,blanks],"이름과 설명");
    collect(rest,"시작 조건과 설정");
    for (const step of [...steps,...failed ?? []]) collect(step,"블록 ‘" + String(step.title ?? step.id) + "’");
    const places = (pattern: RegExp[]) => [...new Set(all.filter(([,text]) => pattern.some(p => p.test(text))).map(([place]) => place))];
    for (const place of places(secrets)) list.push({text:place + "에 토큰이나 비밀번호로 보이는 글자가 있습니다. 지운 뒤 다시 공유하세요.",stops:true});
    for (const skill of new Set(ownSkills(definition))) list.push({text:"스킬 /" + skill + "은 내 컴퓨터에만 있습니다. 플러그인에 들어 있는 스킬로 바꾸세요.",stops:true});
    for (const place of places([local])) list.push({text:place + "에 이 컴퓨터에서만 통하는 값이 남아 있습니다. ‘고급’의 전체 코드에서 확인하세요.",stops:true});
    for (const place of places(personal)) list.push({text:place + "에 이메일이나 내 컴퓨터의 폴더 이름으로 보이는 글자가 있습니다.",stops:false});
    return list;
}

export interface Share { name: string; title: string; description?: string; automation: Omit<Prepared,"id">; needs: Need[] }
/** The files of a plugin with one automation. People who have no CCC find in the README what it is. */
export function packaged({name,title,description,automation,needs}: Share): SourceFile[] {
    const json = (value: unknown) => JSON.stringify(value,null,2) + "\n", path = "automations/" + name + ".json", used = pluginsOf(automation);
    // The author may write several lines. The format allows one.
    const line = description?.replace(/\s+/g," ").trim();
    const files: Record<string,string> = {
        [pluginFile]:json({$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",name,version:"1.0.0",...(line ? {description:line} : {}),
            extensions:{[vendor]:{api:pluginApi,title,automations:[path],...(used.length ? {needs:used.map(plugin => needs.find(n => n.plugin === plugin) ?? {plugin})} : {})}}}),
        [path]:json({id:name,...automation}),
        "README.md":["# " + title,...(description ? [description] : []),"CCC의 **플러그인 → 플러그인 추가**에서 이 저장소의 주소를 넣으면 설치됩니다. 설치만으로는 시작하지 않습니다. **자동화 → 새 자동화**의 준비된 자동화에서 고르고 빈칸을 채운 뒤 켜세요.",
            ...(automation.blanks.length ? ["채울 것:\n\n" + automation.blanks.map(b => "- " + b.title).join("\n")] : []),...(used.length ? ["필요한 플러그인: " + used.join(", ")] : [])].join("\n\n") + "\n",
    };
    return Object.entries(files).map(([path,text]) => ({path,bytes:new TextEncoder().encode(text)}));
}
export const needsPlace = (blanks: readonly Blank[]) => blanks.some(b => ofProject.includes(b.type));
