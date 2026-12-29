import { antigravityLogins } from "./session-folder.js";

/** What a container gets of a folder that a tool has in the home of the user. Containers of a profile have a folder of their own for each. Nothing of
 *  this computer's one is shared: a program in a container could write there what the tool runs on this computer. Paths are relative to it. */
export interface ToolFolder {
    /** Nothing is copied. */
    empty?: true;
    /** Conversations. They are copied until no container is left that writes in the folder of this computer, so that those which were held in one go on. */
    conversations: readonly string[];
    /** Copied only as long as the container has none: the tool in there writes them for its own paths. */
    own: readonly string[];
    /** Not copied: large, or only for this computer. */
    leave: readonly string[];
}
const nothing = {conversations:[],own:[],leave:[]};
const cli = "antigravity-cli/";
export const toolFolders: Partial<Record<string,ToolFolder>> = {
    // Gemini and Antigravity. The other folders of Antigravity belong to its desktop app.
    ".gemini":{
        conversations:["tmp","ccc-kept",...["conversations","brain","media_cas"].map(name => cli + name)],
        own:["projects.json","trustedFolders.json","state.json","installation_id","user_id",
            ...["installation_id","user_id","history.jsonl","conversation_summaries.db"].map(name => cli + name)],
        leave:["tmp/bin","history","antigravity","antigravity-ide","antigravity-browser-profile","whisper_models",...["log","logs","bin","updater","tmp"].map(name => cli + name)],
    },
    // The logins are in the same database as the conversations.
    ".local/share/opencode":{...nothing,empty:true},
    // It installs the packages of its plugins there by itself.
    ".config/opencode":{...nothing,leave:["node_modules"]},
    ".agents":nothing,
    ".omx":{...nothing,leave:["logs","log"]},
};
const pattern = (shell: string) => new RegExp("^" + shell.replace(/[.+^${}()|[\]\\]/g,"\\$&").replaceAll("*",".*") + "$","i");
const logins = antigravityLogins.map(pattern), ofDatabase = /\.db-(?:wal|shm|journal)$/;
/** `talks`: conversations are still copied. */
export function isLeftOut(folder: ToolFolder, path: string, talks: boolean): boolean {
    if (folder.leave.includes(path) || !talks && folder.conversations.includes(path) || ofDatabase.test(path)) return true;
    // The tools keep their logins directly in these two. Deeper names, such as of a skill, are the user's.
    const isTop = !path.includes("/") || /^antigravity-cli\/[^/]+$/.test(path);
    return folder === toolFolders[".gemini"] && isTop && logins.some(login => login.test(path.split("/").at(-1)!));
}
export const isOwnState = (folder: ToolFolder, path: string) => folder.own.includes(path) || folder.conversations.some(place => path.startsWith(place + "/"));
