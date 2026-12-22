import type { PanelEntry } from "./contract";
import { h, icon, setText } from "./dom";
import { moveFocus } from "./keys";

/** Always in view, in this order. The other tools are one step away. */
const always = ["git","files","terminal"];

/** The tools of the session screen. Panels of extensions stand with the rarely used ones, so installing some does not crowd the bar. */
export function createToolbar(tools: PanelEntry[], actions: {open(id: string): void; reset(): void}) {
    const make = (tool: PanelEntry, run: () => void) => h("button",{type:"button",class:"tool",title:tool.title,data:{tool:tool.id},onclick:run},
        icon(tool.id),h("span",{class:"label"},tool.title));
    const buttons = new Map<string,HTMLButtonElement>();
    const menu = h("div",{id:"more",popover:"auto",ariaLabel:"다른 도구"}), external = h("div",{});
    const pick = (run: () => void) => () => { menu.hidePopover(); run(); };
    for (const id of always) {
        const tool = tools.find(t => t.id === id);
        if (tool) buttons.set(id,make(tool,() => actions.open(id)));
    }
    const shown = [...buttons.values()];
    const rare = tools.filter(t => !always.includes(t.id)).map(tool => {
        const button = make(tool,pick(() => actions.open(tool.id)));
        buttons.set(tool.id,button);
        return button;
    });
    menu.append(...rare,external,h("hr",{}),h("button",{type:"button",data:{action:"layout"},onclick:pick(actions.reset)},icon("layout"),"배치 초기화"));
    menu.addEventListener("keydown",event => { moveFocus(event,[...menu.querySelectorAll("button")]); });
    menu.addEventListener("toggle",event => { if ((event as ToggleEvent).newState === "open") menu.querySelector("button")?.focus(); });
    const more = h("button",{type:"button",class:"tool",title:"더보기"},icon("more"),h("span",{class:"label"},"더보기"));
    more.popoverTargetElement = menu;
    const changes = h("span",{class:"count",ariaHidden:"true",hidden:true}), git = buttons.get("git"), messages = buttons.get("messages");
    git?.append(changes);
    const root = h("nav",{class:"tools",ariaLabel:"세션 도구",hidden:true},...shown,more,menu);

    let front = "";
    function press() {
        for (const [id,button] of buttons) button.setAttribute("aria-pressed",String(id === front));
        for (const button of external.querySelectorAll("button")) button.setAttribute("aria-pressed",String(button.dataset.extension === front));
        more.setAttribute("aria-pressed",String(!!front && menu.querySelector("[aria-pressed=true]") !== null));
    }
    return {
        root,
        /** `id`: the panel that is in front now. */
        front(id: string) { front = id; press(); },
        /** A shell belongs to a session, so there is none beside the overview of a project. */
        session(chosen: boolean) {
            const terminal = buttons.get("terminal");
            if (!terminal) return;
            terminal.disabled = !chosen;
            terminal.title = chosen ? "터미널" : "터미널: 세션을 먼저 선택하세요";
        },
        /** Whether the tool can be opened now. The command list offers the same. */
        offers: (id: string) => !buttons.get(id)?.disabled,
        extensions(entries: PanelEntry[]) {
            external.replaceChildren(...entries.map(p => h("button",{type:"button",data:{extension:p.id},onclick:pick(() => actions.open(p.id))},
                icon("extension"),p.title)));
            press();
        },
        /** "failed": the number could not be read. It must not look like no changes. */
        changes(count: number | "failed" | undefined, cut: boolean) {
            const failed = count === "failed", number = failed ? undefined : count;
            const text = number + (cut ? "+" : "");
            changes.hidden = !number && !failed;
            setText(changes,failed ? "?" : number && number > 99 ? "99+" : number ? text : "");
            if (!git) return;
            git.title = failed ? "Git: 변경된 파일 수를 읽지 못했습니다" : number ? "Git: 변경된 파일 " + text + "개" : "Git";
            git.ariaLabel = git.title;
        },
        /** A mark on the message panel, and on the button that hides it. */
        news(some: boolean) {
            for (const button of [more,messages]) button?.classList.toggle("news",some);
            more.title = some ? "더보기: 새 메시지가 있습니다" : "더보기";
            more.ariaLabel = more.title;
        },
    };
}
