import { IntegrationError, type Connection, type MergeRequest, type NewMergeRequest } from "../domain/index.js";
import type { MergeRequests } from "../ports/index.js";
import { ensureMergeRequest, findCreated } from "./merge-requests.js";

/** `by` stays the same when a run or the page asks again. A new `requestId` is a new attempt that the user wanted. */
export interface Asker { by: string; requestId: string }
/** What a folder can propose for merging. `note` says why it is left out, `error` why nobody can tell now.
 *  `off`: a connection that cannot be used now could still be the missing one. */
export type Proposal = {checkout: string} & (
    | {connection: Connection; repository: string; source: string; target: string}
    | {note: string; error?: IntegrationError; off?: IntegrationError});
export interface Skipped { checkout: string; note: string }
export interface Batch {
    requests: (MergeRequest & {repository: string; checkout: string})[];
    skipped: Skipped[];
    /** What keeps a folder waiting. The others went first. Without `at` it concerns the connection of the issue. */
    held?: {error: unknown; at?: Connection};
    /** The first connection that may be the missing one of a folder. */
    off?: IntegrationError;
}
export interface CreationPorts {
    connection(id: string): Connection;
    forge(connection: Connection, signal?: AbortSignal): MergeRequests;
    /** Where the connection leads now. The user may correct it, also in the settings of its extension. A list from one place says nothing about another one. */
    place(connection: Connection): string;
    /** The service itself refuses a second open request for the same branches. */
    refusesSecond(connection: Connection): boolean;
}
type Found = Awaited<ReturnType<typeof findCreated>>;
type Wait = (milliseconds: number) => Promise<void>;

/** A creation of this server without a clear answer. */
interface Unclear {
    connection: string;
    address: string;
    place: string;
    branches: string;
    /** Who sent it. */
    by?: string;
    /** What was listed at `place` before it was sent. */
    before?: string[];
    /** Who knows that it is unclear, and under which request ID. */
    told: Map<string,string>;
    /** It holds nobody else back any more, and stays only for the answer to those in `told`. */
    over?: boolean;
    /** That answer, if somebody else saw it first. */
    found?: MergeRequest;
}
/** The user may correct the connection meanwhile, so only its ID is kept. */
interface Sent { connection: string; repository: string; source: string; target: string }

const branches = ({repository,source,target}: NewMergeRequest) => JSON.stringify([repository,source,target]);
const isCode = (error: unknown, ...codes: string[]): error is IntegrationError => error instanceof IntegrationError && codes.includes(error.code);

/** The only place that creates merge requests, and the only memory of those whose fate is unknown. It lasts until this server ends. */
export function createMergeCreation(ports: CreationPorts) {
    const {forge,place,refusesSecond} = ports;
    const unclear = new Set<Unclear>(), turns = new Map<string,Promise<unknown>>();
    /** By request ID of a step for several folders: what it sent without an answer, by folder. */
    const sent = new Map<string,Map<string,Sent>>();

    /** Two connections may lead to the same service. */
    const related = (c: Connection, request: NewMergeRequest) =>
        [...unclear].filter(u => u.branches === branches(request) && (u.connection === c.id || u.address !== "" && u.address === c.baseUrl));
    /** The one that `asker` was told about, or else the one that holds everybody back. */
    function unclearOf(c: Connection, request: NewMergeRequest, asker: Asker | undefined) {
        const all = related(c,request);
        return all.find(u => asker && u.told.has(asker.by)) ?? all.find(u => !u.over);
    }
    function forget(u: Unclear, asker: Asker | undefined) {
        if (asker) u.told.delete(asker.by);
        if (!u.told.size) unclear.delete(u);
    }
    /** `asker` goes on with something newer. The others still get the answer to what they asked about. */
    function passed(c: Connection, request: NewMergeRequest, asker: Asker | undefined) {
        for (const u of related(c,request)) {
            u.over = true;
            forget(u,asker);
        }
    }
    /** GitHub and GitLab refuse a second open request themselves, so after a restart theirs may be sent again. Nobody knows that of an extension. */
    async function created(c: Connection, request: NewMergeRequest, known: Unclear | undefined): Promise<Found> {
        const here = known?.place === place(c) ? known : undefined;
        if (here?.found) return {result:here.found};
        return findCreated(forge(c),request,refusesSecond(c) && !known,here?.before);
    }
    async function attempt(c: Connection, request: NewMergeRequest, asker: Asker | undefined, wait: Wait, signal?: AbortSignal) {
        signal?.throwIfAborted();
        let known = unclearOf(c,request,asker), before = asker && known?.told.get(asker.by);
        // Who was told and comes with a new request ID decided to send it again. That says nothing about a later one of somebody else.
        if (known && before !== undefined && before !== asker!.requestId) {
            const decided = known;
            forget(decided,asker);
            known = unclearOf(c,request,asker);
            if (known === decided) known = undefined;
            before = undefined;
        }
        if (known) {
            const found = await created(c,request,known);
            // A merged or closed one answers only who asked for it. Others have new work.
            if (typeof found === "object" && (found.result.state === "open" || before !== undefined)) return found.result;
            if (typeof found === "object") {
                known.found = found.result;
                passed(c,request,asker);
            } else if (!refusesSecond(c)) {
                if (asker) known.told.set(asker.by,asker.requestId);
                throw new IntegrationError("unconfirmed","같은 병합 요청을 이미 보냈고 결과를 아직 알 수 없습니다. 원격 저장소를 확인하세요.");
            }
        }
        return send(c,request,asker,wait,signal);
    }
    async function send(c: Connection, request: NewMergeRequest, asker: Asker | undefined, wait: Wait, signal?: AbortSignal) {
        const from = place(c), service = forge(c,signal);
        let begun: {before?: string[]} | undefined;
        const guarded: MergeRequests = {create:service.create,async list(...asked) {
            const all = await service.list(...asked);
            // The settings of an extension may change while the answer is awaited. A closed one at the new place may be an old one.
            return place(c) === from ? all : all.filter(m => m.state === "open");
        }};
        try {
            const made = await ensureMergeRequest(guarded,request,wait,before => { begun = {before}; });
            passed(c,request,asker);
            return made;
        } catch (error) {
            if (begun && isCode(error,"unconfirmed")) {
                passed(c,request,asker);
                const told = new Map(asker ? [[asker.by,asker.requestId]] : []);
                unclear.add({connection:c.id,address:c.baseUrl,place:from,branches:branches(request),by:asker?.by,...begun,told});
            }
            throw error;
        }
    }
    /** One after the other for the same branches. Two at once would both find nothing and both create. */
    function ensure(c: Connection, request: NewMergeRequest, asker: Asker | undefined, wait: Wait, signal?: AbortSignal) {
        const key = branches(request);
        const made = (turns.get(key) ?? Promise.resolve()).then(() => attempt(c,request,asker,wait,signal));
        const turn = made.then(() => undefined,() => undefined).then(() => { if (turns.get(key) === turn) turns.delete(key); });
        turns.set(key,turn);
        return made;
    }
    /** Only looks. */
    const look = (c: Connection, request: NewMergeRequest, asker: Asker) => created(c,request,unclearOf(c,request,asker));
    /** For the question of a run. It also says when somebody else sent the request. */
    async function find(c: Connection, request: NewMergeRequest, asker: Asker): Promise<Found> {
        const known = unclearOf(c,request,asker), found = await created(c,request,known);
        if (!found && known && known.by !== asker.by)
            throw new IntegrationError("unconfirmed","같은 병합 요청을 다른 실행이나 화면에서 먼저 보냈고 그 결과를 아직 모릅니다.");
        return found;
    }
    return {
        ensure,look,find,
        /** One request for each folder that can have one. A folder without one does not stop the others. */
        async createAll(asker: Asker, proposals: Proposal[], text: {title: string; body: string}, wait: Wait, signal: AbortSignal): Promise<Batch> {
            const open = new Map<string,Sent>(), batch: Batch = {requests:[],skipped:[]};
            let uncertain: IntegrationError | undefined;
            sent.delete(asker.requestId);
            for (const p of proposals) {
                signal.throwIfAborted();
                if ("note" in p) {
                    if (p.error) batch.held ??= {error:p.error};
                    else batch.skipped.push({checkout:p.checkout,note:p.note});
                    batch.off ??= p.off;
                    continue;
                }
                const {checkout,connection:at,...where} = p;
                try {
                    const made = await ensure(at,{...where,...text},asker,wait,signal);
                    batch.requests.push({...made,repository:where.repository,checkout});
                } catch (error) {
                    if (isCode(error,"unconfirmed")) {
                        uncertain ??= error;
                        open.set(checkout,{connection:at.id,...where});
                    } else if (isCode(error,"exists","refused","not-found")) batch.skipped.push({checkout,note:error.message});
                    else batch.held ??= {error,at};
                }
            }
            // First of all: a run that only waited would come back and send it again.
            if (uncertain) {
                sent.set(asker.requestId,open);
                throw uncertain;
            }
            return batch;
        },
        /** What became of `createAll` under the same request ID. */
        async findAll(asker: Asker, proposals: Proposal[], text: {title: string; body: string}): Promise<Pick<Batch,"requests" | "skipped"> | "not-done"> {
            // After a restart nobody knows what was sent. Then every folder without a clear answer counts.
            const open = sent.get(asker.requestId), requests: Batch["requests"] = [], skipped: Skipped[] = [], unknown: string[] = [];
            let missing = false;
            for (const now of proposals) {
                const {checkout} = now, own = open?.get(checkout), p = own ?? now;
                if ("note" in p) {
                    // The request may have gone through this connection.
                    if (!open && (p.error || p.off)) unknown.push(p.note);
                    else if (p.error) missing = true;
                    else skipped.push({checkout,note:p.note});
                    continue;
                }
                const {repository,source,target} = p;
                let found: Found, reason = "";
                try {
                    const at = typeof p.connection === "string" ? ports.connection(p.connection) : p.connection;
                    found = await find(at,{repository,source,target,...text},asker);
                } catch (error) {
                    if (!(error instanceof IntegrationError)) throw error;
                    reason = " " + error.message;
                }
                if (typeof found === "object") requests.push({...found.result,repository,checkout});
                else if (open ? own : found === undefined) unknown.push(repository + " (" + source + " → " + target + ")" + reason);
                else missing = true;
            }
            // One is enough: running the step again would send its request again.
            if (unknown.length) throw new IntegrationError("unconfirmed","결과를 모르는 병합 요청: " + unknown.join(", "));
            if (!requests.length || missing) return "not-done";
            sent.delete(asker.requestId);
            return {requests,skipped};
        },
    };
}
