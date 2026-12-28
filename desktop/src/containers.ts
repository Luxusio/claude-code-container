import { randomUUID } from "node:crypto";

/** A container that the user prepared in the page. It goes on without a session, until somebody stops it. */
export interface Prepared { name: string; again(): Promise<Seen | undefined>; stop(container: string): Promise<unknown> }
interface Seen { container: {state: string; id?: string; kept?: boolean}; sessions: {session?: string}[]; operation: {state: string} | null }
type Ask = <T>(action: string, params?: object) => Promise<T>;

/** Several at a time. Each look at a container starts a program. */
async function each<T,R>(items: T[], work: (item: T) => Promise<R>, atOnce = 8) {
    const results: R[] = [];
    await Promise.all(Array.from({length:atOnce},async (_,start) => { for (let i = start; i < items.length; i += atOnce) results[i] = await work(items[i]); }));
    return results;
}
/** `ending`: sessions that end before. A container with another session, such as one of `ccc` in a terminal, is not idle. */
const idle = ({container,sessions}: Seen, ending: ReadonlySet<string>) => container.state === "running" && container.kept === true && container.id !== undefined
    && sessions.every(({session}) => session !== undefined && ending.has(session));

export async function preparedContainers(ask: Ask, ending: ReadonlySet<string>): Promise<Prepared[]> {
    const [{projects},{profiles}] = await Promise.all([
        ask<{projects: {id: string; name: string; checkouts: {id: string; state: string}[]}[]}>("projectList",{archived:true}),ask<{profiles: string[]}>("environmentList")]);
    const places = projects.flatMap(({id,name,checkouts}) => checkouts.filter(c => c.state === "ready").flatMap(checkout =>
        profiles.map(profile => ({name:name + (profile === "default" ? "" : " · " + profile),target:{project:id,checkout:checkout.id,profile}}))));
    const [shown,{containers}] = await Promise.all([each(places,async ({name,target}): Promise<Prepared[]> => {
        // Only these were ever prepared. To know that, nothing is started.
        if (!(await ask<{operation: unknown}>("environmentOperation",target)).operation) return [];
        const again = () => ask<Seen>("environmentState",target);
        return idle(await again(),ending) ? [{name,again,stop:container => ask("environmentStop",{...target,container,requestId:randomUUID(),accepted:[]})}] : [];
    }),ask<{containers: (Seen & {name: string; path: string})[]}>("environmentLeft")]);
    return [...shown.flat(),...containers.filter(seen => idle(seen,ending)).map(({name,path}): Prepared => ({name:path,
        again:async () => (await ask<{containers: (Seen & {name: string})[]}>("environmentLeft")).containers.find(c => c.name === name),
        stop:container => ask("environmentStopLeft",{name,container,requestId:randomUUID(),accepted:[]})}))];
}

/** Resolves with those that may go on. */
export async function stopPrepared(prepared: Prepared[], pause: (milliseconds: number) => Promise<unknown>, patience = 60000): Promise<Prepared[]> {
    const stopped = await each(prepared,async ({again,stop}) => {
        let asked = false;
        for (let waited = 0; waited <= patience; waited += 1000) {
            const now = await again().catch(() => null);
            if (now === undefined || now && now.operation?.state !== "running" && ["none","stopped"].includes(now.container.state)) return true;
            // A session that was just ended may still leave it.
            if (now && now.operation?.state !== "running" && idle(now,new Set())) {
                if (asked) return false;
                asked = await stop(now.container.id!).then(() => true,() => false);
            }
            await pause(1000);
        }
        return false;
    });
    return prepared.filter((_,i) => !stopped[i]);
}
