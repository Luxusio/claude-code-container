import type { Task } from "./task.js";

/** Told with the first prompt of a conversation. */
const rule = "CCC keeps a list of tasks that the user follows in the CCC page. When work that the user asked for takes several steps, add it with task_add before you start, "
    + "with a short title and steps in the language of the user. Report each step with task_update as soon as it is finished, not all at the end. "
    + "When all of it is finished, set state done with a one-line result and evidence such as a commit or a test run. You decide that yourself, the user can reopen it. With task_show you fill the page on which the user looks at the work, for example with pictures before and after. "
    + "If you cannot go on without the user, set state blocked with the reason. Do not add questions or changes that take one step. Put no secrets in it.";
const shown = 3, length = 80;
const cut = (text: string) => JSON.stringify(text.length > length ? text.slice(0,length - 1) + "…" : text);
function line({id,revision,title,steps,state}: Task) {
    const next = steps.find(s => !s.done), done = steps.filter(s => s.done).length;
    return `- ${cut(title)} (id ${id}, revision ${revision}${steps.length ? `, ${done}/${steps.length} steps` : ""}${state === "blocked" ? ", blocked" : ""})`
        + (next ? ` next: ${next.id} ${cut(next.title)}` : steps.length ? " all steps are finished" : "");
}
/** For the next prompt of a session. `first`: its conversation has not heard the rule. */
export function briefing(own: Task[], first: boolean) {
    const open = own.slice(0,shown).map(line);
    return [first && rule,open.length && "Your open tasks in CCC. Keep them up to date with task_update:\n" + open.join("\n")].filter(Boolean).join("\n");
}
