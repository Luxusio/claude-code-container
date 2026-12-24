import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { App, Panel, Scope } from "../app/contract";
import { hasAutomation } from "../app/offered";
import { createReading } from "../app/reading";
import type { Grid } from "../dashboard/grid";
import type { Catalog } from "../dashboard/widgets";
import { button } from "../ui/atoms/button";
import { h } from "../ui/element";
import { homes as shared } from "./homes";
import { mainList } from "./order";


/** What draws them comes only if there are some. */
const drawing = () => import("../dashboard/live");

/** Widgets that show or start automations. A saved one stays in the document. */
const unfinished: ReadonlySet<string> = new Set(["ccc.issues","ccc.action","ccc.automationRuns"]);
/** Leads to the first list of issues. Afterwards the list itself is there. */
export const invite = (app: App) => [h("header",{},h("h2",{},"이슈"),
    button("이슈 목록 만들기",async () => (await import("../boards/form")).editBoard(app),{kind:"quiet",icon:"plus"})),
    h("p",{class:"ui-quiet"},"Jira, GitHub, GitLab의 할 일을 여기서 보고 버튼 하나로 개발을 시작할 수 있습니다.")];

/** The widgets that the user saved. The standard ones repeat what stands above, so they are only a start for the editor. */
export function mount(root: HTMLElement, app: App, scope: Scope, arrange: (doc: DashboardDocument | undefined, catalog: Catalog | undefined) => void): Panel & {refresh(): Promise<unknown>} {
    const homes = shared(), problem = h("div"), place = h("div"), first = h("div",{hidden:true},...invite(app)), reading = createReading(app);
    let grid: Grid | undefined, visible = false, here = scope, make: Awaited<ReturnType<typeof drawing>>["createGrid"] | undefined;
    root.replaceChildren(problem,first,place);
    const reader = reading.reader({of:() => homes.key(),place:problem,waiting:"",events:["dashboard.changed","project.changed","automation.rules","plugin.changed","integration.changed"],
        async read(_all,signal) {
            await homes.load(signal);
            const chosen = homes.current();
            if (!chosen || chosen.builtin) return {};
            if (!chosen.doc.widgets.length) return {doc:chosen.doc};
            const [catalog,{createGrid,issuesConnected}] = await Promise.all([app.request<Catalog>("dashboardCatalog",{},signal),drawing()]);
            const issues = catalog.widgets.find(w => w.id === "ccc.issues");
            if (issues?.available) issues.available = await issuesConnected(app,signal);
            make ??= createGrid;
            return {doc:chosen.doc,catalog};
        },
        draw(now) {
            arrange(now?.doc,now?.catalog);
            // The list in the middle stands there, and asks for the first one by itself.
            const main = mainList(now?.doc), rest = now?.doc && {...now.doc,widgets:now.doc.widgets.filter(w => w !== main && (hasAutomation() || !unfinished.has(w.type)))};
            first.hidden = !hasAutomation() || !now || main !== undefined || !!now.doc?.widgets.some(w => w.type === "ccc.issues");
            root.toggleAttribute("data-none",first.hidden && !rest?.widgets.length);
            if (!now?.catalog || !rest?.widgets.length) {
                grid?.dispose();
                grid = undefined;
                return;
            }
            if (!grid) {
                grid = make!(app,{mode:"live"});
                grid.setScope(here);
                grid.setVisible(visible);
                place.replaceChildren(grid.element);
            }
            grid.draw(rest,now.catalog);
        }});
    return {...reading.panel({
        setVisible(next) { visible = next; grid?.setVisible(next); },
        setScope(next) { here = next; grid?.setScope(next); },
        dispose() { grid?.dispose(); root.replaceChildren(); },
    }),refresh:reader.refresh};
}
