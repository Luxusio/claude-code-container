import type { Step } from "../domain/index.js";
import { Unfit, type CleanPorts, type Device, type Holder } from "../ports/index.js";
import type { Answer } from "./loans.js";

interface Own extends Holder { /** Ends the start if nobody waits for it any more. */ left: AbortController; /** From the first moment on, because it can be there before anybody knows. */ start?: Promise<Device>; device?: Device; over?: true; turn: Promise<unknown>; rest?: () => void }
const refused = (why: string): Answer => ({state:"refused",why});
const words = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0,4000);

/** Devices that are new for each agent and thrown away afterwards. Nobody is asked, because nothing of the user is on them. */
export function createClean(ports: CleanPorts, name: "Android" | "Windows" = "Android") {
    const starting: Answer = {state:"starting",next:(name === "Android" ? "The first Android of this computer takes some minutes." : "A new Windows takes a minute or two.") + " Go on with something else, or end your turn. CCC tells you when it runs."};
    const all = new Map<string,Own>(), ending = new Set<Promise<void>>();
    /** Also one that is still starting has to be gone afterwards, or nobody could get another one. */
    async function close(own: Own) {
        own.left.abort();
        const gone = (async () => {
            const device = await own.start?.catch(() => undefined);
            try { await device?.close(); } catch (error) { ports.report(error); }
        })();
        ending.add(gone);
        try { await gone; } finally { ending.delete(gone); }
    }
    async function end(own: Own, said?: string) {
        if (own.over) return;
        own.over = true;
        own.rest?.();
        if (all.get(own.session) === own) all.delete(own.session);
        ports.forget(own.session);
        // The page shows at once that it is taken back. A start can take a moment to end.
        ports.changed(own.project);
        await close(own);
        if (said) tell(own,said);
    }
    const tell = (own: Own, text: string) => { try { ports.tell(own,text); } catch (error) { ports.report(error); } };
    /** It takes gigabytes of the computer, so nobody keeps one that they do not use. */
    function used(own: Own) {
        own.rest?.();
        own.rest = ports.rest(() => { void end(own,"Your " + name + " was not used for a while, so CCC threw it away. Start a new one with device_borrow if you need it."); });
    }
    const see = async (device: Device, state: string, more: object = {}): Promise<Answer> => {
        const {picture,...screen} = await device.see();
        return {state,...more,...screen,picture,pictureType:"image/png"};
    };
    /** One thing after the other, because a screen has one state. */
    async function use(session: string, run: (device: Device) => Promise<Answer>): Promise<Answer> {
        const own = all.get(session);
        if (!own?.device) return starting;
        const {device} = own;
        used(own);
        const next = own.turn.catch(() => undefined).then(() => own.over ? refused("This " + name + " is gone.") : run(device));
        own.turn = next;
        try { return await next; }
        catch (error) { if (!(error instanceof Unfit) && !own.over) ports.report(error); return refused(words(error)); }
        finally { if (!own.over) used(own); }
    }
    return {
        has:(session: string) => all.has(session),
        async borrow(holder: Holder, signal: AbortSignal): Promise<Answer> {
            if (all.has(holder.session)) return use(holder.session,device => see(device,"open"));
            const own: Own = {...holder,left:new AbortController(),turn:Promise.resolve()};
            all.set(holder.session,own);
            ports.note({session:holder.session,project:holder.project,browser:name.toLowerCase()});
            ports.changed(holder.project);
            const left = new AbortController();
            let late = false;
            own.start = ports.start(() => { void end(own,"Your " + name + " ended by itself. Start a new one with device_borrow if you need it."); },own.left.signal);
            const started = own.start.then(async device => {
                if (own.over) return refused("It was given back.");
                own.device = device;
                used(own);
                ports.changed(own.project);
                if (late) tell(own,"Your " + name + " runs now. Look at it with borrowed_see.");
                return use(own.session,d => see(d,"open"));
            },async (error: unknown) => {
                if (own.over) return refused("It was given back.");
                const {why,next} = ports.explain(error);
                await end(own,late ? "Your " + name + " did not start: " + why + (next ? " " + next : "") : undefined);
                return {...refused(why),...(next ? {next} : {})};
            }).finally(() => { left.abort(); });
            const answer = await Promise.race([started,ports.patience(AbortSignal.any([signal,left.signal])).then(() => undefined)]);
            if (answer) return answer;
            if (left.signal.aborted) return started;
            late = true;
            return starting;
        },
        see:(session: string) => use(session,device => see(device,"open")),
        act:(session: string, steps: Step[]) => use(session,async device => {
            const {done,stopped} = await device.act(steps);
            return see(device,stopped ? "stopped" : "done",{done,...(stopped ? {why:stopped} : {})});
        }),
        install:(session: string, path: string) => use(session,async device => { const app = await device.install(path); return see(device,app.started ? "started" : "installed",{installed:app.app}); }),
        log:(session: string) => use(session,async device => ({state:"open",log:await device.log()})),
        run:(session: string, command: string) => use(session,async device => ({state:"done",output:await device.run(command)})),
        async giveBack(session: string): Promise<Answer> { const own = all.get(session); if (own) await end(own); return {state:"returned"}; },
        async takeBack(session: string) { const own = all.get(session); if (own) await end(own,"The user turned your " + name + " off. Do not start another one unless they want it."); },
        list:() => [...all.values()].map(({project,session,device}) => ({project,session,...(device ? {} : {waits:true as const})})),
        async stop() { await Promise.all([...all.values()].map(async own => { own.over = true; own.rest?.(); await close(own); })); all.clear(); await Promise.all(ending); },
    };
}
