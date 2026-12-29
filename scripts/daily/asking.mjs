// What stands in for the models where one AI asks others for the user. Used by both files of B16.
export const names = {claude:"Claude",codex:"Codex",antigravity:"Antigravity"};
export const words = "장바구니를 어디에 저장할지", asked = [], woken = [];
/** What a model would do that was asked for the view of others, or that is one of these. `call`: a tool of CCC. */
function script(who, text, given, call, others, run) {
    if (text.includes("Delegated task:")) {
        asked.push(who);
        // It may look at the project, and what it tries to write there does not arrive.
        return who === "claude" ? "브라우저에 저장하는 편이 간단합니다." : run(process.platform === "win32" ? "Get-Content *.md; Set-Content made-by-the-asked x" : "cat *.md; touch made-by-the-asked");
    }
    if (given.some(g => /# .*shop/.test(g))) return "서버에 저장하세요. 기기를 바꿔도 남습니다.";
    if (text.includes(words)) return call("ask_agents",{agents:others,question:words + " 의견을 주세요.",request_id:crypto.randomUUID()});
    const results = given.flatMap(g => { const found = /\{"(?:asked|id)":.*\}/s.exec(g); try { return [JSON.parse(found[0])]; } catch { return []; } });
    const sent = results.find(r => r.asked);
    if (sent) { script[who] = {left:sent.asked.map(a => a.id),got:[]}; return "세 곳에 물었습니다. 답이 오면 정리하겠습니다."; }
    const own = script[who];
    if (text.includes("CCC delivered a message")) { woken.push(who); return call("get_agent_result",{id:own.left[0]}); }
    if (results[0]?.phase && own) {
        own.got.push(results[0]); own.left.shift();
        return own.left.length ? call("get_agent_result",{id:own.left[0]}) : "정리: " + own.got.map(r => names[r.provider] + (r.phase === "completed" ? ": " : "는 답하지 못했습니다: ") + r.result).join(" / ");
    }
    return undefined;
}
export const models = (byClaude, byCodex) => ({
    claude:({text,results,use}) => { const made = script("claude",text,results,(name,input) => use("mcp__ccc_agent__" + name,input),byClaude); return typeof made === "object" ? [made] : made; },
    codex:({text,request,use}) => {
        const last = request.input.at(-1), given = last.type === "function_call_output" ? [typeof last.output === "string" ? last.output : last.output.map(o => o.text ?? "").join("")] : [];
        return script("codex",text,given,(name,input) => use(name,input,"mcp__ccc_agent"),byCodex,cmd => use("exec_command",{cmd}));
    },
});
