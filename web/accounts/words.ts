import { register } from "../app/errors";
import { withParticle } from "../app/particle";
import type { Tone } from "../ui";

export type Runtime = "claude" | "codex" | "antigravity";
export const names: Record<Runtime,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const place = (source: string) => source === "mac" ? "이 컴퓨터에서 직접 실행할 때" : "프로필 " + source + "의 로그인";
/** What a change does. The server names the facts, `v` are the names they are about. */
const facts: Record<string,[text: (v: string) => string, tone: Tone]> = {
    "same-login":[v => "이미 연결한 " + withParticle(v,"과","와") + " 같은 로그인입니다. 하나로 합치고 이름은 " + v + " 그대로 둡니다.","off"],
    "replaces-login":[v => "이 프로필에 연결된 " + v + " 계정을 대신합니다.","off"],
    "login-stays":[() => "로그인은 건드리지 않습니다. 각 도구가 직접 보관합니다.","good"],
    "running-stay":[() => "실행 중인 세션의 계정은 바뀌지 않습니다.","good"],
    "own-login-again":[v => "새 " + v + " 세션은 계정을 확인하지 않고 이 프로필에 로그인된 계정으로 시작합니다.","off"],
    "home-servers-leave":[v => "홈 폴더에서 복사한 MCP 서버를 이 프로필에서 뺍니다: " + v,"wait"],
    "home-servers-return":[v => "홈 폴더의 MCP 서버를 이 프로필에도 다시 복사합니다: " + v,"off"],
    "own-servers-stay":[v => "이 프로필에 남는 MCP 서버: " + v + ". 필요 없으면 이 프로필의 세션에서 지우세요.","off"],
    "own-folders":[() => "Codex Skill 폴더와 Antigravity 폴더도 바뀝니다. 기존 폴더의 내용은 지우지 않습니다.","off"],
    "container-replaced":[() => "이 프로필의 컨테이너는 세션을 모두 끝낸 뒤 다시 만들어야 합니다. 그 전에는 새 세션이 시작되지 않을 수 있습니다.","wait"],
    "antigravity-separate":[() => "별도 설정을 쓰는 동안에는 Antigravity에 이 프로필용으로 따로 로그인해야 합니다.","off"],
    "folder-created":[() => "빈 프로필을 만듭니다. 플러그인, Skill, MCP는 처음부터 다른 프로필과 나뉩니다. 첫 세션에서 로그인하세요.","good"],
};
export interface Fact { fact: string; values?: string[] }
export const effectOf = ({fact,values}: Fact) => ({text:facts[fact]?.[0](values?.join(", ") ?? "") ?? "계정 설정을 변경합니다.",tone:facts[fact]?.[1] ?? "off"});

register("account",{
    changed:"미리 본 뒤 상태가 바뀌었습니다. 바뀐 내용을 다시 확인하세요.",
    "account-login":"여기에 쓸 수 있는 로그인이 없습니다. 먼저 로그인하세요.",
    "account-unidentified":"어느 계정인지 아직 알 수 없습니다. 그 프로필에서 AI 도구를 한 번 실행한 뒤 다시 시도하세요.",
    "invalid-name":"소문자나 숫자로 시작해 소문자, 숫자, 점, 하이픈, 밑줄로 64자까지 쓸 수 있습니다. 점으로 끝나거나 Windows 예약어(con, prn, aux, nul, com0–9, lpt0–9)는 빼고 입력하세요.",
    "name-taken":"이미 쓰는 프로필 이름입니다. 다른 이름을 쓰세요.",
    "unknown-profile":"이 프로필이 더 이상 없습니다. 목록을 다시 확인하세요.",
    "unknown-account":"이 계정은 더 이상 이 프로필에 연결되어 있지 않습니다. 목록을 다시 확인하세요.",
});
