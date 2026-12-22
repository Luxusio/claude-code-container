import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { createInterface } from "node:readline";
import type { BoundNativeRuntimeRunner } from "../../container-runtime.js";
import { profileClaudeJsonFile } from "../../home-layout.js";
import { sessionClaudeState } from "../domain/session-account.js";
import { reportKept, reportUnsaved } from "./kept-work.js";
import { nativeLoginHost, readLogin, type LoginHost, type LoginResult, type Tool } from "./login.js";
import { readProfileJson } from "./private-file.js";
import { accountMemory, endFolder, endHome, loginFiles, loginRemoved, prepareFolder, prepareHome, retryEarlier, secret, stillUnsaved,
    unsaved } from "./session-folder.js";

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
    agy: {variable:"HOME",home:""},
    claude: {variable:"CLAUDE_CONFIG_DIR",home:"/home/ccc/.claude"},
    codex: {variable:"CODEX_HOME",home:"/home/ccc/.codex"},
};

/** Also names the folder for work whose own name is taken, so it starts with the day on which the session started. */
function sessionName() {
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, "0")).join("-");
    return `${day}-${randomUUID()}`;
}

/** Exit code of a script that could not write. */
const full = 28;
/** Exit code of a look for a file that is not there. */
const missing = 27;
/** Runs a script in the container and returns its exit code. The credential travels through stdin only. */
function execute(runner: BoundNativeRuntimeRunner, target: string, script: string, args: string[], input?: string): Promise<number | null> {
    return new Promise(resolve => {
        let child: ChildProcess;
        try { child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script, "ccc-login", ...args], { stdio: ["pipe", "ignore", "ignore"], timeout: 10000 }); }
        catch { return resolve(null); }
        child.once("error", () => resolve(null));
        child.once("close", resolve);
        // Without a free file descriptor there are no streams, only the "error" event.
        child.stdin?.on("error", () => { /* The exit code tells the result. */ });
        child.stdin?.end(input ?? "");
    });
}

/** Creates the private folders and keeps them exactly as long as this process holds the pipe.
 *  The kernel closes the pipe even when CCC is killed, so no credential outlives the session. */
function hold(runner: BoundNativeRuntimeRunner, target: string, prepare: string, end: string, args: string[]): Promise<() => void> {
    return new Promise((resolve, reject) => {
        const failed = () => { clearTimeout(timer); child.stdin?.end(); reject(new Error("Session login folder unavailable")); };
        // Own process group: Ctrl+C in the terminal is meant for the CLI, not for this helper.
        const script = prepare + "; echo ready; trap '' HUP INT TERM; /bin/cat >/dev/null || :; exec >/dev/null; " + end;
        const child = runner.spawn(["exec", "-i", target, "/bin/sh", "-ec", script, "ccc-login", ...args],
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

/** Moves the work of earlier sessions. Neither the start nor the end of this session waits for it. If it is broken off, the next start goes on. */
function retry(runner: BoundNativeRuntimeRunner, target: string) {
    let child: ChildProcess;
    try {
        child = runner.spawn(["exec", target, "/bin/sh", "-c", retryEarlier, "ccc-login"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
    } catch { return; }
    child.once("error", () => { /* Nothing was removed. */ });
    // Without a free file descriptor there are no streams.
    const output = child.stdout as Socket | undefined;
    if (!output) return;
    child.unref();
    output.unref();
    const lines: string[] = [];
    createInterface({ input: output }).on("line", line => { lines.push(line); }).once("close", () => {
        reportKept(lines.filter(line => line !== stillUnsaved), "an earlier session", runner.spawnSync, target);
        if (lines.includes(stillUnsaved)) reportUnsaved("an earlier session");
    });
}

/**
 * Gives one session its own login folder, or the home of its account for Antigravity. Only the short-lived access token goes
 * into the container's memory, which is small and shared by everything in it. Settings and conversations are links, so a
 * credential write cannot reach the shared profile.
 */
export async function stageLogin(request: StagedLogin, target: string, runner: BoundNativeRuntimeRunner, host: LoginHost = nativeLoginHost()) {
    const { tool, identity, sources = ["mac"], shared = false, profile } = request;
    const layout = layouts[tool], id = sessionName(), ofAccount = tool === "agy";
    const memory = accountMemory + (ofAccount ? identity : id);
    const directory = ofAccount ? "/home/ccc/.ccc-agy-" + identity.slice(0, 16) : "/home/ccc/.ccc-session-" + id;
    // Antigravity keeps conversations per account. How it would treat those of another account was never checked.
    const store = shared && layout.home ? layout.home : "/home/ccc/.ccc-mac-" + identity;
    const [prepare, end, places] = ofAccount ? [prepareHome(shared), endHome, [memory, `${memory}/session-${id}`, store, directory]]
        : [prepareFolder(tool), endFolder(tool), [memory, directory, store]];
    const environment: [string, string][] = [[layout.variable, directory]];
    const read = () => readLogin(tool, identity, sources, host).catch((): LoginResult => ({state:"unreadable"}));
    // Stage with exclusive creation and an atomic rename. Never forward token
    // values through Docker argv, environment, logs or host temporary files.
    const put = (folder: string, file: string, content: string, after = ":") => execute(runner, target,
        `umask 077; set -C; test ! -L "$1"; cd "$1"; p=".pending-$3"; ` +
        `/bin/cat > "$p" || { /bin/rm -f "$p"; exit ${full}; }; /bin/mv -fT "$p" "$2"; ${after}`,
        [folder, file, randomUUID(), directory + "/" + loginFiles[tool]], content);
    // A CLI may replace the link when it saves its login. Then it would never see a renewed one.
    const putLogin = (payload: string) => put(memory, secret, payload, 'if [ ! -L "$4" ]; then /bin/ln -sfn "$1/$2" "$4"; fi');
    const opened = await read();
    if (opened.state === "unreadable") throw new Error("Could not stage the login. The Keychain gave no answer. Unlock it, then try again.");
    if (opened.state !== "ready") throw new Error(opened.state === "changed" ? "The selected account is no longer signed in there. Choose the account again."
        : "Could not stage the login. Sign in to the selected account again and restart CCC.");
    const first = opened.login;
    // Contains MCP servers, never the account.
    const state = tool === "claude" ? sessionClaudeState(shared ? readProfileJson(profileClaudeJsonFile(profile), 2 ** 24) : undefined) : undefined;
    const release = await hold(runner, target, prepare, end, places)
        .catch(() => { throw new Error("Could not stage the login. Check the container and restart CCC."); });
    retry(runner, target);
    const written = (state ? await put(directory, ".claude.json", JSON.stringify(state)) : 0) || await putLogin(first.payload);
    if (written !== 0) {
        release();
        throw new Error("Could not stage the login. " + (written === full ? noRoom : "Check the container and restart CCC."));
    }
    let current = first, warned = false, advisedResume = false, busy = false;
    /** All sessions of an Antigravity account share one login file, so a sign-out in one of them removes it for all. */
    const signedOut = async () => ofAccount
        && await execute(runner, target, `[ -e "$1" ] || exit ${missing}`, [directory + "/" + loginFiles[tool]]) === missing;
    async function follow() {
        const next = await read();
        const stale = next.state === "ready" && (next.login.payload !== current.payload || await signedOut());
        const written = stale ? await putLogin(next.login.payload) : 0;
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
            let lines: string[] = [], status: number | null = null;
            try {
                const ended = runner.spawnSync(["exec", target, "/bin/sh", "-c", end, "ccc-login", ...places],
                    { timeout: 30000, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
                status = ended.status;
                lines = ended.stdout.split("\n");
            } catch { /* Reported below. */ }
            release();
            reportKept(lines.filter(line => line !== loginRemoved), "this session", runner.spawnSync, target);
            if (status === unsaved) return reportUnsaved("this session");
            if (status === 0) return;
            if (!lines.includes(loginRemoved)) {
                console.error("[ccc] Login cleanup could not be verified. Stop the container to clear its shared memory.");
                return;
            }
            console.error("[ccc] The login of this session is removed. Its files are still on their way into the profile. "
                + "If the container stops before that, the next session with an account of its own goes on.");
        },
    };
}
