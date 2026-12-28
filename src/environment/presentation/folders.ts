import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Decision } from "../../agent/application/asks.js";
import { allowedFolders, allowFolder, isSameFolder, openableFolder, placeInContainer, takeFolder } from "../../folder-access.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { FolderChange } from "../domain/environment.js";

const refusals = {
    "not-absolute":"Give the full path as the user's computer has it, for example C:\\Users\\name\\photos or /home/name/photos.",
    missing:"There is no such folder on the user's computer. Ask the user where it is.",
    "too-wide":"That is a whole drive or home folder. Ask for the one folder that you need.",
    settings:"The settings of CCC are never opened.",
    own:"That is in the project, which you have already.",
};
/** What the user picks besides yes and no. */
export const onlyRead = "read";

/** An agent in a container asks for a folder of the computer, and the user decides on a card. Nothing is copied. */
export function folderRequests({projects,sessions,services,events}: FeatureContext, change: (change: FolderChange) => Promise<unknown>) {
    /** `path`: what the user is asked about, by project and session. */
    const asked = new Map<string,string>();
    const changed = (project: string) => { events.publish({type:"environment.chosen",project}); };
    async function open(root: string, path: string, readonly: boolean) {
        if (!isSameFolder(path,root)) throw new ServerError("folder-not-attached","The folder is gone or leads to another one.");
        // Attached first: a folder that the container does not have must not count as opened.
        await change({root,path,open:true,...(readonly ? {readonly} : {})});
        allowFolder(root,{path,at:Date.now(),...(readonly ? {readonly:true} : {})});
    }
    async function request(project: string, session: string, wanted: string, reason: string, readonly: boolean): Promise<object> {
        const own = (await sessions.list(project)).sessions.find(s => s.id === session);
        if (own?.source !== "ccc") return {state:"refused",why:"CCC does not know this session."};
        if (own.refs.environment !== "docker") return {state:"not needed",why:"You run on the user's computer itself and can open the path directly."};
        const asks = services.delegation?.asks(project), root = projects.resolve(project,own.refs.cwdRef).checkout.path, found = openableFolder(wanted,root);
        if (!asks) return {state:"refused",why:"CCC cannot ask the user now. Try again later."};
        if ("refused" in found) return {state:"refused",why:refusals[found.refused]};
        const {path} = found, at = placeInContainer(path), before = allowedFolders(root).find(f => f.path === path);
        if (before && (readonly || !before.readonly)) return {state:"open",path:at,...(before.readonly ? {access:"read only"} : {})};
        const key = [project,session,path].join("\0"), waits = {state:"asked",next:"The user decides on a card. Go on with what does not need the folder, or end your turn. CCC tells you the decision."};
        if (asked.has(key) && asks.pending(session)) return waits;
        asked.set(key,path);
        asks.ask(session,{id:randomUUID(),tool:"folder_request",about:{description:reason,folder:path,...(readonly ? {access:onlyRead} : {})}},async ({allow,answers}: Decision) => {
            const reads = readonly || answers?.access === onlyRead;
            if (allow) await open(root,path,reads);
            asked.delete(key);
            services.delegation?.registry(project)?.tell(session,allow
                ? `The user opened the folder ${path} for you. In this container it is ${at}${reads ? ", read only" : ". What you change there is changed in the original"}.`
                : `The user did not open the folder ${path}. Do not ask for it again. Go on without it, or say what you cannot do.`,randomUUID());
            changed(project);
        });
        changed(project);
        return waits;
    }
    return {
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
        list:allowedFolders,
        /** A program that has a file of it open keeps that file until it ends. */
        async close(project: string, root: string, path: string) {
            takeFolder(root,path);
            changed(project);
            await change({root,path,open:false});
        },
    };
}
