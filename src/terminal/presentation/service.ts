import { realpathSync } from "node:fs";
import { z } from "zod";
import { ProjectError } from "../../project/domain/registry.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient, type OwnerLauncher } from "../adapters/owner-client.js";
import { size } from "../adapters/protocol.js";
import { localShell } from "../adapters/shell.js";
import { TerminalError } from "../domain/session.js";

const identity = {client:z.uuid()};
const target = z.strictObject({...identity,id:z.uuid()});
const lease = {lease:z.int().positive().optional()};
const start = z.strictObject({...identity,...size,requestId:z.uuid().optional()});
const resize = target.extend({...size,...lease});
const read = target.extend({after:z.int().nonnegative()});
const input = target.extend({data:z.string().min(1).max(16384),...lease,sequence:z.int().positive().optional()});

/** Runtimes that show a terminal. Delegated jobs have none. */
const visible = <T extends {mode: string}>(sessions: T[]) => sessions.filter(s => s.mode === "pty");

// Connects one trusted project folder to the terminal owner. Merely loading the
// UI or listing terminals must not launch a process. Disposing it only closes
// this connection: shells belong to the owner and keep running.
export function createTerminalService(root: string, options: {launcher?: OwnerLauncher} = {}) {
    const projects = nativeProjects();
    const owner = ownerClient(options);
    let disposed = false;
    const canonical = realpathSync(root);
    /** The page belongs to this folder. If the path leads elsewhere now, it must not follow. */
    function folder() {
        let now: string | undefined;
        try { now = realpathSync(canonical); } catch { /* reported below */ }
        if (now !== canonical) throw new ProjectError("folder-missing","The folder was moved or deleted. Connect its new location.");
        return canonical;
    }
    /** Existing project of this folder. Listing must not register one. */
    function project() {
        const known = projects.find(folder());
        if (!known) throw new TerminalError("owner-absent","Open a terminal first.");
        return known.project.id;
    }
    async function list() {
        const known = projects.find(folder());
        if (!known) return {sessions:[]};
        try { return {sessions:visible((await owner.call("list",{project:known.project.id})).sessions)}; }
        catch (error) {
            if (!(error instanceof TerminalError) || error.code !== "owner-absent") throw error;
            // The owner is gone. Report what it left behind instead of an empty list.
            return {sessions:visible(owner.leftovers(known.project.id)).map(s => ({...s,exited:s.state !== "running"}))};
        }
    }
    return {
        async handle(action:string, params:unknown):Promise<unknown> {
            if (disposed) throw new TerminalError("closing","The server is closing.");
            if (action === "terminalList") {
                z.strictObject({}).parse(params);
                return list();
            }
            if (action === "terminalStart") {
                const {client,cols,rows,requestId} = start.parse(params);
                const known = projects.find(folder());
                // Only a new folder is registered here. A replaced one needs the user's decision.
                const {project,checkout} = known ? projects.resolve(known.project.id,known.checkout.id) : projects.open(canonical);
                return owner.call("start",{project:project.id,client,requestId,size:{cols,rows},label:"Shell",command:localShell(checkout.path),
                    refs:{checkouts:[checkout.id],cwdRef:checkout.id,environment:"local",profile:process.env.CCC_PROFILE || "default",runtime:"shell"}},true);
            }
            switch (action) {
                case "terminalRead": {
                    const request = {project:project(),...read.parse(params)};
                    try { return await owner.call("read",request); }
                    catch (error) {
                        const left = error instanceof TerminalError && error.code === "owner-absent"
                            && owner.leftovers(request.project).find(s => s.id === request.id);
                        if (!left) throw error;
                        return {data:"",cursor:request.after,gap:true,owner:false,exited:true,state:left.state,cols:left.cols,rows:left.rows};
                    }
                }
                case "terminalInput": await owner.call("input",{project:project(),...input.parse(params)}); break;
                case "terminalResize": await owner.call("resize",{project:project(),...resize.parse(params)}); break;
                case "terminalClaim": return {ok:true,...await owner.call("claim",{project:project(),...target.parse(params)},left(params))};
                case "terminalStop": await owner.call("stop",{project:project(),...target.extend(lease).parse(params)},left(params)); break;
                default: throw new Error("Unknown terminal action.");
            }
            return {ok:true};
        },
        /** Closes the connection of this server. Ends no terminal. */
        dispose() {
            disposed = true;
            owner.close();
        }
    };
    /** A new owner may take over the records of a lost session, never its shell. */
    function left(params: unknown) {
        const {id} = z.object({id:z.uuid()}).parse(params);
        return owner.leftovers(project()).some(s => s.id === id);
    }
}
