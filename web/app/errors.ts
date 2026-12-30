import type { Kind } from "../../src/failure/domain/index.js";
import type { NoticeContent } from "../ui/molecules/notice";
import { RequestError, type Scope } from "./contract";

/** Where the user can do something about it. */
export interface Next { label: string; panel: string; scope?: Scope }
/** `scope`: what the place of the failure knows about it. That is more than the request told. */
export function placeOfNext({scope: asked}: Next, scope?: Scope): Scope | undefined {
    if (!asked || !scope) return asked ?? scope;
    if (asked.session !== undefined) return asked.project !== undefined || !scope.project ? asked : {project:scope.project,...asked};
    const defined = Object.fromEntries(Object.entries(scope).filter(([,v]) => v !== undefined)) as Scope;
    // A folder and a profile mean nothing in another project.
    const {project,checkout: _folder,profile: _profile,...rest} = asked;
    return {...(defined.project === undefined || project === defined.project ? asked : rest),...defined};
}
/** Whether a step to a tool of the session screen leads anywhere: that is always about a project. `here`: the project on the screen, which a
 *  request that named none was not about. */
export const hasPlace = (next: Next, error: unknown, scope?: Scope, here?: string) => placeOfNext(next,scope)?.project !== undefined
    || here !== undefined && !(error instanceof RequestError && error.action !== undefined && !error.about);
export interface Explained extends NoticeContent { kind: Kind; title: string; next?: Next }
/** What happened and what to do next. A function gets what the server added to the failure. */
export type Words = string | ((details: Record<string,unknown>) => string);
/** Without a text only the step is its own, and the message of the server is shown. */
interface Entry { text?: Words; next?: Next }

const titles: Record<Kind,string> = {input:"입력을 확인하세요",state:"지금은 할 수 없습니다",outside:"요청을 끝내지 못했습니다",unsure:"처리됐는지 확인하지 못했습니다",defect:"CCC 내부 오류"};
const genericTitles = new Set(Object.values(titles));
/** What the user can do now, for a text that does not say it. Such a text comes from the server or from a plugin. */
const ways: Record<Kind,string> = {
    input:"입력하거나 고른 내용을 고친 뒤 다시 시도하세요.",
    state:"목록을 새로 읽어 현재 상태를 확인하세요.",
    outside:"잠시 뒤 다시 시도하세요. 계속되면 여기에 나온 프로그램이나 서비스를 확인하세요.",
    unsure:"다시 하기 전에 현재 상태를 확인하세요.",
    defect:"계속되면 CCC를 다시 시작하세요.",
};
/** Whether a text says what to do, or that nothing is left to do. A test holds every text of the page to that. */
export const saysWay = (text: string) => /세요(?=[.,:\s)]|$)|할 일은 없습니다/.test(text);
export const withWay = (text: string, {kind,next,output,rule}: Pick<Explained,"kind" | "next" | "output"> & {/** The text is what a field takes, which says already what to correct. */ rule?: boolean}) => next || rule || saysWay(text) ? text
    // The program has said what it wants, and waiting does not give it that.
    : text + (/[.!?)]$/.test(text) ? " " : /\n/.test(text) ? "\n" : ". ") + (output && kind === "outside" ? "아래에 나온 이유를 확인해 고친 뒤 다시 시도하세요." : ways[kind]);
/** For a code that nobody wrote a text for. */
const general: Record<Kind,string> = {
    input:"입력하거나 고른 내용을 확인한 뒤 다시 시도하세요.",
    state:"그 사이 상태가 바뀌었을 수 있습니다. 현재 상태를 확인한 뒤 다시 시도하세요.",
    outside:"CCC가 사용하는 다른 프로그램이나 서비스가 요청을 끝내지 못했습니다. 잠시 뒤 다시 시도하세요.",
    unsure:"이미 처리됐을 수 있습니다. 다시 하기 전에 현재 상태를 확인하세요.",
    defect:"사용자의 잘못이 아닙니다. 이 번호로 서버 기록에서 원인을 찾을 수 있습니다.",
};
/** Texts for codes that mean the same everywhere. These are needed when nothing can be loaded. `messages.ts` adds the others,
 *  also to the titles and steps below, and the connection loads that with the first refusal, because the first screen works without. */
export const common: Record<string,Words> = {
    // Can still be on screen when the server is back, so it says what happened. A request without a server is never sent.
    offline:({read,partial}: Record<string,unknown>) => read
        ? "CCC 서버와 연결이 끊겨 내용을 새로 읽지 못했습니다. 연결된 뒤 다시 시도하세요."
        : partial
            ? "앞선 단계는 이미 처리됐지만, CCC 서버와 연결이 끊겨 다음 요청을 보내지 못했습니다. 현재 상태를 확인하세요."
            : "CCC 서버와 연결이 끊겨 요청을 보내지 못했습니다. 연결된 뒤 다시 시도하세요.",
    unconfirmed:"처리되었는지 확인하지 못했습니다. 현재 상태를 확인하세요.",
    "page-missing":"화면을 불러오지 못했습니다. CCC를 업데이트했다면 페이지를 새로고침하세요.",
};
/** Who failed, by the start of the code. Optional `only` restricts generic prefixes to one error kind. */
export const titlesByCode: [start: string, title: string, only?: Kind][] = [["offline","서버 연결이 끊겼습니다"]];
/** Why a folder cannot be read, as short as a list needs it. */
export const stateByCode: Record<string,string> = {"not-a-repository":"Git 저장소가 아님","folder-missing":"폴더 없음","folder-away":"드라이브 응답 없음"};
export const steps: Record<string,Next | ((details: Record<string,unknown>) => Next | undefined)> = {};
/** The same request would only fail again until something else has changed, or would do harm. */
export const useless = new Set<string>();
/** Trying again can work once a temporary blocker clears, even for `state` codes. */
export const retryable = new Set<string>();
const features = new Map<string,Record<string,Words | Entry>>();
/** Texts and next steps of a feature by code, for the requests whose names start with `prefix`. */
export function register<T extends Record<string,Words | Entry>>(prefix: string, texts: T): T {
    if (features.has(prefix)) throw new Error("Texts for " + prefix + " exist already.");
    features.set(prefix,texts);
    return texts;
}
function registered(action: string | undefined, code: string): Entry | undefined {
    const [,texts] = [...features].filter(([prefix]) => action?.startsWith(prefix)).sort(([a],[b]) => b.length - a.length)[0] ?? [];
    const found = texts && Object.hasOwn(texts,code) ? texts[code] : undefined;
    return found === undefined || typeof found === "object" ? found : {text:found};
}
/** Only what the texts for `action` say about this refusal. Undefined if they do not know it: then the general text is right. */
export function ownText({code,details}: RequestError, action: string) {
    const words = registered(action,code)?.text;
    return typeof words === "function" ? words((details ?? {}) as Record<string,unknown>) : words;
}

/** Places in the scripts of this page, without the private address and without the message, which can hold what the user typed. */
function placesOf(error: unknown) {
    if (!(error instanceof Error) || !error.stack) return [];
    const at = error.message ? error.stack.indexOf(error.message) : -1;
    return [...(at < 0 ? error.stack : error.stack.slice(at + error.message.length)).matchAll(/\/([\w-]{1,80}\.js:\d+:\d+)\)?$/gm)].map(([,
        place]) => place).slice(0,12);
}
interface Defect { incident: string; at: string; name: string; places: string[] }
const defects = new Map<string,Defect>();
/** The same error in the same place is one incident, however often it happens. */
function defectOf(error: unknown): Defect {
    const name = error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error", places = placesOf(error),
        key = [name,...places].join(" ");
    let found = defects.get(key);
    if (!found) {
        const digits = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e8).padStart(8,"0");
        defects.set(key,found = {incident:"P-" + digits.slice(0,4) + "-" + digits.slice(4),at:new Date().toISOString(),name,places});
    }
    return found;
}
let build = "";
/** For the information that the user copies. */
export const setBuild = (value: string) => { build = value; };
let placeOfSession: (project: string, session: string) => Scope | undefined = () => undefined;
/** For what helps after a failure. A request often names only its session, whose container is the one of its own folder and profile. */
export const setPlaces = (find: typeof placeOfSession) => { placeOfSession = find; };
let isTool: (panel: string) => boolean = () => false;
let currentProject: () => string | undefined = () => undefined;
export const setNextPlace = (tool: typeof isTool, here: typeof currentProject) => { isTool = tool; currentProject = here; };
export const canOpenNext = (next: Next, error: unknown, scope?: Scope, here = currentProject()) =>
    !isTool(next.panel) || hasPlace(next,error,scope,here);
/** Drops a project-tool step when there is no project, restoring the fallback way sentence if needed. */
export function usableNext(shown: Explained, error: unknown, scope?: Scope, here = currentProject(), about = ""): Explained {
    if (!shown.next || canOpenNext(shown.next,error,scope,here)) return shown;
    const {next:_dropped,...rest} = shown;
    const body = about && rest.text.startsWith(about + " ") ? rest.text.slice(about.length + 1) : rest.text;
    return {...rest,text:(about && about + " ") + withWay(body,rest)};
}
/** Where to look after a failed request. The session itself is no part of it: the panel shall open for this place, wherever the user is. */
function placeOf({session,...named}: Scope): Scope {
    return {...(named.project && session ? placeOfSession(named.project,session) : {}),...named};
}
const lines = (...values: [string,string | undefined][]) => values.filter(([,value]) => value).map(([name,value]) => name + ": " + value).join("\n");

/** Failures that the page has told already, because the panel that asked was not in front of the user. */
const told = new WeakSet<object>();
export const markTold = (error: unknown) => { if (typeof error === "object" && error) told.add(error); };
export const wasTold = (error: unknown) => typeof error === "object" && error !== null && told.has(error);
const cancelled = (error: unknown) => error instanceof RequestError ? error.code === "aborted" : error instanceof DOMException && error.name === "AbortError";

/** The only place that turns a failure into words. Nothing for what the user cancelled or was told already.
 *  `about` comes before the text of every kind. `why` replaces that text, for a place that knows more about the object. */
export function explain(error: unknown, about = "", why?: string): Explained | undefined {
    const shown = describe(error);
    return shown && {...shown,text:(about && about + " ") + (why === undefined ? shown.text : withWay(why,shown))};
}
/** Full one-line failure text for places that show no notice title. Prepends a specific code title so texts that rely on their title stay self-contained. */
export function explainLine({title,text}: Pick<Explained,"title" | "text">) {
    if (!title || genericTitles.has(title) || text.startsWith(title)) return text;
    return title + (/[.!?)]$/.test(title) ? " " : ". ") + text;
}
function describe(error: unknown): Explained | undefined {
    if (cancelled(error) || wasTold(error)) return undefined;
    if (!(error instanceof RequestError)) {
        const {incident,at,name,places} = defectOf(error);
        return {kind:"defect",title:titles.defect,text:"화면에서 오류가 났습니다. 사용자의 잘못이 아닙니다. 계속되면 페이지를 새로고침하세요.",incident,
            copy:lines(["번호",incident],["위치","화면"],["시각",at],["빌드",build],["오류",[name,...places].join("\n  ")])};
    }
    const {code,kind,action,incident,uncertain,original} = error, details = (error.details ?? {}) as Record<string,unknown>;
    if (kind === "defect") return {kind,title:titles.defect,incident,
        text:(code === "bad-request" ? "화면이 서버가 이해하지 못하는 요청을 보냈습니다. 사용자의 잘못이 아닙니다. CCC를 업데이트했다면 페이지를 새로고침하세요." : general.defect)
            + (uncertain ? " 변경이 일부 적용됐을 수 있으니 현재 상태를 확인하세요." : ""),
        copy:lines(["번호",incident],["요청",action],["코드",code],["시각",new Date().toISOString()],["빌드",build])};
    const own = registered(action,code), step = Object.hasOwn(steps,code) ? steps[code] : undefined, way = own?.next ?? (typeof step === "function" ? step(details) : step);
    const next = way && error.about ? {...way,scope:{...placeOf(error.about),...way.scope}} : way;
    const title = titlesByCode.find(([start,,only]) => (!only || only === kind) && code.startsWith(start))?.[1] ?? titles[kind];
    const output = typeof details.output === "string" && details.output ? {output:details.output} : {};
    return {kind,title,text:withWay(textOf(own?.text,code,kind,original,details),{kind,next,...output,rule:kind === "input" && typeof details.field === "string"}),...output,...(next ? {next} : {}),...(useless.has(code) ? {useless:true} : {}),...(retryable.has(code) ? {retryable:true} : {})};
}
/** One sentence about a refusal. `own`: what its feature says about the code. */
export function textOf(own: Words | undefined, code: string, kind: Kind, original: string, details: Record<string,unknown> = {}) {
    const say = (words: Words) => typeof words === "string" ? words : words(details);
    // First, because an English message can hold a Korean name of a branch, a folder or a project.
    if (own !== undefined) return say(own);
    // Without a text of the feature, a Korean message names the very thing it is about.
    // One that names a file is English, and the path in it can be Korean.
    if (typeof details.file !== "string" && /[가-힣]/.test(original)) return original;
    return say(Object.hasOwn(common,code) ? common[code] : general[kind] + " (" + code + ")");
}
/** Whether a code has more than the general sentence of its kind. */
export const hasText = (code: string) => Object.hasOwn(common,code) || [...features.values()].some(texts => Object.hasOwn(texts,code) && (typeof texts[code] !== "object" || texts[code].text !== undefined));
