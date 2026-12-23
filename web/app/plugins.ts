import type { App, PanelEntry, Scope } from "./contract";

interface Contribution { id: string; title: string }
interface View { plugin: string; id: string; title: string; place: ("panel" | "widget")[] }
export interface Choice { id: string; title: string }

/** Views of the plugins that are on in a project, in the form of our own panels. */
export async function pluginPanels(app: App, project?: string): Promise<PanelEntry[]> {
    if (project === undefined) return [];
    const {views} = await app.request<{views: View[]}>("pluginViews",{project});
    return views.filter(v => v.place.includes("panel")).map(({plugin,id,title}) => ({id:"plugin:" + plugin + "/" + id,title,place:"center" as const,entry:"session" as const,
        load:() => import("../plugins/view").then(({mountPluginView}) => ({mount:(root: HTMLElement, own: App, scope: Scope) => mountPluginView(root,own,{plugin,view:id,title},scope)}))}));
}
/** What installed plugins can start a session with. */
export async function pluginRuntimes(app: App): Promise<{runtimes: Choice[]; environments: Choice[]}> {
    const {contributions} = await app.request<{contributions: {runtimes: Contribution[]; environments: Contribution[]}}>("pluginContributed",{kinds:["runtimes","environments"]});
    const external = (list: Contribution[]) => list.filter(c => c.id.includes("/")).map(({id,title}) => ({id,title}));
    return {runtimes:external(contributions.runtimes),environments:external(contributions.environments)};
}
