import type { Json } from "../../src/automation/domain/json.js";
import { needsText } from "../../src/automation/domain/schema.js";
import { runtimes } from "../app/labels";
import { clipText } from "../app/text";
import { h, icon, type MenuItem } from "../ui";
import { addIcons } from "../ui/atoms/icon";
import { sentence, wording, type Group, type Wording } from "./blocks";
import { blockNames, job, without, type Catalog, type OperationInfo, type Source, type StepDefinition } from "./model";
import { isPluginList } from "./names";
import type { Skill } from "./skills";
import { fixedNames, written } from "./values";

addIcons({ai:["M12 4v16M4 12h16M6.300 6.300l11.400 11.400M17.700 6.300 6.300 17.700"],either:["m12 4 8 8-8 8-8-8z"],clock:["M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0","M12 7v5l3 2"],
    person:["M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0","M5 20c0-4 3-6 7-6s7 2 7 6"],skill:["M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11"],play:["M8 5v14l11-7z"]});

const groups = ["AI","보내기","이슈","Git","흐름","가져오기","그 밖에"] as const;
type Kind = typeof groups[number];
/** Where a block is offered. One of a plugin belongs to what it does: it sends something, or it fetches something. */
function kindOf({id,effect}: Pick<OperationInfo,"id" | "effect">): Kind {
    if (id === job || id === "issue.start") return "AI";
    if (id === "approve" || id === "ask" || id === "delay" || id === "condition") return "흐름";
    if (id.includes("/")) return effect === "write" ? "보내기" : "가져오기";
    if (/^(merge-request|git|repository)\./.test(id) || id === "issue.merge-requests") return "Git";
    return id.startsWith("issue.") ? "이슈" : "그 밖에";
}
const pictures: Record<Kind,string> = {AI:"ai",보내기:"messages",이슈:"dashboard",Git:"git",흐름:"clock",가져오기:"search","그 밖에":"more"};
export function pictureOf(type: string, catalog: Catalog, skill = false) {
    if (skill) return "skill";
    if (type === "approve" || type === "ask") return "person";
    if (type === "condition") return "either";
    if (type === "code" || type.startsWith("session.") && type !== job) return "terminal";
    return pictures[kindOf(catalog.operations.find(o => o.id === type) ?? {id:type,effect:"read"})];
}
export const startPicture = (type: string) => type === "schedule" ? "clock" : type === "manual" ? "play" : type === "webhook" ? "open" : "bell";

/** What can be added. Tools for people who write rules by hand stay in the advanced view. */
const byHand = new Set(["condition","transform"]), canEnd = new Set(["condition","approve"]);
export function offers(catalog: Catalog, {failed,inside,issue,add,skill,condition,others}: {failed: boolean; inside: boolean; /** An issue starts it. */ issue: boolean; add(type: string): void; skill(): void; condition(): void; others(rest: {title: string; items: MenuItem[]}[]): void}): MenuItem[] {
    const usable = catalog.operations.filter(o => !byHand.has(o.id) && !(failed && canEnd.has(o.id)));
    /** Only what is needed often stands in the menu. What works with an issue is offered where an issue starts it. */
    const rare = (id: string) => !(id === job || id === "approve" || id === "delay" || id.includes("/") && kindOf(usable.find(o => o.id === id)!) === "보내기"
        || (issue ? id.startsWith("issue.") : id === "merge-request.create"));
    const callsSkill = catalog.operations.some(o => o.id === job && o.input.properties?.skill);
    const rest = groups.flatMap(kind => {
        const items = usable.filter(o => kindOf(o) === kind && rare(o.id)).map(o => ({label:blockNames[o.id] ?? o.title,icon:pictureOf(o.id,catalog),detail:o.input.description,run:() => add(o.id)}));
        return items.length ? [{title:kind,items}] : [];
    });
    return [...groups.flatMap(kind => {
        const items: MenuItem[] = usable.filter(o => kindOf(o) === kind && !rare(o.id))
            .map(o => ({label:blockNames[o.id] ?? o.title,icon:pictureOf(o.id,catalog),run:() => add(o.id)}));
        if (kind === "AI") {
            items.sort((a,b) => Number(b.label === blockNames[job]) - Number(a.label === blockNames[job]));
            if (callsSkill) items.splice(1,0,{label:"스킬 실행하기",icon:"skill",run:skill});
        }
        if (kind === "흐름" && !failed && !inside) items.unshift({label:"조건",icon:"either",run:condition});
        return items.map((item,i) => i ? item : {...item,heading:kind});
    }),{label:"다른 블록…",icon:"more",apart:true,run:() => others(rest)}];
}

export interface Look { catalog: Catalog; words: Wording; from: Source[]; skills: Skill[] }
export function lookOf(d: Parameters<typeof wording>[1], from: Source[], catalog: Catalog, skills: Skill[]): Look { return {catalog,from,skills,words:wording(from,d,catalog)}; }
const short = (text: string) => { const line = text.replace(/\s+/g," ").trim(); return line.length > 70 ? clipText(line,69) + "…" : line; };
/** Tells in one quiet line how a block is set. */
export function detailOf({type,input}: StepDefinition, {catalog,words,skills}: Look): string {
    if (type === job) {
        const skill = input.skill as {plugin?: string; skill: string} | undefined;
        return [runtimes[String(input.runtime)] ?? String(input.runtime),skill && (short(skills.find(s => s.plugin === skill.plugin && s.skill === skill.skill)?.description ?? "") || "스킬")].filter(Boolean).join(" · ");
    }
    if (type === "approve" || type === "ask") return short(words.told(written(input.question)));
    if (type === "delay") { const mins = written(input.minutes).trim(); return mins ? words.told(mins) + "분" : ""; }
    if (type === "issue.start") return "이슈에 맞는 프로젝트 (연동 설정)";
    const {properties = {}} = catalog.operations.find(o => o.id === type)?.input ?? {};
    const plain = (v: Json, key: string) => typeof v === "string" ? fixedNames[key]?.[v] ?? words.told(v) : typeof v === "object" ? "" : String(v);
    return Object.entries(properties).flatMap(([key,{title,type:kind,"x-ccc-choices":from}]) => {
        const value = input[key], named = catalog.names && isPluginList(from) && typeof value === "string" && value && !value.includes("{{");
        const text = value === undefined || kind === "boolean" ? "" : short(named ? catalog.names!.of(from!,input,value) : plain(value,key));
        return text && text !== "〔" + without(title ?? key) + "〕" ? [without(title ?? key) + ": " + text] : [];
    }).slice(0,3).join(" · ");
}
/** What still has to be filled in, by the names that the form uses. */
export function lacking({type,input}: StepDefinition, catalog: Catalog) {
    const schema = catalog.operations.find(o => o.id === type)?.input ?? {}, {required = [],properties = {}} = schema;
    return Object.keys(properties).filter(key => required.includes(key) ? input[key] === undefined || input[key] === "" : needsText(schema,key,input)).map(key => without(properties[key]?.title ?? key));
}
export const groupTitle = (group: Pick<Group,"title" | "when">, {from,words}: Look) => group.title || sentence(group.when,from,words);
export const face = (picture: string, title: string, detail: string, warning = "") => [icon(picture),h("span",{class:"auto-block-text"},h("strong",{},title),
    detail && h("span",{class:"ui-quiet"},detail),warning && h("span",{class:"auto-lack"},warning))];
