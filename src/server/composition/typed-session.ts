import { realPath } from "../../real-path.js";
import { randomUUID } from "node:crypto";
import { claudeLink, codexLink, containerHooks } from "../../agent/adapters/claude-link.js";
import { nativeArguments } from "../../agent/adapters/native.js";
import { agentEnvironment, guestUrl } from "../../agent/adapters/launch.js";
import { isProvider } from "../../agent/domain/session.js";
import { linkedCodexVariable } from "../../environment/domain/environment.js";
import { kindOf } from "../../failure/domain/index.js";
import { tooWideForProject } from "../../folder-access.js";
import { nativeProjects } from "../../project/composition/native.js";
import { listSessions, openTerminal, ownerClient, fenceInput, type OwnerClient, type OwnerLauncher } from "../../terminal/adapters/owner-client.js";
import { hasWindow, inWindow, windowSize } from "../../terminal/adapters/window.js";
import { attached, type HeldSession } from "../../terminal/application/attached.js";
import { Hold } from "../../terminal/application/hold.js";
import { endVariable } from "../../program-end.js";
import { TerminalError } from "../../terminal/domain/session.js";
import type { Command } from "../../terminal/ports/host.js";
import { runningServer, startTyped, type TypedSession } from "../adapters/state.js";
import { labelOf, named } from "./session-title.js";
import { referencesOf, resolveFolders } from "./session-place.js";

/** The same `ccc` command again, in a terminal that every window can show. `link`: how its CLI reaches the server, and takes what the user writes
 *  in the page. The program of CCC that does this for Codex does not know every option a user can type, so `ccc codex` alone goes through it. */
export function typedCommand({program,before,tool,words,env,runtime,profile}: TypedSession, cwd: string, link?: {port: number; key: string}): Command {
    const [file,...start] = program;
    const own = link && isProvider(runtime) ? {url:guestUrl(link.port),key:link.key} : undefined;
    const [,...options] = own && isProvider(runtime) ? nativeArguments(runtime,own.url,undefined,undefined,[],
        {hooks:containerHooks(runtime,profile),skills:runtime === "claude" ? [claudeLink(profile)] : []}) : [""];
    const linked: Record<string,string> = own && runtime === "codex" && !words.length ? {[linkedCodexVariable]:codexLink(profile)} : {};
    return {file,args:[...start,...before,tool,...options,...words],cwd,mode:"pty",env:{...env,...(link && isProvider(runtime) ? agentEnvironment(runtime,link.port,link.key,env,{profile}) : {}),...linked}};
}
export const typedReferences = (place: ReturnType<typeof resolveFolders>, {profile,runtime}: TypedSession) =>
    referencesOf(place,{environment:"docker",profile,runtime,origin:"user"});

/** Without a server nobody hears what the agent does. A server that starts later lists the session all the same. */
async function openAlone(owner: OwnerClient, typed: TypedSession) {
    const projects = nativeProjects(), {project,checkout} = projects.open(typed.folder), place = resolveFolders(projects,project.id,{checkout:checkout.id});
    const {client,cols,rows,requestId,runtime} = typed;
    return Hold.during(hold => openTerminal(owner,{project:project.id,client,id:randomUUID(),requestId,size:{cols,rows},
        label:named(undefined,labelOf(runtime)),refs:typedReferences(place,typed),command:typedCommand(typed,place.cwd)},hold));
}

function held(owner: OwnerClient, project: string, id: string, client: string): HeldSession {
    const target = {project,id}, mine = {...target,client};
    return {
        read:after => owner.call("read",{...mine,after,wait:10000}),
        claim:() => owner.call("claim",mine),
        input:(data,lease,sequence) => owner.call("input",{...mine,data,lease,sequence}),
        fence:(lease,sequence) => fenceInput(owner,{...mine,lease,sequence}),
        resize:(size,lease) => owner.call("resize",{...mine,...size,lease}),
        async result() {
            try { return await owner.call("settled",{...target,wait:0}); }
            catch (error) {
                if (!(error instanceof TerminalError) || error.code !== "owner-absent") throw error;
                const left = (await listSessions(owner,project)).find(s => s.id === id);
                if (!left) throw new TerminalError("not-found","This session is no longer listed.");
                return left;
            }
        },
    };
}
const farewell = {
    stopped:"[ccc] This session was ended in CCC Web.",
    lost:"[ccc] The process that held this terminal is gone, and the session with it.",
    unknown:"[ccc] CCC could not confirm that this session ended, so it may still be running. Look for it in CCC Web, and end it there before you start the same work again.",
    left:"[ccc] This window left the session.",
};
/** Only a server can show a session whose window was closed. */
const isShown = async () => (await runningServer().catch(() => undefined)) !== undefined;

export type Typed = Pick<TypedSession,"program" | "folder" | "before" | "tool" | "words" | "runtime" | "profile">;
/** Opens what the user typed as a session that the page sees as well, and shows it here until it ends. The exit code of it,
 *  or undefined if nothing was opened and the command should do its work itself, as it did before there were sessions. */
export async function openTyped(typed: Typed, launcher?: OwnerLauncher): Promise<number | undefined> {
    const folder = realPath(typed.folder);
    // The command itself says that such a folder is no project.
    if (!hasWindow() || tooWideForProject(folder)) return undefined;
    const client = randomUUID(), word = randomUUID(), env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string,string] => e[1] !== undefined));
    const request: TypedSession = {...typed,folder,env:{...env,[endVariable]:word},client,...windowSize(),requestId:randomUUID()}, owner = ownerClient(launcher ? {launcher} : {});
    try {
        let session: {id: string; project: string};
        try {
            const server = await runningServer();
            session = server ? await startTyped(server,request) : await openAlone(owner,request);
        } catch (error) {
            const {code = "",message} = error as {code?: string; message: string};
            // It may run already, so the command must not do the same once more.
            if (kindOf(code) === "unsure") throw new TerminalError("unconfirmed","CCC could not confirm that this session was opened. Look for it in CCC Web before you repeat the command.");
            console.error("[ccc] This session is not shown in CCC Web: " + message);
            return undefined;
        }
        const {id,project} = session, own = held(owner,project,id,client);
        const stop = async () => {
            await own.claim();
            await owner.call("stop",{project,id,client});
        };
        const outcome = await inWindow(window => attached(own,window),() => ({
            async closed() { if (!await isShown()) await stop(); },
            told:stop,
        }),word);
        if (outcome.signal !== undefined) return 128 + outcome.signal;
        if (outcome.kind === "ended") return outcome.code;
        console.error(farewell[outcome.kind]);
        return 1;
    } finally { owner.close(); }
}
