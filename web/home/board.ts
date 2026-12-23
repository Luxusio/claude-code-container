import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { PanelModule } from "../app/contract";
import { createReading } from "../app/reading";
import type { Grid } from "../dashboard/grid";
import type { Catalog } from "../dashboard/widgets";
import { h } from "../ui";

interface Listing { items: {id: string; builtin: boolean; doc: DashboardDocument}[]; selected: string }

/** What draws them comes only if there are some. */
const drawing = () => import("../dashboard/live");

/** The widgets that the user saved. The standard ones repeat what stands above, so they are only a start for the editor. */
export const mount: PanelModule["mount"] = (root, app, scope) => {
    const problem = h("div"), place = h("div"), reading = createReading(app);
    let grid: Grid | undefined, visible = false, here = scope, make: Awaited<ReturnType<typeof drawing>>["createGrid"] | undefined;
    root.replaceChildren(problem,place);
    reading.reader({of:() => "all",place:problem,waiting:"",events:["dashboard.changed","project.changed","automation.rules","extension.changed","integration.changed"],
        async read(_all,signal) {
            const {items,selected} = await app.request<Listing>("dashboardList",{kind:"dashboard"},signal), chosen = items.find(i => i.id === selected);
            if (!chosen || chosen.builtin || !chosen.doc.widgets.length) return undefined;
            const [catalog,{createGrid,issuesConnected}] = await Promise.all([app.request<Catalog>("dashboardCatalog",{},signal),drawing()]);
            const issues = catalog.widgets.find(w => w.id === "ccc.issues");
            if (issues?.available) issues.available = await issuesConnected(app,signal);
            make ??= createGrid;
            return {doc:chosen.doc,catalog};
        },
        draw(now) {
            if (!now) {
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
            grid.draw(now.doc,now.catalog);
        }});
    return reading.panel({
        setVisible(next) { visible = next; grid?.setVisible(next); },
        setScope(next) { here = next; grid?.setScope(next); },
        dispose() { grid?.dispose(); root.replaceChildren(); },
    });
};
