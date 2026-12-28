import { stat } from "node:fs/promises";
import { sep } from "node:path";
import { cccHome } from "../../home-layout.js";
import type { FolderIdentity, KnownFolder } from "../domain/registry.js";
import type { Drives } from "../ports/store.js";

const limitMs = 2000;
/** With these the system speaks about the folder. With any other error the drive did not answer. */
const aboutFolder = new Set(["ENOENT","ENOTDIR","EACCES","EPERM","ELOOP"]);

/** Asks the drives of the folders whether they still answer. One in the network that is gone keeps whoever looks at it waiting for minutes,
 *  so that happens here in the background, and nobody else touches a folder there meanwhile. */
export function driveWatch(ask: (path: string) => Promise<{dev: bigint}> = path => stat(path,{bigint:true})): Drives {
    /** The folders on each drive that is away. */
    const away = new Map<string,KnownFolder[]>(), asking = new Map<string,Promise<void>>(), listeners = new Set<() => void>();
    /** The drive on which each folder was when it answered last. The system gives out new numbers when it starts or a drive comes back, so
     *  a recorded one only says which folders are asked one after the other until they have answered. */
    const found = new Map<string,string>();
    const driveOf = ({path,identity}: KnownFolder) => found.get(path) ?? "recorded " + identity.device;
    const tell = () => { for (const listener of [...listeners]) listener(); };
    function lose(device: string, folders: KnownFolder[]) {
        const isNew = !away.has(device);
        // Some may have answered from another drive by now.
        away.set(device,folders.filter(folder => driveOf(folder) === device));
        if (isNew) tell();
    }
    /** One folder after the other, because each that waits takes one of the few threads that read files. */
    async function go(device: string, folders: KnownFolder[], known: () => void) {
        for (const {path} of folders) {
            let answered = false, late = false;
            const limit = setTimeout(async () => {
                // On a busy computer every answer is late. This one comes after those that only had to wait for their turn.
                await ask(cccHome()).catch(() => undefined);
                if (answered) return;
                late = true;
                lose(device,folders);
                known();
            },limitMs);
            const answer = await ask(path).then(({dev}) => { found.set(path,String(dev)); return "there" as const; },(error: NodeJS.ErrnoException) => aboutFolder.has(error.code ?? "") ? "gone" as const : undefined);
            answered = true;
            clearTimeout(limit);
            // The system gave up, whatever it says then. The next look asks again, and until then nobody else has to wait as long.
            if (!answer || late && answer === "gone") return lose(device,folders);
        }
        if (away.delete(device)) tell();
    }
    return {
        isAway:(path: string, identity?: FolderIdentity) => away.size > 0 && (away.has(found.get(path) ?? "")
            || [...away.values()].some(folders => folders.some(folder => path === folder.path || path.startsWith(folder.path.endsWith(sep) ? folder.path : folder.path + sep)
                // Nobody has asked for this one. It was on the same drive when both were recorded.
                || !found.has(path) && folder.identity.device === identity?.device))),
        async look(folders: readonly KnownFolder[]) {
            // CCC itself lives on this one, so it cannot be gone.
            const own = await ask(cccHome()).then(({dev}) => String(dev),() => undefined);
            const groups = new Map<string,KnownFolder[]>();
            for (const folder of folders) if (driveOf(folder) !== own) groups.set(driveOf(folder),[...groups.get(driveOf(folder)) ?? [],folder]);
            // Nobody asks for a folder there any more.
            for (const device of away.keys()) if (!groups.has(device) && !asking.has(device)) away.delete(device);
            await Promise.all([...groups].map(([device,all]) => {
                const begun = asking.get(device) ?? new Promise<void>(known => {
                    void go(device,all,known).then(() => { asking.delete(device); known(); });
                });
                asking.set(device,begun);
                return begun;
            }));
        },
        onChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
/** One for this process, for all that looks at folders. */
export const drives = driveWatch();
