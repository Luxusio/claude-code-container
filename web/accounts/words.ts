import { register } from "../app/errors";
import type { Tone } from "../ui";

export type Runtime = "claude" | "codex" | "antigravity";
export const names: Record<Runtime,string> = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const place = (source: string) => source === "mac" ? "이 컴퓨터의 로그인" : "프로필 " + source + "의 로그인";
export const renewals = {host:"이 컴퓨터에서 한 번만 갱신",cli:"컨테이너 안의 CLI가 갱신"};
/** Variables of the terminal command that choose an account. */
export const pools: Record<Runtime,string> = {claude:"CCC_CLAUDE_ACCOUNTS",codex:"CCC_CODEX_ACCOUNTS",antigravity:"CCC_AGY_ACCOUNTS"};

/** What a change does. The server names the facts, `v` are the names they are about. */
const facts: Record<string,[text: (v: string) => string, tone: Tone]> = {
    "same-login":[v => "이미 연결한 " + v + "과(와) 같은 계정입니다. 하나로 합치고 한도와 세션 수를 함께 셉니다.","off"],
    "replaces-login":[v => "이 자리에 있던 " + v + " 계정의 연결을 대신합니다. CCC가 옮겨 보관하던 로그인이면 지워지므로, 다시 쓰려면 새로 로그인해야 합니다.","bad"],
    "chooses-connected":[v => "이제 이 프로필의 새 " + v + " 세션은 연결한 계정 중에서만 고릅니다. 프로필 자체 로그인도 쓰려면 따로 연결하세요.","off"],
    "renewal-host":[() => "로그인은 이 컴퓨터에서 갱신하고 세션에는 단기 인증만 전달합니다.","good"],
    "renewal-cli":[() => "로그인은 컨테이너 안의 CLI가 직접 갱신합니다. 여러 세션이 동시에 만료되면 한 세션이 실패할 수 있습니다.","wait"],
    "login-moves":[v => "프로필 " + v + "의 Codex 로그인 파일(auth.json)을 컨테이너가 볼 수 없는 이 컴퓨터의 폴더로 옮깁니다. 지금 이 로그인으로 실행 중인 Codex가 있으면 먼저 끝내세요. 끝내지 않으면 다시 로그인해야 할 수 있습니다.","wait"],
    "login-copy":[() => "그 프로필에는 스스로 갱신할 수 없는 단기 인증만 남깁니다. Claude 세션, Shell, 스크립트에서 부른 Codex는 이 인증을 쓰며, 이 프로필의 Docker 세션이나 Shell을 CCC로 새로 열 때 만료된 인증을 갱신합니다. 갱신이 늦어지면 기다리지 않고 엽니다.","off"],
    "login-back":[() => "연결을 해제하면 로그인 파일을 원래 자리로 돌려놓습니다. 그 자리에 다른 로그인이 있으면 해제하기 전에 알려 드립니다. 이전 버전의 CCC로 돌아가려면 먼저 연결을 해제하세요. 그대로 돌아가면 단기 인증이 끝난 뒤 다시 로그인해야 합니다.","off"],
    "login-returns":[v => "옮겨 보관하던 Codex 로그인 파일을 프로필 " + v + "에 돌려놓습니다. 이후에는 컨테이너 안의 Codex가 갱신합니다. 실행 중인 Codex 세션은 지금 받은 인증이 끝나면 새로 시작해야 할 수 있습니다.","wait"],
    "login-newer":[v => "프로필 " + v + "에 같은 계정으로 새로 로그인한 파일이 있어 그것을 남깁니다. 옮겨 보관하던 이전 로그인은 지웁니다.","wait"],
    "login-waits":[v => "프로필 " + v + "에 지금 다른 로그인이 있어 그것을 그대로 두고, 옮겨 보관하던 로그인은 이 컴퓨터에 남겨 둡니다. 그 다른 로그인에서 로그아웃하면 남겨 둔 로그인을 다시 쓰고, 다른 로그인을 계정으로 연결하면 남겨 둔 로그인을 지웁니다.","wait"],
    "login-dropped":[v => "프로필 " + v + "에서 연결을 해제할 때 이 컴퓨터에 남겨 둔 다른 계정의 로그인을 지웁니다. 그 계정을 다시 쓰려면 새로 로그인해야 합니다.","bad"],
    "login-stays":[() => "저장된 로그인은 지우거나 바꾸지 않습니다.","good"],
    "running-stay":[() => "실행 중인 세션의 계정은 바뀌지 않습니다.","good"],
    "own-login-again":[v => "새 " + v + " 세션은 다시 이 프로필 자체 로그인을 씁니다.","off"],
    "home-servers-leave":[v => "홈 폴더에서 복사한 MCP 서버를 이 프로필에서 뺍니다: " + v,"wait"],
    "home-servers-return":[v => "홈 폴더의 MCP 서버를 이 프로필에도 다시 복사합니다: " + v,"off"],
    "own-servers-stay":[v => "이 프로필에 남는 MCP 서버: " + v + ". 필요 없으면 분리한 뒤 세션에서 지우세요.","off"],
    "own-servers-leave":[() => "이 프로필에만 등록한 Claude MCP 서버는 다음 시작 때 지워집니다.","bad"],
    "own-folders":[() => "Codex Skill 폴더와 Antigravity 폴더도 바뀝니다. 기존 폴더의 내용은 지우지 않습니다.","off"],
    "container-replaced":[() => "이 프로필의 컨테이너는 세션을 모두 끝낸 뒤 다시 만들어야 합니다. 그 전에는 새 세션이 시작되지 않을 수 있습니다.","wait"],
    "antigravity-separate":[() => "별도 설정을 쓰는 동안에는 Antigravity에 이 프로필용으로 따로 로그인해야 합니다.","off"],
    "folder-created":[() => "빈 프로필을 만듭니다. Plugin, Skill, MCP는 처음부터 다른 프로필과 나뉩니다. 첫 세션에서 로그인하세요.","good"],
};
export interface Fact { fact: string; values?: string[] }
export const effectOf = ({fact,values}: Fact) => ({text:facts[fact]?.[0](values?.join(", ") ?? "") ?? fact,tone:facts[fact]?.[1] ?? "off"});

register("account",{
    changed:"미리 본 뒤 상태가 바뀌었습니다. 바뀐 내용을 다시 확인하세요.",
    "account-renewal":"CCC가 보관한 로그인을 지금 갱신하고 있습니다. 잠시 뒤 다시 시도하세요.",
    "account-login":"여기에 쓸 수 있는 로그인이 없습니다. 먼저 로그인하세요.",
    "account-unidentified":"어느 계정인지 아직 알 수 없습니다. 그 프로필에서 CLI를 한 번 실행한 뒤 다시 시도하세요.",
    "name-taken":"이미 쓰는 프로필 이름입니다.",
    "unknown-profile":"이 프로필이 더 이상 없습니다. 목록을 다시 확인하세요.",
    "unknown-account":"이 계정은 더 이상 이 프로필에 연결되어 있지 않습니다. 목록을 다시 확인하세요.",
    unsupported:"이 로그인은 컨테이너만 갱신할 수 있어 자기 프로필에서만 쓸 수 있습니다.",
});
