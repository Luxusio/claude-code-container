import { wholeReference, type Test } from "../../src/automation/domain/template.js";
import type { StepDefinition } from "../../src/automation/domain/rule.js";
import { add, area, button, input, select } from "./dom";
import { comparisons, compatible, sources, type Catalog, type Choices, type Definition, type Json, type JsonObject, type Problem, type Schema, type Source } from "./model";

const days = ["일","월","화","수","목","금","토"];
const isObject = (v: Json | undefined): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);
const written = (value: Json | undefined) => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);

export interface EditorPorts { catalog: Catalog; choices: Choices; problems: Problem[]; changed(): void }

/** Form for one definition. It changes `d` in place and keeps everything it does not show. */
export function visualEditor(root: HTMLElement, d: Definition, ports: EditorPorts) {
    const {catalog,choices,changed} = ports;
    const open: {dispose(): void}[] = [];
    let ended = false;
    /** Typing keeps the focus. Only a different structure draws the form again. */
    const redraw = () => { changed(); draw(); };

    /** One value: written by hand, or connected to a value of the same type. */
    function field(parent: HTMLElement, name: string, schema: Schema, value: Json | undefined, from: Source[], store: (value: Json | undefined) => void, required = false) {
        // Typing does not draw again, so the latest text is kept here.
        const set = (next: Json | undefined) => { value = next; store(next); };
        const row = add(parent,"div","auto-field"), label = (schema.title ?? name) + (required ? " *" : "");
        add(row,"span","",label).title = schema.description ?? "";
        const cell = add(row,"div"), whole = typeof value === "string" ? wholeReference(value) : undefined;
        const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
        if (whole) {
            const link = add(cell,"div","auto-link"), source = from.find(s => s.path === whole);
            add(link,"span","","← " + (source?.label ?? whole));
            button(link,"×",() => { set(undefined); redraw(); }).setAttribute("aria-label",label + " 연결 끊기");
        } else if (type === "array") {
            const list = Array.isArray(value) ? value : [];
            list.forEach((item,i) => {
                const box = add(cell,"div","auto-nested");
                if (schema.items?.properties) object(box,schema.items,isObject(item) ? item : {},from,next => { list[i] = next; set(list); });
                else field(box,String(i + 1),schema.items ?? {},item,from,next => { list[i] = next ?? ""; set(list); });
                button(box,"항목 삭제",() => { list.splice(i,1); set(list.length ? list : undefined); redraw(); });
            });
            button(cell,"항목 추가",() => { set([...list,schema.items?.properties ? {} : ""]); redraw(); });
        } else if (schema.properties) object(cell,schema,isObject(value) ? value : {},from,set);
        else {
            const options = schema.enum?.map(v => ({id:String(v),label:String(v)})) ?? (schema["x-ccc-choices"] ? choices[schema["x-ccc-choices"]] : undefined);
            // Nobody types the ID of an account.
            if (options && (schema.enum || options.length || schema["x-ccc-choices"] === "accounts")) select(cell,label,[{id:"",label:required ? "선택" : "기본값"},...options],written(value),v => { set(v || undefined); changed(); });
            else if (type === "boolean") { const box = input(cell,label,"",() => undefined,"checkbox"); box.checked = value === true; box.onchange = () => { set(box.checked); changed(); }; }
            else if (type === "number" || type === "integer") input(cell,label,written(value),v => { set(v === "" ? undefined : Number(v)); changed(); },"number");
            else area(cell,label,written(value),v => { set(v === "" ? undefined : v); changed(); },(schema.maxLength as number | undefined ?? 0) > 1000 ? 3 : 1);
        }
        const fitting = compatible(from,schema);
        if (!whole && fitting.length) {
            const connect = select(row,label + " 연결",[{id:"",label:"연결…"},...fitting.map(s => ({id:s.path,label:s.label}))],"",path => {
                // Text may contain several values. Other types take the connected value as it is.
                set((type === "string" && !schema.enum && !schema["x-ccc-choices"] ? written(value) : "") + "{{" + path + "}}");
                redraw();
            });
            connect.className = "auto-connect";
        }
    }
    function object(parent: HTMLElement, schema: Schema, value: JsonObject, from: Source[], set: (value: JsonObject) => void) {
        for (const [key,child] of Object.entries(schema.properties ?? {}))
            field(parent,key,child,value[key],from,next => { if (next === undefined) delete value[key]; else value[key] = next; set(value); },schema.required?.includes(key));
    }
    /** Free names, for steps without a fixed input. */
    function named(parent: HTMLElement, value: JsonObject, from: Source[]) {
        for (const key of Object.keys(value)) {
            field(parent,key,{},value[key],from,next => { value[key] = next ?? ""; });
            button(parent.lastElementChild as HTMLElement,"삭제",() => { delete value[key]; redraw(); });
        }
        const row = add(parent,"div","auto-test");
        let name = "";
        input(row,"새 값 이름","",v => { name = v.trim(); }).placeholder = "이름";
        button(row,"값 추가",() => { if (/^[A-Za-z_][\w-]*$/.test(name) && !Object.hasOwn(value,name)) { value[name] = ""; redraw(); } });
    }
    function tests(parent: HTMLElement, holder: {when?: Test[]}, from: Source[], label = "조건 추가") {
        (holder.when ?? []).forEach((test,i) => {
            const row = add(parent,"div","auto-test");
            const left = input(row,"비교할 값",written(test.value),v => { test.value = v; changed(); });
            left.setAttribute("list",listId(from));
            select(row,"비교",comparisons,test.is,v => { test.is = v as Test["is"]; if (v === "exists" || v === "missing") delete test.to; redraw(); });
            if (test.is !== "exists" && test.is !== "missing") input(row,"기준 값",written(test.to),v => { test.to = v; changed(); });
            button(row,"×",() => { holder.when!.splice(i,1); if (!holder.when!.length) delete holder.when; redraw(); }).setAttribute("aria-label","조건 삭제");
        });
        button(parent,label,() => { (holder.when ??= []).push({value:from[0] ? "{{" + from[0].path + "}}" : "",is:"equals",to:""}); redraw(); });
    }
    let lists = 0;
    function listId(from: Source[]) {
        const list = add(root,"datalist");
        list.id = "auto-values-" + ++lists;
        for (const s of from) { const o = add(list,"option","",s.label); o.value = "{{" + s.path + "}}"; }
        return list.id;
    }

    function trigger(parent: HTMLElement) {
        const {settings} = d.trigger, row = (label: string) => { const r = add(parent,"div","auto-field"); add(r,"span","",label); return add(r,"div"); };
        select(row("시작"),"시작 조건",catalog.triggers.map(t => ({id:t.id,label:t.title})),d.trigger.type,type => {
            d.trigger = {type,settings:type === "schedule" ? {zone:Intl.DateTimeFormat().resolvedOptions().timeZone,time:"09:00",days:[1,2,3,4,5],missed:"once"} : type === "event" ? {event:"session.ended"} : {}};
            redraw();
        });
        if (d.trigger.type === "event") {
            const cell = row("이벤트"), current = written(settings.event), known = catalog.events.find(e => e.type === current);
            select(cell,"이벤트",catalog.events.map(e => ({id:e.type,label:e.title})),current,v => { settings.event = v; redraw(); });
            if (known?.note) add(cell,"p","auto-muted",known.note);
        }
        if (d.trigger.type === "schedule") {
            const every = settings.every !== undefined;
            select(row("주기"),"주기",[{id:"time",label:"정한 요일과 시각"},{id:"every",label:"일정한 간격"}],every ? "every" : "time",v => {
                if (v === "every") { delete settings.time; delete settings.days; settings.every = 60; } else { delete settings.every; settings.time = "09:00"; settings.days = [1,2,3,4,5]; }
                redraw();
            });
            if (every) input(row("간격(분)"),"간격(분)",written(settings.every),v => { settings.every = Number(v); changed(); },"number");
            else {
                input(row("시각"),"시각",written(settings.time),v => { settings.time = v; changed(); },"time");
                const cell = row("요일"), chosen = settings.days as number[];
                days.forEach((name,n) => { const label = add(cell,"label","",name + " "), box = input(label,name,"",() => undefined,"checkbox"); box.checked = chosen.includes(n);
                    box.onchange = () => { settings.days = days.map((_,i) => i).filter(i => i === n ? box.checked : (settings.days as number[]).includes(i)); changed(); }; });
            }
            input(row("시간대"),"시간대",written(settings.zone),v => { settings.zone = v; changed(); });
            select(row("놓친 실행"),"놓친 실행",[{id:"once",label:"켜졌을 때 마지막 한 번만 실행"},{id:"skip",label:"건너뛰기"}],written(settings.missed),v => { settings.missed = v; changed(); });
        }
        for (const s of catalog.triggers.find(t => t.id === d.trigger.type)?.settings ?? [])
            field(parent,s.key,{title:s.title,type:s.type === "number" ? "number" : s.type === "boolean" ? "boolean" : "string",...(s.choices ? {enum:s.choices} : {})},settings[s.key],[],v => { if (v === undefined) delete settings[s.key]; else settings[s.key] = v; });
    }

    function code(parent: HTMLElement, step: StepDefinition, from: Source[]) {
        if (catalog.codeError) add(parent,"p","auto-problem",catalog.codeError);
        add(parent,"p","auto-muted","ccc.input, ccc.event, ccc.now와 await ccc.call(\"작업\", 입력)을 쓸 수 있습니다. 파일, 네트워크, 환경변수는 쓸 수 없습니다.");
        const host = add(parent,"div","auto-code");
        // The editor is large, so it loads with the first code step.
        void import("../editor").then(({edit}) => { if (!ended && host.isConnected) { const view = edit(host,step.id + ".ts",step.code ?? "",() => { step.code = view.text(); changed(); }); open.push(view); } });
        const grants = add(parent,"details"); add(grants,"summary","",`허용한 작업 ${step.grants?.length ?? 0}개`);
        for (const o of catalog.operations.filter(o => o.id !== "condition" && o.id !== "transform")) {
            const label = add(add(grants,"div"),"label"), box = input(label,o.title,"",() => undefined,"checkbox");
            box.checked = !!step.grants?.includes(o.id);
            label.append(` ${o.title} (${o.id})${o.effect === "write" ? " · 쓰기" : ""}`);
            box.onchange = () => { step.grants = [...(step.grants ?? []).filter(g => g !== o.id),...(box.checked ? [o.id] : [])]; changed(); };
        }
        add(parent,"p","auto-muted","코드에 전달할 입력");
        named(parent,step.input,from);
        const output = add(parent,"details"); add(output,"summary","","출력 형식(JSON Schema)");
        const note = add(output,"p","auto-problem");
        area(output,"출력 형식",step.output ? JSON.stringify(step.output,null,2) : "",v => {
            try { if (v.trim()) step.output = JSON.parse(v) as Schema; else delete step.output; note.textContent = ""; changed(); } catch { note.textContent = "JSON을 확인하세요. 아직 반영하지 않았습니다."; }
        },5);
    }

    function card(step: StepDefinition, i: number) {
        const box = add(root,"section","auto-card"), head = add(box,"div","auto-head"), info = catalog.operations.find(o => o.id === step.type), from = sources(d,i,catalog);
        add(head,"strong","",`${i + 1}. ${step.type === "code" ? "TypeScript 코드" : info?.title ?? step.type}`);
        add(head,"span","auto-muted",step.id);
        const move = (to: number) => { d.steps.splice(to,0,...d.steps.splice(i,1)); redraw(); };
        const up = button(head,"↑",() => move(i - 1)); up.disabled = !i; up.setAttribute("aria-label",step.id + " 위로");
        const down = button(head,"↓",() => move(i + 1)); down.disabled = i === d.steps.length - 1; down.setAttribute("aria-label",step.id + " 아래로");
        button(head,"삭제",() => { d.steps.splice(i,1); redraw(); }).setAttribute("aria-label",step.id + " 삭제");
        for (const p of ports.problems.filter(p => p.step === step.id)) add(box,"p","auto-problem",p.text);
        if (info?.input.description) add(box,"p","auto-muted",info.input.description);
        if (step.type === "code") code(box,step,from);
        else if (info?.input.properties) object(box,info.input,step.input,from,v => { step.input = v; });
        else named(box,step.input,from);
        if (step.type === "condition") { add(box,"p","auto-muted","모두 맞으면 계속하고, 아니면 여기서 끝냅니다."); tests(box,step,from); }
        else { const when = add(box,"details"); add(when,"summary","","이 단계를 실행할 조건"); when.open = !!step.when; tests(when,step,from); }
    }
    function draw() {
        for (const item of open.splice(0)) item.dispose();
        const scroll = root.parentElement?.scrollTop ?? 0;
        root.replaceChildren();
        for (const p of ports.problems.filter(p => !p.step)) add(root,"p","auto-problem",p.text);
        const start = add(root,"section","auto-card");
        add(add(start,"div","auto-head"),"strong","","이벤트");
        trigger(start);
        const when = add(start,"details"); add(when,"summary","","이벤트 조건"); when.open = !!d.when;
        tests(when,d,sources(d,0,catalog));
        d.steps.forEach(card);
        const row = add(root,"div","auto-bar");
        select(row,"단계 추가",[{id:"",label:"단계 추가…"},...catalog.operations.map(o => ({id:o.id,label:o.title})),{id:"code",label:"TypeScript 코드"}],"",type => {
            const base = type.split("/").pop()!.toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/^[^a-z]+/,"") || "step";
            let id = base.slice(0,36);
            for (let n = 2; d.steps.some(s => s.id === id); n++) id = base.slice(0,36) + "-" + n;
            d.steps.push({id,type,input:{},...(type === "code" ? {code:"export default async function (ccc: any) {\n    return {};\n}\n",grants:[]} : {}),...(type === "condition" ? {when:[]} : {})});
            redraw();
        });
        const limit = add(row,"label","","동시 실행 ");
        const count = input(limit,"동시 실행 수",String(d.limit),v => { d.limit = Number(v); changed(); },"number");
        count.min = "1"; count.max = "20";
        const notify = add(row,"label"), box = input(notify,"완료 알림","",() => undefined,"checkbox");
        notify.append(" 완료되면 Inbox에 알림");
        box.checked = !!d.notify;
        box.onchange = () => { if (box.checked) d.notify = true; else delete d.notify; changed(); };
        if (root.parentElement) root.parentElement.scrollTop = scroll;
    }
    draw();
    return {
        show(problems: Problem[]) { ports.problems = problems; draw(); },
        dispose() { ended = true; for (const item of open.splice(0)) item.dispose(); root.replaceChildren(); },
    };
}
