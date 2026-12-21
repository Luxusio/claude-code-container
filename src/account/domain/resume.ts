import type { Runtime } from "./connections.js";

/** Limits for continuing an earlier conversation. Evidence: doc/account/GUIDE__profiles-and-accounts.md */
export interface ResumeRange {
    /** Where the conversation is kept. */
    kept: "profile" | "container";
    /** Its files outlive the container. */
    survivesContainer: boolean;
    /** Continue with another account. False: refused, because it was never verified. */
    otherAccount: boolean;
    /** A running CLI picks up a renewed login. False: it has to be resumed. */
    readsRenewedLogin: boolean;
}
export const resumeRanges: Record<Runtime, ResumeRange> = {
    claude:{kept:"profile",survivesContainer:true,otherAccount:false,readsRenewedLogin:true},
    codex:{kept:"profile",survivesContainer:true,otherAccount:false,readsRenewedLogin:true},
    antigravity:{kept:"container",survivesContainer:false,otherAccount:false,readsRenewedLogin:false},
};
