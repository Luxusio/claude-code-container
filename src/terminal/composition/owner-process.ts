// The process that owns every PTY of one OS user. Web servers come and go around it.
import "@ccc/device-lab/program-search.js";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { ownProcessRecord } from "@ccc/device-lab/device-lab-process-identity.js";
import { noted } from "../../failure/adapters/incidents.js";
import { terminalSessions, type TerminalSessions } from "../application/sessions.js";
import { lastingAbsence } from "../domain/absence.js";
import { recovered, type SessionRecord } from "../domain/session.js";
import { nativeTerminalHost, survivor } from "../adapters/node-pty.js";
import { libraryMissing, ownerStatus } from "../adapters/owner-client.js";
import { heldPorts } from "../adapters/held-ports.js";
import { ownerHttp, ownerListener } from "../adapters/owner-server.js";
import { helperFile, journalFile, journalOwner, lockFile, ownerDirectory, preparePrivateDirectory, publishDescriptor, readDescriptor, readJournal,
    removeStaleSockets, setJournalAside, showLife, endLife, withdrawDescriptor, writeJournal } from "../adapters/state.js";
import { keepWindowsLibrary } from "../adapters/windows-console.js";

const emptyMs = 5000;           // nothing to keep
const finishedMs = 30 * 60000;  // only ended sessions, kept for reading
const watchMs = 1000;
const homelessMs = 60000;       // a network folder or an external disk may come back

/** `unreadable`: something else than its absence keeps CCC from seeing it. */
function homeFolder(): "there" | "absent" | "unreadable" {
    try { return statSync(homedir()).isDirectory() ? "there" : "absent"; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable"; }
}

function earlier(directory: string): SessionRecord[] {
    try {
        const now = Date.now();
        return readJournal(directory).map(r => recovered(r,r.state === "running" || r.state === "unknown" ? survivor(r) : "gone",now));
    } catch (error) {
        // Never overwrite evidence of sessions that may still run.
        console.error("Session journal set aside: " + (error as Error).message);
        setJournalAside(directory);
        return [];
    }
}

async function main() {
    // Strict for the files of the owner. What the user makes in a terminal gets the usual rights.
    const umask = process.umask(0o077), directory = ownerDirectory();
    preparePrivateDirectory(directory);
    const id = randomUUID(), key = randomBytes(32).toString("hex");
    const ports = heldPorts();
    let sessions: TerminalSessions | undefined;
    let server: Server | undefined;
    let lastUse = Date.now();
    let stopping = false;
    let self: Parameters<typeof showLife>[1] | undefined;

    /** Undefined unless clients can read who the owner is. */
    const published = () => { try { return existsSync(directory) ? readDescriptor(directory) : undefined; } catch { return undefined; } };
    /** Clients can read the address, and it still leads to an owner. Deleting only the socket would hide every shell for good. */
    const reachable = () => {
        const owner = published();
        return owner !== undefined && (owner.id !== id || process.platform === "win32" || existsSync(owner.socket));
    };
    /** Why the last write failed. The state check tries again: a session missing here would be forgotten if this process died. */
    let unsaved = "";
    const save = () => {
        const other = published();
        // Two owners can only meet if all state was deleted. Never overwrite the other's journal.
        if (!sessions || (other && other.id !== id)) return void (unsaved = "");
        try {
            writeJournal(directory,id,sessions.records());
            unsaved = "";
        } catch (error) {
            // The names of temporary files differ each time. One line per cause is enough.
            const cause = (error as NodeJS.ErrnoException).code ?? "unknown";
            if (cause !== unsaved) console.error("Session journal not saved: " + (error as Error).message);
            unsaved = cause;
        }
    };
    const journal = () => {
        // The end of a session counts as use, so its output stays readable for a while.
        lastUse = Date.now();
        save();
    };
    async function listen(manager: TerminalSessions) {
        const next = ownerHttp(ownerListener(id,key,manager,ports,() => { lastUse = Date.now(); },() => void shutdown()));
        const socket = process.platform === "win32" ? "\\\\.\\pipe\\ccc-pty-" + randomUUID() : join(directory,randomBytes(3).toString("hex") + ".s");
        if (process.platform !== "win32" && Buffer.byteLength(socket) > 103) throw new Error("The home folder path is too long for a local socket.");
        let identity: ReturnType<typeof ownProcessRecord>;
        try {
            next.listen(socket);
            await once(next,"listening");
            identity = ownProcessRecord();
            if (!identity) throw new Error("Unable to identify the terminal owner process.");
            publishDescriptor(directory,{version:1,id,key,socket,identity});
        } catch (error) {
            // Nobody can find this address, and the next attempt opens another one.
            next.close();
            throw error;
        }
        self = identity;
        // Loading can take seconds on the first start. That was not idle time.
        lastUse = Date.now();
        showLife("terminals",identity);
        server?.close();
        server = next;
    }

    const won = await withSharedMutationLockAsync(lockFile(directory),async () => {
        if ((await ownerStatus(directory)).kind !== "absent") return false;
        removeStaleSockets(directory);
        keepWindowsLibrary(directory);
        const host = nativeTerminalHost(journal,directory,umask);
        sessions = terminalSessions(host,earlier(directory));
        await listen(sessions);
        return true;
    },{waitMs:15000});
    if (!won) process.exit(0);
    const manager = sessions!;

    async function shutdown() {
        if (stopping) return;
        stopping = true;
        ports.close();
        // Refuses new shells from here on. A successor waits for the lock, so it cannot
        // write its journal before this one has written its last.
        const ended = manager.dispose();
        if (existsSync(directory)) await withSharedMutationLockAsync(lockFile(directory),async () => {
            await ended;
            const last = journalOwner(directory), successor = published();
            const replaced = (successor && successor.id !== id) || (last.state === "owner" && last.id !== id);
            if (!replaced && manager.size()) {
                if (last.state === "unreadable") setJournalAside(directory);
                journal();
            }
            // Nothing left to report, so leave no state either. An unreadable journal stays, and the next owner sets it aside.
            if (!replaced && !manager.size() && last.state !== "unreadable") rmSync(journalFile(directory),{force:true});
            rmSync(helperFile(directory),{force:true});
            withdrawDescriptor(directory,id);
            endLife("terminals",process.pid);
        },{waitMs:15000}).catch(error => console.error("Last state not saved: " + (error as Error).message));
        await ended;
        // Answer requests that are already on their way with "closing". Resetting them
        // would leave their senders unsure whether something was started.
        await new Promise(next => setTimeout(next,200));
        setTimeout(() => process.exit(0),300);
        server?.close(() => process.exit(0));
    }
    for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,() => void shutdown());
    process.on("SIGHUP",() => { /* The terminal that started the server closed. */ });
    // One faulty request must not take down every shell of the user.
    process.on("uncaughtException",error => noted("Unexpected",error));
    process.on("unhandledRejection",error => noted("Unexpected",error));

    let checking = false, reported = "";
    const homeless = lastingAbsence(homelessMs);
    setInterval(() => {
        const idle = Date.now() - lastUse;
        if (checking || stopping) return;
        checking = true;
        void (async () => {
            if (!manager.busy() && idle > (manager.size() ? finishedMs : emptyMs)) {
                const before = lastUse;
                if (!await ports.used()) return manager.busy() || lastUse !== before ? undefined : shutdown();
                lastUse = Date.now();
            }
            const home = homeFolder(), forGood = homeless(home === "absent",Date.now());
            // Without its home folder nothing can be saved or repaired. Programs that run go on, whether it comes back or not.
            if (home !== "there") return forGood && !manager.busy() ? shutdown() : undefined;
            if (self) showLife("terminals",self);
            if (!reachable()) {
                // Removed or damaged. Nobody else can end or show these shells, so become reachable again.
                preparePrivateDirectory(directory);
                await withSharedMutationLockAsync(lockFile(directory),async () => {
                    if (reachable()) return;
                    await listen(manager);
                    journal();
                },{waitMs:5000});
            }
            if (unsaved) save();
            reported = "";
        })().catch(error => {
            const {message} = error as Error;
            if (message !== reported) noted("State check",error);
            reported = message;
        }).finally(() => { checking = false; });
    },watchMs);
}

/** Opens one terminal and ends. Before an update this proves that the PTY library and its helper work. */
async function check() {
    // The temporary folder that a server was started with may be gone, so its own place is used. Without a server nothing is created there.
    const place = ownerDirectory() + "-check", directory = existsSync(dirname(place)) ? place : mkdtempSync(join(tmpdir(),"ccc-check-"));
    try {
        const host = nativeTerminalHost(() => {},directory);
        const code = await new Promise<number | undefined>(done => {
            host.open({mode:"pty",file:process.execPath,args:["-e",""],cwd:realpathSync(homedir()),env:process.env as Record<string,string>},{cols:80,rows:24},() => {},done);
        });
        if (code !== 0) throw new Error("No terminal can be opened.");
    } finally { rmSync(directory,{recursive:true,force:true}); }
    process.exit(0);
}

(process.argv[2] === "check" ? check() : main()).catch(error => {
    console.error("Terminal owner: " + (error as Error).message);
    process.exit((error as {code?: string}).code === "owner-library-missing" ? libraryMissing : 1);
});
