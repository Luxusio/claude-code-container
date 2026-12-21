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
const layouts = {
    agy: {file:".gemini/antigravity-cli/antigravity-oauth-token",variable:"HOME",home:""},
    claude: {file:".credentials.json",variable:"CLAUDE_CONFIG_DIR",home:"/home/ccc/.claude"},
    codex: {file:"auth.json",variable:"CODEX_HOME",home:"/home/ccc/.codex"},
};

/** Runs a script in the container. The credential travels through stdin only. */
function execute(runner: BoundNativeRuntimeRunner, target: string, script: string, args: string[], input?: string): Promise<boolean> {
    return new Promise(resolve => {
        let child: ChildProcess;
        try { child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script, "ccc-login", ...args], { stdio: ["pipe", "ignore", "ignore"], timeout: 10000 }); }
        catch { return resolve(false); }
        child.once("error", () => resolve(false));
        child.once("close", code => resolve(code === 0));
        child.stdin!.on("error", () => { /* The exit code tells the result. */ });
        child.stdin!.end(input ?? "");
    });
}

/** Creates the private folder and keeps it exactly as long as this process holds the pipe.
 *  The kernel closes the pipe even when CCC is killed, so no credential outlives the session. */
function hold(runner: BoundNativeRuntimeRunner, target: string, script: string, args: string[]): Promise<() => void> {
    return new Promise((resolve, reject) => {
        const failed = () => { clearTimeout(timer); child.stdin?.end(); reject(new Error("Session login folder unavailable")); };
        // Own process group: Ctrl+C in the terminal is meant for the CLI, not for this helper.
        const child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script + "; echo ready; trap '' HUP INT TERM; /bin/cat >/dev/null || :; /bin/rm -rf -- \"$1\"", "ccc-login", ...args],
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

/**
 * Gives one session its own login folder in the container's memory. Only the short-lived access token goes there.
 * Settings and conversations are links, so a credential write cannot reach the shared profile.
 */
export async function stageLogin(request: StagedLogin, target: string, runner: BoundNativeRuntimeRunner, host: LoginHost = nativeLoginHost()) {
    const { tool, identity, sources = ["mac"], shared = false, profile } = request;
    const layout = layouts[tool];
    const directory = "/dev/shm/ccc-login-" + randomUUID();
    // Antigravity keeps conversations per account. Its profile layout is not known well enough to share it.
    const store = shared && layout.home ? layout.home : "/home/ccc/.ccc-mac-" + identity;
    const environment: [string, string][] = [[layout.variable, directory]];
    const read = () => readLogin(tool, identity, sources, host).catch((): LoginResult => ({state:"unavailable"}));
    // Stage with exclusive creation and an atomic rename. Never forward token
    // values through Docker argv, environment, logs or host temporary files.
    const put = (file: string, content: string) => execute(runner, target,
        'umask 077; set -C; test ! -L "$1"; cd "$1"; /bin/cat > ".pending-$3"; /bin/mv -fT ".pending-$3" "$2"', [directory, file, randomUUID()], content);
    // Preserve ordinary settings and resumable transcripts outside. The login
    // and every file the CLI adds on its own stay in tmpfs.
    const setup = [
        'umask 077; /bin/mkdir "$1"; /bin/mkdir -p "$2"',
        tool === "agy"
            ? '/bin/mkdir -p "$1/.gemini/antigravity-cli"; dirs=""; files=""; /bin/ln -s /home/ccc/.local "$1/.local"; for d in conversations brain media_cas; do /bin/mkdir -p "$2/$d"; /bin/ln -s "$2/$d" "$1/.gemini/antigravity-cli/$d"; done'
            : tool === "claude"
            ? 'dirs="projects plugins skills agents commands"; files="settings.json CLAUDE.md"'
            : '/bin/ln -s /home/ccc/.codex/packages "$1/packages"; dirs="sessions archived_sessions skills plugins prompts"; files="config.toml AGENTS.md history.jsonl session_index.jsonl"',
        'for d in $dirs; do /bin/mkdir -p "$2/$d"; /bin/ln -s "$2/$d" "$1/$d"; done',
        'for f in $files; do /bin/ln -s "$2/$f" "$1/$f"; done',
    ].join("; ");
    const opened = await read();
    if (opened.state !== "ready") throw new Error(opened.state === "changed" ? "The selected account is no longer signed in there. Choose the account again."
        : "Could not stage the login. Sign in to the selected account again and restart CCC.");
    const first = opened.login;
    // Contains MCP servers, never the account.
    const state = tool === "claude" ? sessionClaudeState(shared ? readProfileJson(profileClaudeJsonFile(profile), 2 ** 24) : undefined) : undefined;
    const release = await hold(runner, target, setup, [directory, store]).catch(() => { throw new Error("Could not stage the login. Check the container and restart CCC."); });
    if ((state && !await put(".claude.json", JSON.stringify(state))) || !await put(layout.file, first.payload)) {
        release();
        throw new Error("Could not stage the login. Check the container and restart CCC.");
    }
    let current = first, warned = false, advisedResume = false, busy = false;
    async function follow() {
        const next = await read();
        if (next.state !== "ready" || (next.login.payload !== current.payload && !await put(layout.file, next.login.payload))) {
            if (!warned) console.error("[ccc] Cannot renew the login of this session. Check the original account. No account switch was attempted.");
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
            try { removed = runner.spawnSync(["exec", target, "/bin/rm", "-rf", "--", directory], { timeout: 10000, stdio: "ignore" }).status === 0; }
            catch { /* Reported below. */ }
            release();
            if (!removed) console.error("[ccc] Login cleanup could not be verified. Stop the container to clear its shared memory.");
        },
    };
}
