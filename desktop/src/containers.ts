import { randomUUID } from "node:crypto";

/** A container that the user prepared in the page. It goes on without a session, until somebody stops it. */
export interface Prepared { name: string; again(): Promise<Seen | undefined>; stop(container: string): Promise<unknown> }
interface Seen { container: {state: string; id?: string; kept?: boolean}; sessions: {session?: string}[]; operation: {state: string} | null }
type Left = Seen & {name: string; path: string};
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

/** The first answer within that time. A server or Docker that hangs must not hold up the rest. */
async function within<T>(milliseconds: number, answer: Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_,fail) => { timer = setTimeout(() => fail(new Error("no answer in time")),Math.max(0,milliseconds)); });
    try { return await Promise.race([answer,late]); } finally { clearTimeout(timer); }
}
/** `unknown`: where CCC could not find out whether a container goes on. */
export interface Found { prepared: Prepared[]; unknown: string[] }
/** Always answers, at the latest after `patience`. */
export async function preparedContainers(ask: Ask, ending: ReadonlySet<string>, patience = 60000): Promise<Found> {
    const until = Date.now() + patience, found: Found = {prepared:[],unknown:[]};
    const look = async (name: string, work: () => Promise<unknown>) => { try { await within(until - Date.now(),work()); } catch { found.unknown.push(name); } };
    const consider = (name: string, seen: Seen, more: Omit<Prepared,"name">) => {
        if (idle(seen,ending)) found.prepared.push({name,...more});
        else if (seen.container.state === "unverified") found.unknown.push(name);
    };
    let places: {name: string; target: object}[] = [];
    await Promise.all([look("연결된 프로젝트",async () => {
        const [{projects},{profiles}] = await Promise.all([
            ask<{projects: {id: string; name: string; checkouts: {id: string; state: string}[]}[]}>("projectList",{archived:true}),ask<{profiles: string[]}>("environmentList")]);
        places = projects.flatMap(({id,name,checkouts}) => checkouts.filter(c => c.state === "ready").flatMap(checkout =>
            profiles.map(profile => ({name:name + (profile === "default" ? "" : " · " + profile),target:{project:id,checkout:checkout.id,profile}}))));
    }),look("연결을 끊은 폴더",async () => {
        for (const seen of (await ask<{containers: Left[]}>("environmentLeft")).containers) consider(seen.path,seen,{
            again:async () => (await ask<{containers: Left[]}>("environmentLeft")).containers.find(c => c.name === seen.name),
            stop:container => ask("environmentStopLeft",{name:seen.name,container,requestId:randomUUID(),accepted:[]})});
    })]);
    await each(places,({name,target}) => look(name,async () => {
        // Only these were ever prepared. To know that, nothing is started.
        if (!(await ask<{operation: unknown}>("environmentOperation",target)).operation) return;
        const again = () => ask<Seen>("environmentState",target);
        consider(name,await again(),{again,stop:container => ask("environmentStop",{...target,container,requestId:randomUUID(),accepted:[]})});
    }));
    return found;
}

/** Resolves with those that may go on, at the latest after `patience`. */
export async function stopPrepared(prepared: Prepared[], pause: (milliseconds: number) => Promise<unknown>, patience = 60000, now = Date.now): Promise<Prepared[]> {
    const until = now() + patience;
    const stopped = await each(prepared,async ({again,stop}) => {
        let asked = false;
        while (now() < until) {
            const seen = await within(until - now(),again()).catch(() => null);
            if (seen === undefined || seen && seen.operation?.state !== "running" && ["none","stopped"].includes(seen.container.state)) return true;
            // A session that was just ended may still leave it.
            if (seen && seen.operation?.state !== "running" && idle(seen,new Set())) {
                if (asked) return false;
                asked = await within(until - now(),stop(seen.container.id!)).then(() => true,() => false);
            }
            await pause(1000);
        }
        return false;
    },prepared.length);
    return prepared.filter((_,i) => !stopped[i]);
}
