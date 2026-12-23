import type { SourceFile } from "../../extension/domain/index.js";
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
