import { refusal } from "../../automation/domain/index.js";
import { IntegrationError, accountObstacle, decide, isExtension, issueBranch, issueId, issueUrl, obstacle, repairOf, startPrompt, takesPlace, targetBranch, type Connection, type CopyChoice, type IntegrationCode, type Issue, type IssueRecord,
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
const held = (r: IssueRecord) => r.origin === "auto" && !r.watch && (r.reason === "mapping" || r.reason === "copy");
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
    function write(next: IssueRecord[], gone: string[] = [], asked = false) {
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
                if (at >= 0) result.push({before:all.splice(at,1)[0]});
            }
            return result;
        });
        if (changes.length) ports.changed(changes);
    }
    function save(record: IssueRecord, asked = false) { write([record],[],asked); return record; }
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
    /** Also by a key that the issue had before it was moved. */
    function find(connection: string, key: string) {
        const at = trackers.connection(connection), id = issueId(at,key);
        return one(id) ?? records.read().find(r => r.id === issueId(at,r.key) && r.earlier?.some(k => issueId(at,k) === id));
    }
    /** A service answers with the present key of an issue that was moved to another project. The record goes along and stays reachable by both. */
    function follow(connection: string, key: string, issue: Issue) {
        const at = trackers.connection(connection), record = find(connection,key), id = issueId(at,issue.key);
        if (!record || record.id === id) return;
        // A start on its way keeps its ID until it ends.
        const starting = record.state === "starting", other = one(id);
        const kept = starting ? record : other && (record.state !== "started" || other.state === "started") ? other : {...record,id,key:issue.key};
        const earlier = [...new Set([...(kept.earlier ?? []),...(record.earlier ?? []),starting ? issue.key : record.key])].filter(k => k !== kept.key);
        write([{...kept,earlier}],starting ? [] : [record.id]);
    }
    /** A moved issue whose new key the service does not tell. Nobody knows whether that one is worked on already. */
    function present(issue: Issue) {
        if (issue.movedTo !== undefined) throw new IntegrationError("not-found",issue.key + "은(는) 다른 프로젝트로 옮겨졌습니다. 옮겨진 이슈에서 시작하세요.");
        return issue;
    }
    /** Which of these issues CCC knows under another key. Only the service can tell, so it is asked before an unknown key is started.
     *  Waiting issues need no question: each one is asked for when its turn comes. */
    async function moves(connection: string, issues: Issue[]): Promise<{from: string; issue: Issue}[]> {
        const at = trackers.connection(connection), own = records.read().filter(r => r.id === issueId(at,r.key));
        const listed = new Map(issues.map(i => [issueId(at,i.key),i])), unknown = new Map(listed), result: {from: string; issue: Issue}[] = [];
        for (const {id} of own) unknown.delete(id);
        function match(from: string, id: string) {
            const issue = unknown.get(id);
            if (issue) { unknown.delete(id); result.push({from,issue}); }
        }
        for (const r of own) for (const k of r.earlier ?? []) match(r.key,issueId(at,k));
        if (!unknown.size) return result;
        const sessions = await mainSessions(), others = own.filter(r => r.state !== "waiting" && !listed.has(r.id)).sort((a,b) => b.at - a.at);
        const works = (r: IssueRecord) => r.state === "starting" || (r.state === "started" && sessions.of(r) !== "ended");
        const asked = [...others.filter(works),...others.filter(r => !works(r)).slice(0,recent)];
        for (let i = 0; i < asked.length && unknown.size; i += 5) await Promise.all(asked.slice(i,i + 5).map(async r => {
            try {
                const {key,movedTo} = await trackers.get(connection,r.key), next = movedTo === undefined ? undefined : issues.find(i => i.uid === movedTo);
                match(r.key,issueId(at,next?.key ?? key));
            } catch (error) {
                if (!(error instanceof IntegrationError)) throw error;
                // Without a clear answer nobody knows, and a second main session would be worse than waiting.
                if (!definite.has(error.code)) throw new IntegrationError(error.code,"같은 이슈가 두 번 시작되지 않도록 " + r.key + "이(가) 옮겨졌는지 확인하고 있습니다. " + error.message,error.retryAt);
            }
        }));
        return result;
    }
    async function mainSessions(more: string[] = []) {
        const projects = new Map<string,Awaited<ReturnType<StartPorts["sessions"]>>>();
        for (const project of new Set([...more,...records.read().flatMap(r => r.state === "started" && r.plan ? [r.plan.project] : [])])) projects.set(project,await ports.sessions(project));
        return {
            of(record: IssueRecord): MainSession | undefined {
                if (record.state !== "started" || !record.session || !record.plan) return undefined;
                const known = projects.get(record.plan.project);
                // Unknown counts as running: a second main session would be worse than waiting.
                return known ? known.find(s => s.id === record.session)?.state ?? "ended" : "running";
            },
            /** A start without an answer may have opened a session after all. */
            begun(record: IssueRecord) {
                const known = projects.get(record.plan!.project);
                if (!known) throw new IntegrationError("in-use","열린 세션을 지금 확인할 수 없습니다. 잠시 뒤 다시 시도하세요.");
                const found = known.find(s => s.requestId === record.startId && s.state !== "ended");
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
        const idOf = (ask: Ask) => issueId(trackers.connection(ask.connection),ask.issue.key);
        const lost = (r: IssueRecord | undefined) => r?.startId && !r.session && r.plan && r.state !== "starting" ? r : undefined;
        const sessions = await mainSessions(asks.flatMap(a => lost(all.get(idOf(a)))?.plan!.project ?? []));
        const rooms = new Map<string,ReturnType<StartPorts["capacity"]>>();
        async function judge({connection,issue,asked,watch,choice:chosen}: Ask, id: string): Promise<IssueRecord> {
            const old = all.get(id);
            if (old?.state === "starting") return old;
            if (old && old.state !== "waiting" && old.state !== "left" && asked !== "manual" && !(asked === "auto" && (old.state === "failed" || old.withdrawn))) return old;
            if (old?.state === "started" && sessions.of(old) !== "ended") return old;
            const begun = lost(old) && sessions.begun(old!);
            if (begun) return begun;
            const queued = old?.state === "waiting" ? old : undefined;
            const watched = watch ?? queued?.watch, choice = chosen ?? queued?.choice;
            // The user takes over what only an automation wanted. An issue of a watch leaves the queue together with its watch.
            const origin = asked === "manual" && !watched ? "manual" : queued?.origin ?? "auto";
            // An automation that lost its issue because another one was cancelled asks again and must not lose its place.
            const at = queued?.at ?? (old?.withdrawn ? old.at : now);
            const base: IssueRecord = {id,connection,key:issue.key,...(issue.title ? {title:issue.title} : {}),...(issue.url && isExtension(trackers.connection(connection).kind) ? {url:issue.url} : {}),origin,at,state:"waiting",
                ...(watched ? {watch:watched} : {}),...(old?.earlier ? {earlier:old.earlier} : {}),...(old?.plan ? {plan:old.plan} : {}),...(old?.checkouts ? {checkouts:old.checkouts} : {}),...(old?.copy ? {copy:old.copy} : {})};
            // The answer of the user stays until it was used.
            const wait = (reason: IssueRecord["reason"], text: string, until?: number,
                bases?: IssueRecord["bases"], account?: IssueRecord["account"]): IssueRecord => ({...base,reason,text,
                ...(account ? {account} : {}),...(until === undefined ? {} : {until}),...(choice ? {choice} : {}),...(bases ? {bases} : {})});

            const decision = decide(mapping,issue,connection);
            // An active watch looks at it again by itself.
            if (decision.state === "waiting") return wait("mapping",decision.explanation.at(-1)!,active(watched) ? undefined : now + later);
            const {plan} = decision;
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
            const taken = others.filter(r => takesPlace(r,sessions.of(r))).length;
            const ahead = others.filter(r => r.state === "waiting" && r.reason === "limit" && r.at < base.at).length;
            if (taken + ahead >= limit) return wait("limit",full(limit));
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
            const id = idOf(ask), {called} = ask;
            let next = await judge(ask,id);
            if (called !== undefined && issueId(trackers.connection(ask.connection),called) !== id && !next.earlier?.includes(called)) next = {...next,earlier:[...(next.earlier ?? []),called]};
            all.set(id,next);
            result.push(next);
        }
        write(result,[],asks.every(a => a.asked === "auto"));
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
            const {origin,earlier,withdrawn} = one(record.id) ?? next, now = {...next,origin,...(earlier ? {earlier} : {})};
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
            const prompt = startPrompt(ports.config().mapping,plan,{key:record.key,url:record.url ?? issueUrl(trackers.connection(record.connection),record.key)});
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
            if (until !== undefined && !(code === "environment-not-ready" && plan.repositories.some(r => r.mode === "fork"))) blocked.set(meaning(plan),{...known,until});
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
        let free = limit - all.filter(r => takesPlace(r,sessions.of(r))).length;
        for (const record of all.sort((a,b) => a.at - b.at)) {
            if (ports.ended()) return;
            const needsUser = record.reason === "mapping" || record.reason === "copy";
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
            let issue: Issue | undefined, failure = silent.get(record.connection);
            if (!failure) try { issue = present(await trackers.get(record.connection,record.key)); } catch (error) { failure = error; }
            const next = await serial(async () => {
                // The user may have cancelled it in the meantime.
                const waiting = one(record.id);
                if (waiting?.state !== "waiting") return undefined;
                if (issue) {
                    follow(record.connection,record.key,issue);
                    const now = find(record.connection,record.key);
                    if (now && held(now) && decide(ports.config().mapping,issue,record.connection).state !== "waiting") return release(now);
                    return (await settle([{connection:record.connection,issue,called:record.key}],force))[0];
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
    const exists = (connection: string) => { try { return !!trackers.connection(connection); } catch { return false; } };
    /** After a change of the address the records belong to the same issues. Those of a removed connection go to one with the same address. */
    function align(connection: Connection) {
        const all = records.read(), known = new Map(all.map(r => [r.id,r])), idOf = (r: IssueRecord) => issueId(connection,r.key);
        const isFree = (r: IssueRecord) => r.connection !== connection.id && !flights.has(r.id) && !exists(r.connection);
        const next = new Map(all.filter(r => r.id === idOf(r) && isFree(r)).map(r => [r.id,{...r,connection:connection.id}]));
        const moved = all.filter(r => {
            const there = known.get(idOf(r));
            return r.connection === connection.id && (!there || isFree(there));
        });
        for (const r of moved) {
            const id = idOf(r), other = next.get(id);
            next.set(id,{...(other ? leading(r,other) : r),id});
        }
        write([...next.values()],moved.map(r => r.id));
    }
    /** Two records of one issue become one. Work that began counts more than a wish, and of two that began the later one. */
    function leading(own: IssueRecord, orphan: IssueRecord): IssueRecord {
        const began = ({state}: IssueRecord) => state === "started" || state === "starting";
        const isOrphan = began(orphan) && (!began(own) || orphan.at > own.at);
        const earlier = [...new Set([...own.earlier ?? [],...orphan.earlier ?? []])];
        return {...(isOrphan ? orphan : own),...(earlier.length ? {earlier} : {})};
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
        pump,prune,align,withdraw,
        /** With `connections` that stay or were added: records of removed ones go on there. */
        adopt:(connections: Connection[]) => serial(async () => connections.forEach(align)),
        /** `signal` ends the wish of an automation. A session that is already open stays. */
        async start(connection: string, key: string, asked: "manual" | "auto" = "manual", choice?: CopyChoice, signal?: AbortSignal) {
            let issue: Issue, moved: Awaited<ReturnType<typeof moves>>;
            try {
                issue = await trackers.get(connection,key);
                const known = find(connection,key);
                if (known?.state !== "started" && known?.state !== "starting") present(issue);
                moved = known ? [] : await moves(connection,[issue]);
            }
            catch (error) {
                // The queue keeps the issue and asks again by itself.
                const known = asked === "auto" && !(error instanceof IntegrationError && error.code === "not-found") ? find(connection,key) : undefined;
                if (known && (known.state === "waiting" || known.state === "starting" || known.state === "started")) return known;
                throw error;
            }
            const [record] = await serial(async () => {
                signal?.throwIfAborted();
                for (const m of moved) follow(connection,m.from,m.issue);
                follow(connection,key,issue);
                const old = find(connection,key);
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
            const moved = await moves(connection,issues);
            const claimed = await serial(async () => {
                if (!active(watch)) return [];
                for (const m of moved) follow(connection,m.from,m.issue);
                const tracker = trackers.connection(connection), all = new Map(records.read().flatMap(r => [r.id,...(r.id === issueId(tracker,r.key) ? r.earlier ?? [] : []).map(k => issueId(tracker,k))].map(id => [id,r] as const)));
                const ids = new Set(issues.map(i => issueId(tracker,i.key)));
                // Somebody else took it before its turn came.
                if (complete) drop([...all.values()].filter(r => r.state === "waiting" && r.origin === "auto" && r.watch === watch && !ids.has(r.id)));
                return settle(issues.filter(i => {
                    const known = all.get(issueId(tracker,i.key));
                    return !known || known.state === "left" || (known.state === "waiting" && known.reason === "mapping");
                }).map(issue => ({connection,issue,asked:"watch",watch})));
            });
            for (const record of claimed) background(launch(record));
        },
        find,
        /** Not settled issues with this key at any connection, for when the connection itself is not there any more. */
        open:(key: string) => records.read().filter(r => (r.state === "waiting" || r.state === "starting") && [r.key,...(r.earlier ?? [])].some(k => k.toLowerCase() === key.trim().toLowerCase())),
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
        forget: (connection: string) => serial(async () => drop(records.read().filter(r => r.connection === connection && r.state === "waiting"))),
        /** Changes a connection together with the IDs that contain its address. */
        move: (before: Connection, next: Connection, commit: () => void) => serial(async () => {
            const all = records.read(), own = all.filter(r => r.connection === next.id);
            const service = ({kind}: Connection) => kind === "jira-cloud" || kind === "jira-server" ? "jira" : kind;
            if (own.length && service(before) !== service(next))
                throw new IntegrationError("invalid","이슈 기록이 있는 연결은 다른 서비스로 바꿀 수 없습니다. 연결을 새로 추가하세요.");
            const taken = new Set(own.map(r => issueId(next,r.key))), others = all.filter(r => r.connection !== next.id && taken.has(r.id));
            if ([...own,...others].some(r => flights.has(r.id))) throw new IntegrationError("in-use","이슈를 시작하고 있습니다. 잠시 뒤 다시 저장하세요.");
            // The records of a removed connection go on here.
            if (others.some(r => exists(r.connection))) throw new IntegrationError("invalid","이 주소의 같은 이슈를 다른 연결에서 이미 시작했습니다. 그 연결을 사용하세요.");
            commit();
            align(next);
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
