import type { App, Panel, Scope } from "./contract";
import { choices } from "./dialogs";
import { h, setText } from "./dom";
import { createHost, type Host } from "./host";
import { page } from "./page";
import { panels } from "./panels";
import { changeSetting, fields, tools, type Field, type Name, type Settings, type Value } from "./setting";
import { onTheme, themeChoice } from "./theme";
import { changeTheme, themeField, themes } from "./theme-setting";
import "./settings.css";

/** The ccc command knows it, the page cannot start it. Shown only if it is chosen already, so nothing changes unasked. */
const opencode = h("option",{value:"opencode"},"OpenCode (터미널 전용, 웹에서는 Shell)");

const every = {...fields,theme:themeField};
type Any = Name | "theme";

/** Every change applies at once and can be taken back. */
function general(root: HTMLElement, app: App): Panel {
    const inputs = {theme:choices(themes),tool:choices(tools),showRead:h("input",{type:"checkbox"}),
        seconds:h("input",{type:"number",min:"3",max:"300",required:true}),warning:h("input",{type:"number",min:"0",max:"100",required:true})};
    const message = h("span",{}), undo = h("button",{type:"button",class:"plain",hidden:true},"되돌리기");
    message.setAttribute("role","status");
    /** The last change. Several steps of one field, for example with its arrows, are one change. */
    let last: {name: Any; before: Value; now: Value} | undefined;
    let work: Promise<void> = Promise.resolve();
    /** Why the file of the settings cannot be used. */
    let problem = "";

    const entered = (name: Name): Value => name === "tool" ? inputs.tool.value : name === "showRead" ? inputs.showRead.checked : inputs[name].valueAsNumber;
    /** `keep`: a number that is being typed is not taken away. */
    function fill(s: Settings, keep = true) {
        const known = s.defaultTool === "opencode";
        if (known !== inputs.tool.contains(opencode)) { if (known) inputs.tool.append(opencode); else opencode.remove(); }
        inputs.tool.value = s.defaultTool;
        inputs.showRead.checked = s.inbox.showRead;
        if (!keep || document.activeElement !== inputs.seconds) inputs.seconds.value = String(s.inbox.refreshSeconds);
        if (!keep || document.activeElement !== inputs.warning) inputs.warning.value = String(s.usage.warningPercent);
    }
    function say(text: string, back = false) {
        setText(message,[text,problem].filter(Boolean).join(" "));
        undo.hidden = !back;
    }
    const changed = ({name,before,now}: NonNullable<typeof last>) => {
        const field: Field = every[name];
        return "저장했습니다. " + field.label + ": " + field.say(before) + " → " + field.say(now);
    };
    /** Remembers what a change can be taken back to, and says what happened. */
    function done(name: Any, before: Value, value: Value, back: boolean, previous: typeof last, more = "") {
        const field: Field = every[name], first = !back && previous?.name === name ? previous.before : before;
        last = back || first === value ? undefined : {name,before:first,now:value};
        const same = (back ? "되돌렸습니다. " : "저장했습니다. ") + field.label + ": " + field.say(value);
        say((last ? changed(last) : same) + more,!!last);
    }
    async function save(name: Name, value: Value, back = false) {
        const previous = last;
        try {
            const {before,saved} = await changeSetting(app,name,value);
            if (back || !waiting) fill(saved,!back);
            done(name,before,value,back,previous);
            void page().store.loadOptions().catch(() => undefined);
        } catch (error) {
            say("저장하지 못했습니다. " + (error as Error).message);
            await load(false);
        }
    }
    /** Needs no server, so it waits for none. */
    function setTheme(value: Value, back = false) {
        const previous = last, {before,kept} = changeTheme(value);
        done("theme",before,value,back,previous,kept ? "" : ". 브라우저가 저장을 막아 이 화면을 닫을 때까지만 적용됩니다.");
    }
    // Also from another tab. The change that was made here is then no longer the last one.
    const offTheme = onTheme(() => {
        inputs.theme.value = themeChoice();
        if (last?.name !== "theme" || last.now === themeChoice()) return;
        last = undefined;
        say("");
    });
    /** One write at a time, in the order of the user. */
    let waiting = 0;
    function queue(run: () => Promise<void>) {
        waiting++;
        work = work.then(() => { waiting--; return run(); });
    }
    /** `shown`: the page came into view again. The last change can be taken back as long as it is still the stored value. */
    async function load(shown = true) {
        try {
            const stored = await app.request<Settings>("pageSettings");
            fill(stored,shown);
            // The file cannot be written either until the user repairs it.
            problem = stored.problem ?? "";
            controls.disabled = !!problem;
            if (problem && last?.name !== "theme") last = undefined;
            if (!shown && !problem) return;
            if (last && every[last.name].get(stored) !== last.now) last = undefined;
            say(last ? changed(last) : "",!!last);
        } catch (error) { say("설정을 읽지 못했습니다. " + (error as Error).message); }
    }
    undo.onclick = () => {
        const change = last;
        if (!change) return;
        inputs[change.name].focus();
        const {name,before} = change;
        if (name === "theme") setTheme(before,true);
        else queue(() => save(name,before,true));
    };
    inputs.theme.name = "theme";
    inputs.theme.value = themeChoice();
    inputs.theme.onchange = () => setTheme(inputs.theme.value);
    const row = (label: string, name: Name) => {
        const input = inputs[name];
        input.addEventListener("change",() => {
            if (!input.reportValidity()) return;
            const value = entered(name);
            queue(() => save(name,value));
        });
        return h("label",{class:"setting"},label,input);
    };
    const controls = h("fieldset",{disabled:true},row("기본 도구","tool"),row("Inbox에서 확인한 알림도 표시","showRead"),
        row("프로젝트·세션 목록 갱신 주기 (초)","seconds"),row("잔여 사용량 경고 기준 (%)","warning"));
    root.append(h("div",{class:"general"},h("h2",{},"기본 설정"),h("p",{class:"quiet"},"바꾸면 바로 적용됩니다. 기본 도구는 새 세션부터 적용됩니다."),
        h("label",{class:"setting"},h("span",{},"화면 테마 ",h("small",{},"이 브라우저에만 저장됩니다.")),inputs.theme),controls,h("div",{class:"line saved"},message,undo),h("p",{class:"quiet"},"대시보드와 화면 배치까지 파일로 옮기려면 설정 파일을 여세요."),
        h("div",{class:"line"},h("button",{type:"button",class:"plain",onclick:() => page().store.show({page:"settings-file"})},"설정 파일"))));
    return {setVisible(visible) { if (visible) queue(load); },dispose:offTheme};
}

/** Account and settings. Each section is a panel of its area and is loaded when it is opened. */
export function mount(root: HTMLElement, app: App, scope: Scope): Panel {
    const sections = [{id:"general",title:"기본 설정",load:async () => ({mount:general})},...panels.filter(p => p.entry === "settings")];
    const hosts = new Map<string,{root: HTMLElement; host: Host; told: Scope}>();
    const buttons = sections.map(s => h("button",{type:"button",data:{section:s.id},onclick:() => store.show({page:s.id === "general" ? "settings" : s.id})},s.title));
    const nav = h("nav",{class:"sections",ariaLabel:"설정 구역"},...buttons), stage = h("div",{class:"section"});
    root.append(h("div",{class:"settings"},nav,stage));
    let chosen = "general", visible = false;
    const {store} = page();
    function draw() {
        const view = store.view();
        if (!("page" in view)) return;
        chosen = sections.some(s => s.id === view.page) ? view.page : "general";
        for (const button of buttons) button.setAttribute("aria-pressed",String(button.dataset.section === chosen));
        if (!hosts.has(chosen)) {
            const element = h("div",{class:"section-panel"});
            stage.append(element);
            hosts.set(chosen,{root:element,host:createHost(sections.find(s => s.id === chosen)!,element,app,scope),told:scope});
        }
        for (const [id,part] of hosts) {
            part.root.hidden = id !== chosen;
            if (id === chosen) { part.host.setScope(scope,part.told !== scope); part.told = scope; }
            part.host.setVisible(visible && id === chosen);
        }
    }
    const off = store.on(() => { if (visible) draw(); });
    return {
        /** Of the section that is shown next, for example the project whose environment the user wants to see. */
        setScope(next) { scope = next; },
        setVisible(next) { visible = next; if (next) draw(); else for (const {host} of hosts.values()) host.setVisible(false); },
        dirty: () => [...hosts.values()].some(({host}) => host.dirty()),
        dispose() { off(); for (const {host} of hosts.values()) host.dispose(); },
    };
}
