import { kindOf, type Kind } from "../../src/failure/domain/index.js";
import type { NoticeContent } from "../ui/molecules/notice";
import { RequestError, type Scope } from "./contract";
import { fileOf, known, particulars } from "./messages";

/** Where the user can do something about it. */
export interface Next { label: string; panel: string; scope?: Scope }
export interface Explained extends NoticeContent { kind: Kind; title: string; next?: Next }
/** What happened and what to do next. A function gets what the server added to the failure. */
type Words = string | ((details: Record<string,unknown>) => string);
interface Entry { text: Words; next?: Next }

const titles: Record<Kind,string> = {input:"입력을 확인하세요",state:"지금은 할 수 없습니다",outside:"외부 문제로 끝내지 못했습니다",unsure:"처리됐는지 확인하지 못했습니다",defect:"CCC 내부 오류"};
/** For a code that nobody wrote a text for. */
const general: Record<Kind,string> = {
    input:"입력하거나 고른 내용을 확인한 뒤 다시 시도하세요.",
    state:"그 사이 상태가 바뀌었을 수 있습니다. 현재 상태를 확인한 뒤 다시 시도하세요.",
    outside:"CCC가 사용하는 다른 프로그램이나 서비스가 요청을 끝내지 못했습니다. 잠시 뒤 다시 시도하세요.",
    unsure:"이미 처리됐을 수 있습니다. 다시 하기 전에 현재 상태를 확인하세요.",
    defect:"사용자의 잘못이 아닙니다. 이 번호로 서버 기록에서 원인을 찾을 수 있습니다.",
};
/** Who failed, by the start of the code. */
const others: [start: string, title: string][] = [["engine-","Docker를 사용할 수 없습니다"],["account-","계정 로그인을 사용할 수 없습니다"],["git-","Git이 작업을 끝내지 못했습니다"],
    ["remote-","원격 저장소에 연결하지 못했습니다"],
    ["login-","원격 저장소에 로그인하지 못했습니다"],["host-","원격 저장소에 연결하지 못했습니다"],["push-","원격 저장소가 받지 않았습니다"],["fetch-","원격 저장소에서 가져오지 못했습니다"],["disk","디스크 문제로 끝내지 못했습니다"],
    ["offline","CCC 서버에 연결되어 있지 않습니다"],["owner-","터미널 프로세스를 사용할 수 없습니다"],["provider-","저장소 서비스가 응답하지 않습니다"],["extension-","확장이 요청을 끝내지 못했습니다"]];

const accounts: Next = {label:"프로필과 계정 열기",panel:"accounts"}, environments: Next = {label:"실행 환경 열기",panel:"environments"};
const steps: Record<string,Next> = {"account-login":accounts,"account-limit":accounts,"account-renewal":accounts,"environment-not-ready":environments,
    "replace-needed":environments,"restart-needed":{label:"서버 설정 열기",panel:"system"}};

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
const lines = (...values: [string,string | undefined][]) => values.filter(([,value]) => value).map(([name,value]) => name + ": " + value).join("\n");

const cancelled = (error: unknown) => error instanceof RequestError ? error.code === "aborted" : error instanceof DOMException && error.name === "AbortError";

/** The only place that turns a failure into words. Nothing for what the user cancelled.
 *  `about` comes before the text of every kind. */
export function explain(error: unknown, about = ""): Explained | undefined {
    const shown = describe(error);
    return shown && about ? {...shown,text:about + " " + shown.text} : shown;
}
function describe(error: unknown): Explained | undefined {
    if (cancelled(error)) return undefined;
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
    const own = registered(action,code), next = own?.next ?? steps[code];
    const title = kind === "outside" ? others.find(([start]) => code.startsWith(start))?.[1] ?? titles.outside : titles[kind];
    return {kind,title,text:textOf(own?.text,code,kind,original,details),...(next ? {next} : {})};
}
function textOf(own: Words | undefined, code: string, kind: Kind, original: string, details: Record<string,unknown>) {
    // First, because an English message can hold a Korean name of a branch, a folder or a project.
    if (own !== undefined) return typeof own === "string" ? own : own(details);
    // Without a text of the feature, a Korean message names the very thing it is about.
    if (!fileOf(details) && /[가-힣]/.test(original)) return original;
    return Object.hasOwn(known,code) ? known[code] + particulars(code,details) : general[kind] + " (" + code + ")";
}
/** Codes of CCC that only have the general sentence of their kind. */
export const hasText = (code: string) => Object.hasOwn(known,code) || kindOf(code) === "defect"
    || [...features.values()].some(texts => Object.hasOwn(texts,code));
