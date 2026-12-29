import type { DashboardDocument } from "../../src/dashboard/domain/index.js";
import type { App, Panel, Scope } from "../app/contract";
import { load } from "../app/page";
import { createReading } from "../app/reading";
import type { Grid } from "../dashboard/grid";
import type { Catalog } from "../dashboard/widgets";
import { h } from "../ui/element";
import { homes as shared } from "./homes";

/** What draws them comes only if there are some. */
const drawing = () => load(() => import("../dashboard/live"));

/** Widgets that show or start automations. A saved one stays in the document. */
const unfinished: ReadonlySet<string> = new Set(["ccc.issues","ccc.action","ccc.automationRuns"]);
/** The widgets that the user saved. The standard ones repeat what stands above, so they are only a start for the editor. */
export function mount(root: HTMLElement, app: App, scope: Scope, arrange: () => void): Panel & {refresh(): Promise<unknown>} {
    const homes = shared(), problem = h("div"), place = h("div"), reading = createReading(app);
    let grid: Grid | undefined, visible = false, here = scope, make: Awaited<ReturnType<typeof drawing>>["createGrid"] | undefined;
    root.replaceChildren(problem,place);
    const reader = reading.reader({of:() => homes.key(),place:problem,waiting:"",events:["dashboard.changed","project.changed","automation.rules","plugin.changed","integration.changed"],
        async read(_all,signal) {
            await homes.load(signal);
            const chosen = homes.current();
            if (!chosen || chosen.builtin) return {};
            if (!chosen.doc.widgets.length) return {doc:chosen.doc};
            const [catalog,{createGrid}] = await Promise.all([app.request<Catalog>("dashboardCatalog",{},signal),drawing()]);
            make ??= createGrid;
            return {doc:chosen.doc,catalog};
        },
        draw(now) {
            arrange();
            const rest = now?.doc && {...now.doc,widgets:now.doc.widgets.filter(w => !unfinished.has(w.type))};
            root.toggleAttribute("data-none",!rest?.widgets.length);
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
