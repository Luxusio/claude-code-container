import type { App, PanelEntry } from "./contract";

interface Contribution { id: string; title: string; extension: {id: string; version: string; revision?: string} }
interface View extends Contribution { place: "center" | "right" | "below"; page: string }
export interface Choice { id: string; title: string }

/** Panels of installed extensions, in the form of our own. Each runs in an isolated frame. */
export async function extensionPanels(app: App): Promise<PanelEntry[]> {
    const {contributions} = await app.request<{contributions: {panels: View[]}}>("extensionContributed",{kinds:["panels"]});
    return contributions.panels.filter(p => p.extension.revision).map(p => ({id:p.id,title:p.title,place:p.place,entry:"session" as const,
        load:() => import("../extensions/frame").then(frame => ({mount:(root,own,scope) => frame.mountExtensionPage(root,own,{extension:p.extension.id,page:p.page,scope})}))}));
}
/** What installed extensions can start a session with. */
export async function extensionRuntimes(app: App): Promise<{runtimes: Choice[]; environments: Choice[]}> {
    const {contributions} = await app.request<{contributions: {runtimes: Contribution[]; environments: Contribution[]}}>("extensionContributed",{kinds:["runtimes","environments"]});
    const external = (list: Contribution[]) => list.filter(c => c.id.includes("/")).map(({id,title}) => ({id,title}));
    return {runtimes:external(contributions.runtimes),environments:external(contributions.environments)};
}
