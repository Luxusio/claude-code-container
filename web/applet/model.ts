import type { Applet as Saved, AppletDraft, AppletIcon, AppletInput } from "../../src/applet/domain/index.js";
import { canonical, type Json } from "../../src/automation/domain/json.js";
import type { DashboardDocument, WidgetEntry } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import type { App, Send } from "../app/contract";
import type { Kind } from "../home/kinds";
import { addIcons } from "../ui/atoms/icon";

export type { AppletDraft, AppletIcon, AppletInput };
export type Applet = Saved & {enabled: boolean};
type SavedApplet = Saved & {enabled?: boolean};
export const widgetType = "ccc.app";
let appletGen = 0;
const recent = new Map<string,{applet: Applet; gen: number}>();
/** Keeps a newly created app available immediately until a fresh `appletList` read started afterwards succeeds. */
export function rememberApplet(applet: Applet) {
    if (applet.id && applet.rule && Object.hasOwn(looks,applet.icon) && Array.isArray(applet.inputs)) recent.set(applet.id,{applet,gen:++appletGen});
}
export function forgetApplet(id: string) { recent.delete(id); }
export function knownApplet(id: string) { return recent.get(id)?.applet; }
export const applets = async (app: App, signal?: AbortSignal) => {
    const started = ++appletGen;
    const list = (await app.request<{applets: Applet[]}>("appletList",{},signal)).applets;
    for (const [id,entry] of recent) if (entry.gen < started || list.some(a => a.id === id)) recent.delete(id);
    return list;
};
/** The app that a widget shows. */
export const appletOf = (entry: WidgetEntry) => { const {applet} = (entry.settings ?? {}) as {applet?: unknown}; return typeof applet === "string" ? applet : ""; };
export const shownApplets = (doc: DashboardDocument | undefined) => new Set(doc?.widgets.filter(w => w.type === widgetType).map(appletOf));

addIcons({
    spark:["M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z"],
    report:["M6 3h9l4 4v14H6z","M9 12h7M9 16h5"],
    check:["m5 12.500 4.500 4.500L19 7.500"],
    write:["m4 16 12-12 4 4L8 20H4zM14 6l4 4"],
    chart:["M5 20v-7M12 20V5M19 20V10"],
    chat:["M4 5h16v11H10l-5 4v-4H4z"],
    code:["m8 7-5 5 5 5M16 7l5 5-5 5"],
    calendar:["M4 6h16v14H4zM4 10h16M8 3v5M16 3v5"],
    expand:["M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"],
});
/** Each picture has its name for the user and one color. */
export const looks: Record<AppletIcon,{title: string; tint: Kind["tint"]}> = {
    spark:{title:"반짝임",tint:"purple"},report:{title:"문서",tint:"blue"},review:{title:"검토",tint:"green"},check:{title:"확인",tint:"green"},write:{title:"글쓰기",tint:"orange"},
    search:{title:"찾기",tint:"teal"},chart:{title:"막대",tint:"blue"},chat:{title:"대화",tint:"pink"},code:{title:"코드",tint:"purple"},calendar:{title:"달력",tint:"orange"},
};
export function appletKind({name,icon,inputs}: Pick<Applet,"name" | "icon" | "inputs">): Kind {
    // Without anything to give, a small one has room for its button.
    return {title:name,icon,tint:looks[icon].tint,size:"medium",sizes:inputs.length ? ["medium","large"] : ["small","medium","large"]};
}
/** The server keeps texts without the spaces around them. */
const content = ({name,icon,action,project,runtime,work,inputs}: AppletDraft) => canonical(JSON.parse(JSON.stringify({name,icon,action,project,runtime,work,inputs}),(_key,value: unknown) => typeof value === "string" ? value.trim() : value) as Json);
/** Saves one app, however often the user has to press for it. An attempt whose answer was lost may have changed it already. If the server
 *  has exactly what was sent, it goes on from there. Anything else is the change of somebody else, and stays refused. */
export function createSave({id,revision}: Pick<Applet,"id" | "revision">) {
    let sent: string | undefined;
    return async (send: Send, draft: AppletDraft) => {
        if (sent) {
            const now = (await send<{applets: Applet[]}>("appletList")).applets.find(a => a.id === id);
            if (now && content(now) === sent) ({revision} = now);
        }
        const body = structuredClone(draft);
        let saved: SavedApplet;
        try { saved = await send<SavedApplet>("appletSave",{id,revision,draft:body}); ({revision} = saved); }
        catch (error) { sent = mayBeDone(error) ? content(body) : undefined; throw error; }
        sent = undefined;
        return saved;
    };
}
