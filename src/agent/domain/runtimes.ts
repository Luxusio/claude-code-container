import type { Provider } from "./session.js";

/** What CCC knows about one coding CLI. The only place for these facts: environments, accounts and sessions read them here. */
export interface RuntimeFacts {
    /** Name of the program, and of the `ccc` tool and login that belong to it. */
    tool: "claude" | "codex" | "agy";
    /** Its prompt hook tells which conversation it shows. Otherwise only the last one can be opened again. */
    reportsConversation: boolean;
    /** Its documentation names a command that opens a copy of one conversation and leaves the original alone. */
    forks: boolean;
}
export const runtimeFacts: Record<Provider, RuntimeFacts> = {
    claude:{tool:"claude",reportsConversation:true,forks:true},
    codex:{tool:"codex",reportsConversation:true,forks:true},
    antigravity:{tool:"agy",reportsConversation:false,forks:false},
};
/** By either name: that of the runtime, or that of its program. Undefined for a shell and for tools the page does not start. */
export function factsOf(name: string): RuntimeFacts | undefined {
    if (Object.hasOwn(runtimeFacts,name)) return runtimeFacts[name as Provider];
    return Object.values(runtimeFacts).find(facts => facts.tool === name);
}
