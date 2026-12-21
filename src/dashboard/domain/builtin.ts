import type { DashboardDocument } from "./document.js";
import type { LayoutDocument } from "./layout.js";

/** Reads that a widget may ask for. A widget has no other way to the server. */
export const queries = ["recentSessions","attention","graph","usage","changedRepositories","automationRuns","issues"] as const;
export type Query = typeof queries[number];
type Setting = {key: string; title: string; type: "text" | "number" | "boolean" | "choice" | "secret"; choices?: string[]; default?: string | number | boolean; description?: string};
export interface WidgetInfo { id: string; title: string; minimum: [number, number]; settings: Setting[]; source: {query: string} | {page: string} | {automation: true} }

export const builtinWidgets: WidgetInfo[] = [
    {id:"ccc.recentSessions",title:"최근 세션",minimum:[3,2],settings:[],source:{query:"recentSessions"}},
    {id:"ccc.attention",title:"확인이 필요한 작업",minimum:[3,2],settings:[],source:{query:"attention"}},
    {id:"ccc.sessionGraph",title:"세션 그래프",minimum:[4,3],settings:[],source:{query:"graph"}},
    {id:"ccc.usage",title:"계정 잔여량",minimum:[3,2],settings:[],source:{query:"usage"}},
    {id:"ccc.changedRepositories",title:"변경된 저장소",minimum:[4,2],settings:[],source:{query:"changedRepositories"}},
    {id:"ccc.automationRuns",title:"자동화 실행",minimum:[4,2],settings:[],source:{query:"automationRuns"}},
    {id:"ccc.issues",title:"내 이슈",minimum:[4,2],settings:[],source:{query:"issues"}},
    {id:"ccc.action",title:"실행 버튼",minimum:[2,1],settings:[],source:{automation:true}},
];
export const defaultDashboard: DashboardDocument = {schemaVersion:1,id:"default",title:"기본 대시보드",columns:12,widgets:[
    {id:"recent",type:"ccc.recentSessions",rect:[0,0,6,4]},
    {id:"attention",type:"ccc.attention",rect:[6,0,6,4]},
    {id:"graph",type:"ccc.sessionGraph",rect:[0,4,8,5]},
    {id:"usage",type:"ccc.usage",rect:[8,4,4,5]},
    {id:"changes",type:"ccc.changedRepositories",rect:[0,9,12,3]},
]};
export const defaultLayout: LayoutDocument = {schemaVersion:1,id:"default",title:"기본 배치",sidebar:true,root:{split:"column",sizes:[3,1],children:[
    {split:"row",sizes:[2,1],children:[{tabs:["dashboard"]},{tabs:["git"]}]},{tabs:["terminal"]}]}};
