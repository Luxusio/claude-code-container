import type { Next } from "./errors";

const script = (url: string, shell = "bash") => ({windows:`powershell -ExecutionPolicy ByPass -c "irm ${url}.ps1 | iex"`,other:`curl -fsSL ${url}.sh | ${shell}`});
/** What each maker says how its command is installed. */
export const installs: Record<string,{name: string; command: string; run: {windows: string; other: string}}> = {
    claude:{name:"Claude Code",command:"claude",run:script("https://claude.ai/install")},
    codex:{name:"Codex",command:"codex",run:script("https://chatgpt.com/codex/install","sh")},
    antigravity:{name:"Antigravity",command:"agy",run:script("https://antigravity.google/cli/install")},
};
/** For the computer where CCC runs, because the command runs there. */
export const commandOf = (tool: string, platform: string | undefined) => installs[tool].run[platform === "win32" ? "windows" : "other"];
/** Finds a tool by its name in CCC or by its command. */
const toolOf = (value: unknown) => Object.entries(installs).find(([id,{command}]) => id === value || command === value)?.[0];
/** Why it cannot start here, and what helps. `value`: the tool, if somebody said which. */
export function lacking(value: unknown) {
    const tool = toolOf(value);
    if (tool === undefined) return typeof value === "string" ? "이 컴퓨터에서 " + value + " 명령을 찾지 못했습니다. 설치한 뒤 다시 시도하세요." : "고른 도구가 이 컴퓨터에 없습니다. 설치한 뒤 다시 시도하거나 다른 도구를 고르세요.";
    const {name,command} = installs[tool];
    return `CCC가 ${name}를 쓰려면 이 컴퓨터에 ${command} 명령이 있어야 하는데, 실행되는 것을 찾지 못했습니다.` + (tool === "claude" ? " Claude 앱에 들어 있는 것은 그 앱만 쓸 수 있습니다." : "")
        + " 아래 버튼으로 설치하거나, Docker가 있으면 새 세션에서 실행 위치를 Docker로 고르세요.";
}
export function installNext(value: unknown): Next | undefined {
    const tool = toolOf(value);
    return tool === undefined ? undefined : {label:installs[tool].name + " 설치",panel:"install",scope:{tool}};
}
