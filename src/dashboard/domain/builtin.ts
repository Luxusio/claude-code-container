import type { DashboardDocument } from "./document.js";
import type { LayoutDocument } from "./layout.js";

/** Reads of this area. The widgets for notices and issues use the read requests of Inbox and Integration. */
export const queries = ["recentSessions","graph","usage","changedRepositories","automationRuns","running"] as const;
export type Query = typeof queries[number];
/** Never a secret: the layout can be exported. */
type Setting = {key: string; title: string; type: "text" | "number" | "boolean" | "choice"; choices?: string[]; default?: string | number | boolean; description?: string};
export interface WidgetInfo { id: string; title: string; minimum: [number, number]; settings: Setting[]; source: {query: string} | {view: string} | {automation: true} | {applet: true} }

export const builtinWidgets: WidgetInfo[] = [
    {id:"ccc.recentSessions",title:"최근 세션",minimum:[3,2],settings:[],source:{query:"recentSessions"}},
    {id:"ccc.attention",title:"확인이 필요한 작업",minimum:[3,2],settings:[],source:{query:"attention"}},
    {id:"ccc.sessionGraph",title:"세션 관계",minimum:[4,3],settings:[],source:{query:"graph"}},
    {id:"ccc.usage",title:"계정 잔여량",minimum:[3,2],settings:[],source:{query:"usage"}},
    {id:"ccc.changedRepositories",title:"변경된 저장소",minimum:[4,2],settings:[],source:{query:"changedRepositories"}},
    {id:"ccc.automationRuns",title:"자동화 실행",minimum:[4,2],settings:[],source:{query:"automationRuns"}},
    {id:"ccc.issues",title:"이슈",minimum:[4,2],settings:[{key:"connection",title:"연결 이름",type:"text",description:"비워 두면 연동 설정에서 켜 둔 첫 조건의 연결을 사용합니다."},{key:"query",title:"조건 (JQL 또는 검색식)",type:"text"}],source:{query:"issues"}},
    {id:"ccc.action",title:"실행 버튼",minimum:[2,1],settings:[],source:{automation:true}},
    // Made and chosen on 홈, never from a list of widgets.
    {id:"ccc.app",title:"앱",minimum:[3,2],settings:[],source:{applet:true}},
];
export const defaultDashboard: DashboardDocument = {schemaVersion:1,id:"default",title:"기본 대시보드",columns:12,widgets:[
    {id:"recent",type:"ccc.recentSessions",rect:[0,0,6,4]},
    {id:"attention",type:"ccc.attention",rect:[6,0,6,4]},
    {id:"graph",type:"ccc.sessionGraph",rect:[0,4,8,5]},
    {id:"usage",type:"ccc.usage",rect:[8,4,4,5]},
    {id:"changes",type:"ccc.changedRepositories",rect:[0,9,12,3]},
]};
/** The page opens other panels around the session when the user asks for them. */
export const defaultLayout: LayoutDocument = {schemaVersion:1,id:"default",title:"기본 배치",root:{tabs:["session"]}};
