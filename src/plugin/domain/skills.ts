import type { SourceFile } from "./package.js";
import { pluginFile, type Plugin } from "./plugin.js";

const json = (path: string, value: unknown): SourceFile => ({path,bytes:new TextEncoder().encode(JSON.stringify(value,null,2) + "\n")});

/** What a CLI loads itself: the skills alone. CCC connects the servers, so a copy that named them would start them twice. */
export function skillCopy(cli: "claude" | "codex", plugin: Plugin, files: readonly SourceFile[]): SourceFile[] {
    const skills = files.filter(f => plugin.skills.includes(/^skills\/([^/]+)\//.exec(f.path)?.[1] ?? ""));
    const about = {name:plugin.name,...(plugin.version ? {version:plugin.version} : {}),...(plugin.description ? {description:plugin.description} : {}),
        ...(plugin.author ? {author:{name:plugin.author}} : {})};
    const manifest = cli === "claude" ? json(".claude-plugin/plugin.json",about)
        : json(pluginFile,{$schema:"https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",...about});
    return [manifest,...skills];
}

export interface SkillEntry {
    plugin: string;
    /** The folder below `skills/`. It names the skill in what CCC keeps. */
    skill: string;
    /** What a CLI calls it after `<plugin>:`. Usually the same as `skill`. */
    command: string;
    description: string;
    /** What to write after the command, such as `[issue-number]`. */
    hint?: string;
    /** False if a user may not start it directly, by the wish of its author or because its head cannot be read. */
    callable: boolean;
    /** False if the agent does not find it by itself. */
    automatic: boolean;
}
const words = (value: unknown, most: number) => typeof value === "string" ? value.replace(/\s+/g," ").trim().slice(0,most) : "";
/** The head of a SKILL.md and what follows it. */
export function skillParts(text: string) {
    const [,head,body] = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text) ?? [undefined,"",text];
    return {head,body};
}
/** Understands a SKILL.md as Claude Code does: every field may be missing. `value`: what its head says, unless it cannot be read. */
export function describeSkill(plugin: string, skill: string, body: string | undefined, head: {value: unknown} | undefined): SkillEntry {
    const value = head?.value, given = typeof value === "object" && value !== null && !Array.isArray(value);
    const fields = given ? value as Record<string,unknown> : {}, isRead = !!head && (given || value === null || value === undefined);
    const name = fields.name === undefined || fields.name === null ? skill : String(fields.name), isNamed = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u.test(name);
    const first = body?.split("\n").map(line => line.replace(/^#+\s*/,"").trim()).find(Boolean);
    const hint = Array.isArray(fields["argument-hint"]) ? "[" + fields["argument-hint"].join(", ") + "]" : fields["argument-hint"];
    return {plugin,skill,command:isNamed ? name : skill,description:words(fields.description,1024) || words(first,1024),
        ...(words(hint,200) ? {hint:words(hint,200)} : {}),
        callable:isRead && isNamed && fields["user-invocable"] !== false,automatic:fields["disable-model-invocation"] !== true};
}
