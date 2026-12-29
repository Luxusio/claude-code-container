import { providers, type Provider } from "./session.js";

/** What CCC knows about one coding CLI. The only place for these facts: environments, accounts and sessions read them here. */
export interface RuntimeFacts {
    /** Name of the program, and of the `ccc` tool and login that belong to it. */
    tool: "claude" | "codex" | "agy" | "opencode";
    /** It always tells which conversation it shows. Antigravity says it only with its first status line. Without that only the last one can be opened again. */
    reportsConversation: boolean;
    /** Its documentation names a command that opens a copy of one conversation and leaves the original alone. */
    forks: boolean;
}
export const runtimeFacts: Record<Provider, RuntimeFacts> = {
    claude:{tool:"claude",reportsConversation:true,forks:true},
    codex:{tool:"codex",reportsConversation:true,forks:true},
    antigravity:{tool:"agy",reportsConversation:false,forks:false},
    opencode:{tool:"opencode",reportsConversation:true,forks:true},
};
export { providers };
const among = <T extends Provider>(all: readonly T[]) => (runtime: string): runtime is T => (all as readonly string[]).includes(runtime);
/** They get the tools of CCC, so they can ask, hand out work and record decisions, and be the main conversation of a project. Of the others CCC knows only what they do and what they answered. */
export const toolRuntimes = ["claude","codex","opencode"] as const, hasTools = among(toolRuntimes);
export type ToolProvider = typeof toolRuntimes[number];
/** CCC runs them for one answer too, without a terminal. */
export const jobRuntimes = ["claude","codex","antigravity"] as const, hasJobs = among(jobRuntimes);
/** They take the task of an automation in a terminal, with skills and with values to report, because CCC can send them back to work until they have reported. */
export const takesTasks = among(["claude","codex"] as const);
/** By either name: that of the runtime, or that of its program. Undefined for a shell and for tools the page does not start. */
export function factsOf(name: string): RuntimeFacts | undefined {
    if (Object.hasOwn(runtimeFacts,name)) return runtimeFacts[name as Provider];
    return Object.values(runtimeFacts).find(facts => facts.tool === name);
}
