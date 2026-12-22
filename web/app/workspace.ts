import type { PanelEntry } from "./contract";

/** Panels of the session screen itself. The other areas are listed in panels.ts. */
export const sessionPanel: Pick<PanelEntry,"id" | "title" | "load"> = {id:"session",title:"세션",load:() => import("../sessions/view")};
export const workspacePanels: PanelEntry[] = [
    {id:"files",title:"파일",place:"right",entry:"session",load:() => import("../files/panel")},
    {id:"editor",title:"에디터",place:"center",entry:"session",load:() => import("../files/editor-panel")},
    {id:"terminal",title:"터미널",place:"below",entry:"session",load:() => import("../sessions/shells")},
];
