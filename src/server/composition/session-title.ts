import { cleanName } from "../../agent/domain/name.js";

export const labels = {shell:"Shell",claude:"Claude",codex:"Codex",antigravity:"Antigravity",gemini:"Gemini",opencode:"OpenCode"};
/** The name of a runtime. One of an extension brings its own. */
export const labelOf = (runtime: string) => Object.hasOwn(labels,runtime) ? labels[runtime as keyof typeof labels] : "확장";
/** One short line, as the terminal owner accepts it. The owner adds a number. `otherwise`: the name without a title. */
export function named(title: string | undefined, runtime: string, otherwise = runtime) {
    const about = cleanName(title ?? "",50);
    return about ? about + " · " + runtime : otherwise;
}
/** What a title of `named` says before the runtime and its number. */
export const aboutOf = (title = "") => title.includes(" · ") ? title.slice(0,title.lastIndexOf(" · ")) : undefined;
