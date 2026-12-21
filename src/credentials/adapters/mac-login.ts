import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { BoundNativeRuntimeRunner } from "../../container-runtime.js";
import { profileClaudeJsonFile } from "../../home-layout.js";
import { sessionClaudeState } from "../domain/session-account.js";
import { nativeLoginHost, readLogin, type LoginHost, type LoginResult, type Tool } from "./login.js";
import { readProfileJson } from "./private-file.js";

export interface StagedLogin {
    tool: Tool;
    identity: string;
    /** Where this login is stored on the host. Default: the login of the Mac. */
    sources?: string[];
    /** Share settings and conversations of the mounted profile. Otherwise they stay in the container. */
    shared?: boolean;
    profile?: string;
}
const noRoom = "The container has no space left. Free its /dev/shm or its disk, or restart it.";
const layouts = {
    agy: {file:".gemini/antigravity-cli/antigravity-oauth-token",variable:"HOME",home:""},
    claude: {file:".credentials.json",variable:"CLAUDE_CONFIG_DIR",home:"/home/ccc/.claude"},
    codex: {file:"auth.json",variable:"CODEX_HOME",home:"/home/ccc/.codex"},
};

/** Exit code of a script that could not write. */
const full = 28;
/** Runs a script in the container and returns its exit code. The credential travels through stdin only. */
function execute(runner: BoundNativeRuntimeRunner, target: string, script: string, args: string[], input?: string): Promise<number | null> {
    return new Promise(resolve => {
        let child: ChildProcess;
        try { child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script, "ccc-login", ...args], { stdio: ["pipe", "ignore", "ignore"], timeout: 10000 }); }
        catch { return resolve(null); }
        child.once("error", () => resolve(null));
        child.once("close", resolve);
        child.stdin!.on("error", () => { /* The exit code tells the result. */ });
        child.stdin!.end(input ?? "");
    });
}

/** Creates the private folders and keeps them exactly as long as this process holds the pipe.
 *  The kernel closes the pipe even when CCC is killed, so no credential outlives the session. */
function hold(runner: BoundNativeRuntimeRunner, target: string, script: string, args: string[]): Promise<() => void> {
    return new Promise((resolve, reject) => {
        const failed = () => { clearTimeout(timer); child.stdin?.end(); reject(new Error("Session login folder unavailable")); };
        // Own process group: Ctrl+C in the terminal is meant for the CLI, not for this helper.
        const child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script + "; echo ready; trap '' HUP INT TERM; /bin/cat >/dev/null || :; /bin/rm -rf -- \"$1\" \"$2\"", "ccc-login", ...args],
            { stdio: ["pipe", "pipe", "ignore"], detached: true });
        const timer = setTimeout(failed, 10000);
        child.once("error", failed);
        child.once("close", failed);
        child.stdin!.on("error", () => { /* Closed by the container. */ });
        child.stdout!.once("data", () => {
            clearTimeout(timer);
            child.unref();
            let released = false;
            child.once("close", () => { if (!released) console.error("[ccc] The login folder of this session was closed. Start the session again if the CLI asks for a login."); });
            resolve(() => { released = true; child.stdin!.end(); });
        });
    });
}

// Files in a profile that belong to one account or one process. Everything else is a setting or a conversation.
const ofProcess = "*daemon*|app-server*|*.sock|*.socket|*.pid|*.lock|*.log";
const personal = {
    claude: ofProcess + "|*auth*|*credential*|*token*|*cache*|statsig|telemetry|debug|backups|ide|jobs|sessions|session-env|shell-snapshots|remote-settings.json|policy-limits.json",
    codex: ofProcess + "|*auth*|*credential*|*token*|*cache*|*.sqlite*|sqlite|log|logs|tmp|shell_snapshots|installation_id|version.json|cloud*",
    agy: ofProcess + "|*auth*|*cred*|*account*|*token*|*cache*|log|logs|tmp|history|installation_id|user_id|antigravity-cli|conversations|brain|media_cas",
};
/** Links what the profile already has, unless the session folder has its own. Hidden files are never settings here.
 *  Whatever holds a socket or pipe belongs to a running process, which can use another account. */
const link = (from: string, to: string, tool: Tool) => `for f in ${from}/*; do n="\${f##*/}"; if [ ! -e "$f" ] || [ -e "${to}/$n" ] || [ -L "${to}/$n" ]; then continue; fi; case "$n" in ${personal[tool]}) continue;; esac; `
    + `if [ -n "$(/usr/bin/find -H "$f" -maxdepth 2 '(' -type s -o -type p ')' 2>/dev/null)" ]; then continue; fi; /bin/ln -s "$f" "${to}/$n"; done`;

/**
 * Gives one session its own login folder. Only the short-lived access token goes into the container's memory, which is small
 * and shared by everything in it. Settings and conversations are links, so a credential write cannot reach the shared profile.
 */
export async function stageLogin(request: StagedLogin, target: string, runner: BoundNativeRuntimeRunner, host: LoginHost = nativeLoginHost()) {
    const { tool, identity, sources = ["mac"], shared = false, profile } = request;
    const layout = layouts[tool], id = randomUUID(), memory = "/dev/shm/ccc-login-" + id;
    const directory = "/home/ccc/.ccc-session-" + id, secret = "credential";
    // Antigravity keeps conversations per account. How it would treat those of another account was never checked.
    const store = shared && layout.home ? layout.home : "/home/ccc/.ccc-mac-" + identity;
    const environment: [string, string][] = [[layout.variable, directory]];
    const read = () => readLogin(tool, identity, sources, host).catch((): LoginResult => ({state:"unavailable"}));
    // Stage with exclusive creation and an atomic rename. Never forward token
    // values through Docker argv, environment, logs or host temporary files.
    const put = (folder: string, file: string, content: string, after = ":") => execute(runner, target,
        `umask 077; set -C; test ! -L "$1"; cd "$1"; p=".pending-$3"; /bin/cat > "$p" || { /bin/rm -f "$p"; exit ${full}; }; /bin/mv -fT "$p" "$2"; ${after}`, [folder, file, randomUUID(), directory + "/" + layout.file], content);
    // A CLI may replace the link when it saves its login. Then it would never see a renewed one.
    const putLogin = (payload: string) => put(memory, secret, payload, 'if [ ! -L "$4" ]; then /bin/ln -sfn "$1/$2" "$4"; fi');
    const setup = [
        // A container that was stopped keeps the folders of its sessions, but not their logins.
        'umask 077; for d in /home/ccc/.ccc-session-*; do if [ -d "$d" ] && [ ! -d "/dev/shm/ccc-login-${d##*.ccc-session-}" ]; then /bin/rm -rf -- "$d"; fi; done',
        '/bin/mkdir "$1"; /bin/mkdir "$2"; /bin/mkdir -p "$3"',
        ...(tool === "agy" ? [
            '/bin/mkdir -p "$2/.gemini/antigravity-cli"; dirs=""; files=""; /bin/ln -s /home/ccc/.local "$2/.local"; for d in conversations brain media_cas; do /bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "$2/.gemini/antigravity-cli/$d"; done',
            ...(shared ? ['if [ -e /home/ccc/.agents ]; then /bin/ln -s /home/ccc/.agents "$2/.agents"; fi',
                link("/home/ccc/.gemini", "$2/.gemini", tool), link("/home/ccc/.gemini/antigravity-cli", "$2/.gemini/antigravity-cli", tool)] : []),
        ] : [tool === "claude"
            ? 'dirs="projects plugins skills agents commands rules output-styles"; files="settings.json CLAUDE.md"'
            : '/bin/ln -s /home/ccc/.codex/packages "$2/packages"; dirs="sessions archived_sessions skills plugins prompts rules agents memories"; files="config.toml AGENTS.md hooks.json history.jsonl session_index.jsonl"']),
        'for d in $dirs; do /bin/mkdir -p "$3/$d"; /bin/ln -s "$3/$d" "$2/$d"; done',
        'for f in $files; do /bin/ln -s "$3/$f" "$2/$f"; done',
        ...(tool === "agy" ? [] : [link("$3", "$2", tool)]),
        `/bin/ln -s "$1/${secret}" "$2/${layout.file}"`,
    ].join("; ");
    const opened = await read();
    if (opened.state !== "ready") throw new Error(opened.state === "changed" ? "The selected account is no longer signed in there. Choose the account again."
        : "Could not stage the login. Sign in to the selected account again and restart CCC.");
    const first = opened.login;
    // Contains MCP servers, never the account.
    const state = tool === "claude" ? sessionClaudeState(shared ? readProfileJson(profileClaudeJsonFile(profile), 2 ** 24) : undefined) : undefined;
    const release = await hold(runner, target, setup, [memory, directory, store]).catch(() => { throw new Error("Could not stage the login. Check the container and restart CCC."); });
    const written = (state ? await put(directory, ".claude.json", JSON.stringify(state)) : 0) || await putLogin(first.payload);
    if (written !== 0) {
        release();
        throw new Error("Could not stage the login. " + (written === full ? noRoom : "Check the container and restart CCC."));
    }
    let current = first, warned = false, advisedResume = false, busy = false;
    async function follow() {
        const next = await read();
        const written = next.state === "ready" && next.login.payload !== current.payload ? await putLogin(next.login.payload) : 0;
        if (next.state !== "ready" || written !== 0) {
            if (!warned) console.error("[ccc] Cannot renew the login of this session. " + (written === full ? noRoom : "Check the original account.") + " No account switch was attempted.");
            warned = true;
            return;
        }
        // The embedded server in AGY 1.6.1 caches its initial token. Never
        // interrupt an active turn or replay a prompt to force a reload.
        if (tool === "agy" && next.login.payload !== first.payload && !advisedResume) {
            console.error("[ccc] Antigravity login renewed. If this CLI reports token expiry, resume with ccc agy --conversation <id>.");
            advisedResume = true;
        }
        current = next.login;
        warned = false;
    }
    const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void follow().finally(() => { busy = false; });
    }, 60_000);
    timer.unref();
    return {
        environment,
        dispose() {
            clearInterval(timer);
            let removed = false;
            try { removed = runner.spawnSync(["exec", target, "/bin/rm", "-rf", "--", memory, directory], { timeout: 10000, stdio: "ignore" }).status === 0; }
            catch { /* Reported below. */ }
            release();
            if (!removed) console.error("[ccc] Login cleanup could not be verified. Stop the container to clear its shared memory.");
        },
    };
}
