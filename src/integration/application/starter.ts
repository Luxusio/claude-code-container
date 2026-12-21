import { IntegrationError, decide, issueBranch, issueId, issueUrl, startPrompt, takesPlace, type Issue, type IssueRecord, type MainSession } from "../domain/index.js";
import type { IssuePage, StartPorts } from "../ports/index.js";

const soon = 60000;

/** Starts one main session per issue. Page, watch and automation step all come through here. */
export function createStarter(ports: StartPorts) {
    const {records,trackers} = ports;
    const flights = new Map<string,Promise<IssueRecord>>();
    let turn: Promise<unknown> = Promise.resolve();
    let pumping: Promise<void> | undefined, again: boolean | undefined;
    /** Counting and claiming a place must not interleave. Preparing and starting happen outside. */
    function serial<T>(work: () => Promise<T>): Promise<T> {
        const result = turn.then(work);
        turn = result.catch(() => undefined);
        return result;
    }
    const background = (work: Promise<unknown>) => void work.catch(ports.report);
    function save(record: IssueRecord) {
        records.update(all => {
            const at = all.findIndex(r => r.id === record.id);
            if (at < 0) all.push(record); else all[at] = record;
        });
        ports.changed(record);
        return record;
    }
    async function mainSessions() {
        const projects = new Map<string,Map<string,MainSession> | undefined>();
        for (const {state,plan} of records.read()) if (state === "started" && plan && !projects.has(plan.project))
            projects.set(plan.project,await ports.sessions(plan.project));
        return (record: IssueRecord): MainSession | undefined => {
            if (record.state !== "started" || !record.session || !record.plan) return undefined;
            const known = projects.get(record.plan.project);
            // Unknown counts as running: a second main session would be worse than waiting.
            return known ? known.get(record.session) ?? "ended" : "running";
        };
    }

    /** Decides and claims. A record that comes back as `starting` has to be launched. */
    async function settle(connection: string, issue: Issue, asked: "manual" | "auto" | undefined, watch?: string): Promise<IssueRecord> {
        const id = issueId(trackers.connection(connection),issue.key);
        const session = await mainSessions();
        const all = records.read(), old = all.find(r => r.id === id);
        if (old?.state === "starting") return old;
        if (old && old.state !== "waiting" && asked !== "manual") return old;
        if (old?.state === "started" && session(old) !== "ended") return old;
        const queued = old?.state === "waiting" ? old : undefined;
        const base: IssueRecord = {id,connection,key:issue.key,origin:asked === "manual" ? "manual" : queued?.origin ?? "auto",at:queued?.at ?? ports.now(),state:"waiting",
            ...(watch ?? queued?.watch ? {watch:watch ?? queued?.watch} : {}),...(old?.checkouts ? {checkouts:old.checkouts,plan:old.plan} : {})};
        const wait = (reason: IssueRecord["reason"], text: string, until?: number) => save({...base,reason,text,...(until === undefined ? {} : {until})});

        const {mapping,limit} = ports.config();
        const decision = decide(mapping,issue);
        if (decision.state === "waiting") return wait("mapping",decision.explanation.at(-1)!);
        const others = all.filter(r => r.id !== id);
        const active = others.filter(r => takesPlace(r,session(r))).length;
        const ahead = others.filter(r => r.state === "waiting" && r.reason === "limit" && r.at < base.at).length;
        if (active + ahead >= limit) return wait("limit","동시에 개발할 수 있는 이슈는 " + limit + "개입니다. 자리가 나면 시작합니다.");
        const {plan} = decision;
        const room = await ports.capacity(plan);
        if (!room.available) return wait("account",room.reason === "login" ? "계정에 다시 로그인하세요." : "계정 사용 한도가 풀리면 시작합니다.",room.retryAt ?? ports.now() + soon);
        // A folder that was prepared for this issue is used again, with its unfinished work.
        const keep = old?.checkouts && old.plan?.project === plan.project && plan.repositories.every(r => old.checkouts!.some(c => c.repository === r.repository));
        const {checkouts,...fresh} = base;
        return save({...fresh,state:"starting",plan,startId:ports.id(),prepareId:ports.id(),...(keep ? {checkouts} : {})});
    }
    function launch(record: IssueRecord): Promise<IssueRecord> {
        if (record.state !== "starting") return Promise.resolve(record);
        const running = flights.get(record.id);
        if (running) return running;
        const flight = carryOut(record).finally(() => flights.delete(record.id));
        flights.set(record.id,flight);
        return flight;
    }
    async function carryOut(record: IssueRecord): Promise<IssueRecord> {
        const plan = record.plan!;
        let current: IssueRecord = {...record,reason:undefined,text:undefined,until:undefined};
        try {
            if (!current.checkouts) current = save({...current,checkouts:await ports.prepare(record.prepareId!,plan,issueBranch(record.key))});
            const checkouts = current.checkouts!;
            const main = checkouts.find(c => c.repository === plan.repositories[0].repository) ?? checkouts[0];
            const prompt = startPrompt(ports.config().mapping,plan,{key:record.key,url:issueUrl(trackers.connection(record.connection),record.key)});
            return save({...current,state:"started",session:await ports.open(record.startId!,plan,main.checkout,prompt)});
        } catch (error) {
            const {code,message:text} = ports.describe(error);
            // Nobody knows whether it started. The same IDs find it or start it later.
            if (code === "unconfirmed" || code === "owner-unresponsive") return save({...current,reason:"unconfirmed",text,until:ports.now() + soon});
            if (code === "limit") return save({...current,state:"waiting",reason:"limit",text,until:ports.now() + soon});
            return save({...current,state:"failed",text});
        }
    }
    const drop = (id: string) => records.update(all => { const at = all.findIndex(r => r.id === id); if (at >= 0) all.splice(at,1); });

    async function round(force: boolean) {
        const session = await mainSessions();
        const all = records.read(), {limit} = ports.config();
        let free = limit - all.filter(r => takesPlace(r,session(r))).length;
        for (const record of all.sort((a,b) => a.at - b.at)) {
            const due = force || record.until === undefined || record.until <= ports.now();
            if (record.state === "starting" && record.reason === "unconfirmed" && due) background(launch(record));
            if (record.state !== "waiting" || !due || (record.reason === "mapping" && !force) || (record.reason !== "mapping" && free <= 0)) continue;
            let issue: Issue;
            try { issue = await trackers.get(record.connection,record.key); }
            catch (error) {
                const gone = error instanceof IntegrationError && error.code === "not-found";
                const retryAt = error instanceof IntegrationError ? error.retryAt : undefined;
                await serial(async () => {
                    // The user may have cancelled it in the meantime.
                    if (records.read().find(r => r.id === record.id)?.state !== "waiting") return;
                    save(gone ? {...record,state:"failed",reason:undefined,text:"이슈를 찾을 수 없습니다."}
                        : {...record,reason:"service",text:ports.describe(error).message,until:Math.max(retryAt ?? 0,ports.now() + soon)});
                });
                continue;
            }
            const next = await serial(async () => records.read().find(r => r.id === record.id)?.state === "waiting" ? settle(record.connection,issue,undefined) : undefined);
            if (next?.state === "starting") { free--; background(launch(next)); }
        }
    }
    /** Looks at waiting issues again. `force` also after a change of the settings. */
    function pump(force = false): Promise<void> {
        if (pumping) { again = again || force; return pumping; }
        pumping = (async () => {
            for (let next: boolean | undefined = force; next !== undefined;) {
                again = undefined;
                await round(next);
                next = again;
            }
        })().finally(() => { pumping = undefined; });
        return pumping;
    }
    return {
        pump,
        async start(connection: string, key: string, origin: "manual" | "auto" = "manual") {
            const issue = await trackers.get(connection,key);
            return launch(await serial(() => settle(connection,issue,origin)));
        },
        /** Result of an enabled watch. */
        async offer(connection: string, watch: string, {issues,complete}: IssuePage) {
            const tracker = trackers.connection(connection);
            const ids = new Set(issues.map(i => issueId(tracker,i.key)));
            // Somebody else took it before its turn came.
            await serial(async () => {
                for (const r of records.read()) if (complete && r.state === "waiting" && r.origin === "auto" && r.watch === watch && !ids.has(r.id)) drop(r.id);
            });
            for (const issue of issues) {
                const known = records.read().find(r => r.id === issueId(tracker,issue.key));
                if (known && !(known.state === "waiting" && known.reason === "mapping")) continue;
                background(launch(await serial(() => settle(connection,issue,"auto",watch))));
            }
        },
        find: (connection: string, key: string) => records.read().find(r => r.id === issueId(trackers.connection(connection),key)),
        /** Takes an issue out of the queue. A watch does not add it again. */
        dismiss: (id: string) => serial(async () => {
            const record = records.read().find(r => r.id === id);
            if (!record) throw new IntegrationError("not-found","대기 중인 이슈가 아닙니다.");
            if (record.state === "started" || flights.has(id) || (record.state === "starting" && record.reason !== "unconfirmed"))
                throw new IntegrationError("in-use","이미 시작한 이슈입니다.");
            const {reason:_reason,text:_text,until:_until,...rest} = record;
            return save({...rest,state:"dismissed"});
        }),
        forget: (connection: string) => serial(async () => {
            for (const r of records.read()) if (r.connection === connection && r.state === "waiting") drop(r.id);
        }),
        async overview() {
            const session = await mainSessions();
            return records.read().map(r => ({...r,...(r.state === "started" ? {main:session(r)} : {})}));
        },
        /** An earlier server may have stopped between claiming and starting. */
        async recover() {
            for (const record of records.read()) if (record.state === "starting") background(launch(record));
            await pump();
        },
    };
}
export type Starter = ReturnType<typeof createStarter>;
