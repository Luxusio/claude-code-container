import { dirname, join } from "node:path";
import { readLink } from "../../git/adapters/files.js";
import { isThere } from "../adapters/files.js";
import { type Noted, type Report, settleMove, settleWork } from "../adapters/leftovers.js";
import { concerns, forget, interrupted, isWithin, sourceOf, whileRecovering, type Creation, type Recorded } from "../adapters/moves.js";
import { UndeletableRestError } from "../adapters/quarantine.js";
import { workspaceRepositoryNames } from "../adapters/repository-scan.js";
import { discardUnfinishedInitialization } from "../adapters/submodules.js";
import { terminalSafeLiteral } from "../adapters/terminal-text.js";
import { completeWorkspace } from "./creation.js";
import { withSourceLocks } from "./shared-rules.js";

const isInitialization = (record: Recorded): record is Noted<Creation & {purpose: "initialize"}> => record.kind === "creation" && record.purpose === "initialize";

const repositoryNames = (source: string) => isThere(source) ? workspaceRepositoryNames(source) : [];
interface Settling {
    /** Unknown if the command runs inside of the workspace. */
    source?: string;
    /** The workspace is to be deleted, so nothing is added to it any more. */
    removing?: boolean;
    /** With everything in it. */
    force?: boolean;
}

/** Before a command uses a workspace. */
export async function settleInterrupted(workspace: string, report: Report, {source,removing = false,force = false}: Settling = {}): Promise<void> {
    const look = () => interrupted([workspace,...source === undefined ? [] : [source]],dirname(workspace));
    const found = look();
    if (!found.length) return;
    if (found.some(isInitialization)) await whileRecovering(dirname(workspace),async () => {
        for (const record of look()) if (isInitialization(record)) {
            if (discardUnfinishedInitialization(record.workspace,record.earlierModules) === "kept")
                report("An interrupted command had begun a Git repository in " + terminalSafeLiteral(record.workspace) + ". It already holds commits, so CCC keeps it.\nCheck out a branch there, or delete its .git folder if you do not need it.");
            forget(record);
        }
    });
    const complete = ({source,workspace,branch}: Creation) => { completeWorkspace(source,workspace,branch); };
    // Workspaces of several sources can lie side by side.
    const sources = new Map<Recorded["file"],string | undefined>();
    for (const record of found) if (!isInitialization(record))
        sources.set(record.file,record.kind === "creation" ? record.source : sourceOf(record) ?? (concerns(workspace,record) || source !== undefined && concerns(source,record) ? source : undefined));
    const settle = (from: string | undefined) => whileRecovering(dirname(workspace),async () => {
        // The latest first: a rollback moves what the command had made before that.
        const records = look().filter(({file}) => sources.has(file) && sources.get(file) === from).sort((a,b) => b.at - a.at);
        const attempt = async (record: Recorded, work: () => Promise<void>) => {
            try { await work(); }
            catch (error) {
                if (error instanceof UndeletableRestError) report(error.message);
                else if (record.kind === "move") report("CCC could not put files of " + terminalSafeLiteral(record.original) + " back: " + (error as Error).message + "\nThey are in " + terminalSafeLiteral(record.path));
                else throw error;
            }
        };
        const names = from === undefined ? [] : repositoryNames(from), commons = from === undefined ? [] : ["",...names].flatMap(name => {
            const link = readLink(join(from,name));
            return "common" in link ? [link.common] : [];
        });
        const discard = (record: Recorded) => removing && force && concerns(workspace,record);
        for (const record of records) if (record.kind === "move") await attempt(record,() => settleMove(record,record.links ? [...commons,record.links.repository] : commons,report,discard(record)));
        for (const record of records) if (record.kind === "creation" && isWithin(workspace,record.workspace))
            await settleWork(record,names,commons,report,{complete:removing ? undefined : complete,discard:discard(record)});
    });
    for (const from of new Set(sources.values())) await (from !== undefined && isThere(from) ? withSourceLocks(from,() => settle(from)) : settle(from));
}
