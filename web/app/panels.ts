import type { PanelEntry } from "./contract";

/** Loaded only when first shown. */
export const panels: PanelEntry[] = [
    {id:"git",title:"Git",place:"right",entry:"session",load:() => import("../git/panel")},
    {id:"repositories",title:"저장소",place:"right",entry:"session",load:() => import("../repositories/panel")},
    {id:"graph",title:"세션 관계",place:"center",entry:"page",load:() => import("../graph/panel")},
    {id:"dashboard",title:"대시보드",place:"center",entry:"page",load:() => import("../dashboard/panel")},
    {id:"inbox",title:"Inbox",place:"center",entry:"page",load:() => import("../inbox/panel")},
    {id:"automation",title:"자동화",place:"center",entry:"page",load:() => import("../automation/panel")},
    {id:"extensions",title:"Extension",place:"settings",entry:"settings",load:() => import("../extensions/panel")},
    {id:"accounts",title:"프로필과 계정",place:"settings",entry:"settings",load:() => import("../accounts/panel")},
    {id:"integrations",title:"연동",place:"settings",entry:"settings",load:() => import("../integrations/panel")},
    {id:"messages",title:"메시지",place:"right",entry:"session",load:() => import("../messages/panel")},
    {id:"settings-file",title:"설정 파일",place:"settings",entry:"settings",load:() => import("../dashboard/review")},
    {id:"environments",title:"실행 환경",place:"settings",entry:"settings",load:() => import("../environments/panel")},
    {id:"system",title:"서버",place:"settings",entry:"settings",load:() => import("../system/panel")},
];
