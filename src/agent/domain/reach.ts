/** `waiting`: its CLI has not taken it. `handed`: it took it. `unsure`: the CLI went away in between, so nobody can tell whether it read it.
 *  `entered`: it is a prompt now, and the CLI writes it into its conversation in a moment.
 *  `refused`: its CLI said that it did not take it, so nothing was done with it.
 *  `kept`: its session ended before its CLI took it. Only the user sends it again, because the work before it was cut off. */
export type Reach = "waiting" | "handed" | "unsure" | "entered" | "refused" | "kept";
/** It is certain that the conversation of the CLI does not have it. */
export const isApart = (reach: Reach | undefined) => reach === "waiting" || reach === "kept" || reach === "refused";
