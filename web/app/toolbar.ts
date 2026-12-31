import type { Changed } from "../git/count";
import type { PanelEntry } from "./contract";
import { button, h, setButton, type MenuItem, setTip } from "../ui";
import { closePopoverSilently, onDismiss } from "../ui/molecules/float";
import { setText } from "./dom";
import { moveFocus } from "./keys";

/** Always in view, in this order. The other tools are one step away. */
const always = ["git","files","terminal"];

/** The tools of the session screen. Panels of plugins stand with the rarely used ones, so installing some does not crowd the bar. */
export function createToolbar(tools: PanelEntry[], actions: {open(id: string): void; reset(): void; /** What can be done with the session or the project that is open. */ session(): MenuItem[]; /** Identifies the current project/session target so stale menu items cannot run after a switch. */ target?(): string}) {
    function make(name: string, label: string, run?: () => void, data: Record<string,string> = {}) {
        const made = button(label,run,{icon:name,kind:"quiet",data});
        made.classList.add("tool");
        setTip(made,label);
        return made;
    }
    const toolOf = (tool: PanelEntry, run: () => void) => make(tool.id,tool.title,run,{tool:tool.id});
    const buttons = new Map<string,HTMLButtonElement>();
    const menu = h("div",{id:"more",popover:"auto",ariaLabel:"다른 도구"}), external = h("div",{}), own = h("div",{}), ending = h("div",{});
    let turn = 0, stopDismiss: (() => void) | undefined;
    let pendingRelated: boolean | undefined, pendingPlugins: PanelEntry[] | undefined;
    function applyDeferred() {
        if (pendingRelated !== undefined) {
            const some = pendingRelated;
            pendingRelated = undefined;
            if (graph && (graph.parentElement === root) !== some) {
                if (some) more.before(graph); else own.after(graph);
                press();
            }
        }
        if (pendingPlugins !== undefined) {
            const entries = pendingPlugins;
            pendingPlugins = undefined;
            external.replaceChildren(...entries.map(p => make("plugin",p.title,pick(() => actions.open(p.id)),{plugin:p.id})));
            press();
        }
    }
    function close() {
        turn++;
        stopDismiss?.();
        stopDismiss = undefined;
        closePopoverSilently(menu);
    }
    const pick = (run: () => void) => () => { if (root.hidden) return; if (menu.matches(":popover-open")) menu.hidePopover(); run(); };
    for (const id of always) {
        const tool = tools.find(t => t.id === id);
        if (tool) buttons.set(id,toolOf(tool,() => actions.open(id)));
    }
    const shown = [...buttons.values()];
    const rare = tools.filter(t => !always.includes(t.id)).map(tool => {
        const made = toolOf(tool,pick(() => actions.open(tool.id)));
        buttons.set(tool.id,made);
        return made;
    });
    menu.append(own,...rare,external,h("hr",{}),make("layout","배치 초기화",pick(actions.reset),{action:"layout"}),ending);
    /** Asked for anew each time, and never changed while the menu is open. */
    function drawSession() {
        const opened = ++turn, openedTarget = actions.target?.() ?? "";
        const items = actions.session(), made = (some: MenuItem[]) => some.map(item => {
            const entry = button(item.label,pick(() => {
                if (opened !== turn || (actions.target?.() ?? "") !== openedTarget) return;
                void item.run();
            }),{kind:"quiet",blocked:item.blocked,data:item.data});
            entry.classList.toggle("ends",!!item.danger);
            setTip(entry,item.title);
            return entry;
        });
        const calm = made(items.filter(i => !i.danger)), last = made(items.filter(i => i.danger));
        own.replaceChildren(...calm,...(calm.length ? [h("hr",{})] : []));
        ending.replaceChildren(...(last.length ? [h("hr",{}),...last] : []));
    }
    menu.addEventListener("beforetoggle",event => { if ((event as ToggleEvent).newState === "open") drawSession(); });
    menu.addEventListener("keydown",event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (menu.matches(":popover-open")) menu.hidePopover();
            if (more.isConnected && more.checkVisibility?.() !== false) {
                if (document.activeElement !== more) more.focus({preventScroll:true});
            } else event.preventDefault();
            return;
        }
        moveFocus(event,[...menu.querySelectorAll("button")]);
    });
    menu.addEventListener("toggle",event => {
        if ((event as ToggleEvent).newState !== "open") {
            if (menu.matches(":popover-open")) return;
            stopDismiss?.();
            stopDismiss = undefined;
            applyDeferred();
            return;
        }
        stopDismiss?.();
        stopDismiss = onDismiss(close);
        menu.querySelector("button")?.focus();
    });
    const more = make("more","더보기",undefined,{action:"more"});
    more.classList.add("bare");
    more.popoverTargetElement = menu;
    const changes = h("span",{class:"count",ariaHidden:"true",hidden:true}), git = buttons.get("git"), messages = buttons.get("messages"), graph = buttons.get("graph");
    git?.append(changes);
    const root = h("nav",{class:"tools",ariaLabel:"세션 도구",hidden:true},...shown,more,menu);

    let front = "";
    function press() {
        for (const [id,own] of buttons) own.setAttribute("aria-pressed",String(id === front));
        for (const other of external.querySelectorAll("button")) other.setAttribute("aria-pressed",String(other.dataset.plugin === front));
        more.setAttribute("aria-pressed",String(!!front && menu.querySelector("[aria-pressed=true]") !== null));
    }
    return {
        root,
        close,
        /** `id`: the panel that is in front now. */
        front(id: string) { front = id; press(); },
        /** A shell belongs to a session, so there is none beside the overview of a project. */
        session(chosen: boolean) {
            const terminal = buttons.get("terminal");
            if (!terminal) return;
            setButton(terminal,{blocked:chosen ? "" : "터미널은 스레드 안에서 열립니다. 스레드의 ⋯ 메뉴에서 ‘터미널로 보기’를 누르세요."});
        },
        /** The relations stand beside the usual tools as long as there are some, else with the rarely used ones. */
        related(some: boolean) {
            if (!graph) return;
            if (menu.matches(":popover-open")) { pendingRelated = some; return; }
            pendingRelated = undefined;
            if ((graph.parentElement === root) === some) return;
            if (some) more.before(graph); else own.after(graph);
            press();
        },
        /** Whether the tool can be opened now. The command list offers the same. */
        offers: (id: string) => buttons.get(id)?.ariaDisabled !== "true" && !buttons.get(id)?.hidden,
        plugins(entries: PanelEntry[]) {
            if (menu.matches(":popover-open")) { pendingPlugins = entries; return; }
            pendingPlugins = undefined;
            external.replaceChildren(...entries.map(p => make("plugin",p.title,pick(() => actions.open(p.id)),{plugin:p.id})));
            press();
        },
        /** "failed": the number could not be read. It must not look like no changes. Without a repository the panel offers to begin with one. */
        changes(count: Changed, cut: boolean) {
            const failed = count === "failed", number = typeof count === "number" ? count : undefined;
            const text = number + (cut ? "+" : "");
            changes.hidden = !number && !failed;
            setText(changes,failed ? "?" : number && number > 99 ? "99+" : number ? text : "");
            if (!git) return;
            const words = count === "none" ? "변경: 아직 기록하지 않는 폴더입니다" : failed ? "변경: 바뀐 파일 수를 읽지 못했습니다" : number ? "변경: 바뀐 파일 " + text + "개" : "변경";
            setTip(git,words);
            git.ariaLabel = words;
        },
        /** A mark on the message panel, and on the button that hides it. */
        news(some: boolean) {
            for (const own of [more,messages]) own?.classList.toggle("news",some);
            const words = some ? "더보기: 새 메시지가 있습니다" : "더보기";
            setTip(more,words);
            more.ariaLabel = words;
        },
    };
}
export type Toolbar = ReturnType<typeof createToolbar>;
