const rule = "Before you begin, add a task for this work with task_add. When it is done, report it with task_update: result and evidence. If only the user can help, set it to blocked with the reason.)";
/** Goes with work that a conversation gives away. Without a report nobody could tell the user that it is done. */
export const howToReport = {
    main:"\n\n(From the main conversation of this project in CCC. " + rule,
    assistant:"\n\n(From the user's main agent in CCC. " + rule,
};
/** The words without what CCC adds for the agent. `from`: who gave the work away. Undefined: these are words of the user. */
export function orderIn(said: string): {text: string; from?: keyof typeof howToReport} {
    for (const from of ["main","assistant"] as const) if (said.includes(howToReport[from])) return {text:said.replace(howToReport[from],""),from};
    return {text:said};
}
