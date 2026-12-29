export const activityStates = ["working","waiting","ready","idle"] as const;
/** What an agent does, as far as its CLI said so itself. Never derived from output. */
export type ActivityState = typeof activityStates[number];
export interface Activity { state: ActivityState; /** Milliseconds. */ since: number }

/** Events of the CLIs that CCC listens to. Not every CLI has all of them. */
export const activityEvents = [
    "UserPromptSubmit","PostToolUse","PostToolUseFailure","PermissionRequest",
    "Notification","Stop","StopFailure","Interrupt",
] as const;
export type ActivityEvent = typeof activityEvents[number];
/** Notifications that mean the CLI waits for the user. Others, such as the end of a sign-in, say nothing about the work. */
export const waitingNotifications = ["permission_prompt","elicitation_dialog","elicitation_url_dialog","agent_needs_input"];

/** The use of a tool that an event is about. `key`: its name and input, as a hash. `agent`: the helper that uses it. `took`: how long it ran after the
 *  user allowed it. Hooks of an earlier version, and Codex in part, do not say it. */
export interface ToolUse { key: string; agent?: string; took?: number }
/** What a CLI asks the user about now. Several tools can run and ask at the same time. */
export interface Asked { since: number; tools: ToolUse[]; /** How many the user has answered, without a word about which ones. Their tools still run. */ answered?: number }
const open = (asked: Asked) => asked.tools.length > (asked.answered ?? 0) ? asked : undefined;
/** What is still asked after the user has answered. `key`: which one. Codex does not say it. */
export const askedAfter = (asked: Asked, key: string | undefined) =>
    open(key === undefined ? {...asked,answered:(asked.answered ?? 0) + 1} : {...asked,tools:asked.tools.filter(t => t.key !== key)});
/** What is still asked after a tool has ended. Undefined: nothing. A tool that ran beside the question says nothing about the answer. */
export function stillAsked({since,tools,answered = 0}: Asked, ended: ToolUse | undefined, now: number): Asked | undefined {
    if (!ended) return undefined;
    if (tools.some(t => t.key === ended.key)) {
        const left = tools.filter(t => t.key !== ended.key);
        return open({since,tools:left,answered:Math.max(0,answered - 1)});
    }
    const isBeside = tools.length > 0 && tools.every(t => t.agent !== ended.agent) || ended.took !== undefined && now - ended.took < since;
    return isBeside ? {since,tools,answered} : undefined;
}
/** What is still asked after a helper has ended. An answer without a word about its question may have been for the helper. Nobody answers its questions any more. The same ones if none was its own. */
export function askedWithout(asked: Asked, helper: string): Asked | undefined {
    const left = asked.tools.filter(t => t.agent !== helper);
    return left.length === asked.tools.length ? asked : open({...asked,tools:left,answered:Math.max(0,(asked.answered ?? 0) - (asked.tools.length - left.length))});
}
/** What is still asked after a turn of the main agent began or ended. Its own questions are over then, but a helper goes on beside it. */
export function askedByHelpers(asked: Asked | undefined): Asked | undefined {
    const helpers = asked?.tools.filter(t => t.agent !== undefined) ?? [];
    return asked && open({...asked,tools:helpers,answered:Math.max(0,(asked.answered ?? 0) - (asked.tools.length - helpers.length))});
}
/** The state after an event. The events of one session can arrive late or in another order. */
export function follow(state: ActivityState | undefined, event: ActivityEvent, notification = ""): ActivityState | undefined {
    switch (event) {
        case "UserPromptSubmit": return "working";
        case "PermissionRequest": return "waiting";
        case "Notification": return waitingNotifications.includes(notification) ? "waiting" : state;
        // A tool that ran after the user was asked shows that the user answered. A failed one shows it as well.
        // Without a state, see `afterAbsence`, it shows that the agent works.
        case "PostToolUse":
        case "PostToolUseFailure": return state === "waiting" || state === undefined ? "working" : state;
        case "Stop":
        case "StopFailure":
        case "Interrupt": return "ready";
    }
}

/** What is still true after a time in which no event could arrive. Work may have ended or come to a question meanwhile.
 *  The other states only change when the user types. That goes through CCC, except in a terminal of the user, whose next event tells. */
export const afterAbsence = (activity: Activity | undefined) => activity?.state === "working" ? undefined : activity;
