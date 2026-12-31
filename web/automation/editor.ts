import { wholeReference, type Comparison, type Test } from "../../src/automation/domain/template.js";
import type { StepDefinition } from "../../src/automation/domain/rule.js";
import { button, checkbox, details, field, h, iconButton, input, notice, section, select, setButton, textarea, toggle, type Child, type Option, suggest } from "../ui";
import { comparisons, compatible, sources, type Catalog, type Choices, type Definition, type Json, type JsonObject, type Problem, type Schema,
    type Source } from "./model";
import { isPluginList, pick } from "./names";
import { keepPlace, leaving } from "./focus";
import { schedule } from "./schedule";
import { known as knownBy, newStepId, wording, type Wording } from "./blocks";
import { basis, basisOf, fixedNames, group, offered, written } from "./values";

const together: Option[] = [["all","모두 맞으면"],["any","하나라도 맞으면"],["not","모두 맞지는 않으면"]].map(([value,label]) => ({value,label})), deepest = 2;
/** A group without tests says nothing, so it goes with its last one. */
function filled(tests: Test[]) {
    for (let i = tests.length - 1; i >= 0; i--) if (!("is" in tests[i])) {
        const [inside] = Object.values(tests[i]) as Test[][];
        filled(inside);
        if (!inside.length) tests.splice(i,1);
    }
}
const notJson = "JSON을 확인하세요. 아직 반영하지 않았습니다.";
const isObject = (v: Json | undefined): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
function objectFrom(source: string) {
    try {
        const value = JSON.parse(source) as Json;
        return isObject(value) ? value : undefined;
    } catch { return undefined; }
}
const optionsOf = (list: {id: string; label: string}[]): Option[] => list.map(({id,label}) => ({value:id,label}));
/** What is wrong, at the place where it is wrong. A warning does not stop the rule. */
export function problemNotices(problems: Problem[]) {
    const texts = (warning: boolean) => problems.filter(p => !!p.warning === warning).map(p => p.text).join("\n");
    const wrong = texts(false), doubtful = texts(true);
    return [wrong && notice({kind:"input",text:wrong}),doubtful && notice({kind:"state",text:doubtful})];
}

/** Puts a value where the cursor is, as if it had been typed. */
export function insertAt(field: HTMLTextAreaElement, text: string) {
    field.setRangeText(text,field.selectionStart,field.selectionEnd,"end");
    field.dispatchEvent(new Event("input"));
    field.focus();
}
export interface EditorPorts {
    catalog: Catalog;
    choices: Choices;
    problems: Problem[];
    /** Output formats that are not valid now, as they were typed. They survive a new form. */
    formats: Map<StepDefinition,string>;
    changed(): void;
    /** Only when it starts, or one step, for a view that says the rest in its own way. */
    only?: "trigger" | StepDefinition;
    /** Fields of that step which the view shows itself. */
    hide?: string[];
    /** Signal that aborts open dialogs when the host hides or switches. */
    ask?(): AbortSignal;
}

/** Form for one definition. It changes `d` in place and keeps everything it does not show. */
export function visualEditor(root: HTMLElement, d: Definition, ports: EditorPorts) {
    const {catalog,changed} = ports;
    const open: {dispose(): void}[] = [];
    const life = new AbortController();
    const pickSignal = () => ports.ask ? AbortSignal.any([life.signal,ports.ask()]) : life.signal;
    let ended = false, told: {host: HTMLElement; step?: string}[] = [];
    /** Typing keeps the focus. Only a different structure draws the form again. */
    const redraw = () => { changed(); draw(); };

    /** Room for what is wrong with a step, or with the whole rule. It is filled without touching the fields around it. */
    function room(step?: string) {
        const host = h("div",{class:"auto-problems"});
        told.push({host,step});
        return host;
    }
    function tell() {
        for (const {host,step} of told) {
            const own = ports.problems.filter(p => step === undefined ? !p.step : p.step === step);
            host.replaceChildren(...problemNotices(own).filter((n): n is HTMLDivElement => !!n));
        }
    }

    /** Names of the values that a field may use, made once for each list. */
    const names = new Map<Source[],Wording>();
    const wordsOf = (from: Source[]) => { let found = names.get(from); if (!found) names.set(from,found = wording(from,d,catalog)); return found; };

    /** Offers the values of the event and of earlier steps beside the name of a field. */
    function connector(label: string, fitting: Source[], connect: (path: string) => void) {
        const made = select([{value:"",label:"값 연결"},...fitting.map(s => ({value:s.path,label:s.label}))],{label:label + " 연결",onchange(path) {
            made.value = "";
            if (path) connect(path);
        }});
        made.classList.add("auto-connect");
        return made;
    }
    const pluginSiblings = (props?: Record<string,Schema>): Record<string,string> =>
        Object.fromEntries(Object.entries(props ?? {}).flatMap(([k,s]) => isPluginList(s["x-ccc-choices"]) ? [[k,s["x-ccc-choices"]]] : []));
    /** One value: written by hand, or connected to a value of the same type. */
    function valueField(name: string, schema: Schema, value: Json | undefined, from: Source[], store: (value: Json | undefined) => void, required = false, given: JsonObject = {}, siblings?: Record<string,string>) {
        const depKey = (fromList: string) => {
            const deps = catalog.names?.uses?.(fromList);
            return deps?.length ? JSON.stringify(deps.map(k => given[k] ?? null)) : undefined;
        };
        const snapDeps = () => siblings && catalog.names?.uses
            ? new Map(Object.entries(siblings).map(([k,fromList]) => [k,depKey(fromList)] as const))
            : undefined;
        const clearDependents = (before: Map<string,string | undefined> | undefined) => {
            if (!before || !siblings) return false;
            let any = false;
            for (let cleared = true; cleared;) {
                cleared = false;
                for (const [k,fromList] of Object.entries(siblings)) {
                    if (k === name || !(k in given)) continue;
                    if (typeof given[k] === "string" && wholeReference(given[k])) continue;
                    const prev = before.get(k), now = depKey(fromList);
                    if (prev !== undefined && now !== prev) { delete given[k]; cleared = true; any = true; }
                }
            }
            return any;
        };
        // Typing does not draw again, so the latest text is kept here.
        const set = (next: Json | undefined) => {
            const before = snapDeps();
            value = next;
            store(next);
            return clearDependents(before);
        };
        const type = (next: Json | undefined) => { if (set(next)) redraw(); else changed(); };
        const label = (schema.title ?? name) + (required ? " *" : ""), kind = Array.isArray(schema.type) ? schema.type[0] : schema.type;
        const hint = schema.description, whole = typeof value === "string" ? wholeReference(value) : undefined;
        const enumValues = schema.enum ? new Map(schema.enum.map(v => [written(v),v])) : undefined;
        const named = schema["x-ccc-choices"], known = schema.enum ? schema.enum.map(v => { const text = written(v); return {value:text,label:fixedNames[name]?.[text] ?? text}; })
            : named && !isPluginList(named) ? optionsOf(ports.choices[named]) : undefined;
        let wide = false, content: HTMLElement, area: HTMLTextAreaElement | undefined;
        if (whole) {
            const source = from.find(s => s.path === whole);
            content = group(label,[h("div",{class:"auto-link"},h("span",{},"← " + (source?.label ?? whole)),
                iconButton("close",label + " 연결 끊기",() => { set(undefined); redraw(); }))]);
        } else if (kind === "array") {
            wide = true;
            content = group(label,list(schema,Array.isArray(value) ? value : [],from,set),hint);
        } else if (schema.properties) {
            wide = true;
            content = group(label,[object(schema,isObject(value) ? value : {},from,set)],hint);
        } else if (isPluginList(named) && catalog.names) {
            const now = written(value), names = catalog.names;
            const choose = button(now ? names.of(named,given,now) : "고르기",async () => {
                const chosen = await pick(schema.title ?? name,named,given,names,pickSignal());
                // Other fields may offer something else now.
                if (chosen !== undefined && !ended) { set(chosen); redraw(); }
            });
            const tell = () => {
                if (ended) return;
                const text = now ? names.of(named,given,now) : "고르기";
                if (now) setButton(choose,{label:text});
                choose.setAttribute("aria-label",label + ": " + text);
            };
            tell();
            if (now) void names.read(named,given).then(tell,tell);
            choose.classList.add("auto-pick");
            choose.dataset.key = "pick " + name;
            content = group(label,[choose],hint);
        } else if (known && (schema.enum || known.length || named === "accounts")) {
            // Nobody types the ID of an account.
            const options = [{value:"",label:required ? "선택" : "기본값"},...known], now = written(value);
            content = field(label,select(offered(options,now),{value:now,onchange:v => type(v === "" ? undefined : enumValues?.has(v) ? enumValues.get(v) : v)}),{hint}).root;
        } else if (kind === "boolean") {
            content = h("div",{class:"auto-switch"},toggle(label,{checked:value === true,onchange:type}),hint && h("small",{class:"ui-quiet"},hint));
        } else if (kind === "number" || kind === "integer") {
            content = field(label,input({type:"number",value:written(value),oninput:v => type(v === "" ? undefined : Number(v))}),{hint}).root;
        } else {
            wide = (schema.maxLength as number | undefined ?? 0) > 1000;
            area = textarea({rows:wide ? 3 : 1,value:wordsOf(from).shown(written(value)),oninput:v => type(v === "" ? undefined : wordsOf(from).stored(v))});
            content = field(label,area,{hint}).root;
        }
        const fitting = whole ? [] : compatible(from,schema);
        return h("div",{class:"auto-value" + (wide ? " wide" : "")},content,fitting.length > 0 && connector(label,fitting,path => {
            // Text may contain several values. Each one goes where the user writes. Other types take the connected value as it is.
            if (area?.value) return insertAt(area,"〔" + wordsOf(from).name(path) + "〕");
            set((kind === "string" && !known ? written(value) : "") + "{{" + path + "}}");
            redraw();
        }));
    }
    function list(schema: Schema, items: Json[], from: Source[], set: (value: Json | undefined) => void) {
        const inner = schema.items ?? {};
        return [
            ...items.map((item,i) => h("div",{class:"auto-item"},
                inner.properties ? object(inner,isObject(item) ? item : {},from,next => { items[i] = next; set(items); })
                    : valueField(String(i + 1),inner,item,from,next => { items[i] = next ?? ""; set(items); }),
                leaving(iconButton("close",`항목 ${i + 1} 삭제`,() => { items.splice(i,1); set(items.length ? items : undefined); redraw(); })))),
            button("항목 추가",() => { set([...items,inner.properties ? {} : ""]); redraw(); },{icon:"plus",kind:"quiet"}),
        ];
    }
    function object(schema: Schema, value: JsonObject, from: Source[], set: (value: JsonObject) => void, siblings = pluginSiblings(schema.properties)) {
        return h("div",{class:"auto-fields"},...Object.entries(schema.properties ?? {}).map(([key,child]) => valueField(key,child,value[key],from,next => {
            if (next === undefined) delete value[key]; else value[key] = next;
            set(value);
        },schema.required?.includes(key),value,siblings)));
    }
    /** Free names, for steps without a fixed input. */
    function free(value: JsonObject, from: Source[]) {
        const name = input({code:true,placeholder:"예: branch",oninput:() => row.error()}), row = field("새 값 이름",name);
        function add() {
            const key = name.value.trim();
            if (!/^[A-Za-z_][\w-]*$/.test(key)) return row.error("영문자나 _로 시작하고 영문자, 숫자, _, -만 쓰세요.");
            if (Object.hasOwn(value,key)) return row.error("이미 있는 이름입니다.");
            value[key] = "";
            redraw();
        }
        return [
            ...Object.keys(value).map(key => h("div",{class:"auto-item"},valueField(key,{},value[key],from,next => { value[key] = next ?? ""; }),
                iconButton("close",key + " 삭제",() => { delete value[key]; redraw(); }))),
            h("div",{class:"auto-item"},row.root,button("값 추가",add)),
        ];
    }
    /** `when` of a rule or a step. Without a condition there is none. */
    function tests(holder: {when?: Test[]}, from: Source[]) {
        const first = (): Test => ({value:from[0] ? "{{" + from[0].path + "}}" : "",is:"equals",to:""});
        const comparison = (test: Comparison) => {
            const left = input({label:"비교할 값",value:written(test.value),oninput:v => { test.value = v; changed(); }});
            suggest(left,() => from.map(s => ({value:"{{" + s.path + "}}",label:s.label})));
            return [left,
                select(comparisons,{label:"비교",value:test.is,onchange(v) {
                    test.is = v as Comparison["is"];
                    if (v === "exists" || v === "missing") delete test.to;
                    else test.to = Array.isArray(test.to) || v === "one-of" ? basisOf(test.is,basis(test.to)) : test.to ?? "";
                    redraw();
                }}),
                test.is !== "exists" && test.is !== "missing" && input({label:"기준 값",value:basis(test.to),oninput:v => { test.to = basisOf(test.is,v); changed(); }})];
        };
        // Belongs to the holder only once something is in it.
        const top = holder.when ?? [], put = (list: Test[], test: Test) => { list.push(test); if (list === top) holder.when = top; redraw(); };
        const rows = (list: Test[], deep: number): HTMLElement[] => list.map((test,i) => {
            const away = leaving(iconButton("close",`조건 ${i + 1} 삭제`,() => { list.splice(i,1); filled(top); if (!top.length) delete holder.when; redraw(); }));
            if ("is" in test) return h("div",{class:"auto-test"},...comparison(test),away);
            const [how,inside] = Object.entries(test)[0] as [string,Test[]];
            return h("div",{class:"auto-tests"},h("div",{class:"auto-test"},select(together,{label:"묶음",value:how,onchange(v) { list[i] = {[v]:inside} as unknown as Test; redraw(); }}),away),
                h("div",{class:"auto-inside"},...rows(inside,deep + 1),h("div",{class:"ui-actions"},...adders(inside,deep + 1))));
        });
        const adders = (list: Test[], deep: number) => [button("조건 추가",() => put(list,first()),{icon:"plus",kind:"quiet"}),
            ...(deep < deepest ? [button("묶음 추가",() => put(list,{any:[first()]}),{icon:"plus",kind:"quiet"})] : [])];
        return [...rows(top,0),h("div",{class:"ui-actions"},...adders(top,0))];
    }

    function trigger() {
        const {settings,type:current} = d.trigger, event = written(settings.event), known = catalog.events.find(e => e.type === event);
        function start(type: string) {
            const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            d.trigger = {type,settings:type === "schedule" ? {zone,time:"09:00",days:[1,2,3,4,5],missed:"once"}
                : type === "event" ? {event:"session.ended"} : {}};
            redraw();
        }
        const types = optionsOf(catalog.triggers.map(t => ({id:t.id,label:t.title}))), events = catalog.events.map(e => ({value:e.type,label:e.title}));
        const own = catalog.triggers.find(t => t.id === current)?.settings ?? [];
        const ownSiblings = Object.fromEntries(own.filter(s => isPluginList(s.choicesFrom)).map(s => [s.key,s.choicesFrom!]));
        return h("div",{class:"auto-fields"},
            field("시작 조건",select(offered(types,current),{value:current,onchange:start})).root,
            current === "event" && field("이벤트",select(offered(events,event),{value:event,onchange(v) { settings.event = v; redraw(); }}),
                {hint:known?.note}).root,
            ...(current === "schedule" ? schedule(settings,changed,redraw) : []),
            ...own.map(s => valueField(s.key,{title:s.title,type:s.type === "number" || s.type === "boolean" ? s.type : "string",
                ...(s.description ? {description:s.description} : {}),...(s.choices ? {enum:s.choices} : {}),...(isPluginList(s.choicesFrom) ? {"x-ccc-choices":s.choicesFrom} : {})},
                settings[s.key],[],v => { if (v === undefined) delete settings[s.key]; else settings[s.key] = v; },false,settings,ownSiblings)));
    }

    function code(step: StepDefinition, from: Source[]) {
        const host = h("div",{class:"auto-code"});
        // The editor is large, so it loads with the first code step.
        void import("../editor").then(({edit}) => {
            if (ended || !host.isConnected) return;
            const view = edit(host,step.id + ".ts",step.code ?? "",() => { step.code = view.text(); changed(); });
            open.push(view);
        },() => {
            if (ended || !host.isConnected) return;
            host.style.height = "auto";
            host.replaceChildren(notice({kind:"outside",text:"코드 편집기를 불러오지 못했습니다. 아래 입력란에서 바로 고칠 수 있습니다."}),
                textarea({rows:10,code:true,label:"TypeScript 코드",value:step.code ?? "",oninput(v) { step.code = v; changed(); }}));
        });
        const usable = catalog.operations.filter(o => o.id !== "condition" && o.id !== "transform");
        const granted = () => `허용한 작업 ${step.grants?.length ?? 0}개`;
        const grant = (o: typeof usable[number]) => checkbox(`${o.title} (${o.id})${o.effect === "write" ? " · 쓰기" : ""}`,{
            checked:!!step.grants?.includes(o.id),onchange(on) {
                step.grants = [...(step.grants ?? []).filter(g => g !== o.id),...(on ? [o.id] : [])];
                allowed.querySelector("summary")!.textContent = granted();
                changed();
            }});
        const allowed = details(granted(),[h("div",{class:"auto-grants"},...usable.map(grant))]);
        const typed = ports.formats.get(step), stored = step.output ? JSON.stringify(step.output,null,2) : "";
        const schema = textarea({rows:5,code:true,value:typed ?? stored,oninput(v) {
            const next = v.trim() ? objectFrom(v) : undefined;
            if (v.trim() && !next) {
                ports.formats.set(step,v);
                return output.error(notJson);
            }
            ports.formats.delete(step);
            if (next) step.output = next as Schema; else delete step.output;
            output.error();
            changed();
        }}), output = field("출력 형식",schema);
        if (typed !== undefined) output.error(notJson);
        return [
            catalog.codeError && notice({kind:"state",text:catalog.codeError}),
            h("p",{class:"ui-quiet"},"ccc.input, ccc.event, ccc.now와 await ccc.call(\"작업\", 입력)을 쓸 수 있습니다. 파일, 네트워크, 환경변수는 쓸 수 없습니다."),
            host,
            allowed,
            group("코드에 전달할 입력",free(step.input,from)),
            details("출력 형식(JSON Schema)",[output.root],typed !== undefined),
        ];
    }

    function card(step: StepDefinition, i: number) {
        const info = catalog.operations.find(o => o.id === step.type), from = sources(d,i,catalog), last = i === d.steps.length - 1;
        const move = (to: number) => { d.steps.splice(to,0,...d.steps.splice(i,1)); redraw(); };
        const inputs = step.type === "code" ? code(step,from)
            : info?.input.properties ? [object(info.input,step.input,from,v => { step.input = v; })] : free(step.input,from);
        const made = section(`${i + 1}. ${step.type === "code" ? "TypeScript 코드" : info?.title ?? step.type}`,[
            room(step.id),
            ...inputs,
            ...(step.type === "condition" ? tests(step,from) : [details("이 단계를 실행할 조건",tests(step,from),!!step.when)]),
        ],{hint:step.type === "condition" ? "모두 맞으면 계속하고, 아니면 여기서 끝냅니다." : info?.input.description,actions:[
            h("span",{class:"ui-quiet"},step.id),
            iconButton("up",step.id + " 위로",() => move(i - 1),{blocked:i ? "" : "첫 단계입니다."}),
            iconButton("down",step.id + " 아래로",() => move(i + 1),{blocked:last ? "마지막 단계입니다." : ""}),
            iconButton("close",step.id + " 삭제",() => { d.steps.splice(i,1); redraw(); }),
        ]});
        made.classList.add("auto-card");
        made.dataset.step = step.id;
        return made;
    }
    /** What a block needs, and the rest behind one click. */
    function single(step: StepDefinition) {
        const from = knownBy(d,step,d.failed?.includes(step) ? "failed" : "steps",catalog), {input:schema = {}} = catalog.operations.find(o => o.id === step.type) ?? {};
        if (step.type === "code") return code(step,from);
        if (!schema.properties) return free(step.input,from);
        const all = Object.entries(schema.properties).filter(([key]) => !ports.hide?.includes(key));
        const part = (wanted: boolean) => all.filter(([key]) => (!!schema.required?.includes(key) || step.input[key] !== undefined) === wanted);
        const allSiblings = pluginSiblings(schema.properties);
        const fields = (list: typeof all) => object({...schema,properties:Object.fromEntries(list)},step.input,from,v => { step.input = v; },allSiblings);
        const more = part(false);
        return [fields(part(true)),more.length > 0 && details("더 설정하기",[fields(more)])];
    }
    function add(type: string) {
        const id = newStepId(d,type);
        d.steps.push({id,type,input:{},
            ...(type === "code" ? {code:"export default async function (ccc: any) {\n    return {};\n}\n",grants:[]} : {}),
            ...(type === "condition" ? {when:[]} : {})});
        redraw();
    }
    function running() {
        const count = input({type:"number",value:String(d.limit),range:[1,20],oninput(v) {
            d.limit = Number(v);
            limit.error(Number.isInteger(d.limit) && d.limit >= 1 && d.limit <= 20 ? "" : "1부터 20까지 정수로 쓰세요.");
            changed();
        }}), limit = field("동시 실행 수",count,{hint:"넘는 실행은 자리가 날 때까지 기다립니다."});
        const told = toggle("완료 알림",{checked:!!d.notify,onchange(on) { if (on) d.notify = true; else delete d.notify; changed(); }});
        return section("실행 방식",[h("div",{class:"auto-fields"},limit.root,
            h("div",{class:"auto-switch"},told,h("small",{class:"ui-quiet"},"실행이 끝나면 알림에 남깁니다. 실패와 질문은 항상 알립니다.")))]);
    }
    /** Values that whoever made the rule left to be changed. */
    function named() {
        const {settings = []} = d;
        return section("설정값",[h("div",{class:"auto-fields"},...settings.map(s => valueField(s.name,{title:s.title,type:typeof s.value},s.value,[],
            v => { s.value = (v ?? (typeof s.value === "number" ? 0 : "")) as typeof s.value; })))],{hint:"단계와 조건이 함께 쓰는 값입니다."});
    }
    function draw() {
        for (const item of open.splice(0)) item.dispose();
        const scroller = root.parentElement, scroll = scroller?.scrollTop ?? 0;
        // The keyboard stays where it was, for example to move a step twice.
        const back = keepPlace(root);
        told = [];
        names.clear();
        if (ports.only) {
            root.replaceChildren(...(ports.only === "trigger" ? [trigger()] : single(ports.only).filter(n => !!n)));
            return back();
        }
        const start = section("시작",[trigger(),details("이벤트 조건",tests(d,sources(d,0,catalog)),!!d.when)]);
        const steps = [{value:"",label:"단계 추가…"},...catalog.operations.map(o => ({value:o.id,label:o.title})),{value:"code",label:"TypeScript 코드"}];
        root.replaceChildren(...[
            room(),
            start,
            ...(d.settings?.length ? [named()] : []),
            ...d.steps.map(card),
            h("div",{class:"auto-add"},select(steps,{label:"단계 추가",onchange:add})),
            ...(d.failed ? [notice({kind:"state",title:`실패하면 실행할 단계가 ${d.failed.length}개 있습니다`,text:"‘블록’ 화면에서 고칠 수 있습니다."})] : []),
            running(),
        ]);
        tell();
        if (scroller) scroller.scrollTop = scroll;
        back();
    }
    draw();
    return {
        show(problems: Problem[]) { ports.problems = problems; tell(); },
        /** For new values to choose from. */
        renew:draw,
        dispose() {
            ended = true;
            life.abort();
            for (const item of open.splice(0)) item.dispose();
            root.replaceChildren();
        },
    };
}
