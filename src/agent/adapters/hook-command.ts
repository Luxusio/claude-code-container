import { fileURLToPath } from "node:url";

/** The hooks in `scripts/agent-hooks`, which say there what each one does. */
export type HookName = "inbox" | "subagent" | "conversation" | "activity" | "status" | "limits" | "stopping" | "asking";
/** The command line of a hook, for the shell of the CLI. */
export type HookCommand = (name: HookName) => string;
export const hookFiles = ["hook.sh","hook.mjs"];

const quoted = (text: string) => "'" + text.replaceAll("'","'\\''") + "'";
/** `folder`: where the files are, as the CLI sees it. `node`: without one, the hook finds it.
 *  NODE_OPTIONS is for the programs of the user. Only their own status line, which the hook runs, still has to get it. */
export const hookCommand = (folder: string, node?: string): HookCommand => name =>
    (name === "status" ? "" : "/usr/bin/env -u NODE_OPTIONS ") + ["/bin/sh",quoted(folder + "/hook.sh"),name,...(node ? [quoted(node)] : [])].join(" ");
/** Straight from the installed files. */
export const packagedHooks = hookCommand(fileURLToPath(new URL("../../../scripts/agent-hooks",import.meta.url)),process.execPath);
