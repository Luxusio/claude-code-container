import type { Problem } from "../../src/automation/domain/rule.js";
import { createStep, mayBeDone } from "../app/change";
import { RequestError, type Send } from "../app/contract";
import type { startRule } from "./rule";

interface Made { id: string; revision: number; active?: number; problems: Problem[]; unread: {hash: string}[] }

/** The automation behind a list of issues, made in several steps. One that no list uses in the end is removed again. */
export function createRuleMaker() {
    const making = createStep<{id: string}>();
    const kept = new Set<string>();
    let unused: string | undefined;
    async function drop(send: Send) {
        const id = unused;
        unused = undefined;
        // It starts nothing by itself, so the user need not hear that it stayed.
        if (id) await send("automationDelete",{rule:id}).catch(() => undefined);
    }
    return {
        drop,
        /** Whether there is one that no list uses. */
        left:() => unused !== undefined,
        /** Gives the ID of the automation, turned on. Asking again for the same goes on with the step that failed. */
        async make(send: Send, rule: ReturnType<typeof startRule>) {
            const {id} = await making(rule,requestId => send("automationCreate",{requestId,...rule}));
            if (unused !== id) { await drop(send); if (!kept.has(id)) unused = id; }
            // It may be further than its creation, if something after that failed the last time.
            let now = await send<Made>("automationRead",{rule:id});
            const wrong = now.problems.find(p => !p.warning);
            if (wrong) throw new RequestError("invalid",wrong.text,undefined,{kind:"input"});
            // The user has seen the text that is sent and pressed the button for it.
            if (now.unread.length) now = await send("automationReview",{rule:now.id,hashes:now.unread.map(u => u.hash)});
            if (now.active === undefined) await send("automationActivate",{rule:now.id,revision:now.revision});
            return now.id;
        },
        /** Stores what uses it. After an unclear answer it may be in use, so it stays. */
        async use(id: string, save: () => Promise<unknown>) {
            try { await save(); }
            catch (error) {
                if (mayBeDone(error)) { kept.add(id); if (id === unused) unused = undefined; }
                throw error;
            }
            kept.add(id);
            if (id === unused) unused = undefined;
        },
    };
}
