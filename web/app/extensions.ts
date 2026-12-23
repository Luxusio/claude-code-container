import type { App, PanelEntry, Scope } from "./contract";

interface Contribution { id: string; title: string; extension: {id: string; version: string; revision?: string} }
interface View extends Contribution { place: "center" | "right" | "below" }
export interface Choice { id: string; title: string }

/** Views of the plugins that are on in a project. */
async function pluginPanels(app: App, project: string): Promise<PanelEntry[]> {
    const {views} = await app.request<{views: {plugin: string; id: string; title: string}[]}>("pluginViews",{project});
    return views.map(({plugin,id,title}) => ({id:"plugin:" + plugin + "/" + id,title,place:"center" as const,entry:"session" as const,
        load:() => import("../plugins/view").then(({mountPluginView}) => ({mount:(root: HTMLElement, own: App, scope: Scope) => mountPluginView(root,own,{plugin,view:id,title},scope)}))}));
}
/** Panels of installed extensions, in the form of our own. Each runs in an isolated frame. */
export async function extensionPanels(app: App, project?: string): Promise<PanelEntry[]> {
    const plugins = project === undefined ? [] : await pluginPanels(app,project);
    const {contributions} = await app.request<{contributions: {panels: View[]}}>("extensionContributed",{kinds:["panels"]});
    const own = contributions.panels.filter(p => p.extension.revision).map(p => ({id:p.id,title:p.title,place:p.place,entry:"session" as const,
        load:() => import("../extensions/frame").then(frame => ({
            mount:(root: HTMLElement, own: App, scope: Scope) => frame.mountExtensionPage(root,own,{extension:p.extension.id,panel:p.id,scope})}))}));
    return [...own,...plugins];
}
/** What installed extensions can start a session with. */
export async function extensionRuntimes(app: App): Promise<{runtimes: Choice[]; environments: Choice[]}> {
    const {contributions} = await app.request<{contributions: {runtimes: Contribution[]; environments: Contribution[]}}>("extensionContributed",{kinds:["runtimes","environments"]});
    const external = (list: Contribution[]) => list.filter(c => c.id.includes("/")).map(({id,title}) => ({id,title}));
    return {runtimes:external(contributions.runtimes),environments:external(contributions.environments)};
}
