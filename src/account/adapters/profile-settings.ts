import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CccError } from "../../failure/domain/index.js";
import { DEFAULT_PROFILE_NAME, profileClaudeJsonFile, profilesDir } from "../../home-layout.js";
import { readClaudeDocument, textOf, withClaudeDocument, writeClaudeDocument } from "../../mcp/adapters/claude-document.js";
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

/** Only a missing file has no servers. Those of a damaged one would be taken for the profile's own ones and stay in it. */
function serversIn(file: string, name: string) {
    if (!existsSync(file)) return {};
    try { return selectHostMcpServers(JSON.parse(textOf(file))); }
    catch { throw new CccError("state-unreadable",name + " 파일을 읽을 수 없어 MCP 서버를 확인하지 못했습니다. 아무것도 바꾸지 않았습니다. 올바른 JSON인지 확인한 뒤 다시 시도하세요."); }
}
export const homeMcpServers = () => Object.keys(serversIn(join(homedir(),".claude.json"),"홈 폴더의 .claude.json")).sort();
const ownCopied = (all: Record<string,string[]>, profile: string) => Object.hasOwn(all,profile) ? all[profile] : undefined;
/** A server that the user has removed at home since is still a copy in the profile. */
export function rememberCopied(names: string[], profile = DEFAULT_PROFILE_NAME) {
    try {
        const known = ownCopied(copiedStore.read(),profile);
        if (JSON.stringify(known) !== JSON.stringify(names)) copiedStore.update(all => { all[profile] = names; });
    } catch { /* A start does not fail for this. The preview of a separation lists every server that stays. */ }
}
/** The names of the last start, or undefined if none is known. */
export function copiedInto(profile = DEFAULT_PROFILE_NAME): string[] | undefined {
    try { return ownCopied(copiedStore.read(),profile); } catch { return undefined; }
}
/** MCP servers of the profile that came from the home folder, and the others. Those that CCC manages are in neither list. */
export function mcpServersOf(profile: string) {
    const copies = new Set([...homeMcpServers(),...(ownCopied(copiedStore.read(),profile) ?? [])]);
    const servers = serversIn(profileClaudeJsonFile(profile),"프로필 " + profile + "의 claude.json");
    const names = Object.keys(servers).filter(name => name !== "chrome-devtools" && name !== "device-lab").sort();
    return {copied:names.filter(name => copies.has(name)),own:names.filter(name => !copies.has(name))};
}
/** Each start copies the home's servers into the profile. Take them out once, then the profile's own list counts. */
export function dropHomeMcpServers(profile: string) {
    const file = profileClaudeJsonFile(profile);
    if (!existsSync(file)) return;
    withClaudeDocument(file,() => {
        const state = JSON.parse(readClaudeDocument(file)) as {mcpServers?: Record<string, unknown>};
        const names = mcpServersOf(profile).copied;
        if (!state.mcpServers || !names.some(name => Object.hasOwn(state.mcpServers!,name))) return;
        state.mcpServers = Object.fromEntries(Object.entries(state.mcpServers).filter(([name]) => !names.includes(name)));
        writeClaudeDocument(file,JSON.stringify(state,null,2));
    });
}
