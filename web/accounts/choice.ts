import type { App } from "../app/contract";

interface Choice { id: string; alias: string; state: "ready" | "expired" | "changed" | "login"; limit?: {until?: number} }
const notes = {ready:"",expired:"만료됨, 시작할 때 갱신",changed:"다른 계정으로 바뀜",login:"로그인 필요"};

/** Options for the dialog of a new Docker session. Send a chosen value as `account` of `sessionStart`, and nothing for the empty one. Empty without connections. */
export async function accountOptions(app: App, profile: string, runtime: string): Promise<{value: string; label: string; disabled?: boolean}[]> {
    if (!["claude","codex","antigravity"].includes(runtime)) return [];
    const found = await app.request<Choice[]>("accountChoices",{profile,runtime});
    if (!found.length) return [];
    return [{value:"",label:"자동"},...found.map(({id,alias,state,limit}) => {
        const until = limit?.until && new Date(limit.until).toLocaleString("ko-KR",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
        const note = notes[state] || (limit ? "한도 도달" + (until ? ", " + until + " 초기화" : "") : "");
        return {value:id,label:alias + (note ? " (" + note + ")" : ""),disabled:state === "changed" || state === "login"};
    })];
}
