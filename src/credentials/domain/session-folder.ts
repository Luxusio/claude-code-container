/** What the folder of one session shares with the profile. A name in no list is shared if the profile has it. What the session created
 *  itself moves there at the end, under a second name in `ccc-kept` if its own is taken. For Antigravity it is the home of one account:
 *  work does not move or end with a session there. */
export interface SessionFolder {
    /** Created in the profile before the session starts, so that a CLI which writes them for the first time writes there. */
    folders: readonly string[];
    files: readonly string[];
    /** Files that the CLI itself writes again and again. Of those whose name is taken only the newest version is kept. */
    rewritten: readonly string[];
    /** Shell patterns of names that belong to one account or one process. They are not shared and end with the session. */
    ended: readonly string[];
}

const ofProcess = ["*daemon*","app-server*","*.sock","*.socket","*.pid","*.lock","*.log"];
const ofAccount = ["*auth*","*credential*","*token*","*cache*"];
export const antigravityLogins = [...ofAccount,"*cred*","*account*"];
export const sessionFolders: Record<"claude" | "codex" | "agy", SessionFolder> = {
    claude:{
        folders:["projects","plugins","skills","agents","commands","rules","output-styles","plans","file-history","todos","tasks"],
        files:["settings.json","CLAUDE.md","history.jsonl","keybindings.json"],
        rewritten:["settings.json","history.jsonl"],
        ended:[...ofProcess,...ofAccount,"statsig","telemetry","debug","backups","ide","jobs","sessions","session-env",
            "shell-snapshots","remote-settings.json","policy-limits.json"],
    },
    codex:{
        folders:["sessions","archived_sessions","skills","plugins","prompts","rules","agents","memories"],
        files:["config.toml","AGENTS.md","hooks.json","history.jsonl","session_index.jsonl"],
        rewritten:["config.toml","history.jsonl","session_index.jsonl"],
        ended:[...ofProcess,...ofAccount,"*.sqlite*","sqlite","log","logs","tmp","shell_snapshots","installation_id","version.json","cloud*"],
    },
    // Conversations are kept per account. How this CLI would treat those of another account was never checked.
    agy:{
        folders:["conversations","brain","media_cas"],
        // Below ~/.gemini. The only ones that go from an account to the profile, and so into new containers.
        files:["antigravity-cli/settings.json","antigravity-cli/keybindings.json"],
        rewritten:[],
        ended:[...ofProcess,...antigravityLogins,"log","logs","tmp","history","installation_id",
            "user_id","antigravity-cli","conversations","brain","media_cas"],
    },
};
