import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { probeDeviceRuntimeProcessLiveness, readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { withSharedMutationLockAsync, writeJsonFileAtomically } from "@ccc/device-lab/device-lab-shared-state.js";
import { featureDirectory, persistentDirectory } from "../../feature-directory.js";
import { readPrivateJson } from "../../private-json.js";

// What a command of CCC is about to do to the folders of a workspace. It is written down before the first change and deleted
// after the last one, so that the next command can finish or undo what a killed one left. A container cannot reach this folder.

const owner = {pid:z.number().int().positive(),started:z.string().optional(),/** Later ones have a higher number. */ at:z.number()};
/** Something that CCC moved out of the way. */
const move = z.object({
    kind:z.literal("move"),...owner,
    /** Where it was, the private folder it is in now, and its place there. */
    original:z.string(),directory:z.string(),path:z.string(),
    ino:z.string(),
    /** `aside`: it goes back unless `checkout` took its place. `deleting`: nothing in it is needed any more. */
    state:z.enum(["aside","deleting"]),
    /** The working tree that it belongs to, if it is the Git registration of one. */
    checkout:z.string().optional(),
    /** It belongs to another working tree that CCC cannot see from here, so it is never deleted. */
    foreign:z.boolean().optional(),
    /** The two links between a working tree and its Git registration, as they were. */
    links:z.object({repository:z.string(),registration:z.string(),gitFile:z.string(),gitdir:z.string(),/** Its changes may be lost. */ force:z.boolean()}).optional(),
});
/** A workspace that is being made, repaired or removed. */
const creation = z.object({kind:z.literal("creation"),...owner,purpose:z.enum(["make","repair","remove",/** A repository around those in a folder. */ "initialize"]),workspace:z.string(),source:z.string(),branch:z.string(),
    /** A folder beside it that only served to get a Git registration. */
    temporary:z.string().optional(),
    /** The folder of the workspace, if CCC knows that it is its own. */
    ino:z.string().optional(),
    /** What `.gitmodules` held before `initialize`. */
    earlierModules:z.string().optional()});
export const record = z.discriminatedUnion("kind",[move,creation]);
export type Move = z.infer<typeof move>;
export type Creation = z.infer<typeof creation>;
export type Recorded = (Move | Creation) & {file: string};

const feature = "workspaces", suffix = ".json";
const folder = () => join(persistentDirectory(),feature);
let started: string | undefined, last = 0;
const self = () => ({pid:process.pid,started:started ??= readStableProcessStart(process.pid) ?? undefined,at:last = Math.max(last + 1,Date.now())});
const write = (file: string, value: Move | Creation) => writeJsonFileAtomically(file,value);
const fresh = () => join(featureDirectory(feature),randomBytes(12).toString("hex") + suffix);

/** Writes the first line about a command, before that has changed anything. */
function begin(value: Move | Creation) {
    try {
        const file = fresh();
        write(file,value);
        return file;
    }
    catch (error) {
        throw new Error("CCC writes down what it is about to do, so that nothing gets lost if it is stopped. That is not possible in " + folder() + " now: "
            + (error as Error).message + "\nMake room on that disk, or give yourself the right to write there, and run this command again.",{cause:error});
    }
}
/** Writes it down, and gives the way to change or delete the note. */
function note<T extends Move | Creation>(value: T) {
    const file = begin(value);
    return {
        change(update: Partial<T>) { write(file,value = {...value,...update}); },
        forget() { rmSync(file,{force:true}); },
    };
}
export type Note = ReturnType<typeof note<Move>>;
export const noteMove = (value: Omit<Move,"kind" | "pid" | "started" | "at" | "state">): Note => note<Move>({kind:"move",state:"aside",...self(),...value});
export const noteCreation = (value: Omit<Creation,"kind" | "pid" | "started" | "at">) => note<Creation>({kind:"creation",...self(),...value});
export const forget = ({file}: Recorded) => { rmSync(file,{force:true}); };
export const changeMove = ({file,...value}: Move & {file: string}, update: Partial<Move>) => { write(file,{...value,...update}); };

function isAlive({pid,started}: Move | Creation) {
    if (probeDeviceRuntimeProcessLiveness(pid) === "exited") return false;
    // The number may belong to a later process by now.
    const now = readStableProcessStart(pid);
    return !now || !started || now === started;
}
/** Whether `path` is `parent` or in it. */
export function isWithin(parent: string, path: string) {
    const way = relative(parent,path);
    return way === "" || !isAbsolute(way) && way.split(/[\\/]/)[0] !== "..";
}
const placesOf = (record: Move | Creation) => record.kind === "creation" ? [record.workspace] : [record.original,...record.checkout === undefined ? [] : [record.checkout]];
/** Whether it is about something in this folder. */
export const concerns = (folder: string, record: Move | Creation) => placesOf(record).some(place => isWithin(folder,place));
/** Every note. A damaged one is no reason to stop, but it is kept. */
function records(): Recorded[] {
    let files: string[];
    try { files = readdirSync(folder()).filter(name => name.endsWith(suffix)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
    return files.flatMap(name => {
        const file = join(folder(),name), found = readPrivateJson(file);
        const {data} = record.safeParse(found.kind === "value" ? found.value : undefined);
        return data ? [{...data,file}] : [];
    });
}
/** What commands that ended left in or beside these folders. */
export const interrupted = (folders: readonly string[], beside?: string): Recorded[] => records().filter(record =>
    (folders.some(folder => concerns(folder,record))
        || record.kind === "move" && beside !== undefined && basename(record.directory).startsWith(quarantinePrefix) && join(beside,basename(record.directory)) === record.directory)
    && !isAlive(record));
/** The source of the workspace that a moved thing belongs to, if a command for that workspace was stopped too. */
export const sourceOf = (move: Move) => records().find((record): record is Creation & {file: string} => record.kind === "creation" && record.purpose !== "initialize" && placesOf(move).some(place => isWithin(record.workspace,place)))?.source;
/** Only one command at a time cleans up in this folder, which holds workspaces. */
export const whileRecovering = <T>(parent: string, work: () => Promise<T>): Promise<T> =>
    withSharedMutationLockAsync(join(featureDirectory(feature),createHash("sha256").update(parent).digest("hex") + ".lock"),work,{waitMs:60_000});

export const quarantinePrefix = ".ccc-worktree-quarantine-";
/** Whether the moved thing itself is at this path. The number of its disk is no proof, because it can change at a restart. */
export const isMoved = ({ino}: Pick<Move,"ino">, path: string) => inodeOf(path) === ino;
export const inodeOf = (path: string) => lstatSync(path,{bigint:true,throwIfNoEntry:false})?.ino.toString();
