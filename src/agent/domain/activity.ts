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

/** The state after an event. The events of one session can arrive late or in another order. */
export function follow(state: ActivityState | undefined, event: ActivityEvent, notification = ""): ActivityState | undefined {
    switch (event) {
        case "UserPromptSubmit": return "working";
        case "PermissionRequest": return "waiting";
        case "Notification": return waitingNotifications.includes(notification) ? "waiting" : state;
        // A tool that ran after the user was asked shows that the user answered. A failed one shows it as well.
        case "PostToolUse":
        case "PostToolUseFailure": return state === "waiting" ? "working" : state;
        case "Stop":
        case "StopFailure":
        case "Interrupt": return "ready";
    }
}
