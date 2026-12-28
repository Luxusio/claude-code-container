import { antigravityLogins } from "./session-folder.js";

/** What of a folder in the home of the user a container shares, because the tools on this computer read it too. Paths are relative to it.
 *  Everything else is a copy, so that nothing in a container can name a program that a tool runs on this computer. */
export interface ToolFolder {
    /** Shared as it is, except for `covered`. For folders whose login and conversations lie beside each other in one level. */
    whole?: true;
    /** Made if they are missing. */
    folders: readonly string[];
    files: readonly string[];
    /** Files that are shared if they are there. An empty one could count as a login. */
    logins: readonly string[];
    /** Folders below shared ones that hold programs or repositories. A container has its own. */
    covered: readonly string[];
    /** Copied only as long as the container has none: the tool in there writes them for its own paths. */
    own: readonly string[];
    /** Not copied: large, or only for this computer. */
    leave: readonly string[];
}
const nothing = {folders:[],files:[],logins:[],covered:[],own:[],leave:[]};
const cli = "antigravity-cli/";
export const toolFolders: Partial<Record<string,ToolFolder>> = {
    // Gemini and Antigravity. The other folders of Antigravity belong to its desktop app.
    ".gemini":{
        folders:["tmp","ccc-kept",...["conversations","brain","media_cas"].map(name => cli + name)],
        files:["oauth_creds.json","google_accounts.json"],
        logins:["mcp-oauth-tokens.json",cli + "antigravity-oauth-token"],
        covered:["tmp/bin"],
        own:["projects.json","trustedFolders.json","state.json","installation_id","user_id",
            ...["installation_id","user_id","history.jsonl","conversation_summaries.db"].map(name => cli + name)],
        leave:["history","antigravity","antigravity-ide","antigravity-browser-profile","whisper_models",...["log","logs","bin","updater","tmp"].map(name => cli + name)],
    },
    // Its conversations are in a database, which needs its folder. `auth.json` lies beside it.
    ".local/share/opencode":{...nothing,whole:true,covered:["worktree","bin","snapshot"]},
    // It installs the packages of its plugins there by itself.
    ".config/opencode":{...nothing,leave:["node_modules"]},
    ".agents":nothing,
    ".omx":{...nothing,leave:["logs","log"]},
};
const pattern = (shell: string) => new RegExp("^" + shell.replace(/[.+^${}()|[\]\\]/g,"\\$&").replaceAll("*",".*") + "$","i");
const logins = antigravityLogins.map(pattern), ofDatabase = /\.db-(?:wal|shm|journal)$/;
export function isLeftOut(folder: ToolFolder, path: string): boolean {
    if ([...folder.leave,...folder.folders,...folder.files,...folder.logins].includes(path) || ofDatabase.test(path)) return true;
    // The tools keep their logins directly in these two. Deeper names, such as of a skill, are the user's.
    const isTop = !path.includes("/") || /^antigravity-cli\/[^/]+$/.test(path);
    return folder === toolFolders[".gemini"] && isTop && logins.some(login => login.test(path.split("/").at(-1)!));
}
export const isOwnState = (folder: ToolFolder, path: string) => folder.own.includes(path);
