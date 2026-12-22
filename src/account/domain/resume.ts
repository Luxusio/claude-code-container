import { runtimeFacts, type RuntimeFacts } from "../../agent/domain/index.js";
import type { Runtime } from "./connections.js";

/** Limits for continuing an earlier conversation. Evidence: doc/account/GUIDE__profiles-and-accounts.md */
export interface ResumeRange extends Pick<RuntimeFacts, "kept" | "survivesContainer"> {
    /** Continue with another account. False: refused, because it was never verified. */
    otherAccount: boolean;
    /** A running CLI picks up a renewed login. False: it has to be resumed. */
    readsRenewedLogin: boolean;
}
const range = (runtime: Runtime, readsRenewedLogin: boolean): ResumeRange => {
    const {kept,survivesContainer} = runtimeFacts[runtime];
    return {kept,survivesContainer,otherAccount:false,readsRenewedLogin};
};
export const resumeRanges: Record<Runtime, ResumeRange> = {
    claude:range("claude",true),
    codex:range("codex",true),
    antigravity:range("antigravity",false),
};
