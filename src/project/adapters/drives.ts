import { stat } from "node:fs/promises";
import { sep } from "node:path";
import { cccHome } from "../../home-layout.js";
import type { Drives, WatchedFolder } from "../ports/store.js";

const limitMs = 2000, againMs = 10_000;
/** A question that hangs keeps one of the four threads that read files for the whole server. */
const most = 2;
/** With these the system speaks about the folder. With any other error the drive did not answer. */
const aboutFolder = new Set(["ENOENT","ENOTDIR","EACCES","EPERM","ELOOP"]);

const holds = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
/** Nothing if it takes longer than the limit. */
async function soon<T>(answer: Promise<T>, milliseconds = limitMs): Promise<T | undefined> {
    let limit: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([answer,new Promise<undefined>(done => { limit = setTimeout(() => done(undefined),milliseconds); })]); }
    finally { clearTimeout(limit); }
}

/** Looks for drives that are gone, because one in the network keeps whoever touches it waiting for minutes.
 *  Each folder is asked by itself, and only its own question, failed or late, makes it away until it answers.
 *  Two questions run at a time, first for folders on the disk of CCC and last for those that are away. While both hang, a third one may run for a
 *  folder that was never asked and is on no drive in doubt. Nobody else is asked then, and what was known about the others stays.
 *  One that was never asked counts as away until it was, because touching it could stop the server.
 *  A look joins the round that runs, and ends with it, when all that run hang, or at its limit. */
export function driveWatch(ask: (path: string) => Promise<{dev: bigint}> = path => stat(path,{bigint:true})): Drives {
    const away = new Set<string>(), asking = new Map<string,WatchedFolder>(), late = new Set<string>(), listeners = new Set<() => void>(), more = new Set<() => readonly WatchedFolder[]>();
    /** The drive on which each folder was when it answered last, or that there was no folder. The recorded number may belong to another one by now. */
    const found = new Map<string,string | undefined>();
    const unasked = new Set<string>();
    let folders: readonly WatchedFolder[] = [], all = new Map<string,WatchedFolder>(), waiting: WatchedFolder[] = [], looks: (() => void)[] = [];
    let own: string | undefined, home: Promise<string | undefined> | undefined, changed = false, told = false, timer: ReturnType<typeof setTimeout> | undefined;
    const atHome = () => soon(home ??= ask(cccHome()).then(({dev}) => String(dev),() => undefined).finally(() => { home = undefined; }));
    const deviceOf = ({path,identity}: WatchedFolder) => found.get(path) ?? identity?.device;
    const isOwn = (folder: WatchedFolder) => own !== undefined && deviceOf(folder) === own;
    const open = () => [...asking.values(),...waiting];
    /** The next one to ask. What may be on a drive that is being asked or is away comes after the others, so that one drive does not take both questions. */
    function next(): WatchedFolder | undefined {
        const isExtra = asking.size === most && late.size === most;
        if (asking.size >= most && !isExtra) return undefined;
        const doubtful = new Set([...asking.values(),...[...all.values()].filter(({path}) => away.has(path))].map(deviceOf));
        const rank = (folder: WatchedFolder) => away.has(folder.path) ? 3 : isOwn(folder) ? 0 : deviceOf(folder) !== undefined && doubtful.has(deviceOf(folder)) ? 2 : 1;
        const ranks = waiting.map(folder => isExtra && (!unasked.has(folder.path) || rank(folder) > 1) ? Infinity : rank(folder)), first = Math.min(...ranks);
        return first === Infinity ? undefined : waiting.splice(ranks.indexOf(first),1)[0];
    }
    function mark(path: string, isAway: boolean) {
        // Whoever looked meanwhile took it for away.
        if (unasked.delete(path) && told) changed = true;
        told &&= unasked.size > 0;
        if (away.has(path) === isAway) return;
        if (isAway) away.add(path); else away.delete(path);
        changed = true;
    }
    async function question(folder: WatchedFolder) {
        const {path} = folder;
        let answered = false;
        asking.set(path,folder);
        /** Nobody else says that a folder was moved away or came back, and open pages would go on showing what it was. */
        const place = (device?: string) => {
            if (found.has(path) && (found.get(path) === undefined) !== (device === undefined)) changed = true;
            found.set(path,device);
        };
        const answer = ask(path).then(({dev}) => { place(String(dev)); return true; },(error: NodeJS.ErrnoException) => {
            // After the limit the system gave up, whatever it says then.
            const there = !late.has(path) && aboutFolder.has(error.code ?? "");
            if (there) place(); else found.delete(path);
            return there;
        }).then(there => {
            answered = true;
            asking.delete(path);
            late.delete(path);
            mark(path,!there);
            goOn();
        });
        await soon(answer);
        // On a busy computer every answer is late. This one comes after those that only had to wait for their turn.
        if (!answered) await atHome();
        if (answered) return;
        late.add(path);
        mark(path,true);
        goOn();
    }
    function goOn() {
        for (let folder = next(); folder; folder = next()) void question(folder);
        const isOver = asking.size === late.size;
        // Whoever looks does not wait for those that are away. They are asked all the same.
        if (isOver || open().every(({path}) => away.has(path))) for (const done of looks.splice(0)) done();
        if (!isOver) return;
        clearTimeout(timer);
        // Also without a page that asks, because automations wait for the drive as well.
        timer = away.size ? setTimeout(() => void look(folders),againMs).unref() : undefined;
        if (!changed) return;
        changed = false;
        for (const listener of [...listeners]) listener();
    }
    /** Notes what is to be asked about. */
    function gather() {
        all = new Map([...folders,...[...more].flatMap(source => source())].map(folder => [folder.path,folder]));
        for (const path of all.keys()) if (!found.has(path) && !away.has(path)) unasked.add(path);
        // Nobody asks for a folder there any more.
        for (const known of [away,found,unasked]) for (const path of known.keys()) if (!all.has(path) && !asking.has(path)) known.delete(path);
    }
    async function look(wanted: readonly WatchedFolder[]) {
        folders = wanted;
        if (own === undefined) {
            gather();
            own = await atHome();
        }
        gather();
        const isOver = asking.size === late.size, left = new Set(waiting.flatMap(({path}) => all.get(path) ?? []));
        // Those that did not get their turn come before the others of their kind. A round that runs takes only those that were never asked, so it ends.
        waiting = [...new Set([...left,...all.values()])].filter(folder => !asking.has(folder.path) && (isOver || left.has(folder) || unasked.has(folder.path)));
        const over = new Promise<void>(done => { looks.push(done); });
        goOn();
        // A little more than a question has, so that a late one counts already.
        await soon(over,limitMs + 500);
        told ||= unasked.size > 0;
    }
    return {
        isAway:path => [away,unasked].some(some => [...some].some(folder => holds(folder,path))),
        isPending:path => open().some(folder => holds(folder.path,path) && !away.has(folder.path) && !unasked.has(folder.path) && !isOwn(folder)),
        look,
        include(source) { more.add(source); },
        answered(folder) {
            found.set(folder.path,folder.identity?.device);
            unasked.delete(folder.path);
            folders = [...folders.filter(({path}) => path !== folder.path),folder];
        },
        onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
/** One for this process, for all that looks at folders. */
export const drives = driveWatch();
