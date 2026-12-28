import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Decision } from "../../agent/application/asks.js";
import { answerTo } from "../../agent/domain/index.js";
import { allowedFolders, allowFolder, forgetFolder, isSameFolder, leavingFolders, openableFolder, placeInContainer, takeFolder } from "../../folder-access.js";
import { isElsewhere } from "../../real-path.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { FolderRequestStore } from "../adapters/state.js";
import type { FolderChange, FolderRequest } from "../domain/environment.js";

const refusals = {
    "not-absolute":"Give the full path as the user's computer has it, for example C:\\Users\\name\\photos or /home/name/photos.",
    missing:"There is no such folder on the user's computer. Ask the user where it is.",
    "too-wide":"That is a whole drive or home folder. Ask for the one folder that you need.",
    elsewhere:"That folder is on another computer. Ask the user to put what you need into a folder of this one.",
    settings:"The settings of CCC are never opened.",
    own:"That is in the project, which you have already.",
};
/** What the user picks besides yes and no. */
export const onlyRead = "read";

/** An agent in a container asks for a folder of the computer, and the user decides on a card. Nothing is copied. */
export function folderRequests({projects,sessions,services,events,report}: FeatureContext, change: (change: FolderChange) => Promise<unknown>, store: FolderRequestStore) {
    type Asks = NonNullable<ReturnType<NonNullable<typeof services.delegation>["asks"]>>;
    const forget = (id: string) => store.update(all => {
        const at = all.findIndex(r => r.id === id);
        if (at < 0) return false;
        all.splice(at,1);
        return true;
    });
    const changed = (project: string) => { events.publish({type:"environment.chosen",project}); };
    async function open(project: string, root: string, path: string, readonly: boolean) {
        if (!isSameFolder({path},root)) throw new ServerError("folder-not-attached","The folder is gone or leads to another one.");
        // Attached first: a folder that the container does not have must not count as opened.
        try { await change({root,path,open:true,...(readonly ? {readonly} : {})}); }
        catch (error) {
            // Some containers of the project may have it already.
            const before = allowedFolders(root).find(f => f.path === path);
            if (!before) allowFolder(root,{path,at:Date.now()});
            await (before ? change({root,path,open:true,...(before.readonly ? {readonly:true} : {})}) : close(project,root,path)).catch(report);
            throw error;
        }
        allowFolder(root,{path,at:Date.now(),...(readonly ? {readonly:true} : {})});
    }
    /** Throws while a program in a container still uses it. The folder stays on the list as `leaving` then. */
    async function close(project: string, root: string, path: string) {
        takeFolder(root,path);
        changed(project);
        await change({root,path,open:false});
        forgetFolder(root,path);
        changed(project);
    }
    /** Shows the card. The request is kept until the session knows the decision, because the server may end before that. */
    function ask(asks: Asks, root: string, {id,project,session,path,reason,readonly}: FolderRequest) {
        const at = placeInContainer(path);
        asks.ask(session,{id,tool:"folder_request",about:{description:reason,folder:path,...(readonly ? {access:onlyRead} : {})}},async ({allow,answers}: Decision) => {
            const reads = readonly || answers?.access === onlyRead;
            if (allow) await open(project,root,path,reads);
            services.delegation?.registry(project)?.tell(session,allow
                ? `The user opened the folder ${path} for you. In this container it is ${at}${reads ? ", read only" : ". What you change there is changed in the original"}.`
                : `The user did not open the folder ${path}. Do not ask for it again. Go on without it, or say what you cannot do.`,answerTo(id));
            forget(id);
            changed(project);
        });
        changed(project);
    }
    async function request(project: string, session: string, wanted: string, reason: string, readonly: boolean): Promise<object> {
        const own = (await sessions.list(project)).sessions.find(s => s.id === session);
        if (own?.source !== "ccc") return {state:"refused",why:"CCC does not know this session."};
        if (own.refs.environment !== "docker") return {state:"not needed",why:"You run on the user's computer itself and can open the path directly."};
        const asks = services.delegation?.asks(project), root = projects.resolve(project,own.refs.cwdRef).checkout.path, found = isElsewhere(wanted,root) ? {refused:"elsewhere" as const} : openableFolder(wanted,root);
        if (!asks) return {state:"refused",why:"CCC cannot ask the user now. Try again later."};
        if ("refused" in found) return {state:"refused",why:refusals[found.refused]};
        const {path} = found, at = placeInContainer(path), before = allowedFolders(root).find(f => f.path === path && isSameFolder(f,root));
        if (before && (readonly || !before.readonly)) return {state:"open",path:at,...(before.readonly ? {access:"read only"} : {})};
        const waits = {state:"asked",next:"The user decides on a card. Go on with what does not need the folder, or end your turn. CCC tells you the decision."};
        const open = asks.read(session).some(a => a.tool === "folder_request" && a.about.folder === path);
        if (open) return waits;
        const wish: FolderRequest = {id:randomUUID(),project,session,path,reason,readonly,at:Date.now()};
        store.update(all => { all.push(wish); });
        ask(asks,root,wish);
        return waits;
    }
    /** Takes away what could not be taken away before. */
    function retry(project: string, root: string) {
        for (const {path} of leavingFolders(root)) void change({root,path,open:false}).then(() => { forgetFolder(root,path); changed(project); }).catch(report);
    }
    return {
        retry,
        tools(server: McpServer, project: string, session: string) {
            const line = (max: number) => z.string().trim().min(1).max(max);
            server.registerTool("folder_request",{
                description:"Ask the user to open a folder of their computer that is not in your container. Use it when a task needs files outside of the project, instead of asking the user to copy them. "
                    + "The user sees the path and your reason and decides. You work on the original files then, not on copies.",
                inputSchema:{path:line(1000).describe("The full path on the user's computer, as they wrote it. The one folder that you need, not one around it."),
                    reason:line(300).describe("What you need it for, in one sentence, in the language of the user."),
                    read_only:z.boolean().optional().describe("True if you only read there.")},
            },async ({path,reason,read_only}) => ({content:[{type:"text" as const,text:JSON.stringify(await request(project,session,path,reason,!!read_only))}]}));
        },
        /** `leaving`: the user took it back, but a container may still have it. */
        list:(root: string) => [...allowedFolders(root),...leavingFolders(root).map(f => ({...f,leaving:true as const}))].map(({mark:_mark,project:_project,...f}) => f),
        close,
        /** After a start of the server: asks again what nobody has answered, and takes away what could not be taken away before. */
        async resume() {
            for (const wish of store.read()) try {
                const own = (await sessions.list(wish.project)).sessions.find(s => s.id === wish.session);
                const asks = services.delegation?.asks(wish.project);
                if (own?.source !== "ccc" || own.state !== "running") forget(wish.id);
                else if (asks) ask(asks,projects.resolve(wish.project,own.refs.cwdRef).checkout.path,wish);
            } catch (error) { report(error); }
            for (const project of projects.list(true)) for (const {path:root,state} of project.checkouts) if (state === "ready") retry(project.id,root);
        },
    };
}
