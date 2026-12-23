import "./panel.css";
import type { App, PanelEntry, PanelModule } from "../app/contract";
import { createHost } from "../app/host";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { mount as mountInvite } from "../boards/invite";
import { mount as mountBoard } from "./board";
import { mount as mountPlan } from "./plan";
import { mount as mountTasks } from "./tasks";
import { mount as mountWork } from "./work";

/** What needs the user, what goes on and what comes next. Each part reads for itself, so one that fails leaves the others.
 *  What the user puts together comes last. Another part is one more entry in `parts`. */
export const mount: PanelModule["mount"] = (root: HTMLElement, app: App, scope) => {
    const count = h("span",{class:"home-count",attrs:{role:"status"}});
    const parts: {id: string; heading?: HTMLElement; load: PanelEntry["load"]}[] = [
        {id:"notices",heading:h("header",{},h("h2",{},"확인 필요"),count,button("지난 알림",() => app.open("inbox"),{kind:"quiet"})),
            async load() {
                const {mountNotices} = await import("../inbox/panel");
                return {mount:(root,app) => mountNotices(root,app,number => { count.textContent = number ? String(number) : ""; })};
            }},
        {id:"work",load:async () => ({mount:mountWork})},
        {id:"tasks",load:async () => ({mount:mountTasks})},
        {id:"plan",load:async () => ({mount:mountPlan})},
        {id:"issues",load:async () => ({mount:mountInvite})},
        {id:"board",load:async () => ({mount:mountBoard})},
    ];
    const made = parts.map(({id,heading,load}) => {
        const place = h("div"), element = h("section",{class:"home-part",data:{part:id}},heading,place);
        return {element,host:createHost({id:"home-" + id,load},place,app,scope)};
    });
    root.replaceChildren(h("div",{class:"home"},...made.map(m => m.element),
        h("footer",{},button("편집",() => app.open("dashboard"),{kind:"quiet",icon:"edit"}))));
    return {
        setVisible(visible) { for (const {host} of made) host.setVisible(visible); },
        setScope(next) { for (const {host} of made) host.setScope(next); },
        dirty:() => made.some(({host}) => host.dirty()),
        dispose() {
            for (const {host} of made) host.dispose();
            root.replaceChildren();
        },
    };
};
