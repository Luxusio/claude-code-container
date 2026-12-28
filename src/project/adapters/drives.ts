import { stat } from "node:fs/promises";
import { sep } from "node:path";
import { cccHome } from "../../home-layout.js";
import type { Drives, WatchedFolder } from "../ports/store.js";

const limitMs = 2000, againMs = 10_000;
/** A question that hangs keeps one of the four threads that read files for the whole server. */
const most = 2;
/** With these the system speaks about the folder. With any other error the drive did not answer. */
const aboutFolder = new Set(["ENOENT","ENOTDIR","EACCES","EPERM","ELOOP"]);

/** Nothing if it takes longer than the limit. */
async function soon<T>(answer: Promise<T>): Promise<T | undefined> {
    let limit: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([answer,new Promise<undefined>(done => { limit = setTimeout(() => done(undefined),limitMs); })]); }
    finally { clearTimeout(limit); }
}

/** Asks the drives of the folders whether they still answer. One in the network that is gone keeps whoever looks at it waiting for minutes,
 *  so that happens here in the background, and nobody else touches a folder there meanwhile.
 *  Each folder is asked by itself, and only its own answer brings it back. What is known about drives says who is asked first. */
export function driveWatch(ask: (path: string) => Promise<{dev: bigint}> = path => stat(path,{bigint:true})): Drives {
    const away = new Set<string>(), late = new Set<string>(), listeners = new Set<() => void>(), more = new Set<() => readonly WatchedFolder[]>();
    /** The drive on which each folder was when it answered last. The system gives out new numbers when it starts or a drive comes back, so
     *  two folders with the same recorded one may be on different drives. */
    const found = new Map<string,string>();
    const driveOf = ({path,identity}: WatchedFolder) => found.get(path) ?? "recorded " + identity?.device;
    /** The folders that are asked now, with their drives, and those that wait for it. */
    const asking = new Map<string,string>();
    let waiting: WatchedFolder[] = [], looks: (() => void)[] = [], own: string | undefined;
    let changed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const atHome = () => soon(ask(cccHome()).then(({dev}) => String(dev),() => undefined));
    const isLate = () => [...asking.keys()].every(path => late.has(path));
    function lose(folders: readonly {path: string}[]) {
        for (const {path} of folders) if (!away.has(path)) { away.add(path); changed = true; }
    }
    function next() {
        const drives = [...asking.values()], isAsked = (folder: WatchedFolder) => drives.includes(driveOf(folder));
        // Surely on a drive that is asked already: its answer comes first.
        const free = waiting.filter(folder => !found.has(folder.path) || !isAsked(folder));
        const known = free.filter(({path}) => !away.has(path));
        const folder = known.find(one => !isAsked(one)) ?? known[0] ?? free[0];
        waiting = waiting.filter(one => one !== folder);
        return folder;
    }
    async function question(folder: WatchedFolder) {
        const {path} = folder, drive = driveOf(folder);
        asking.set(path,drive);
        const lost = () => lose([folder,...waiting.filter(other => driveOf(other) === drive)]);
        const answer = ask(path).then(({dev}) => { found.set(path,String(dev)); return true; },(error: NodeJS.ErrnoException) => {
            found.delete(path);
            // The system gave up, whatever it says then.
            return !late.has(path) && aboutFolder.has(error.code ?? "");
        }).then(there => {
            asking.delete(path);
            late.delete(path);
            if (!there) lost();
            else if (away.delete(path)) changed = true;
            goOn();
        });
        await soon(answer);
        // On a busy computer every answer is late. This one comes after those that only had to wait for their turn.
        if (asking.has(path)) await atHome();
        if (!asking.has(path)) return;
        late.add(path);
        lost();
        // Nobody can be asked any more, so nobody may touch the rest either.
        if (late.size === most) lose(waiting);
        goOn();
    }
    function begin() {
        while (asking.size < most) {
            const folder = next();
            if (!folder) return;
            void question(folder);
        }
    }
    function goOn() {
        // Whoever looks does not wait for those that are away. They are asked all the same.
        if (isLate() && waiting.every(({path}) => away.has(path))) for (const done of looks.splice(0)) done();
        begin();
        if (!changed || !isLate()) return;
        changed = false;
        for (const listener of [...listeners]) listener();
    }
    async function look(folders: readonly WatchedFolder[]) {
        clearTimeout(timer);
        own ??= await atHome();
        const all = new Map([...folders,...[...more].flatMap(source => source())].map(folder => [folder.path,folder]));
        // Nobody asks for a folder there any more.
        for (const path of away) if (!all.has(path) && !asking.has(path)) away.delete(path);
        // With no question left everything stays as it was known last.
        if (late.size < most) {
            const isOwn = (folder: WatchedFolder) => [own,"recorded " + own].includes(driveOf(folder)), rest = [...all.values()].filter(({path}) => !asking.has(path));
            waiting = [...rest.filter(isOwn),...rest.filter(folder => !isOwn(folder))];
            const gone = [...late].map(path => asking.get(path));
            lose(waiting.filter(folder => gone.includes(driveOf(folder))));
        }
        const known = new Promise<void>(done => { looks.push(done); });
        begin();
        goOn();
        await known;
        clearTimeout(timer);
        // Also without a page that asks, because automations wait for the drive as well.
        if (away.size) timer = setTimeout(() => void look(folders),againMs).unref();
    }
    return {
        isAway:path => [...away].some(folder => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep)),
        look,
        include(source) { more.add(source); },
        onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
/** One for this process, for all that looks at folders. */
export const drives = driveWatch();
