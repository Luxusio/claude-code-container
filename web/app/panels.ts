import type { PanelEntry } from "./contract";
import { hasAutomation } from "./offered";
import { isWithin } from "./within";

/** Loaded only when first shown. */
const all: PanelEntry[] = [
    {id:"git",title:"변경",place:"right",entry:"session",load:() => import("../git/panel")},
    {id:"repositories",title:"저장소",place:"right",entry:"session",load:() => import("../repositories/panel")},
    {id:"home",title:"홈",place:"center",entry:"page",load:() => hasAutomation() ? import("../home/tiles") : import("../home/panel")},
    {id:"dashboard",title:"대시보드",place:"center",entry:"page",within:"home",load:() => import("../dashboard/panel")},
    {id:"tasks",title:"작업",place:"center",entry:"page",within:"home",load:() => import("../tasks/panel")},
    {id:"inbox",title:"알림",place:"center",entry:"page",within:"home",load:() => import("../inbox/panel")},
    {id:"automation",title:"자동화",place:"center",entry:"page",within:"home",load:() => import("../automation/panel")},
    {id:"computer",title:"다른 컴퓨터",place:"center",entry:"page",hidden:true,load:() => import("../computers/frame")},
    {id:"accounts",title:"계정",place:"settings",entry:"settings",load:() => import("../accounts/panel")},
    {id:"computers",title:"컴퓨터",place:"settings",entry:"settings",load:() => import("../computers/panel")},
    {id:"tools",title:"AI 도구",place:"settings",entry:"settings",load:() => import("../tools/panel")},
    {id:"borrow",title:"빌려줄 기기",place:"settings",entry:"settings",load:() => import("../borrow/panel")},
    {id:"plugins",title:"플러그인",place:"settings",entry:"settings",load:() => import("../plugins/panel")},
    {id:"integrations",title:"연동",place:"settings",entry:"settings",load:() => import("../integrations/panel")},
    {id:"archive",title:"보관한 대화",place:"settings",entry:"settings",load:() => import("../sessions/archive")},
    {id:"live",title:"앱 화면",place:"right",entry:"session",load:() => import("../live/panel")},
    {id:"messages",title:"메시지",place:"right",entry:"session",load:() => import("../messages/panel")},
    {id:"graph",title:"세션 관계",place:"right",entry:"session",overview:true,load:() => import("../graph/panel")},
    {id:"environments",title:"실행 환경",place:"settings",entry:"settings",advanced:true,load:() => import("../environments/panel")},
    {id:"system",title:"서버",place:"settings",entry:"settings",advanced:true,load:() => import("../system/panel")},
    {id:"settings-file",title:"설정 파일",place:"settings",entry:"settings",advanced:true,load:() => import("../dashboard/review")},
];
export const panels = all.filter(({id}) => (hasAutomation() || id !== "automation" && id !== "integrations")
    // Which computers belong together is decided in front of each.
    && (!isWithin() || id !== "computer" && id !== "computers"));

/** Panels that still have dark colors of their own. They keep the dark tokens until they use tokens only.
 *  `src/__tests__/web-theme.test.ts` says when one has to leave the list. */
export const staysDark: ReadonlySet<string> = new Set([]);
