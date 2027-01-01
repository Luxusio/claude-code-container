import { mayBeDone } from "./change";
import { RequestError, type App, type Panel, type PanelEntry, type Scope } from "./contract";
import { button, details, field, h, input, loading, select, setOptions, toggle, isSelect, type Select, bare } from "../ui";
import { restFocus } from "../ui/atoms/rest";
import { setText } from "./dom";
import { failure } from "./failure";
import { createHost, type Host } from "./host";
import { page } from "./page";
import { panels } from "./panels";
import { changeSetting, commandOnly, fields, ranges, tools, type Field, type Name, type Settings, type Value } from "./setting";
import { onTheme, themeChoice, themeKept } from "./theme";
import { changeTheme, themeField, themes } from "./theme-setting";
import "./settings.css";

/** The ccc command knows them, the page cannot start them. Offered only if one is chosen already, so nothing changes unasked. */
const terminalOnly = commandOnly.map(({value,label}) => ({value,label:label + " (ccc 명령에서만 시작, 여기서는 빈 터미널)"}));

const every = {...fields,theme:themeField};
type Any = Name | "theme";

/** Every change applies at once and can be taken back. */
function general(root: HTMLElement, app: App): Panel {
    const inputs = new Map<Name,HTMLInputElement | Select>();
    const message = h("span",{attrs:{role:"status"}}), undo = button("되돌리기",takeBack), trouble = h("div",{class:"ui-stack"});
    undo.hidden = true;
    /** The last change. Several steps of one field, for example with its arrows, are one change. */
    let last: {name: Any; before: Value; now: Value} | undefined, themeTurn = 0;
    let work: Promise<void> = Promise.resolve();
    const heading = () => root.closest(".section-panel")?.querySelector<HTMLElement>("h2") ?? root;
    // What holds until it is repaired. It has lines of its own, because the message only tells of the last change.
    const unkept = h("div",{class:"ui-stack",attrs:{role:"status"}}), problem = h("div",{class:"ui-stack",attrs:{role:"status"}});

    function choice(name: Name, label: string) {
        const control = select(tools,{onchange(value) { void change(name,value); }});
        inputs.set(name,control);
        return field(label,control).root;
    }
    function number(name: keyof typeof ranges, label: string) {
        const range = ranges[name], control = input({type:"number",range:[...range],oninput:() => shown.error()});
        const shown = field(label,control);
        control.required = true;
        control.onchange = () => {
            if (control.checkValidity()) void change(name,control.valueAsNumber);
            else shown.error(range[0] + "부터 " + range[1] + "까지의 정수를 입력하세요. 저장하지 않았습니다.");
        };
        inputs.set(name,control);
        return shown.root;
    }
    function onOff(name: Name, label: string) {
        const control = toggle(label,{onchange(value) { void change(name,value); }});
        inputs.set(name,control.querySelector("input")!);
        return control;
    }
    /** `keep`: a number that is being typed is not taken away (unless it is `forceName`). */
    function fill(s: Settings, keep = true, forceName?: Name) {
        for (const [name,control] of inputs) {
            const value = fields[name].get(s);
            if (isSelect(control)) setOptions(control,[...tools,...terminalOnly.filter(o => o.value === value)],String(value));
            else if (control.type === "checkbox") control.checked = Boolean(value);
            else if (!keep || name === forceName || document.activeElement !== control) {
                control.value = String(value);
                control.dispatchEvent(new Event("input"));
            }
        }
    }
    function say(text: string, back = false) {
        setText(message,text);
        undo.hidden = !back;
    }
    const applied = (name: Any) => name === "theme" && !themeKept() ? "적용했습니다. " : "저장했습니다. ";
    const changed = ({name,before,now}: NonNullable<typeof last>) => {
        const of: Field = every[name];
        return applied(name) + of.label + ": " + of.say(before) + " → " + of.say(now);
    };
    /** Remembers what a change can be taken back to, and says what happened. */
    function done(name: Any, before: Value, value: Value, back: boolean, previous: typeof last) {
        const of: Field = every[name];
        const first = !back && previous?.name === name ? previous.before : before;
        last = back || first === value ? undefined : {name,before:first,now:value};
        const same = (back ? "되돌렸습니다. " : applied(name)) + of.label + ": " + of.say(value);
        say(last ? changed(last) : same,!!last);
    }
    async function save(name: Name, value: Value, back = false, startedTheme = themeTurn) {
        const previous = last;
        try {
            const {before,saved} = await changeSetting(app,name,value);
            if (back || !waiting) fill(saved,true,back ? name : undefined);
            const inTrouble = trouble.contains(document.activeElement);
            trouble.replaceChildren();
            if (inTrouble) restFocus(heading());
            if (themeTurn === startedTheme) done(name,before,value,back,previous);
            void page().store.loadOptions().catch(() => undefined);
        } catch (error) {
            // What is shown must be what is stored, without clobbering another focused input unless controls become inert.
            const stored = await app.request<Settings>("pageSettings").catch(() => undefined);
            const inTrouble = trouble.contains(document.activeElement), inControls = controls.contains(document.activeElement);
            if (stored) {
                fill(stored,!stored.problem,name);
                setText(problem,stored.problem ?? "");
                controls.inert = !!stored.problem;
                if (stored.problem && last?.name !== "theme") last = undefined;
            }
            // The theme is not kept by the server, so its last change still counts. The notice says that nobody knows.
            if (themeTurn === startedTheme && last?.name !== "theme") {
                last = undefined;
                say(mayBeDone(error) ? "" : "저장하지 못했습니다.");
            }
            const alreadyShown = !!stored?.problem && error instanceof RequestError && error.code === "not-readable";
            trouble.replaceChildren(alreadyShown ? "" : (failure(app,error,{check:() => queue(load)}) ?? ""));
            if (inTrouble || (stored?.problem && inControls)) restFocus(heading());
        }
    }
    const look = select(themes,{value:themeChoice(),onchange:value => setTheme(value)});
    look.name = "theme";
    /** Needs no server, so it waits for none. */
    function setTheme(value: Value, back = false) {
        themeTurn++;
        const previous = last, before = changeTheme(value);
        done("theme",before,value,back,previous);
    }
    const showKept = () => setText(unkept,themeKept() ? "" : "브라우저가 저장을 막아 고른 화면 테마는 이 화면을 닫을 때까지만 적용됩니다.");
    showKept();
    // Also from another tab. The change that was made here is then no longer the last one.
    const offTheme = onTheme(() => {
        const now = themeChoice(), changed = look.value !== now;
        look.value = now;
        showKept();
        if (last?.name !== "theme" || last.now === now) return;
        if (changed) themeTurn++;
        last = undefined;
        say("");
    });
    /** One write at a time, in the order of the user. */
    let waiting = 0, busy = 0;
    function queue(run: () => Promise<void>) {
        waiting++;
        work = work.then(async () => {
            waiting--;
            busy++;
            try { return await run(); }
            finally { busy--; }
        });
        return work;
    }
    const change = (name: Name, value: Value) => { const startedTheme = themeTurn; return queue(() => save(name,value,false,startedTheme)); };
    /** The last change can be taken back as long as it is still the stored value. */
    async function load() {
        const startedTheme = themeTurn;
        try {
            const stored = await app.request<Settings>("pageSettings");
            fill(stored);
            controls.hidden = false;
            const asked = trouble.contains(document.activeElement), inControls = controls.contains(document.activeElement);
            first.remove();
            // The file cannot be written either until the user repairs it.
            setText(problem,stored.problem ?? "");
            controls.inert = !!stored.problem;
            trouble.replaceChildren();
            if (asked || (stored.problem && inControls)) restFocus(heading());
            if (stored.problem && last?.name !== "theme") last = undefined;
            if (last && every[last.name].get(stored) !== last.now) last = undefined;
            if (themeTurn === startedTheme || last) say(last ? changed(last) : "",!!last);
        } catch (error) {
            const lostFocus = controls.contains(document.activeElement) || trouble.contains(document.activeElement);
            first.remove();
            controls.inert = true;
            // The theme is not kept by the server, so its last change still counts.
            if (themeTurn === startedTheme && last?.name !== "theme") say("");
            trouble.replaceChildren(failure(app,error) ?? "",button("다시 읽기",() => queue(load)));
            if (lostFocus) restFocus(heading());
        }
    }
    function takeBack() {
        if (!last) return;
        const {name,before} = last;
        if (name === "theme") {
            look.focus();
            setTheme(before,true);
            return;
        }
        const target = inputs.get(name), inside = target?.closest("details");
        (inside && !inside.open ? inside.querySelector<HTMLElement>("summary") : target)?.focus();
        const startedTheme = themeTurn;
        void queue(() => save(name,before,true,startedTheme));
    }
    const first = loading(undefined,"form"), controls = h("div",{class:"controls",hidden:true},choice("tool","새 세션에서 쓸 도구"),
        onOff("names","첫 입력으로 세션 이름 붙이기"),onOff("restore","다시 시작하면 열려 있던 세션 되살리기"),onOff("terminal","터미널에서 연 ccc 세션을 여기에서도 보고 입력하기"),onOff("commit","AI에게 일을 한 단계 마칠 때마다 변경을 저장하라고 하기 (이 컴퓨터에만)"),
        details("고급",[h("div",{class:"controls"},onOff("showRead","확인한 알림도 목록에 표시"),number("warning","남은 사용량이 이보다 적으면 알림 (%)"),
            number("seconds","목록을 새로 읽는 간격 (초)"))]));
    root.append(h("div",{class:"general"},h("p",{class:"ui-quiet"},"바꾸면 바로 저장됩니다."),
        h("div",{class:"controls"},field(themeField.label,look,{hint:"이 브라우저에만 저장됩니다."}).root),unkept,
        first,problem,controls,h("div",{class:"saved"},message,undo),trouble));
    let known!: () => void, shown = false;
    const ready = new Promise<void>(done => { known = done; });
    const offSettings = app.onEvents(["settings.changed"],() => { if (shown && !waiting && !busy) void queue(load); });
    return {ready,setVisible(visible) { const was = shown; shown = visible; if (visible && !was) void queue(load).then(known); },dispose() { shown = false; offTheme(); offSettings(); }};
}

/** Account and settings. Each section is a panel of its area and is loaded when it is opened. */
export function mount(root: HTMLElement, app: App, scope: Scope, takeAsked?: () => boolean): Panel {
    const sections = [{id:"general",title:"일반",load:async () => ({mount:general})} as Pick<PanelEntry,"id" | "title" | "load" | "advanced">,...panels.filter(p => p.entry === "settings")];
    const hosts = new Map<string,{root: HTMLElement; host: Host}>();
    const buttons = sections.map(s => bare({data:{section:s.id},onclick:() => store.show({page:s.id === "general" ? "settings" : s.id})},s.title));
    const rare = details("고급",buttons.filter((_,i) => sections[i].advanced));
    const nav = h("nav",{class:"sections",ariaLabel:"설정 구역"},...buttons.filter((_,i) => !sections[i].advanced),rare), stage = h("div",{class:"section"});
    root.append(h("div",{class:"settings"},nav,stage));
    let chosen = "general", visible = false, askedScope = false;
    takeAsked?.();
    const {store} = page();
    function draw() {
        const view = store.view();
        if (!("page" in view)) return;
        chosen = sections.some(s => s.id === view.page) ? view.page : "general";
        for (const own of buttons) own.setAttribute("aria-pressed",String(own.dataset.section === chosen));
        if (sections.find(s => s.id === chosen)!.advanced) rare.open = true;
        if (!hosts.has(chosen)) {
            const entry = sections.find(s => s.id === chosen)!, place = h("div",{});
            const element = h("div",{class:"section-panel"},h("h2",{},entry.title),place);
            stage.append(element);
            hosts.set(chosen,{root:element,host:createHost(entry,place,app,scope)});
        }
        for (const [id,part] of hosts) {
            part.root.hidden = id !== chosen;
            if (id === chosen) {
                part.host.setScope(scope,askedScope);
                askedScope = false;
            }
            part.host.setVisible(visible && id === chosen);
        }
    }
    const off = store.on(() => { if (visible) draw(); });
    return {
        /** Of the section that is shown next, for example the project whose environment the user wants to see. */
        setScope(next) {
            if (takeAsked?.()) askedScope = true;
            scope = next;
            if (visible) draw();
        },
        setVisible(next) { visible = next; if (next) draw(); else for (const {host} of hosts.values()) host.setVisible(false); },
        dirty: () => [...hosts.values()].some(({host}) => host.dirty()),
        dispose() { off(); for (const {host} of hosts.values()) host.dispose(); },
    };
}
