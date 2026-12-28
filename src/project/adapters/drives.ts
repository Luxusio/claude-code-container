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
 *  Two questions run at a time, first for folders on the disk of CCC and last for those that are away; while both hang, nobody else is asked
 *  and what was known about the others stays. A look joins the round that runs, and ends with it, when both hang, or at its limit. */
export function driveWatch(ask: (path: string) => Promise<{dev: bigint}> = path => stat(path,{bigint:true})): Drives {
    const away = new Set<string>(), asking = new Map<string,WatchedFolder>(), late = new Set<string>(), listeners = new Set<() => void>(), more = new Set<() => readonly WatchedFolder[]>();
    /** The drive on which each folder was when it answered last. The recorded number may belong to another one by now. */
    const found = new Map<string,string>();
    let folders: readonly WatchedFolder[] = [], waiting: WatchedFolder[] = [], looks: (() => void)[] = [];
    let own: string | undefined, home: Promise<string | undefined> | undefined, changed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const atHome = () => soon(home ??= ask(cccHome()).then(({dev}) => String(dev),() => undefined).finally(() => { home = undefined; }));
    const isOwn = ({path,identity}: WatchedFolder) => own !== undefined && (found.get(path) ?? identity?.device) === own;
    const open = () => [...asking.values(),...waiting];
    const rank = (folder: WatchedFolder) => away.has(folder.path) ? 2 : isOwn(folder) ? 0 : 1;
    function mark(path: string, isAway: boolean) {
        if (away.has(path) === isAway) return;
        if (isAway) away.add(path); else away.delete(path);
        changed = true;
    }
    async function question(folder: WatchedFolder) {
        const {path} = folder;
        let answered = false;
        asking.set(path,folder);
        const answer = ask(path).then(({dev}) => { found.set(path,String(dev)); return true; },(error: NodeJS.ErrnoException) => {
            found.delete(path);
            // After the limit the system gave up, whatever it says then.
            return !late.has(path) && aboutFolder.has(error.code ?? "");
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
        while (asking.size < most && waiting.length) void question(waiting.shift()!);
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
    async function look(wanted: readonly WatchedFolder[]) {
        folders = wanted;
        own ??= await atHome();
        if (asking.size === late.size) {
            // Those that did not get their turn come before the others of their kind.
            const all = new Map([...folders,...[...more].flatMap(source => source())].map(folder => [folder.path,folder]));
            const left = waiting.flatMap(({path}) => all.get(path) ?? []);
            waiting = [...new Set([...left,...all.values()])].filter(({path}) => !asking.has(path)).sort((a,b) => rank(a) - rank(b));
            // Nobody asks for a folder there any more.
            for (const known of [away,found]) for (const path of known.keys()) if (!all.has(path) && !asking.has(path)) known.delete(path);
        }
        const over = new Promise<void>(done => { looks.push(done); });
        goOn();
        // A little more than a question has, so that a late one counts already.
        await soon(over,limitMs + 500);
    }
    return {
        isAway:path => [...away].some(folder => holds(folder,path)),
        isPending:path => open().some(folder => holds(folder.path,path) && !away.has(folder.path) && !isOwn(folder)),
        look,
        include(source) { more.add(source); },
        onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
/** One for this process, for all that looks at folders. */
export const drives = driveWatch();
