import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PROFILE_NAME, profileClaudeJsonFile, profilesDir } from "../../home-layout.js";
import { selectHostMcpServers } from "../../mcp/domain/mcp-forward.js";
import { profileOf } from "../domain/index.js";
import { connectionStore } from "./store.js";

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
/** Each start copies the home's servers into the profile. Take them out once, then the profile's own list counts. */
export function dropHomeMcpServers(profile: string) {
    const file = profileClaudeJsonFile(profile === DEFAULT_PROFILE_NAME ? undefined : profile);
    if (!existsSync(file)) return;
    const state = JSON.parse(readFileSync(file,"utf8")) as {mcpServers?: Record<string, unknown>};
    const names = homeMcpServers();
    if (!state.mcpServers || !names.some(name => name in state.mcpServers!)) return;
    state.mcpServers = Object.fromEntries(Object.entries(state.mcpServers).filter(([name]) => !names.includes(name)));
    // In place: containers mount this very file.
    writeFileSync(file,JSON.stringify(state,null,2),{mode:0o600});
}
