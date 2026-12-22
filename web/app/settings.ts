import type { App, Panel, Scope } from "./contract";
import { choices } from "./dialogs";
import { h } from "./dom";
import { createHost, type Host } from "./host";
import { page } from "./page";
import { panels } from "./panels";
import "./settings.css";

interface Settings { version: 1; defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number}; problem?: string }
const tools = [{value:"claude",label:"Claude"},{value:"codex",label:"Codex"},{value:"agy",label:"Antigravity"}];
/** The ccc command knows it, the page cannot start it. Shown only if it is chosen already, so nothing changes unasked. */
const opencode = h("option",{value:"opencode"},"OpenCode (터미널 전용, 웹에서는 Shell)");

function general(root: HTMLElement, app: App): Panel {
    let saved: Settings | undefined, preview: {current: Settings; incoming: Settings} | undefined;
    const tool = choices(tools), showRead = h("input",{type:"checkbox"});
    const seconds = h("input",{type:"number",min:"3",max:"300",required:true}), warning = h("input",{type:"number",min:"0",max:"100",required:true});
    const message = h("p",{class:"hint"}), diff = h("div",{class:"diff"});
    message.setAttribute("role","status");
    const row = (label: string, input: HTMLElement) => h("label",{class:"setting"},label,input);
    const button = (label: string, run: () => void | Promise<void>, primary = false) => h("button",{type:"button",class:primary ? "primary" : "plain",onclick:() => void run()},label);
    const changes = h("section",{hidden:true},h("h2",{},"변경 내용"),diff,h("div",{class:"line"},button("적용",apply,true),button("취소",() => { if (saved) fill(saved); reset(); })));
    const controls = h("fieldset",{disabled:true},row("기본 도구",tool),row("Inbox에서 확인한 알림도 표시",showRead),row("프로젝트·세션 목록 갱신 주기 (초)",seconds),row("잔여 사용량 경고 기준 (%)",warning),
        h("div",{class:"line"},button("변경 검토",() => { if (seconds.reportValidity() && warning.reportValidity()) return review(); },true)),changes);
    root.append(h("div",{class:"general"},h("h2",{},"기본 설정"),h("p",{class:"quiet"},"이 컴퓨터에서 사용하는 CCC 설정입니다. 기본 도구는 새 세션부터 적용됩니다."),controls,message,
        h("p",{class:"quiet"},"대시보드와 화면 배치까지 파일로 옮기려면 설정 파일을 여세요."),h("div",{class:"line"},button("설정 파일",() => page().store.show({page:"settings-file"})))));

    const entered = (): Settings => ({version:1,defaultTool:tool.value,inbox:{showRead:showRead.checked,refreshSeconds:seconds.valueAsNumber},usage:{warningPercent:warning.valueAsNumber}});
    /** With `was`, a field that no longer shows that value was changed by the user and is left alone. */
    function fill(s: Settings, was?: Settings) {
        const now = entered(), known = [s,saved].some(v => v?.defaultTool === "opencode");
        if (known !== tool.contains(opencode)) { if (known) tool.append(opencode); else opencode.remove(); }
        if (!was || now.defaultTool === was.defaultTool) tool.value = s.defaultTool;
        if (!was || now.inbox.showRead === was.inbox.showRead) showRead.checked = s.inbox.showRead;
        if (!was || now.inbox.refreshSeconds === was.inbox.refreshSeconds) seconds.value = String(s.inbox.refreshSeconds);
        if (!was || now.usage.warningPercent === was.usage.warningPercent) warning.value = String(s.usage.warningPercent);
    }
    function reset(text = "") { preview = undefined; changes.hidden = true; message.textContent = text; }
    controls.oninput = () => reset();
    /** Another window or an imported file may have changed the settings. Only what the user entered here stays. */
    async function load() {
        try {
            const next = await app.request<Settings>("pageSettings");
            if (preview && JSON.stringify(next) === JSON.stringify(saved)) return true;
            const outdated = Boolean(preview);
            const before = saved; saved = next; fill(next,before);
            // The file cannot be written either until the user repairs it.
            controls.disabled = next.problem !== undefined;
            if (next.problem) {
                reset(next.problem);
                return false;
            }
            reset(outdated ? "그 사이 설정이 바뀌었습니다. 변경을 다시 검토하세요." : "");
            return true;
        }
        catch (error) { reset("설정을 읽지 못했습니다. " + (error as Error).message); return false; }
    }
    async function review() {
        reset();
        if (!await load()) return;
        try {
            preview = await app.request<{current: Settings; incoming: Settings}>("pageSettingsPreview",{candidate:entered()});
            const {current:a,incoming:b} = preview, shown = (v: boolean) => v ? "표시" : "숨김";
            saved = a;
            fill(b);
            const lines: [string,string,string][] = [["기본 도구",a.defaultTool,b.defaultTool],["확인한 알림",shown(a.inbox.showRead),shown(b.inbox.showRead)],
                ["목록 갱신 주기",a.inbox.refreshSeconds + "초",b.inbox.refreshSeconds + "초"],["잔여량 경고",a.usage.warningPercent + "%",b.usage.warningPercent + "%"]];
            diff.replaceChildren(...lines.filter(([,x,y]) => x !== y).map(([label,x,y]) => h("div",{class:"setting"},h("span",{},label),h("b",{},x + " → " + y))));
            if (diff.childElementCount) changes.hidden = false; else reset("저장된 설정과 같습니다.");
        } catch { reset("설정 값이 올바르지 않습니다."); }
    }
    async function apply() {
        if (!preview) return;
        const {incoming,current} = preview;
        try { saved = await app.request<Settings>("pageSettingsApply",{candidate:incoming,expected:current}); fill(saved); reset("설정을 적용했습니다."); void page().store.loadOptions().catch(() => undefined); }
        catch (error) { reset((error as {code?: string}).code === "changed" ? "그 사이 설정이 바뀌었습니다. 변경 검토로 최신 값과 비교하세요." : (error as Error).message); }
    }
    return {setVisible(visible) { if (visible) void load(); },dispose() {}};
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
