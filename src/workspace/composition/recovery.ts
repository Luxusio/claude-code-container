import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { uptime } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readLink, real } from "../../git/adapters/files.js";
import { nativeGit } from "../../repository/adapters/git.js";
import { createPreservedContentMerge, mergeWorktreeBackup, removeUnfinishedCopies, setAsideConflictingContent, WorktreeContentConflictError } from "../adapters/content.js";
import { checkOutBranch, committedContent } from "../adapters/git-queries.js";
import { deleteRest, UndeletableRestError } from "../adapters/quarantine.js";
import { warnDisplacedWorktreeRegistration } from "../adapters/repository-notices.js";
import { workspaceRepositoryNames } from "../adapters/repository-scan.js";
import { terminalSafeLiteral } from "../adapters/terminal-text.js";
import { completeWorkspace } from "./creation.js";
import { discardUnfinishedInitialization } from "./submodule-setup.js";
import { changeMove, forget, interrupted, isMoved, isWithin, whileRecovering, type Creation, type Move, type Recorded } from "../adapters/moves.js";
import { withSourceLocks } from "./shared-rules.js";

// Finishes or undoes what a killed command of CCC left. What is on the disk decides, not how far that command says it was.

type Report = (message: string) => void;
type Noted<T> = T & {file: string};
const shown = terminalSafeLiteral;
const there = (path: string) => {
    // A file in place of a folder above it means the same as nothing.
    try { return lstatSync(path); }
    catch (error) { if (["ENOENT","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined; throw error; }
};
const isEmptyFolder = (path: string) => there(path)?.isDirectory() === true && readdirSync(path).length === 0;
const isWorktree = (path: string) => readLink(path).kind === "worktree";
const stamp = () => new Date().toISOString().replace(/[:.]/g,"-");

/** Makes the working tree that `git checkout` could not finish complete. Files that somebody changed since then are put aside. */
async function completeCheckout(path: string, report: Report) {
    const link = readLink(path);
    if (link.kind !== "worktree") return;
    const lock = join(link.directory,"index.lock"), locked = statSync(lock,{throwIfNoEntry:false});
    // No Git lives longer than the computer runs.
    if (locked && locked.mtimeMs < Date.now() - uptime() * 1000) rmSync(lock,{force:true});
    if (await nativeGit.complete(link.directory)) return;
    const {changed} = await nativeGit.foreign(path,"HEAD");
    const edited = changed.filter(name => {
        const file = join(path,name), stat = there(file);
        if (!stat) return false;
        if (!stat.isFile()) return true;
        // Git was killed while it wrote this file.
        const now = readFileSync(file), whole = committedContent(path,name);
        return !(whole && now.length < whole.length && now.equals(whole.subarray(0,now.length)));
    });
    if (edited.length) report("Files in " + shown(path) + " that differ from the branch are now in " + shown(setAsideConflictingContent(path,edited.map(name => join(path,name)))));
    checkOutBranch(path);
}

/** Deletes the private folder, which holds nothing but at most the half of a copy. */
function finish(move: Noted<Move>) {
    if (there(move.directory)) {
        removeUnfinishedCopies(move.directory);
        rmdirSync(move.directory);
    }
    forget(move);
}
/** Replaces a small file in one step, and never writes through a link. */
function replace(file: string, content: string) {
    const draft = join(dirname(file),"." + basename(file) + ".ccc-" + randomBytes(8).toString("hex") + ".tmp");
    try {
        writeFileSync(draft,content,{flag:"wx"});
        renameSync(draft,file);
    } finally { rmSync(draft,{force:true}); }
}
const noted = (file: string) => { try { return readFileSync(file,"utf8").trim(); } catch { return undefined; } };
/** Drafts of the small files that link a working tree with its registration, from a command that was killed before it renamed them. */
function removeDrafts(checkout: string) {
    const link = readLink(checkout);
    for (const folder of [checkout,...link.kind === "worktree" ? [link.directory] : []]) for (const name of readdirSync(folder))
        if (/^\.(\.git|gitdir)\.ccc-[0-9a-f]+\.tmp$/.test(name)) rmSync(join(folder,name),{force:true});
}
/** Where a Git registration says that its working tree is. */
function registeredFor(registration: string, ...paths: string[]) {
    const content = noted(join(registration,"gitdir"));
    return content !== undefined && paths.some(path => resolve(registration,content) === join(path,".git"));
}
function restore(move: Noted<Move>, report: Report) {
    renameSync(move.path,move.original);
    relink(move);
    if (move.links) removeDrafts(move.original);
    finish(move);
    if (move.checkout === undefined) report("Restored " + shown(move.original) + ", which an interrupted command had moved away.");
}
/** Git writes its note before the link in the folder, so a killed `git worktree add` can leave a note that blocks the place. */
function forgetUnfinishedWorktree(commons: string[], checkout: string) {
    if (there(join(checkout,".git"))) return;
    for (const root of commons.map(common => join(common,"worktrees"))) for (const name of there(root)?.isDirectory() ? readdirSync(root) : []) {
        const registration = join(root,name);
        if (registeredFor(registration,checkout) && there(join(registration,"locked")) && !there(join(registration,"index"))) rmSync(registration,{recursive:true,force:true});
    }
}
/** Both links lead to each other again, whichever of them the killed command had changed. */
function relink({links,path,original}: Move) {
    if (!links || !there(join(original,".git"))?.isFile() || !registeredFor(links.registration,path,original)) return;
    if (noted(join(original,".git")) !== links.gitFile.trim()) replace(join(original,".git"),links.gitFile);
    if (noted(join(links.registration,"gitdir")) !== links.gitdir.trim()) replace(join(links.registration,"gitdir"),links.gitdir);
}
/** The place is taken, so it gets a name beside it that everybody sees. */
function expose(move: Noted<Move>, report: Report) {
    const parent = there(dirname(move.original))?.isDirectory() ? dirname(move.original) : dirname(move.directory);
    const place = join(parent,basename(move.original) + ".ccc-conflict-" + stamp());
    renameSync(move.path,place);
    finish(move);
    report("An interrupted command had moved files away from " + shown(move.original) + ". They are now in " + shown(place));
}

async function deleteMoved(move: Noted<Move>, report: Report) {
    const {links,path} = move;
    if (links && !links.force && registeredFor(links.registration,path) && there(join(path,".git"))) {
        // Git had checked that nothing gets lost, but perhaps it had not started yet.
        const {edits} = await nativeGit.status(path);
        if (edits) return restore(move,report);
    }
    deleteRest(path,move.original);
    unregister(move);
    finish(move);
}
/** Git forgets the working tree that is deleted. */
function unregister({links,path}: Move) {
    if (links && registeredFor(links.registration,path)) rmSync(links.registration,{recursive:true,force:true});
}

async function settleRegistration(move: Noted<Move>, checkout: string, commons: string[], report: Report) {
    if (!isWorktree(checkout)) {
        forgetUnfinishedWorktree(commons,checkout);
        if (!there(move.original)) {
            mkdirSync(dirname(move.original),{recursive:true});
            return restore(move,report);
        }
    } else if (!move.foreign) {
        changeMove(move,{state:"deleting"});
        return deleteMoved(move,report);
    }
    const recorded = noted(join(move.path,"gitdir"));
    warnDisplacedWorktreeRegistration(recorded ? dirname(recorded) : checkout,move.path);
    forget(move);
}
async function settleMove(move: Noted<Move>, commons: string[], report: Report) {
    if (!there(move.path)) {
        // Everything was deleted, except perhaps the note that Git has about it.
        if (move.state === "deleting") unregister(move);
        return finish(move);
    }
    if (!isMoved(move,move.path)) {
        report("CCC expected files of " + shown(move.original) + " in " + shown(move.path) + ", but finds others there. It leaves them.");
        return forget(move);
    }
    if (move.state === "deleting") return deleteMoved(move,report);
    if (move.checkout !== undefined) return settleRegistration(move,move.checkout,commons,report);
    if (isEmptyFolder(move.original)) {
        rmdirSync(move.original);
        forgetUnfinishedWorktree(commons,move.original);
    }
    if (!there(move.original) && there(dirname(move.original))?.isDirectory()) return restore(move,report);
    if (!isWorktree(move.original) || !there(move.path)?.isDirectory()) return expose(move,report);
    // A repair had made the working tree anew. What was in the old one belongs in there.
    await completeCheckout(move.original,report);
    try { mergeWorktreeBackup(move.original,move.path,createPreservedContentMerge(move.original,move.directory),() => changeMove(move,{state:"deleting"})); }
    catch (error) {
        if (!(error instanceof WorktreeContentConflictError)) throw error;
        return expose(move,report);
    }
    deleteRest(move.path,move.original);
    finish(move);
}

/** Working trees of a workspace, without looking into them. */
function worktreesIn(folder: string): string[] {
    if (isWorktree(folder)) return [folder];
    return readdirSync(folder,{withFileTypes:true}).filter(entry => entry.isDirectory()).map(entry => join(folder,entry.name)).filter(isWorktree);
}
/** A folder that only served to register the workspace anew. Its registration already belongs to the workspace, or goes with it. */
function settleTemporary(temporary: string, workspace: string) {
    if (!there(temporary)) return;
    const target = (path: string) => /^gitdir: (.+)$/.exec(noted(join(path,".git")) ?? "")?.[1];
    const made = target(temporary), registration = made && real(resolve(temporary,made)), used = target(workspace);
    if (registration && basename(dirname(registration)) === "worktrees" && registeredFor(registration,temporary)) {
        if (used && real(resolve(workspace,used)) === registration) replace(join(registration,"gitdir"),join(workspace,".git").replaceAll("\\","/") + "\n");
        else rmSync(registration,{recursive:true,force:true});
    }
    // Git put nothing else in there.
    rmSync(join(temporary,".git"),{force:true});
    rmdirSync(temporary);
}
async function settleWork(work: Noted<Creation>, names: string[], commons: string[], report: Report, removing: boolean) {
    if (work.temporary !== undefined) settleTemporary(work.temporary,work.workspace);
    const {workspace,source,branch,purpose} = work, places = [workspace,...names.map(name => join(workspace,name))];
    if (there(workspace)?.isDirectory()) {
        if (purpose === "make") removeUnfinishedCopies(workspace);
        for (const path of places) if (there(path)?.isDirectory()) removeDrafts(path);
        for (const path of new Set([...worktreesIn(workspace),...places.filter(isWorktree)])) await completeCheckout(path,report);
        for (const path of places) forgetUnfinishedWorktree(commons,path);
        if (purpose !== "repair") {
            // Git had not started with these.
            for (const path of [...places].reverse()) if (isEmptyFolder(path)) rmdirSync(path);
            if (!removing && there(workspace)) completeWorkspace(source,workspace,branch);
        }
    }
    forget(work);
}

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
    const from = source ?? found.find((record): record is Noted<Creation> => record.kind === "creation")?.source;
    const settle = () => whileRecovering(dirname(workspace),async () => {
        // The latest first: a rollback moves what the command had made before that.
        const records = look().sort((a,b) => b.at - a.at);
        const attempt = async (record: Recorded, work: () => Promise<void>) => {
            try { await work(); }
            catch (error) {
                if (error instanceof UndeletableRestError) report(error.message);
                else if (record.kind === "move") report("CCC could not put files of " + shown(record.original) + " back: " + (error as Error).message + "\nThey are in " + shown(record.path));
                else throw error;
            }
        };
        const names = from === undefined ? [] : repositoryNames(from), commons = from === undefined ? [] : ["",...names].flatMap(name => {
            const link = readLink(join(from,name));
            return "common" in link ? [link.common] : [];
        });
        for (const record of records) if (record.kind === "move") await attempt(record,() => settleMove(record,commons,report));
        for (const record of records) if (record.kind === "creation" && isWithin(workspace,record.workspace)) await settleWork(record,names,commons,report,removing);
    });
    await (from !== undefined && existsSync(from) ? withSourceLocks(from,settle) : settle());
}
const repositoryNames = (source: string) => existsSync(source) ? workspaceRepositoryNames(source) : [];
