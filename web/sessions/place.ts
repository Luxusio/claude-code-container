import { engineCauseCodes, engineCauses, isRepairable } from "../../src/environment/domain/engine-causes.js";
import { engines } from "../environments/words";

/** What the main button says, and why it cannot be pressed now. */
export interface Main { label: string; blocked: string }

/** Where a session or a conversation works that is opened again. */
export interface Place { project: string; checkout?: string; environment: string; profile?: string }

/** Answer of `environmentReady`. */
export interface Ready { ready: boolean; reason?: string; code?: string }
/** What a start in Docker would find now. `label` stands behind the choice, `text` below it, if the user has to know it before the start. */
export interface Container {
    state: "checking" | "ready" | "prepare" | "working" | "blocked";
    label: string;
    text: string;
    /** Why this computer was chosen instead, as the first half of a sentence. */
    instead?: string;
    /** A failure that has more to say than `text`, for example the number of an internal error. */
    trouble?: HTMLElement;
}

const blocked: Record<string,[text: string, instead: string]> = {
    "engine-missing":[engines["engine-missing"],"Docker가 설치되어 있지 않아"],
    "engine-unavailable":[engines["engine-unavailable"],"Docker가 꺼져 있거나 응답하지 않아"],
    ...Object.fromEntries(engineCauseCodes.map(code => [code,[engines[code],engineCauses[code].since]])),
    "engine-unsupported":[engines["engine-unsupported"],"웹에서는 Podman을 쓸 수 없어"],
    unverified:["이 프로젝트의 컨테이너인지 확인하지 못했습니다. 실행 환경에서 확인하세요.","이 프로젝트의 컨테이너인지 확인하지 못해"],
    "replace-needed":[engines["replace-needed"],"기존 컨테이너를 교체해야 해"],
    "profile-missing":["이 프로필이 없습니다. 위의 변경을 눌러 다른 프로필을 고르세요.","저장한 프로필이 없어"],
};
/** Whether a start was refused because of its container. Then the state of the container says why, and what the user can do or choose instead. */
export const lacksContainer = (code: string | undefined) => code === "environment-not-ready" || code === "engine-unsupported" || isRepairable(code);
export const checking: Container = {state:"checking",label:"확인 중",text:""};
export const unusable = (text: string, instead = "컨테이너를 사용할 수 없어"): Container => ({state:"blocked",label:"지금 사용할 수 없음",text,instead});

export function containerOf({ready,reason = "",code = ""}: Ready): Container {
    if (ready) return {state:"ready",label:"바로 시작 가능",text:""};
    if (reason === "none") return {state:"prepare",label:"준비 필요",text:"처음 한 번 컨테이너를 준비합니다. 몇 분 걸릴 수 있습니다."};
    if (reason === "stopped") return {state:"prepare",label:"준비 필요",text:""};
    if (reason === "busy") return {state:"working",label:"준비 중",text:"컨테이너에서 다른 작업이 진행 중입니다."};
    // An engine that cannot be used has a code of its own.
    const engine = Object.hasOwn(blocked,code) ? code : "engine-unavailable", key = reason === "unavailable" ? engine : reason;
    if (!Object.hasOwn(blocked,key)) return unusable("컨테이너를 사용할 수 없습니다.");
    const [text,instead] = blocked[key];
    return unusable(text,instead);
}

/** The main button of a new session. It always has the same words, so it keeps its size while the container is looked at. `missing`: what to say if this computer does not have the chosen tool. */
export function startButton(environment: string, container: Container, folder: boolean, missing = ""): Main {
    if (!folder) return {label:"시작",blocked:"사용할 수 있는 폴더가 없습니다."};
    if (missing) return {label:"시작",blocked:missing};
    if (environment !== "docker" || container.state === "ready") return {label:"시작",blocked:""};
    if (container.state === "checking") return {label:"시작",blocked:"컨테이너 확인 중"};
    if (container.state === "blocked") return {label:"시작",blocked:"Docker 컨테이너를 사용할 수 없습니다."};
    return {label:"시작",blocked:""};
}
