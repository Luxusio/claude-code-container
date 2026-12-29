import { z } from "zod";
import { readBelow, removeBelow, UnsafeFile } from "@ccc/safe-files";
import { ownToolFolder } from "../../home-layout.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import type { Doing, Told } from "../application/typist.js";

/** What Antigravity gives its status line, as its documentation describes it, and as far as the hook `state` passes it on. */
export const statusEvent = z.object({state:z.string().max(100),asks:z.boolean(),waits:z.number(),at:z.number(),conversation:z.string().regex(/^[\w-]{1,200}$/).optional()});
const doings: Record<string,Doing> = {idle:"rests",working:"works",tool_use:"works",reviewing:"works",error:"failed"};
/** While it signs in or starts, and in a state that a later version may add, it takes no words of others. */
export function doingOf({state,asks,waits,at,conversation}: z.infer<typeof statusEvent>): Told {
    const doing = asks ? "asks" : doings[state] ?? "begins";
    return {doing:doing === "rests" && waits > 0 ? "works" : doing,at,...(conversation === undefined ? {} : {conversation})};
}

/** The hook also leaves the last state in a file beside its own folder, because no server may be there to hear it. A container can write there. */
const rootOf = (environment: string | undefined, profile: string | undefined) => environment === "docker" ? ownToolFolder(".gemini",profile) : featureDirectory("claude-link");
const pathOf = (environment: string | undefined, key: string) => (environment === "docker" ? "ccc-link" : "hooks") + "/states/" + key + ".json";
/** `key`: the hash of the key of a session. */
export function statusOf(environment: string | undefined, profile: string | undefined, key: string): Told | undefined {
    try { return doingOf(statusEvent.parse(JSON.parse(readBelow(rootOf(environment,profile),pathOf(environment,key),4096).toString()))); }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // It has said nothing yet, or the file is none of the hook.
        if (code === "ENOENT" || code === "ENOTDIR" || error instanceof UnsafeFile || error instanceof SyntaxError || error instanceof z.ZodError) return undefined;
        throw error;
    }
}
export function dropStatus(environment: string | undefined, profile: string | undefined, key: string) {
    try { removeBelow(rootOf(environment,profile),pathOf(environment,key)); } catch { /* There is none, or the drive is away. It holds no text. */ }
}
