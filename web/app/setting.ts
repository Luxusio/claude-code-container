import { RequestError, type App, type Send } from "./contract";
import { withParticle } from "./particle";

export interface Settings { version: 1; defaultTool: string; inbox: {showRead: boolean; refreshSeconds: number}; usage: {warningPercent: number};
    /** Why the stored settings cannot be used as they are. */
    problem?: string;
    /** Missing in older files. The server then uses its default. */
    sessions?: {nameFromPrompt: boolean; restore?: boolean; commit?: boolean; terminal?: boolean} }
export const tools = [{value:"claude",label:"Claude"},{value:"codex",label:"Codex"},{value:"agy",label:"Antigravity"}];
/** The ccc command starts these, the page does not. */
export const commandOnly = [{value:"opencode",label:"OpenCode"},{value:"gemini",label:"Gemini CLI"}];

/** One setting as the user sees it. */
export type Value = string | number | boolean;
export interface Field { label: string; get(s: Settings): Value; set(s: Settings, value: Value): Settings; say(value: Value): string }
const toolName = (id: Value) => [...tools,...commandOnly].find(t => t.value === id)?.label ?? String(id);
export const fields = {
    tool:{label:"기본 도구",get:s => s.defaultTool,set:(s,v) => ({...s,defaultTool:String(v)}),say:toolName},
    names:{label:"자동 세션 이름",get:s => s.sessions?.nameFromPrompt ?? true,set:(s,v) => ({...s,sessions:{...s.sessions,nameFromPrompt:Boolean(v)}}),
        say:v => v ? "켬" : "끔"},
    restore:{label:"세션 복원",get:s => s.sessions?.restore ?? true,set:(s,v) => ({...s,sessions:{nameFromPrompt:true,...s.sessions,restore:Boolean(v)}}),
        say:v => v ? "켬" : "끔"},
    commit:{label:"에이전트 자동 커밋",get:s => s.sessions?.commit ?? true,set:(s,v) => ({...s,sessions:{nameFromPrompt:true,...s.sessions,commit:Boolean(v)}}),
        say:v => v ? "켬" : "끔"},
    terminal:{label:"터미널 세션 함께 보기",get:s => s.sessions?.terminal ?? true,set:(s,v) => ({...s,sessions:{nameFromPrompt:true,...s.sessions,terminal:Boolean(v)}}),
        say:v => v ? "켬" : "끔"},
    showRead:{label:"확인한 알림",get:s => s.inbox.showRead,set:(s,v) => ({...s,inbox:{...s.inbox,showRead:Boolean(v)}}),say:v => v ? "표시" : "숨김"},
    seconds:{label:"목록 갱신 주기",get:s => s.inbox.refreshSeconds,set:(s,v) => ({...s,inbox:{...s.inbox,refreshSeconds:Number(v)}}),say:v => v + "초"},
    warning:{label:"잔여량 경고",get:s => s.usage.warningPercent,set:(s,v) => ({...s,usage:{...s.usage,warningPercent:Number(v)}}),say:v => v + "%"},
} satisfies Record<string,Field>;
/** Lowest and highest number that the server accepts. */
export const ranges = {seconds:[3,300],warning:[0,100]} as const;
export type Name = keyof typeof fields;
/** What a settings file holds: everything, some parts, or some values of a part. */
export type Given = {[K in "defaultTool" | "inbox" | "usage" | "sessions"]?: Partial<Settings[K]>};
/** What saving these values would change, for every setting that the user can see. */
export function changesOf(current: Settings, given: Given): {label: string; from: string; to: string}[] {
    const {defaultTool = current.defaultTool,inbox,usage,sessions} = given;
    const next = {...current,defaultTool,inbox:{...current.inbox,...inbox},usage:{...current.usage,...usage},sessions:{nameFromPrompt:true,...current.sessions,...sessions}};
    return Object.values<Field>(fields).filter(f => f.get(next) !== f.get(current)).map(f => ({label:f.label,from:f.say(f.get(current)),to:f.say(f.get(next))}));
}

/** Changes one setting and leaves the others as they are now, also if another window or a file changed them meanwhile. */
export async function changeSetting(app: Pick<App,"change">, name: Name, value: Value) {
    const of: Field = fields[name];
    return (await app.change({about:"설정 ‘" + of.label + "’",done:() => withParticle(of.say(value),"으로","로") + " 저장했습니다.",run:send => write(send,name,value)})).value;
}
async function write(send: Send, name: Name, value: Value): Promise<{before: Value; saved: Settings}> {
    for (let attempt = 0; ; attempt++) {
        const current = await send<Settings>("pageSettings");
        if (current.problem) throw new RequestError("not-readable",current.problem,undefined,{kind:"state",action:"pageSettingsApply"});
        const {problem:_problem,...base} = current;
        try {
            const saved = await send<Settings>("pageSettingsApply",{candidate:fields[name].set(base,value),expected:base});
            return {before:fields[name].get(base),saved};
        } catch (error) {
            if ((error as {code?: string}).code !== "changed" || attempt === 2) throw error;
        }
    }
}
