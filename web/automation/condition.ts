import type { Comparison, Test } from "../../src/automation/domain/template.js";
import { wholeReference } from "../../src/automation/domain/template.js";
import { button, choice, dialog, field, h, iconButton, input, notice, select, type Option } from "../ui";
import { newId } from "../ui/element";
import { flat, type Wording } from "./blocks";
import { keepPlace, leaving } from "./focus";
import { comparisons, type Schema, type Source } from "./model";
import { basis, basisOf, offered, written } from "./values";

/** Either an agent decides about a sentence of the user, or values are compared. */
export type Condition = {phrase: string; when?: undefined} | {when: Test[]; phrase?: undefined};
export interface ConditionPorts {
    /** What the block of the agent is called that can decide. Without one only values can be compared. */
    judge?: string;
    /** Why there is nothing to compare, if a block of an agent before it would not help. */
    none?: string;
    now?: {phrase?: string; when: Test[]};
    from: Source[];
    words: Wording;
    /** The automation that it is for. What was chosen in a dialog that was left by accident is there again when the same one is asked again. */
    about: object;
    /** For conditions that this dialog cannot show. */
    advanced(): void;
    signal?: AbortSignal;
}
const kindOf = (schema: Schema | undefined) => schema?.enum ? "choice" : Array.isArray(schema?.type) ? schema.type[0] : schema?.type;
const readable = (s: Source) => s.path !== "event.id" && s.path !== "project" && (["choice","string","number","integer","boolean"] as unknown[]).includes(kindOf(s.schema));
/** Only what makes sense for this kind of value. */
function waysOf(schema: Schema | undefined): Option[] {
    const all = (list: [string,string][]) => list.map(([value,label]) => ({value,label}));
    switch (kindOf(schema)) {
        case "boolean": return all([["true","맞으면"],["false","아니면"]]);
        case "choice": return all([["equals","이것이면"],["not-equals","이것이 아니면"]]);
        case "number": case "integer": return all([["above","이보다 크면"],["below","이보다 작으면"],["equals","이것이면"]]);
        default: return all([["contains","이 말이 있으면"],["equals","이것이면"],["not-equals","이것이 아니면"],["exists","값이 있으면"],["missing","값이 없으면"]]);
    }
}
const byHand = "값으로 정하기";
interface Left { ai: boolean; phrase: string; tests: Comparison[] }
const leftBy = new WeakMap<object,Map<string,Left>>();

/** Asks when something is done. Nobody has to write a value or a rule by its name. */
export function askCondition(title: string, {judge,none = "아직 비교할 값이 없습니다. 먼저 AI에게 맡기는 블록을 추가하세요.",now,from,words,about,advanced,signal}: ConditionPorts): Promise<Condition | undefined> {
    const usable = from.filter(readable), written0 = now?.when ?? [];
    const kept = leftBy.get(about) ?? new Map<string,Left>(), name = JSON.stringify([title,judge,now,usable.map(s => s.path)]), left = kept.get(name);
    leftBy.set(about,kept);
    kept.delete(name);
    let present: (() => Left) | undefined;
    return dialog<Condition>(title,close => {
        // One that this dialog cannot take apart is left as it is.
        if (!flat(written0)) return [h("p",{},"여러 조건을 묶어서 만든 조건입니다."),h("div",{class:"ui-actions end"},button("취소",() => close()),
            button("고급에서 고치기",() => { close(); advanced(); },{kind:"main"}))];
        const start = (): Comparison => { const [first] = usable; return first ? fresh(first) : {value:"",is:"equals",to:""}; };
        const tests: Comparison[] = structuredClone(left ? left.tests : now?.phrase === undefined && written0.length ? written0 : usable.length ? [start()] : []);
        const sourceOf = (test: Comparison) => { const path = wholeReference(written(test.value)); return from.find(s => s.path === path); };
        // Yes or no has only two ways, so `not true` is shown and kept as `false`.
        for (const test of tests) if (test.is === "not-equals" && typeof test.to === "boolean" && kindOf(sourceOf(test)?.schema) === "boolean") Object.assign(test,{is:"equals",to:!test.to});
        const phrase = input({value:left?.phrase ?? now?.phrase ?? "",max:180,placeholder:"예: 고칠 수 있으면"}), said = field("어떤 경우에 할까요?",phrase,
            {hint:`‘${judge}’ 블록의 AI가 일을 마칠 때 이 말에 맞는지 답합니다. AI도 모르면 나에게 물어봅니다.`});
        const list = h("div",{class:"auto-conditions"}), problem = h("div");
        const which = choice("정하는 방법",[{value:"ai",label:"AI가 판단"},{value:"value",label:byHand}],
            {name:newId(),value:judge && (left?.ai ?? (now?.phrase !== undefined || !now?.when.length)) ? "ai" : "value"});
        present = () => ({ai:which.value === "ai",phrase:phrase.value,tests});
        function fresh(source: Source): Comparison {
            const value = "{{" + source.path + "}}", kind = kindOf(source.schema), [first] = waysOf(source.schema);
            return kind === "boolean" ? {value,is:"equals",to:true} : {value,is:first.value as Comparison["is"],to:kind === "choice" ? source.schema.enum![0] : ""};
        }
        function line(test: Comparison, i: number) {
            const {path,schema} = sourceOf(test) ?? {path:wholeReference(written(test.value)),schema:undefined}, yes = kindOf(schema) === "boolean" && test.is === "equals";
            const what = select(offered(usable.map(s => ({value:s.path,label:words.name(s.path)})),path ?? ""),{label:"무엇이",value:path ?? "",
                onchange(next) { tests[i] = fresh(usable.find(s => s.path === next)!); draw(); }});
            const way = select(offered(waysOf(schema),yes ? String(test.to) : test.is).map(o => o.label === o.value ? {...o,label:comparisons.find(c => c.value === o.value)?.label ?? o.label} : o),{label:"어떠하면",value:yes ? String(test.to) : test.is,onchange(next) {
                if (kindOf(schema) === "boolean") Object.assign(test,{is:"equals",to:next === "true"});
                else {
                    test.is = next as Comparison["is"];
                    if (next === "exists" || next === "missing") delete test.to; else test.to = Array.isArray(test.to) ? basisOf(test.is,basis(test.to)) : test.to ?? "";
                }
                draw();
            }});
            const several = test.is === "one-of", none = yes || test.is === "exists" || test.is === "missing", numeric = !several && (kindOf(schema) === "number" || kindOf(schema) === "integer");
            const to = !none && (schema?.enum && !several ? select(offered(schema.enum.map(v => ({value:written(v),label:written(v)})),written(test.to)),
                {label:"기준",value:written(test.to),onchange(v) { test.to = schema.enum!.find(item => written(item) === v) ?? v; }})
                : input({label:"기준",value:words.shown(basis(test.to)),...(numeric ? {type:"number"} : {}),oninput(v) { test.to = numeric && v !== "" ? Number(v) : basisOf(test.is,words.stored(v)); }}));
            return h("div",{class:"auto-test"},what,to,way,tests.length > 1 && leaving(iconButton("close",`조건 ${i + 1} 삭제`,() => { tests.splice(i,1); draw(); })));
        }
        function draw() {
            const ai = which.value === "ai", back = keepPlace(list);
            problem.replaceChildren();
            said.root.hidden = !ai;
            list.hidden = ai;
            list.replaceChildren(...(usable.length ? [...tests.map(line),button("조건 추가",() => { tests.push(start()); draw(); },{icon:"plus",kind:"quiet"}),
                ...(tests.length > 1 ? [h("p",{class:"ui-quiet"},"모두 맞을 때만 합니다.")] : [])]
                : [h("p",{class:"ui-quiet"},none)]));
            back();
        }
        which.root.addEventListener("change",draw);
        draw();
        function done() {
            const lacks = (text: string) => { problem.replaceChildren(notice({kind:"input",text})); };
            if (which.value === "ai") {
                const text = phrase.value.replace(/\s+/g," ").trim();
                if (text) return close({phrase:text});
                said.error("어떤 경우인지 적으세요.");
                return phrase.focus();
            }
            if (!tests.length) return lacks("비교할 값이 없습니다.");
            if (tests.some(t => t.is !== "exists" && t.is !== "missing" && (t.to === undefined || t.to === ""))) return lacks("비교할 기준을 적으세요.");
            close({when:tests});
        }
        return [h("form",{method:"dialog",onsubmit(event: SubmitEvent) { event.preventDefault(); done(); }},h("div",{class:"ui-stack"},judge !== undefined && which.root,said.root,list),problem,
            h("div",{class:"ui-actions end"},button("취소",() => close()),button("확인",undefined,{kind:"main",submit:true})))];
    },{wide:true,signal,draft:() => keep => { if (keep && present) kept.set(name,present()); }});
}
