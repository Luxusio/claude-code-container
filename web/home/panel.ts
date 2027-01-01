import "./panel.css";
import type { App, Panel, PanelEntry, PanelModule } from "../app/contract";
import { keepPut } from "../app/dom";
import { createHost } from "../app/host";
import { load } from "../app/page";
import { mountAssistant } from "../assistant/panel";
import { button } from "../ui/atoms/button";
import { restFocus } from "../ui/atoms/rest";
import { h } from "../ui/element";
import { mount as mountBoard } from "./board";
import { homes as shared } from "./homes";
import { ordered } from "./order";
import { mount as mountTodo } from "./todo";
import { mountWork } from "./work";

export interface HomePart { id: string; title: string; element: HTMLElement }

/** 홈 of a server without automations. The other one is in web/home/tiles.ts. What the user works through stands in the middle, and beside it what else goes on. Each part reads for itself, so one that fails leaves
 *  the others. Another part is one more entry in `parts`: the user can move and hide it like the others. */
export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, scope) => {
    const homes = shared(), count = h("span",{class:"home-count",attrs:{role:"status"}});
    let talking = false, editing = false, disposed = false, editingAbort: AbortController | undefined;
    let board: ReturnType<typeof mountBoard> | undefined, assistant: ReturnType<typeof mountAssistant> | undefined;
    const part = (id: string) => made.find(m => m.id === id)!;
    const none: ReadonlySet<string> = new Set();
    const parts: {id: string; title: string; heading?: HTMLElement; load: PanelEntry["load"]}[] = [
        {id:"assistant",title:"메인 에이전트",load:async () => ({mount(root,app) {
            assistant = mountAssistant(root,app,{open() { talking = true; layout(); root.querySelector<HTMLTextAreaElement>(".talk-write textarea")?.focus(); },back() { talking = false; layout(); }});
            layout();
            return assistant;
        }})},
        {id:"notices",title:"확인 필요",heading:h("header",{},h("h2",{},"확인 필요"),count),
            async load() {
                const {mountNotices} = await import("../inbox/panel");
                return {mount:(root,app) => mountNotices(root,app,{
                    sessions:true,
                    count(number) {
                        count.textContent = number ? String(number) : "";
                        part("notices").element.toggleAttribute("data-none",!number);
                    },
                    left:() => restFocus(side),
                    // The conversation asks this itself, right beside.
                    shows:n => homes.shows(n.project) && !(n.feature === "assistant" && inTalk()),
                    key:() => JSON.stringify([homes.key(),inTalk()]),
                })};
            }},
        {id:"work",title:"진행 중",load:async () => ({mount:(root,app) => mountWork(root,app,() => none)})},
        {id:"todo",title:"내 할 일",load:async () => ({mount:(root,app) => mountTodo(root,app)})},
        {id:"board",title:"내 위젯",load:async () => ({mount:(root,app,scope) => board = mountBoard(root,app,scope,layout)})},
    ];
    const made = parts.map(({id,title,heading,load}) => {
        const place = h("div"), element = h("section",{class:"home-part",data:{part:id}},heading,place);
        return {id,title,element,host:createHost({id:"home-" + id,load},place,app,scope)};
    });
    const foot = h("footer",{},button("지난 알림",() => app.open("inbox"),{kind:"quiet"}));
    const main = h("div",{class:"home-main"}), side = h("div",{class:"home-side"}), page = h("div",{class:"home"},main,side);
    root.replaceChildren(page);

    /** Whether the user sees the conversation and not only the place to write. */
    let inTalk = () => true;
    /** Puts every part where the home wants it. What the user types or scrolls in a part survives, because the part only moves. */
    function layout() {
        if (editing) return;
        const active = document.activeElement, hadFocus = !!active && page.contains(active);
        const settings = homes.settings(), center = settings.main === "work" ? "work" : "assistant";
        const away = center !== "assistant" && settings.hidden.includes("assistant");
        if (away) talking = false;
        const aside = center !== "assistant" && !talking;
        inTalk = () => !aside && !away;
        page.dataset.main = center;
        page.toggleAttribute("data-aside",aside);
        put(main,[part(center).element,...(center === "assistant" ? [] : [part("assistant").element])]);
        put(side,[...ordered(made.map(m => m.id),settings).filter(id => id !== center && id !== "assistant").map(id => part(id).element),foot]);
        for (const {id,element} of made) element.hidden = id !== center && settings.hidden.includes(id) || id === center && id !== "assistant" && talking;
        assistant?.setAside(aside,center !== "assistant");
        const nowActive = document.activeElement;
        if (hadFocus && (!nowActive || nowActive === document.body || !page.contains(nowActive) || (nowActive instanceof HTMLElement && !nowActive.checkVisibility()))) {
            restFocus(part(center).element.checkVisibility() ? part(center).element : page);
        }
        const now = JSON.stringify([homes.key(),aside,away]);
        if (now === looked) return;
        looked = now;
        for (const {host} of made) host.setScope(scope,true);
    }
    let looked = "";
    function put(parent: HTMLElement, wanted: HTMLElement[]) {
        for (const [i,element] of wanted.entries()) if (parent.children[i] !== element) keepPut(parent,element,parent.children[i] ?? null);
    }
    let shown = homes.current()?.id;
    const stop = homes.on(() => {
        if (homes.current()?.id !== shown) talking = false;
        shown = homes.current()?.id;
        layout();
    });
    layout();
    async function edit() {
        if (editing || disposed) return;
        editing = true;
        const abort = editingAbort = new AbortController();
        homes.lock(true,abort);
        try {
            const {editHome} = await load(() => import("./edit"));
            if (disposed || abort.signal.aborted) return;
            assistant?.setAside(false);
            await editHome({app,page:main,foot,parts:made,signal:abort.signal,saved:() => board?.refresh()});
        } catch (error) { if (!disposed) app.failed(error); }
        finally {
            if (editingAbort === abort) editingAbort = undefined;
            editing = false;
            homes.lock(false,abort);
            if (!disposed) layout();
        }
    }
    homes.editor(() => void edit());
    return {
        ready:Promise.all(made.map(m => m.host.ready)),
        setVisible(next) { for (const {host} of made) host.setVisible(next); },
        setScope(next) { scope = next; for (const {host} of made) host.setScope(next); },
        dirty:() => main.dataset.changed === "true" || made.some(({host}) => host.dirty()),
        dispose() {
            disposed = true;
            if (editingAbort) homes.lock(false,editingAbort);
            editingAbort?.abort();
            stop();
            homes.editor(undefined);
            for (const {host} of made) host.dispose();
            root.replaceChildren();
        },
    };
};
