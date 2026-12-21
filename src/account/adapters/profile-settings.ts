import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PROFILE_NAME, profileClaudeJsonFile, profilesDir } from "../../home-layout.js";
import { selectHostMcpServers } from "../../mcp/domain/mcp-forward.js";
import { profileOf } from "../domain/index.js";
import { connectionStore, copiedStore } from "./store.js";

/** Folders of the user's home that agents in every profile share by default. */
const homeFolders = [".agents",".omx",".gemini"];

/** This profile keeps its own plugins, skills and MCP servers. Damaged state throws: guessing could mix two companies. */
export const isSeparate = (profile = DEFAULT_PROFILE_NAME) => profileOf(connectionStore.read(),profile).separate;

/** Host folder to mount instead of the one in the user's home. */
export function separateFolder(hostDir: string, profile = DEFAULT_PROFILE_NAME): string | undefined {
    return homeFolders.includes(hostDir) && isSeparate(profile) ? join(profilesDir(),profile,"shared",hostDir) : undefined;
}

const parse = (file: string) => { try { return selectHostMcpServers(JSON.parse(readFileSync(file,"utf8"))); } catch { return {}; } };
export const homeMcpServers = () => Object.keys(parse(join(homedir(),".claude.json"))).sort();
/** A server that the user has removed at home since is still a copy in the profile. */
export function rememberCopied(names: string[], profile = DEFAULT_PROFILE_NAME) {
    try {
        const known = copiedStore.read()[profile] ?? [];
        if (JSON.stringify(known) !== JSON.stringify(names)) copiedStore.update(all => { all[profile] = names; });
    } catch { /* A start does not fail for this. The preview of a separation lists every server that stays. */ }
}
/** MCP servers of the profile that came from the home folder, and the others. Those that CCC manages are in neither list. */
export function mcpServersOf(profile: string) {
    const copies = new Set([...homeMcpServers(),...(copiedStore.read()[profile] ?? [])]);
    const names = Object.keys(parse(profileClaudeJsonFile(profile))).filter(name => name !== "chrome-devtools" && name !== "device-lab").sort();
    return {copied:names.filter(name => copies.has(name)),own:names.filter(name => !copies.has(name))};
}
/** Each start copies the home's servers into the profile. Take them out once, then the profile's own list counts. */
export function dropHomeMcpServers(profile: string) {
    const file = profileClaudeJsonFile(profile);
    if (!existsSync(file)) return;
    const state = JSON.parse(readFileSync(file,"utf8")) as {mcpServers?: Record<string, unknown>};
    const names = mcpServersOf(profile).copied;
    if (!state.mcpServers || !names.some(name => name in state.mcpServers!)) return;
    state.mcpServers = Object.fromEntries(Object.entries(state.mcpServers).filter(([name]) => !names.includes(name)));
    // In place: containers mount this very file.
    writeFileSync(file,JSON.stringify(state,null,2),{mode:0o600});
}
