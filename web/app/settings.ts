import type { App, Panel, Scope } from "./contract";
import { choices } from "./dialogs";
import { h } from "./dom";
import { createHost, type Host } from "./host";
import { page } from "./page";
import { panels } from "./panels";
import "./settings.css";

interface Settings { version: 1; defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number} }
const tools = [{value:"claude",label:"Claude"},{value:"codex",label:"Codex"},{value:"agy",label:"Antigravity"}];
/** The ccc command knows it, the page cannot start it. Shown only if it is chosen already, so nothing changes unasked. */
const opencode = h("option",{value:"opencode"},"OpenCode (터미널 전용, 웹에서는 Shell)");

function general(root: HTMLElement, app: App): Panel {
    let saved: Settings | undefined, preview: {current: Settings; incoming: Settings} | undefined;
    const tool = choices(tools), showRead = h("input",{type:"checkbox"});
    const seconds = h("input",{type:"number",min:"3",max:"300",required:true}), warning = h("input",{type:"number",min:"0",max:"100",required:true});
    const file = h("input",{type:"file",accept:".json,application/json",hidden:true});
    const message = h("p",{class:"hint"}), diff = h("div",{class:"diff"});
    message.setAttribute("role","status");
    const row = (label: string, input: HTMLElement) => h("label",{class:"setting"},label,input);
    const button = (label: string, run: () => void | Promise<void>, primary = false) => h("button",{type:"button",class:primary ? "primary" : "plain",onclick:() => void run()},label);
    const changes = h("section",{hidden:true},h("h2",{},"변경 내용"),diff,h("div",{class:"line"},button("적용",apply,true),button("취소",() => { if (saved) fill(saved); reset(); })));
    const controls = h("fieldset",{disabled:true},row("기본 도구",tool),row("Inbox에서 확인한 알림도 표시",showRead),row("프로젝트·세션 목록 갱신 주기 (초)",seconds),row("잔여 사용량 경고 기준 (%)",warning),
        h("div",{class:"line"},button("변경 검토",() => { if (seconds.reportValidity() && warning.reportValidity()) return review(entered()); },true),
            button("파일 가져오기",() => file.click()),button("파일 내보내기",download)),file,changes);
    root.append(h("div",{class:"general"},h("h2",{},"기본 설정"),h("p",{class:"quiet"},"이 컴퓨터에서 사용하는 CCC 설정입니다. 기본 도구는 새 세션부터 적용됩니다. 내보낸 파일에는 아래 네 가지만 들어갑니다."),controls,message));

    const entered = (): Settings => ({version:1,defaultTool:tool.value,inbox:{showRead:showRead.checked,refreshSeconds:seconds.valueAsNumber},usage:{warningPercent:warning.valueAsNumber}});
    function fill(s: Settings) { if (s.defaultTool === "opencode") tool.append(opencode); else opencode.remove(); tool.value = s.defaultTool; showRead.checked = s.inbox.showRead; seconds.value = String(s.inbox.refreshSeconds); warning.value = String(s.usage.warningPercent); }
    function reset(text = "") { preview = undefined; changes.hidden = true; message.textContent = text; }
    controls.oninput = event => { if (event.target !== file) reset(); };
    async function load() {
        try { saved = await app.request<Settings>("pageSettings"); fill(saved); controls.disabled = false; reset(); }
        catch (error) { reset("설정을 읽지 못했습니다. " + (error as Error).message); }
    }
    async function review(candidate: unknown) {
        reset();
        try {
            preview = await app.request<{current: Settings; incoming: Settings}>("pageSettingsPreview",{candidate});
            const {current:a,incoming:b} = preview, shown = (v: boolean) => v ? "표시" : "숨김";
            saved = a;
            fill(b);
            const lines: [string,string,string][] = [["기본 도구",a.defaultTool,b.defaultTool],["확인한 알림",shown(a.inbox.showRead),shown(b.inbox.showRead)],
                ["목록 갱신 주기",a.inbox.refreshSeconds + "초",b.inbox.refreshSeconds + "초"],["잔여량 경고",a.usage.warningPercent + "%",b.usage.warningPercent + "%"]];
            diff.replaceChildren(...lines.filter(([,x,y]) => x !== y).map(([label,x,y]) => h("div",{class:"setting"},h("span",{},label),h("b",{},x + " → " + y))));
            if (diff.childElementCount) changes.hidden = false; else reset("저장된 설정과 같습니다.");
        } catch { reset("설정 형식이나 값이 올바르지 않습니다. 파일을 확인하세요."); }
    }
    async function apply() {
        if (!preview) return;
        const {incoming,current} = preview;
        try { saved = await app.request<Settings>("pageSettingsApply",{candidate:incoming,expected:current}); fill(saved); reset("설정을 적용했습니다."); void page().store.loadOptions().catch(() => undefined); }
        catch (error) { reset((error as {code?: string}).code === "changed" ? "그 사이 설정이 바뀌었습니다. 변경 검토로 최신 값과 비교하세요." : (error as Error).message); }
    }
    async function download() {
        try {
            const url = URL.createObjectURL(new Blob([JSON.stringify(await app.request("pageSettings"),null,2)],{type:"application/json"}));
            h("a",{href:url,download:"ccc-settings.json"}).click();
            setTimeout(() => URL.revokeObjectURL(url),1000);
        } catch (error) { reset("내보내지 못했습니다. " + (error as Error).message); }
    }
    file.onchange = async () => {
        const chosen = file.files?.[0];
        file.value = "";
        if (!chosen) return;
        if (chosen.size > 32768) return reset("32 KB 이하의 JSON 파일을 선택하세요.");
        try { await review(JSON.parse(await chosen.text())); }
        catch { reset("JSON 파일을 읽을 수 없습니다."); }
    };
    return {setVisible(visible) { if (visible && !saved) void load(); },dispose() {}};
}

/** Account and settings. Each section is a panel of its area and is loaded when it is opened. */
export function mount(root: HTMLElement, app: App, scope: Scope): Panel {
    const sections = [{id:"general",title:"기본 설정",load:async () => ({mount:general})},...panels.filter(p => p.entry === "settings")];
    const hosts = new Map<string,{root: HTMLElement; host: Host}>();
    const nav = h("nav",{class:"sections",ariaLabel:"설정 구역"}), stage = h("div",{class:"section"});
    root.append(h("div",{class:"settings"},nav,stage));
    let chosen = "general", visible = false;
    const {store} = page();
    function draw() {
        const view = store.view();
        if (!("page" in view)) return;
        chosen = sections.some(s => s.id === view.page) ? view.page : "general";
        nav.replaceChildren(...sections.map(s => {
            const button = h("button",{type:"button",data:{section:s.id},onclick:() => store.show({page:s.id === "general" ? "settings" : s.id})},s.title);
            button.setAttribute("aria-pressed",String(s.id === chosen));
            return button;
        }));
        if (!hosts.has(chosen)) {
            const element = h("div",{class:"section-panel"});
            stage.append(element);
            hosts.set(chosen,{root:element,host:createHost(sections.find(s => s.id === chosen)!,element,app,scope)});
        }
        for (const [id,{root:element,host}] of hosts) { element.hidden = id !== chosen; host.setVisible(visible && id === chosen); }
    }
    const off = store.on(() => { if (visible) draw(); });
    return {
        setVisible(next) { visible = next; if (next) draw(); else for (const {host} of hosts.values()) host.setVisible(false); },
        dirty: () => [...hosts.values()].some(({host}) => host.dirty()),
        dispose() { off(); for (const {host} of hosts.values()) host.dispose(); },
    };
}
