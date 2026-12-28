import "./unread.css";
import type { Unread } from "../../src/dashboard/domain/index.js";
import { button, h } from "../ui";
import type { App } from "./contract";

/** Below a single number, where no line has room. */
export const partly = (caption: string, unread: readonly Unread[] = []) => caption + (unread.length ? " · 일부 확인 못 함" : "");
/** One quiet line below what a page read about several projects: which of them could not be read, each with the way to it. */
export function unreadLine(app: App) {
    const root = h("p",{class:"ui-quiet unread",hidden:true});
    let drawn = "";
    return {root,show(unread: readonly Unread[] = []) {
        // It comes again with every reading, and a button that is drawn anew loses the focus.
        const next = JSON.stringify(unread);
        if (next === drawn) return;
        drawn = next;
        root.hidden = !unread.length;
        // Sessions without a project have only a folder that CCC made. Its name says nothing, so one way stands for all of them.
        const loose = unread.find(p => p.name === undefined);
        root.replaceChildren("세션을 읽지 못한 프로젝트:",...unread.filter(p => p.name !== undefined || p === loose)
            .map(p => button(p.name ?? "프로젝트 없는 세션",() => app.select({project:p.id}),{kind:"quiet"})));
    }};
}
