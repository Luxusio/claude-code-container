import type { Applet as Saved, AppletDraft, AppletIcon, AppletInput } from "../../src/applet/domain/index.js";
import type { DashboardDocument, WidgetEntry } from "../../src/dashboard/domain/index.js";
import { mayBeDone } from "../app/change";
import type { App, Send } from "../app/contract";
import type { Kind } from "../home/kinds";
import { addIcons } from "../ui/atoms/icon";

export type { AppletDraft, AppletIcon, AppletInput };
export type Applet = Saved & {enabled: boolean};
export const widgetType = "ccc.app";
export const applets = async (app: App, signal?: AbortSignal) => (await app.request<{applets: Applet[]}>("appletList",{},signal)).applets;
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
/** Saves one app, however often the user has to press for it. An attempt whose answer was lost may have changed it already, so then its
 *  revision is read again. More than that one step is the change of somebody else, and stays refused. */
export function createSave({id,revision}: Pick<Applet,"id" | "revision">) {
    let isOpen = false;
    return async (send: Send, draft: AppletDraft) => {
        if (isOpen) {
            const now = (await send<{applets: Applet[]}>("appletList")).applets.find(a => a.id === id);
            if (now?.revision === revision + 1) ({revision} = now);
        }
        isOpen = true;
        try { ({revision} = await send<Applet>("appletSave",{id,revision,draft})); }
        catch (error) { isOpen = mayBeDone(error); throw error; }
        isOpen = false;
    };
}
