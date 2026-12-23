import "./panel.css";
import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { App, PanelEntry, PanelModule } from "../app/contract";
import { keepPut } from "../app/dom";
import { createHost } from "../app/host";
import { load } from "../app/page";
import { mountAssistant } from "../assistant/panel";
import { button, setButton } from "../ui/atoms/button";
import { h } from "../ui/element";
import { mount as mountBoard } from "./board";
import { arrangementOf, ordered, type Arrangement } from "./order";
import { mount as mountPlan } from "./plan";
import { mount as mountWork } from "./work";

export interface HomePart { id: string; title: string; element: HTMLElement }

/** What needs the user, what goes on and what comes next. Each part reads for itself, so one that fails leaves the others.
 *  What the user puts together comes last. Another part is one more entry in `parts`: the user can move and hide it like the others. */
export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, scope) => {
    const count = h("span",{class:"home-count",attrs:{role:"status"}});
    let board: ReturnType<typeof mountBoard> | undefined, editing = false;
    const parts: {id: string; title: string; heading?: HTMLElement; load: PanelEntry["load"]}[] = [
        {id:"assistant",title:"메인 에이전트",load:async () => ({mount:mountAssistant})},
        {id:"notices",title:"확인 필요",heading:h("header",{},h("h2",{},"확인 필요"),count),
            async load() {
                const {mountNotices} = await import("../inbox/panel");
                return {mount:(root,app) => mountNotices(root,app,{
                    count(number) {
                        count.textContent = number ? String(number) : "";
                        made.find(m => m.id === "notices")!.element.toggleAttribute("data-none",!number);
                    },
                    // The conversation asks this itself, right beside.
                    elsewhere:feature => feature === "assistant" && !made.find(m => m.id === "assistant")!.element.hidden,
                })};
            }},
        {id:"work",title:"진행 중",load:async () => ({mount:mountWork})},
        {id:"board",title:"내 위젯",load:async () => ({mount:(root,app,scope) => board = mountBoard(root,app,scope,saved)})},
        {id:"plan",title:"자동화",load:async () => ({mount:mountPlan})},
    ];
    const made = parts.map(({id,title,heading,load}) => {
        const place = h("div"), element = h("section",{class:"home-part",data:{part:id}},heading,place);
        return {id,title,element,host:createHost({id:"home-" + id,load},place,app,scope)};
    });
    const editButton = button("홈 편집",edit,{kind:"quiet",icon:"edit"}), foot = h("footer",{},button("지난 알림",() => app.open("inbox"),{kind:"quiet"}),editButton);
    const page = h("div",{class:"home"},...made.map(m => m.element),foot);
    root.replaceChildren(page);

    function arrange(wanted: Arrangement) {
        for (const id of ordered(made.map(m => m.id),wanted)) {
            const {element} = made.find(m => m.id === id)!;
            element.hidden = wanted.hidden.includes(id);
            keepPut(page,element,foot);
        }
    }
    let doc: DashboardDocument | undefined, order = "";
    /** Somebody else can save while the user moves things. Then what the user does now counts until it ends. */
    function saved(next: DashboardDocument | undefined) {
        doc = next;
        const wanted = arrangementOf(doc), text = JSON.stringify(wanted);
        if (editing || text === order) return;
        order = text;
        arrange(wanted);
    }
    async function edit() {
        if (editing) return;
        editing = true;
        setButton(editButton,{busy:true});
        try {
            const {editHome} = await load(() => import("./edit"));
            await editHome({app,page,foot,parts:made,arrange,saved:() => board?.refresh()});
        } catch (error) { app.failed(error); }
        finally {
            editing = false;
            order = "";
            saved(doc);
            setButton(editButton,{busy:false});
        }
    }
    return {
        ready:Promise.all(made.map(m => m.host.ready)),
        setVisible(visible) { for (const {host} of made) host.setVisible(visible); },
        setScope(next) { for (const {host} of made) host.setScope(next); },
        dirty:() => page.dataset.changed === "true" || made.some(({host}) => host.dirty()),
        dispose() {
            for (const {host} of made) host.dispose();
            root.replaceChildren();
        },
    };
};
