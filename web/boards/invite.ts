import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import { button, h } from "../ui";

/** Leads to the first list of issues. Afterwards the list itself stands on 홈, and this says nothing more. */
export const mount: PanelModule["mount"] = (root, app) => {
    const problem = h("div"), place = h("div"), reading = createReading(app);
    root.replaceChildren(problem,place);
    reading.reader({of:() => "all",place:problem,waiting:"",events:["dashboard.changed"],
        async read(_all,signal) {
            const {items,selected} = await app.request<{items: {id: string; doc: DashboardDocument}[]; selected: string}>("dashboardList",{kind:"dashboard"},signal);
            return !!items.find(i => i.id === selected)?.doc.widgets.some(w => w.type === "ccc.issues");
        },
        draw(there) {
            place.replaceChildren(...(there === false ? [h("header",{},h("h2",{},"이슈"),
                button("이슈 목록 만들기",async () => (await import("./form")).editBoard(app),{kind:"quiet",icon:"plus"})),
                h("p",{class:"ui-quiet"},"Jira, GitHub, GitLab의 할 일을 여기서 보고 버튼 하나로 개발을 시작할 수 있습니다.")] : []));
        }});
    return reading.panel({dispose() { root.replaceChildren(); }});
};
