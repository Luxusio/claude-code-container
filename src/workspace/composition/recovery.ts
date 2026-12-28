import { dirname, join } from "node:path";
import { readLink } from "../../git/adapters/files.js";
import { isThere } from "../adapters/files.js";
import { type Noted, type Report, settleMove, settleWork } from "../adapters/leftovers.js";
import { forget, interrupted, isWithin, whileRecovering, type Creation, type Recorded } from "../adapters/moves.js";
import { UndeletableRestError } from "../adapters/quarantine.js";
import { workspaceRepositoryNames } from "../adapters/repository-scan.js";
import { discardUnfinishedInitialization } from "../adapters/submodules.js";
import { terminalSafeLiteral } from "../adapters/terminal-text.js";
import { completeWorkspace } from "./creation.js";
import { withSourceLocks } from "./shared-rules.js";

const isInitialization = (record: Recorded): record is Noted<Creation> => record.kind === "creation" && record.purpose === "initialize";

/** Before a command uses a workspace. `source` is unknown if the command runs inside of the workspace. `removing`: nothing is added to it any more. */
export async function settleInterrupted(workspace: string, report: Report, source?: string, removing = false): Promise<void> {
    const look = () => interrupted([workspace,...source === undefined ? [] : [source]],dirname(workspace));
    const found = look();
    if (!found.length) return;
    if (found.some(isInitialization)) await whileRecovering(dirname(workspace),async () => {
        for (const record of look()) if (isInitialization(record)) {
            discardUnfinishedInitialization(record.workspace,record.earlierModules);
            forget(record);
        }
    });
    const complete = ({source,workspace,branch}: Creation) => { completeWorkspace(source,workspace,branch); };
    const from = source ?? found.find((record): record is Noted<Creation> => record.kind === "creation")?.source;
    const settle = () => whileRecovering(dirname(workspace),async () => {
        // The latest first: a rollback moves what the command had made before that.
        const records = look().sort((a,b) => b.at - a.at);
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
        for (const record of records) if (record.kind === "move") await attempt(record,() => settleMove(record,commons,report));
        for (const record of records) if (record.kind === "creation" && isWithin(workspace,record.workspace)) await settleWork(record,names,commons,report,removing ? undefined : complete);
    });
    await (from !== undefined && isThere(from) ? withSourceLocks(from,settle) : settle());
}
const repositoryNames = (source: string) => isThere(source) ? workspaceRepositoryNames(source) : [];
