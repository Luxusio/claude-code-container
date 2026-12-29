// What stands in for the models behind threads that keep a task for their work, the same for Claude Code and Codex. Used by B15 and G70.
export const ccc = "mcp__ccc_agent__";
/** What a model does in a thread, the same behind both tools: it adds a task, reports it as done and says so. `all`: the whole conversation. `result`: what a tool said last. */
export function work({all,text,result,use}) {
    const given = all.lastIndexOf("할 일: "), isNew = given > all.lastIndexOf('"steps\\":') && given > all.lastIndexOf('"steps":'), [,title] = /할 일: ([^"\\\n]+)/.exec(all.slice(given)) ?? [];
    const task = [...(result || all).matchAll(/"id\\*":\\*"([0-9a-f-]{36})\\*"[^{}]*?revision\\*":(\d+)/g)].at(-1);
    const finish = () => use("task_update",{id:task[1],revision:Number(task[2]),finished_steps:["s1"],state:"done",result:title + " 끝",evidence:["확인함"]});
    if (/state\\*":\\*"done/.test(result)) return "끝: " + title;
    if (result) return task ? finish() : "이상한 결과: " + result.slice(0,200);
    if (isNew && title.includes("보고 없이")) return "끝: " + title;
    if (isNew) return use("task_add",{title,steps:["하기"]});
    return text.includes("이어서") && task ? finish() : undefined;
}
export const threadOf = all => all.includes("From the main conversation of this project");
export function codex({text,request,use}) {
    const all = JSON.stringify(request.input), last = request.input.at(-1);
    return threadOf(all) ? work({all,text,result:last.type === "function_call_output" ? JSON.stringify(last.output) : "",use:(name,input) => use(name,input,"mcp__ccc_agent")}) : undefined;
}
