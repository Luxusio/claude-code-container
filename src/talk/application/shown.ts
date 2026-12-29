import { shownLimits, type Pin, type Shown, type ShownFile, type ShownState } from "../domain/shown.js";

interface Ports {
    store(project: string): {read(): ShownState; update<R>(change: (state: ShownState) => R): R};
    /** A file that CCC keeps already, by the path of any copy. */
    kept(project: string, path: string): ShownFile | undefined;
    /** Copies a file of this session. Throws why not. */
    take(project: string, session: string, path: string): Promise<ShownFile>;
    /** Deletes such a copy again. */
    drop(project: string, file: ShownFile): void;
    /** The conversation that a session shows. */
    conversation(session: string): string | undefined;
    /** It, and the projects of the other working trees of its repository. */
    family(project: string): string[];
    changed(project: string, session: string): void;
    now(): number;
    id(): string;
}
/** For the page: with what the user said about each picture. */
export type ShownNow = Omit<Shown,"files"> & {files: (ShownFile & {pins?: Pin[]})[]};

/** Files that sessions give the user, beside the words of their conversations. The records of the CLIs know nothing of them. */
export function createShown(ports: Ports) {
    /** Only this server writes the file, and a page that waits asks for it again and again. */
    const known = new Map<string,ShownState>(), inflight = new Map<string,Promise<Shown>>();
    let rev = 0;
    const versions = new Map<string,number>();
    function stateOf(project: string) {
        const state = known.get(project) ?? ports.store(project).read();
        known.set(project,state);
        return state;
    }
    function update(project: string, change: (state: ShownState) => void) {
        try {
            ports.store(project).update(change);
            versions.set(project,++rev);
        } finally { known.delete(project); }
    }
    return {
        async show(project: string, session: string, paths: string[], caption: string | undefined, id = ports.id()) {
            const again = stateOf(project).shown.find(s => s.id === id);
            if (again) return again;
            const key = project + ":" + id, running = inflight.get(key);
            if (running) return running;
            const run = (async () => {
                const files: ShownFile[] = [], taken: ShownFile[] = [], origins = new Set<string>();
                try {
                    for (const path of paths) {
                        const have = ports.kept(project,path);
                        if (have) files.push(have);
                        else { const copy = await ports.take(project,session,path); taken.push(copy); files.push(copy); }
                        const first = have && ports.family(project).flatMap(p => stateOf(p).shown).filter(s => s.files.some(f => f.id === have.id)).sort((a,b) => a.at - b.at)[0];
                        if (first && first.session !== session) origins.add(first.by ?? first.session);
                    }
                    const existing = stateOf(project).shown.find(s => s.id === id);
                    if (existing) { for (const file of taken) ports.drop(project,file); return existing; }
                    const conversation = ports.conversation(session);
                    const made: Shown = {id,at:ports.now(),session,...(conversation === undefined ? {} : {conversation}),...(caption ? {caption} : {}),files,...(origins.size === 1 ? {by:[...origins][0]} : {})};
                    update(project,s => {
                        s.shown.push(made);
                        s.shown.splice(0,Math.max(0,s.shown.length - shownLimits.kept));
                    });
                    ports.changed(project,session);
                    return made;
                } catch (error) {
                    // Shown as a whole or not at all.
                    if (!stateOf(project).shown.some(s => s.id === id)) for (const file of taken) ports.drop(project,file);
                    throw error;
                }
            })();
            inflight.set(key,run);
            return run.finally(() => { if (inflight.get(key) === run) inflight.delete(key); });
        },
        /** Of one conversation, whichever sessions showed it. */
        of(project: string, {session,conversation}: {session?: string; conversation?: string}): ShownNow[] {
            const {shown,pins} = stateOf(project);
            return shown.filter(s => s.session === session || conversation !== undefined && (s.conversation ?? ports.conversation(s.session)) === conversation)
                .map(s => ({...s,/* The conversation outlives the session. */ ...(s.by === undefined ? {} : {by:ports.conversation(s.by) ?? s.by}),files:s.files.map(f => ({...f,...(pins[f.id]?.length ? {pins:pins[f.id]} : {})}))}));
        },
        since:(project: string, session: string, at: number) => stateOf(project).shown.filter(s => s.session === session && s.at >= at).flatMap(s => s.files),
        /** What the user said about a picture stays on it wherever it is shown. */
        mark(from: string, file: string, pins: Pin[]) {
            let found = false;
            for (const project of ports.family(from)) if (stateOf(project).shown.some(s => s.files.some(f => f.id === file))) { found = true; markIn(project,file,pins); }
            return found;
        },
        version:(project: string) => versions.get(project) ?? 0,
    };
    function markIn(project: string, file: string, pins: Pin[]) {
        update(project,s => { s.pins[file] = [...s.pins[file] ?? [],...pins].slice(-100); });
        for (const session of new Set(stateOf(project).shown.filter(s => s.files.some(f => f.id === file)).map(s => s.session))) ports.changed(project,session);
    }
}
export type ShownFiles = ReturnType<typeof createShown>;
