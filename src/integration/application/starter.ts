import { refusal } from "../../automation/domain/index.js";
import { IntegrationError, accountObstacle, decide, isPlugin, issueBranch, issueId, issueUrl, obstacle, repairOf, serviceOf, startPrompt, takesPlace, targetBranch, type Connection, type CopyChoice, type IntegrationCode, type Issue, type IssueRecord,
    type MainSession, type Obstacle, type PlannedRepository } from "../domain/index.js";
import type { IssuePage, RecordChange, StartPorts } from "../ports/index.js";

/** Pause before something is tried again: a service or environment, and a mapping that somebody may have corrected in the tracker or repository. */
const soon = 60000, later = 5 * 60000;
/** So many issues without a running session are looked up before an unknown key counts as a new issue. */
const recent = 20;
/** Failures of a whole connection. They can pass, and every further question would cost the same patience. Any other one concerns one issue. */
export const silence: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["unreachable","limited","not-configured","changed","login"]);
/** The service told clearly that this issue is not there, or not for this user. After any other answer nobody knows where it is. */
const definite: ReadonlySet<IntegrationCode> = new Set<IntegrationCode>(["not-found","refused"]);
/** One text for one meaning, whatever the order of the fields. */
const meaning = (value: unknown) => JSON.stringify(value,(_key,v: unknown) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : 1)) : v);
/** `origin/develop`, `refs/heads/develop` and `develop` name the same line of work. */
const line = (base: string | undefined) => base && (targetBranch(base,[]) ?? base).replace(/^origin\//,"");
const full = (limit: number) => "동시에 개발할 수 있는 이슈는 " + limit + "개입니다. 자리가 나면 시작합니다.";
/** Only an automation wants this issue, and it waits for the user. Its run let others go first, so it is started again only when the run has a place. */
const held = (r: IssueRecord) => r.origin === "auto" && !r.watch && (r.reason === "mapping" || r.reason === "copy" || r.reason === "trust");
/** An automation waits for it here. */
const ofAutomation = (r: IssueRecord) => r.state === "waiting" && r.origin === "auto" && !r.watch;
const elsewhereText = "이 이슈는 홈에서 시작한 작업이 진행 중입니다.";
const place = (r: PlannedRepository) => r.mode === "shared" ? "연결된 폴더" : line(r.base) ?? "";
/** `auto` is a step of an automation. It may try a failed issue again, a watch may not. `called`: the key that was asked for, which may be an earlier one. */
interface Ask { connection: string; issue: Issue; called?: string; asked?: "manual" | "auto" | "watch"; watch?: string; choice?: CopyChoice }

/** Starts one main session per issue. Page, watch and automation step all come through here. */
export function createStarter(ports: StartPorts) {
    const {records,trackers} = ports;
    const flights = new Map<string,Promise<IssueRecord>>();
    /** What stopped a plan stops every issue with the same plan. Not stored: after a restart one attempt finds out again. */
    const blocked = new Map<string,Obstacle & {until: number}>();
    let turn: Promise<unknown> = Promise.resolve();
    let pumping: Promise<void> | undefined, again: boolean | undefined;
    /** Counting and claiming a place must not interleave. Preparing and starting happen outside. */
    function serial<T>(work: () => Promise<T>): Promise<T> {
        const result = turn.then(work);
        turn = result.catch(() => undefined);
        return result;
    }
    const background = (work: Promise<unknown>) => void work.catch(ports.report);
    const one = (id: string) => records.read().find(r => r.id === id);
    /** One write and one report for all of them. Nothing at all when nothing changed. */
    function write(next: IssueRecord[], gone: string[] = [], {asked,moved}: Pick<RecordChange,"asked" | "moved"> = {}) {
        if (ports.ended() || !next.length && !gone.length) return;
        const changes = records.update(all => {
            const result: RecordChange[] = [];
            for (const after of next) {
                const at = all.findIndex(r => r.id === after.id), before = all[at];
                if (before && meaning(before) === meaning(after)) continue;
                if (before) all[at] = after; else all.push(after);
                result.push({before,after,...(asked ? {asked} : {})});
            }
            for (const id of gone) {
                const at = all.findIndex(r => r.id === id);
                if (at >= 0) result.push({before:all.splice(at,1)[0],...(moved ? {moved} : {})});
            }
            return result;
        });
        if (changes.length) ports.changed(changes);
    }
    function save(record: IssueRecord, asked = false) { write([record],[],{asked}); return record; }
    /** Out of the queue until an automation asks again. Its folders stay for then. */
    const release = (record: IssueRecord) => save({...settled(record),state:"dismissed",withdrawn:true});
    /** Takes issues out of the queue. Folders that were made for one stay linked to it, so a later start continues in them. */
    function drop(waiting: IssueRecord[]) {
        const made = (r: IssueRecord) => r.checkouts?.some(c => r.plan?.repositories.some(x => x.repository === c.repository && x.mode === "fork"));
        write(waiting.filter(made).map(r => { const {watch:_watch,...rest} = settled(r); return {...rest,state:"left"}; }),waiting.filter(r => !made(r)).map(r => r.id));
    }
    /** Without what only a waiting issue needs. */
    const settled = ({reason:_reason,text:_text,until:_until,repair:_repair,account:_account,choice:_choice,
        bases:_bases,onlyNew:_onlyNew,withdrawn:_withdrawn,...rest}: IssueRecord) => rest;
    /** Goes on waiting for something else: nothing of the earlier reason stays, but what the user decided does. */
    const waitsFor = (r: IssueRecord, reason: Pick<IssueRecord,"reason" | "text" | "until" | "repair">): IssueRecord =>
        ({...settled(r),choice:r.choice,withdrawn:r.withdrawn,...reason});
    /** The records of the service that a connection leads to now. They may have been made through another connection, also a removed one. */
    function recordsAt(connection: string) {
        const at = trackers.connection(connection), services = new Map(ports.config().connections.map(c => [c.id,serviceOf(c)]));
        const has = (r: IssueRecord) => (services.get(r.connection) ?? r.service) === serviceOf(at), idOf = (key: string) => issueId(at,key);
        /** Also by a key that the issue had before it was moved. Several records are left when two connections turn out to lead to one service. */
        function of(key: string, all: IssueRecord[]) {
            const here = all.filter(has), now = here.filter(r => idOf(r.key) === idOf(key));
            return now.length ? now : here.filter(r => r.earlier?.some(k => idOf(k) === idOf(key)));
        }
        return {has,idOf,of};
    }
    /** The one that counts: work that goes on, then a wish that still waits. Among equals that of the connection itself, then the latest. */
    function leading(all: IssueRecord[], connection: string, sessions: Sessions): IssueRecord | undefined {
        const rank = (r: IssueRecord) => sessions.works(r) ? 0 : r.state === "waiting" ? 1 : 2;
        const foreign = (r: IssueRecord) => Number(r.connection !== connection);
        return [...all].sort((a,b) => rank(a) - rank(b) || foreign(a) - foreign(b) || b.at - a.at)[0];
    }
    async function known(connection: string, keys: string[]) {
        const {of} = recordsAt(connection), all = records.read(), found = keys.map(key => of(key,all));
        // Only several records of one issue need a comparison.
        const sessions = found.some(records => records.length > 1) ? await mainSessions() : undefined;
        return found.map(records => sessions ? leading(records,connection,sessions) : records.at(0));
    }
    const find = async (connection: string, key: string) => (await known(connection,[key]))[0];
    /** Whether a record of a moved issue stays instead of the one that has the present key already. */
    function prevails(record: IssueRecord, present: IssueRecord, {works}: Sessions) {
        if (works(present)) return false;
        if (works(record)) return true;
        // A wait that is left over does not start again what ended or what the user cancelled. An automation that gave up decided nothing for others.
        if (record.state === "waiting") return !!present.withdrawn || present.state === "left";
        // Folders under the present key hold later work than what ended under the old one.
        return record.state === "started" && !present.checkouts && present.state !== "started" && present.state !== "waiting";
    }
    /** Two records of one issue become one. Both keep being found by all their keys, and what the user asked for stays his.
     *  Folders go along to one that has none and is not started. */
    function merge(record: IssueRecord, into: IssueRecord) {
        const origin = record.origin === "manual" && !into.watch ? record.origin : into.origin;
        const earlier = [...new Set([...into.earlier ?? [],...record.earlier ?? [],record.key])].filter(k => k !== into.key);
        const {plan,checkouts,copy} = record, isStarted = into.state === "starting" || into.state === "started";
        const work = checkouts && !into.checkouts && !isStarted ? {plan,checkouts,...(copy ? {copy} : {})} : {};
        write([{...into,...work,origin,...(earlier.length ? {earlier} : {})}],[record.id],{moved:true});
    }
    /** A service answers with the present key of an issue that was moved to another project. The record goes along and stays reachable by both.
     *  `connection` is the one that answered. That of the record may be gone. */
    async function follow(connection: string, id: string, issue: Issue) {
        const {idOf} = recordsAt(connection), found = await find(connection,issue.key);
        const sessions = found && found.id !== id ? await mainSessions() : undefined;
        const record = one(id), other = sessions && one(found!.id);
        if (!record || idOf(record.key) === idOf(issue.key)) return;
        const isStarting = record.state === "starting", keys = new Set([...record.earlier ?? [],record.key,issue.key]);
        // A start on its way keeps its key until it ends.
        const key = isStarting ? record.key : issue.key;
        const next = {...record,key,earlier:[...keys].filter(k => k !== key)};
        if (!sessions || !other) return write([next]);
        if (prevails(record,other,sessions)) return merge(other,next);
        // Both work, and a start that is under way would store its record again.
        if (isStarting) return write([next]);
        merge(record,other);
    }
    /** A moved issue whose new key the service does not tell. Nobody knows whether that one is worked on already. */
    function present(issue: Issue) {
        if (issue.movedTo !== undefined) throw new IntegrationError("not-found",issue.key + " 이슈는 다른 프로젝트로 옮겨졌습니다. 옮겨진 이슈에서 시작하세요.");
        return issue;
    }
    /** Which of these issues CCC knows under another key. Only the service can tell, so it is asked before a session may be opened for one.
     *  An issue with a record was compared when that was made, but its connection may lead to another service since. So work that goes on is asked for again.
     *  Waiting issues need no question: each one is asked for when its turn comes.
     *  `called`: the key that was asked for. `canStart`: not so for a record that keeps its issue from being started. `ask` may remember answers. */
    async function moves(connection: string, issues: Issue[], {called,canStart = () => true,ask = (c,key) => trackers.get(c,key)}:
        {called?: string; canStart?: (r: IssueRecord) => boolean; ask?: StartPorts["trackers"]["get"]}): Promise<{from: string; issue: Issue}[]> {
        const {works} = await mainSessions(), {has,idOf,of} = recordsAt(connection), own = records.read().filter(has);
        const result: {from: string; issue: Issue}[] = [], listed = new Set(issues.map(i => idOf(i.key)));
        const named = called === undefined ? [] : of(called,own);
        const recordsOf = (issue: Issue) => [...named,...own.filter(r => idOf(r.key) === idOf(issue.key))];
        const isNew = (issue: Issue) => !recordsOf(issue).length;
        const open = new Map(issues.filter(i => recordsOf(i).every(r => !works(r) && canStart(r))).map(i => [idOf(i.key),i]));
        function match(record: IssueRecord, key: string) {
            const issue = open.get(idOf(key));
            if (!issue || !works(record) && !isNew(issue)) return;
            open.delete(idOf(key));
            result.push({from:record.id,issue});
        }
        const working = own.filter(works), rest = own.filter(r => !works(r));
        for (const r of [...working,...rest]) for (const k of r.earlier ?? []) match(r,k);
        const others = rest.filter(r => r.state !== "waiting" && !listed.has(idOf(r.key))).sort((a,b) => b.at - a.at).slice(0,recent);
        const asked = [...working.filter(r => !listed.has(idOf(r.key))),...([...open.values()].some(isNew) ? others : [])];
        for (let i = 0; i < asked.length && open.size; i += 5) await Promise.all(asked.slice(i,i + 5).map(async r => {
            try {
                const {key,movedTo} = await ask(connection,r.key), next = movedTo === undefined ? undefined : issues.find(i => i.uid === movedTo);
                match(r,next?.key ?? key);
            } catch (error) {
                if (!(error instanceof IntegrationError)) throw error;
                // Without a clear answer nobody knows, and a second main session would be worse than waiting.
                if (!definite.has(error.code)) throw new IntegrationError(error.code,"같은 이슈가 두 번 시작되지 않도록 " + r.key + " 이슈가 옮겨졌는지 확인하고 있습니다. " + error.message,error.retryAt);
            }
        }));
        return result;
    }
    type Sessions = Awaited<ReturnType<typeof mainSessions>>;
    /** A start without an answer may have opened a session after all. */
    const isLost = (r: IssueRecord) => r.startId !== undefined && !r.session && r.plan !== undefined && r.state !== "starting";
    async function mainSessions(more: string[] = []) {
        const projects = new Map<string,Awaited<ReturnType<StartPorts["sessions"]>>>();
        const wanted = records.read().flatMap(r => r.plan && (r.state === "started" || isLost(r)) ? [r.plan.project] : []);
        for (const project of new Set([...more,...wanted])) projects.set(project,await ports.sessions(project));
        const opened = (r: IssueRecord) => projects.get(r.plan!.project)?.find(s => s.requestId === r.startId && s.state !== "ended");
        function of(record: IssueRecord): MainSession | undefined {
            if (record.state !== "started" || !record.session || !record.plan) return undefined;
            const known = projects.get(record.plan.project);
            // Unknown counts as running: a second main session would be worse than waiting.
            return known ? known.find(s => s.id === record.session)?.state ?? "ended" : "running";
        }
        return {
            of,
            works:(r: IssueRecord) => r.state === "starting" || (isLost(r) ? !projects.get(r.plan!.project) || opened(r) !== undefined
                : r.state === "started" && of(r) !== "ended"),
            begun(record: IssueRecord) {
                if (!projects.get(record.plan!.project)) throw new IntegrationError("in-use","열린 세션을 지금 확인할 수 없습니다. 잠시 뒤 다시 시도하세요.");
                const found = opened(record);
                if (!found) return undefined;
                const {reason:_reason,text:_text,until:_until,withdrawn:_withdrawn,...rest} = record;
                return {...rest,state:"started" as const,session:found.id};
            },
        };
    }
    const active = (watch: string | undefined) => ports.config().watches.some(w => w.id === watch && w.enabled && w.autoStart);

    /** Decides and claims, all with one read and one write. A record that comes back as `starting` has to be launched. */
    async function settle(asks: Ask[], force = false): Promise<IssueRecord[]> {
        if (!asks.length) return [];
        const all = new Map(records.read().map(r => [r.id,r])), {mapping,limit} = ports.config(), now = ports.now();
        const places = new Map([...new Set(asks.map(a => a.connection))].map(c => [c,recordsAt(c)]));
        const known = ({connection,issue}: Ask) => places.get(connection)!.of(issue.key,[...all.values()]);
        const sessions = await mainSessions();
        const rooms = new Map<string,ReturnType<StartPorts["capacity"]>>();
        // That work itself may be the automation that asks, or that waits here.
        const byItself = (asked: Ask["asked"], old?: IssueRecord) => asked === "auto" || !!old && ofAutomation(old);
        const taken = await ports.elsewhere(asks.filter(a => a.asked !== "auto").map(a => places.get(a.connection)!.idOf(a.issue.key)));
        async function judge({connection,issue,asked,watch,choice:chosen}: Ask, old: IssueRecord | undefined): Promise<IssueRecord> {
            const id = old?.id ?? ports.id();
            if (old?.state === "starting") return old;
            if (old && old.state !== "waiting" && old.state !== "left" && asked !== "manual" && !(asked === "auto" && (old.state === "failed" || old.withdrawn))) return old;
            if (old?.state === "started" && sessions.of(old) !== "ended") return old;
            const begun = old && isLost(old) && sessions.begun(old);
            if (begun) return begun;
            const queued = old?.state === "waiting" ? old : undefined;
            const watched = watch ?? queued?.watch, choice = chosen ?? queued?.choice;
            // The user takes over what only an automation wanted. An issue of a watch leaves the queue together with its watch.
            const origin = asked === "manual" && !watched ? "manual" : queued?.origin ?? "auto";
            // An automation that lost its issue because another one was cancelled asks again and must not lose its place.
            const at = queued?.at ?? (old?.withdrawn ? old.at : now);
            const isTaken = !byItself(asked,old) && taken.has(places.get(connection)!.idOf(issue.key));
            const base: IssueRecord = {id,connection,key:issue.key,...(issue.title ? {title:issue.title} : {}),...(issue.url && isPlugin(trackers.connection(connection).kind) ? {url:issue.url} : {}),origin,at,state:"waiting",
                ...(watched ? {watch:watched} : {}),...(old?.earlier ? {earlier:old.earlier} : {}),...(old?.plan ? {plan:old.plan} : {}),...(old?.checkouts ? {checkouts:old.checkouts} : {}),...(old?.copy ? {copy:old.copy} : {})};
            // The answer of the user stays until it was used.
            const wait = (reason: IssueRecord["reason"], text: string, until?: number,
                bases?: IssueRecord["bases"], account?: IssueRecord["account"]): IssueRecord => ({...base,reason,text,
                ...(account ? {account} : {}),...(until === undefined ? {} : {until}),...(choice ? {choice} : {}),...(bases ? {bases} : {})});

            // It leaves the queue: when that work is over, the issue needs no second one by itself. The user decided nothing,
            // so an automation gets it when it asks again. That work may be its own run, which waits for this very issue.
            if (isTaken) { const {watch:_watch,...rest} = base; return {...rest,state:"dismissed",withdrawn:true,text:elsewhereText}; }
            const decision = decide(mapping,issue,connection);
            // An active watch looks at it again by itself.
            if (decision.state === "waiting") return wait("mapping",decision.explanation.at(-1)!,active(watched) ? undefined : now + later);
            const {plan} = decision, lacking = origin === "auto" && asked !== "manual" ? ports.untrusted(plan.project) : undefined;
            if (lacking !== undefined) return {...wait("trust",lacking),plan:old?.checkouts ? old.plan : plan};
            // Folders that were prepared for this issue are used again, with their unfinished work.
            const usable = old?.plan?.project === plan.project ? (old.checkouts ?? []).filter(c => ports.connected(plan.project,c.checkout)) : [];
            const rows = plan.repositories.map(wanted => ({wanted,was:old?.plan?.repositories.find(r => r.repository === wanted.repository),copy:usable.find(c => c.repository === wanted.repository)}));
            const other = rows.filter(({wanted,was,copy}) => copy && was && (was.mode !== wanted.mode || (wanted.mode === "fork" && line(was.base) !== line(wanted.base))));
            if (other.length && !choice) return wait("copy","지난 작업은 " + other.map(r => place(r.was!)).join(", ") + "에서 시작했고 지금 매핑은 " + other.map(r => place(r.wanted)).join(", ") + "입니다. 기존 사본으로 계속하거나 새로 만드세요.");
            const stuck = asked === "manual" || force ? undefined : blocked.get(meaning(plan));
            // The plan says whom the notice concerns and which rule the user may correct. With folders it describes how they were made.
            const planned = (record: IssueRecord): IssueRecord => old?.checkouts ? record : {...record,plan};
            if (stuck && stuck.until > now) return planned(wait(stuck.reason,stuck.text,stuck.until,stuck.bases,stuck.account));
            const others = [...all.values()].filter(r => r.id !== id);
            const running = others.filter(r => takesPlace(r,sessions.of(r))).length;
            const ahead = others.filter(r => r.state === "waiting" && r.reason === "limit" && r.at < base.at).length;
            if (running + ahead >= limit) return wait("limit",full(limit));
            const kind = meaning([plan.runtime,plan.profile,plan.environment]);
            if (!rooms.has(kind)) rooms.set(kind,ports.capacity(plan));
            const room = await rooms.get(kind)!;
            if (!room.available) {
                const {reason,text,account} = accountObstacle(room);
                return planned(wait(reason,text,room.retryAt ?? now + soon,undefined,account));
            }

            const fresh = choice === "new";
            const copy = (old?.copy ?? 1) + (fresh && (!other.length || other.some(r => r.was!.mode === "fork")) ? 1 : 0);
            const kept = rows.flatMap(r => r.copy && !(fresh && other.includes(r)) && !(r.wanted.mode === "shared" && r.was?.base !== r.wanted.base && !other.includes(r)) ? [r.copy] : []);
            const next = {...plan,repositories:rows.map(r => other.includes(r) && !fresh ? r.was! : r.wanted)};
            const earlier = choice === "keep" ? await ports.continued(next,issueBranch(issue.key,copy)) : undefined, existing = earlier?.existing ?? [];
            kept.push(...(earlier?.checkouts ?? []).filter(c => !kept.some(k => k.repository === c.repository)));
            const {checkouts:_checkouts,copy:_copy,...claim} = base;
            return {...claim,state:"starting",plan:next,startId:ports.id(),prepareId:ports.id(),...(copy > 1 ? {copy} : {}),...(kept.length ? {checkouts:kept} : {}),...(existing.length ? {existing} : {})};
        }
        const result: IssueRecord[] = [];
        for (const ask of asks) {
            const {called,connection,issue} = ask, {idOf} = places.get(connection)!;
            let next = await judge(ask,leading(known(ask),connection,sessions));
            const isOther = called !== undefined && idOf(called) !== idOf(issue.key);
            if (isOther && !next.earlier?.includes(called)) next = {...next,earlier:[...(next.earlier ?? []),called]};
            all.set(next.id,next);
            result.push(next);
        }
        write(result,[],{asked:asks.every(a => a.asked === "auto")});
        return result;
    }
    /** `asked`: an automation waits for the answer. */
    function launch(record: IssueRecord, asked = false): Promise<IssueRecord> {
        if (record.state !== "starting") return Promise.resolve(record);
        const running = flights.get(record.id);
        if (running) return running;
        const flight = carryOut(record,asked).finally(() => flights.delete(record.id));
        flights.set(record.id,flight);
        return flight;
    }
    async function carryOut({reason:_reason,text:_text,account:_account,until:_until,withdrawn:_withdrawn,...record}: IssueRecord,
        asked: boolean): Promise<IssueRecord> {
        const plan = record.plan!, branch = issueBranch(record.key,record.copy);
        let current: IssueRecord = record;
        const recalled = () => !!one(record.id)?.withdrawn;
        /** The only way to store this start. Others may have written these in the meantime: the user asked for it, its automation took it back, or it was moved. */
        function keep(next: IssueRecord) {
            const {origin,connection,service,earlier,withdrawn} = one(record.id) ?? next;
            const now = {...next,origin,connection,service,...(earlier ? {earlier} : {})};
            // A session that is open stays. Anything else ends here when nobody wants it any more.
            if (!withdrawn || next.state === "started") return save(now,asked);
            return next.state === "starting" ? save({...now,withdrawn},asked) : release(now);
        }
        /** An earlier attempt may have opened a session after all. That one stays. */
        async function giveUp() {
            const begun = (await mainSessions([plan.project])).begun(current);
            return begun || recalled() ? keep(begun ?? {...current,state:"waiting"}) : undefined;
        }
        try {
            if (ports.ended()) return current;
            const stopped = recalled() && await giveUp();
            if (stopped) return stopped;
            const made = current.checkouts ?? [], missing = plan.repositories.filter(r => !made.some(c => c.repository === r.repository));
            if (missing.length) {
                const all = [...made,...await ports.prepare(record.prepareId!,{...plan,repositories:missing},branch,record.existing ?? [])];
                current = {...current,checkouts:plan.repositories.flatMap(r => all.find(c => c.repository === r.repository) ?? [])};
                keep(current);
            }
            for (;;) {
                if (ports.ended()) return current;
                // Nothing may come between this and the start.
                if (!recalled()) break;
                const given = await giveUp();
                if (given) return given;
            }
            const {connection} = one(record.id) ?? record, url = record.url ?? issueUrl(trackers.connection(connection),record.key);
            const prompt = startPrompt(ports.config().mapping,plan,{key:record.key,url});
            const session = await ports.open(record.startId!,plan,current.checkouts!.map(c => c.checkout),prompt,record.key + (record.title ? " " + record.title : ""));
            blocked.delete(meaning(plan));
            return keep({...current,state:"started",session});
        } catch (error) {
            const {code,message,details} = ports.describe(error), now = ports.now(), refused = refusal(code);
            // Nobody knows whether it started. The same IDs find it or start it later.
            if (code === "unconfirmed" || code === "in-use" || refused?.unclear)
                return keep({...current,reason:"unconfirmed",text:"세션이 열렸는지 확인하지 못했습니다. 같은 세션을 다시 찾습니다.",until:now + soon});
            const {startId:_start,prepareId:_prepare,existing:_existing,...queued} = current;
            if (refused?.about === "room") return keep({...queued,state:"waiting",reason:"limit",text:refused.text + " 자리가 나면 시작합니다.",until:now + soon});
            const known = obstacle(code,details,plan,branch);
            if (!known) return keep({...current,state:"failed",text:message});
            const retryAt = (details as {retryAt?: unknown} | undefined)?.retryAt;
            const until = known.reason === "copy" ? undefined : known.reason === "account" && typeof retryAt === "number" ? Math.max(retryAt,now + soon)
                // A filter needs the user, and each attempt fills a whole folder.
                : now + (known.reason === "mapping" || refused?.slow ? later : soon);
            // Each separate copy needs a container of its own, so this says nothing about the other issues.
            if (until !== undefined && !((code === "environment-not-ready" || code === "replace-needed") && plan.repositories.some(r => r.mode === "fork"))) blocked.set(meaning(plan),{...known,until});
            return keep({...queued,...known,state:"waiting",...(until === undefined ? {} : {until})});
        }
    }
    /** Drops queued issues of watches that do not start issues any more. */
    const prune = () => serial(async () => drop(records.read().filter(r => r.state === "waiting" && r.origin === "auto" && r.watch && !active(r.watch))));

    async function round(force: boolean) {
        if (force) blocked.clear();
        await prune();
        const sessions = await mainSessions(), silent = new Map<string,unknown>();
        const all = records.read(), {limit} = ports.config();
        const answers = new Map<string,Promise<Issue>>();
        /** Each issue is asked for once per round. */
        function ask(connection: string, key: string) {
            const id = meaning([connection,key]), answer = answers.get(id) ?? trackers.get(connection,key);
            answers.set(id,answer);
            return answer;
        }
        let free = limit - all.filter(r => takesPlace(r,sessions.of(r))).length;
        for (const record of all.sort((a,b) => a.at - b.at)) {
            if (ports.ended()) return;
            const needsUser = record.reason === "mapping" || record.reason === "copy" || record.reason === "trust";
            // A run looks at its own issue by itself. Changed settings are worth telling it.
            const due = force || !held(record) && (record.until === undefined ? !needsUser : record.until <= ports.now());
            // It may have been given up while others were looked at.
            if (record.state === "starting" && record.reason === "unconfirmed" && due) background(launch(one(record.id) ?? {...record,state:"dismissed"}));
            // What it waited for may not concern it any more after the change. Now it only needs a place.
            if (force && record.state === "waiting" && !needsUser && free <= 0 && record.reason !== "limit") await serial(async () => {
                const now = one(record.id);
                if (now?.state === "waiting" && now.reason === record.reason) save(waitsFor(now,{reason:"limit",text:full(limit)}));
            });
            if (record.state !== "waiting" || !due || (!needsUser && free <= 0)) continue;
            let issue: Issue | undefined, failure = silent.get(record.connection), moved: Awaited<ReturnType<typeof moves>> = [];
            if (!failure) try {
                const answer = present(await ask(record.connection,record.key));
                moved = await moves(record.connection,[answer],{called:record.key,ask});
                issue = answer;
            } catch (error) { failure = error; }
            const next = await serial(async () => {
                // The user may have cancelled it in the meantime.
                const waiting = one(record.id);
                if (waiting?.state !== "waiting") return undefined;
                if (issue) {
                    for (const m of moved) await follow(record.connection,m.from,m.issue);
                    await follow(record.connection,record.id,issue);
                    const now = one(record.id) ?? await find(record.connection,record.key);
                    if (now && held(now) && decide(ports.config().mapping,issue,record.connection).state !== "waiting") return release(now);
                    const [next] = await settle([{connection:record.connection,issue,called:record.key}],force), rest = one(record.id);
                    // Somebody works on it through another connection to the same service.
                    if (rest && rest.id !== next.id) merge(rest,one(next.id) ?? next);
                    return next;
                }
                const known = failure instanceof IntegrationError ? failure : undefined;
                if (known?.code === "not-found") return save({...settled(waiting),state:"failed",text:known.message || "이슈를 찾을 수 없습니다."});
                if (known && silence.has(known.code)) silent.set(record.connection,known);
                if (held(waiting)) return undefined;
                return save(waitsFor(waiting,{reason:"service",repair:repairOf(known?.code),text:ports.describe(failure).message,
                    until:Math.max(known?.retryAt ?? 0,ports.now() + soon)}));
            });
            if (next?.state === "starting") { free--; background(launch(next)); }
        }
    }
    /** Looks at waiting issues again. `force` also after a change of the settings. */
    function pump(force = false): Promise<void> {
        if (pumping) { again = again || force; return pumping; }
        pumping = (async () => {
            for (let next: boolean | undefined = force; next !== undefined && !ports.ended();) {
                again = undefined;
                await round(next);
                next = again;
            }
        })().finally(() => { pumping = undefined; });
        return pumping;
    }
    /** Takes back what only an automation wants. It may ask for it again, a watch does not. */
    async function withdraw(id: string) {
        const own = () => { const r = one(id); return r?.origin === "auto" && !r.watch ? r : undefined; };
        // Stored before anything can fail or take long. The start reads it before it opens a session, also much later or after a restart.
        const mark = () => { const r = own(); if (r?.state === "starting" && !r.withdrawn) save({...r,withdrawn:true}); };
        mark();
        await serial(async () => { const r = own(); if (r?.state === "waiting") release(r); else mark(); });
        const left = own();
        // It only looks for a session that was opened after all. The queue looks again while nobody can tell.
        if (left?.withdrawn && left.state === "starting" && left.reason === "unconfirmed") await launch(left);
    }
    return {
        pump,prune,withdraw,
        /** The issues of a removed connection go on with one that leads to the same service. */
        adopt(connection: Connection) {
            const known = new Set(ports.config().connections.map(c => c.id)), service = serviceOf(connection);
            const free = records.read().filter(r => !known.has(r.connection) && r.service === service);
            write(free.map(({service:_service,...r}) => ({...r,connection:connection.id})));
        },
        /** `signal` ends the wish of an automation. A session that is already open stays. */
        async start(connection: string, key: string, asked: "manual" | "auto" = "manual", choice?: CopyChoice, signal?: AbortSignal) {
            let issue: Issue, moved: Awaited<ReturnType<typeof moves>>;
            try {
                issue = await trackers.get(connection,key);
                const known = await find(connection,key);
                if (known?.state !== "started" && known?.state !== "starting") present(issue);
                moved = await moves(connection,[issue],{called:key});
            }
            catch (error) {
                // The queue keeps the issue and asks again by itself.
                const known = asked === "auto" && !(error instanceof IntegrationError && error.code === "not-found") ? await find(connection,key) : undefined;
                if (known && (known.state === "waiting" || known.state === "starting" || known.state === "started")) return known;
                throw error;
            }
            const [record] = await serial(async () => {
                signal?.throwIfAborted();
                for (const m of moved) await follow(connection,m.from,m.issue);
                const own = await find(connection,key);
                if (own) await follow(connection,own.id,issue);
                const old = await find(connection,key);
                // It is wanted again, also if its automation gave it up. From now on the user wants it too, whatever happens to the automation.
                if (old?.state === "starting") return [save({...old,withdrawn:undefined,...(asked === "manual" ? {origin:asked} : {})})];
                return settle([{connection,issue,called:key,asked,...(choice ? {choice} : {})}]);
            });
            // A server that ends stops everything at once, and then nobody gave anything up. So this waits until all of it has ended.
            const recall = () => background(Promise.resolve().then(() => withdraw(record.id)));
            signal?.addEventListener("abort",recall,{once:true});
            if (signal?.aborted) await withdraw(record.id);
            try { return await launch(record,asked === "auto"); } finally { signal?.removeEventListener("abort",recall); }
        },
        /** Result of an enabled watch. */
        async offer(connection: string, watch: string, {issues,complete}: IssuePage) {
            if (!active(watch)) return;
            const isOpen = (r: IssueRecord) => r.state === "left" || r.state === "waiting" && r.reason === "mapping";
            const moved = await moves(connection,issues,{canStart:isOpen});
            const claimed = await serial(async () => {
                if (!active(watch)) return [];
                for (const m of moved) await follow(connection,m.from,m.issue);
                const {has,idOf,of} = recordsAt(connection), ids = new Set(issues.map(i => idOf(i.key))), all = records.read();
                const isGone = (r: IssueRecord) => !has(r) || !ids.has(idOf(r.key));
                // Somebody else took it before its turn came.
                if (complete) drop(all.filter(r => r.state === "waiting" && r.origin === "auto" && r.watch === watch && isGone(r)));
                return settle(issues.filter(i => of(i.key,all).every(isOpen)).map(issue => ({connection,issue,asked:"watch",watch})));
            });
            for (const record of claimed) background(launch(record));
        },
        find,known,
        /** Those of these issues (`issueId`) that a start from here works on. */
        async working(issues: string[]) {
            const {connections} = ports.config(), sessions = await mainSessions(), found = new Map<string,IssueRecord>();
            for (const r of records.read()) {
                const at = connections.find(c => c.id === r.connection), item = at && [r.key,...r.earlier ?? []].map(k => issueId(at,k)).find(i => issues.includes(i));
                if (item && sessions.works(r)) found.set(item,r);
            }
            return found;
        },
        /** Whether a start from here works on this issue, or an automation waits here for it. */
        async holds(connection: string, key: string) { const r = await find(connection,key); return !!r && (ofAutomation(r) || (await mainSessions()).works(r)); },
        /** Not settled issues with this key at the service of one connection, or at any. */
        open(key: string, connection?: string) {
            const has = connection === undefined ? () => true : recordsAt(connection).has, wanted = key.trim().toLowerCase();
            return records.read().filter(r => (r.state === "waiting" || r.state === "starting") && has(r)
                && [r.key,...(r.earlier ?? [])].some(k => k.toLowerCase() === wanted));
        },
        /** Takes an issue out of the queue. A watch does not add it again. */
        dismiss: (id: string) => serial(async () => {
            const record = one(id);
            if (!record) throw new IntegrationError("not-found","대기 중인 이슈가 아닙니다.");
            const busy = () => record.state === "started" || flights.has(id) || (record.state === "starting" && record.reason !== "unconfirmed");
            if (!busy() && record.state === "starting") {
                const begun = (await mainSessions([record.plan!.project])).begun(record);
                if (begun && !busy()) return save(begun);
            }
            if (busy()) throw new IntegrationError("in-use","이미 시작한 이슈입니다.");
            return save({...settled(record),state:"dismissed"});
        }),
        /** A connection goes. What waits for it leaves the queue, and the rest remembers its service or goes on with another connection to it. */
        forget: (connection: Connection, commit: () => void) => serial(async () => {
            const own = records.read().filter(r => r.connection === connection.id), service = serviceOf(connection);
            const heir = ports.config().connections.find(c => c.id !== connection.id && serviceOf(c) === service);
            const rest = own.map(r => heir ? {...r,connection:heir.id} : {...r,service});
            write(rest);
            drop(rest.filter(r => r.state === "waiting"));
            commit();
        }),
        async overview() {
            const sessions = await mainSessions();
            return records.read().map(r => ({...r,...(r.state === "started" ? {main:sessions.of(r)} : {})}));
        },
        /** An earlier server may have stopped between claiming and starting. Services may be slow, so nobody waits for this. */
        recover() {
            for (const record of records.read()) if (record.state === "starting") background(launch(record));
            background(pump());
        },
    };
}
export type Starter = ReturnType<typeof createStarter>;
