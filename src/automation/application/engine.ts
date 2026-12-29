import { blockedReasons } from "../../account/domain/index.js";
import { approval, callable, control, isControl } from "../domain/control.js";
import { AutomationError, canonical, isObject, type Json, type JsonObject } from "../domain/json.js";
import { allSteps, scope, type StepDefinition } from "../domain/rule.js";
import { admissible, asks, causes, failureOf, isAfter, isUntouched, next, reasons, stepOf, subject, type Activity, type NewFact, type Run, type RunEvent, type Wait } from "../domain/run.js";
import { holds, resolve } from "../domain/template.js";
import type { Operation, EnginePorts, StepCall, StepOutcome } from "../ports/engine.js";
import { accepted, completed } from "./input.js";

/** The last time that a date can hold. */
const lastMoment = 8.64e15;
const largest = 262144, maxCalls = 200, maxTries = 3, maxFailed = 100, maxHeard = 200;
/** How long a wait without a time takes at most before the step looks again. That reads numbers and never calls a model. */
const lookAgain = 900000, noticeAgain = 60000;
/** Pause of a step whose events came during its look twice in a row or more. It doubles each time. */
const hurryAgain = 1000;
/** The run cannot go on now. Everything that is known has been stored. */
class Suspended extends Error {}

const described = (error: unknown) => {
    const {code,message,details} = error as {code?: unknown; message?: unknown; details?: unknown};
    const text = details === undefined ? undefined : JSON.stringify(details);
    return {...(text && text.length < 4096 ? {details:JSON.parse(text) as Json} : {}),code:typeof code === "string" ? code : "failed",message:String(message ?? "알 수 없는 오류").slice(0,1000)};
};
/** Another step may have taken the process of the plugin down. Reading once more is safe. */
const interrupted = (error: unknown) => ["unconfirmed","crashed"].includes(described(error).code);
const output = (value: unknown): Json => {
    let text: string;
    try { text = JSON.stringify(value ?? {}); } catch { throw new AutomationError("output","단계 결과를 저장할 수 없습니다."); }
    if (text.length > largest) throw new AutomationError("too-large","단계 결과가 너무 큽니다.");
    return JSON.parse(text) as Json;
};
/** A plugin may give back anything. Undefined: it says nothing about what happened. */
const outcome = (value: unknown): StepOutcome | undefined => isObject(value) && (!("wait" in value) || isWait(value.wait)) ? value as unknown as StepOutcome : undefined;
/** Whether something can end this wait: a time, an event or an answer that the user can give. */
function isWait(value: unknown) {
    if (!isObject(value)) return false;
    const {reason,choices,fixed,until} = value, offered = Array.isArray(choices) ? choices : [];
    if (!reasons.some(r => r === reason) || until !== undefined && until !== null && !(typeof until === "number" && Math.abs(until) <= lastMoment)) return false;
    if (choices !== undefined && (!Array.isArray(choices) || !offered.every(c => isObject(c) && typeof c.id === "string" && c.id))) return false;
    return offered.length > 0 || reason !== "unconfirmed" && !(reason === "answer" && fixed);
}
/** Something was written already. Failing or looking it up again would not make its result smaller. */
function written(value: unknown): {output: Json; note?: string} {
    try { return {output:output(value)}; } catch { /* keep the small parts, such as IDs and addresses */ }
    const parts = isObject(value) ? Object.entries(value).slice(0,50).flatMap(([key,part]) => {
        try { const text = JSON.stringify(part); return text.length <= 4096 ? [[key,JSON.parse(text) as Json]] : []; } catch { return []; }
    }) : [];
    return {output:Object.fromEntries(parts) as Json,note:"결과가 너무 커서 작은 값만 저장했습니다."};
}

export function createEngine(ports: EnginePorts) {
    const {runs} = ports;
    const active = new Map<string,{abort: AbortController; again: boolean; task: Promise<void>}>();
    let closing = false;
    /** Latest events, for a step that began to wait just after its event had come. `hurried`: how many looks in a row of a step missed one. */
    const heard: ((wait: Wait) => boolean)[] = [], hurried = new Map<string,number>();
    let events = 0;
    /** Time of the next attempt to store notices that the Inbox did not take. */
    let noticesAt: number | undefined;
    /** Ended or paused runs whose steps still have something queued outside. */
    const owed = new Set<string>();
    let owedAt = 0;

    function change(id: string, decide: (run: Run) => NewFact[] | undefined) {
        let changed = false;
        const run = runs.change(id,current => { const facts = decide(current); changed = !!facts?.length; return facts; });
        if (changed) ports.changed(run);
        return run;
    }
    const lookup = (run: Run) => scope(run.event,run.project,step => run.activities[step]?.state === "done" ? run.activities[step].output : undefined,run.definition,failureOf(run));
    /** The Inbox has one notice for a failed run. */
    const failureText = (run: Run) => {
        const after = Object.values(run.activities).find(a => a.state === "failed" && isAfter(run,a))?.error?.message, first = failureOf(run)?.message;
        return [first,after && "실패하면 실행할 단계도 실패했습니다: " + after].filter(Boolean).join("\n");
    };
    const noticeKey = (run: string, wait: string) => "automation:" + run + ":" + wait;

    /** What came out, in the words of the agent that worked last. A repeated run takes the place of the one before, so results nobody reads do not pile up. */
    function doneNotice(run: Run) {
        const about = subject(run.event), answers = run.definition.steps.map(s => (run.activities[s.id]?.output as {answer?: unknown} | undefined)?.answer);
        const answer = answers.filter((a): a is string => typeof a === "string" && !!a.trim()).at(-1);
        return {key:about ? noticeKey(run.id,"done") : "automation:done:" + run.rule,id:run.id + "|done",kind:"completed" as const,title:[run.name,about?.key].filter(Boolean).join(" "),text:answer?.trim().slice(0,1000) ?? "자동화를 마쳤습니다."};
    }
    /** Puts a question or a failure into the Inbox and remembers that it is there. */
    function announce(run: Run, a: Activity) {
        const {wait} = a, notice = a.state === "failed" ? {key:noticeKey(run.id,"failed"),id:run.id + "|failed",kind:"failed" as const,title:run.name,text:failureText(run)}
            : a.state === "waiting" && wait && asks(wait) ? {key:noticeKey(run.id,wait.id),id:run.id + "|" + wait.id,kind:wait.reason === "approval" ? "approval" as const : "question" as const,
                title:run.name,text:wait.question,choices:wait.choices,reply:wait.reason === "answer" && !wait.fixed} : undefined;
        if (!notice) return;
        if (ports.raise(run,notice)) change(run.id,r => r.activities[a.path]?.state === a.state && r.activities[a.path].wait?.id === wait?.id && !r.activities[a.path].raised ? [{type:"raised",wait:wait?.id ?? "failed"}] : undefined);
        else noticesAt ??= ports.now() + noticeAgain;
    }
    const limitKey = (rule: string, question: string) => "automation:limit:" + rule + ":" + ports.uuid(question);
    const held = (rule: string, question: string, except: string) => runs.open().some(r => r.id !== except && r.rule === rule && Object.values(r.activities).some(a => a.limited === question));
    /** One notice for all runs of a rule that wait for the same limit. */
    function announceLimit(run: Run, question: string) {
        if (!ports.raise(run,{key:limitKey(run.rule,question),id:run.rule + "|limit",kind:"limit",title:run.name,text:question || "한도가 풀리기를 기다립니다."})) noticesAt ??= ports.now() + noticeAgain;
    }
    function freed(run: Run, question: string | undefined) { if (question !== undefined && !held(run.rule,question,run.id)) ports.close(limitKey(run.rule,question)); }
    /** Everything the Inbox should show and does not. */
    function announceAll() {
        const limits = new Set<string>();
        for (const run of runs.open()) for (const a of Object.values(run.activities)) {
            if (!a.raised) announce(run,a);
            if (a.limited === undefined || limits.has(limitKey(run.rule,a.limited))) continue;
            limits.add(limitKey(run.rule,a.limited));
            announceLimit(run,a.limited);
        }
    }
    /** `since`: number of events when the attempt began. */
    function suspend(id: string, path: string, given: Omit<Wait,"id">, since = events) {
        const {reason,question} = given, choices = reason === "approval" && !given.choices?.length ? approval : given.choices, before = runs.read(id)!, cause = causes.find(c => c === given.cause);
        const account = blockedReasons.find(r => r === given.account);
        const looks = reason === "limit" || reason === "event";
        const key = id + "|" + path, count = events - since;
        const awaited = {...given,key:String(given.key).slice(0,200)} as Wait;
        // Its event may have come while the step was still looking.
        const missed = looks && count > 0 && (count > heard.length || heard.slice(-count).some(concerns => concerns(awaited)));
        const inRow = missed ? (hurried.get(key) ?? 0) + 1 : 0;
        if (missed) hurried.set(key,inRow); else hurried.delete(key);
        const usual = given.until ?? (asks({...given,id:""}) ? undefined : ports.now() + lookAgain);
        // The first time it looks again at once. A step may cause such events itself, so it then looks less and less often, but no event is lost.
        const until = inRow > 1 ? Math.min(usual ?? Infinity,ports.now() + Math.min(lookAgain,hurryAgain * 2 ** (inRow - 2))) : usual;
        const changedNothing = Object.values(before.activities).every(a => a.path === path || a.state === "skipped" || isControl(a.operation) || a.operation === "code"
            || ports.operation(a.operation,before.revisions)?.effect === "read");
        const wait = {reason,key:String(given.key).slice(0,200),...(question ? {question:String(question).slice(0,4000)} : {}),
            ...(choices?.length ? {choices:choices.slice(0,20).map(c => ({id:String(c.id),label:String(c.label).slice(0,200)}))} : {}),...(until === undefined ? {} : {until}),
            ...(cause ? {cause} : {}),...(account ? {account} : {}),
            ...(typeof given.session === "string" ? {session:given.session.slice(0,100)} : {}),...(given.late === true ? {late:true} : {}),...(given.fixed === true ? {fixed:true} : {}),
            ...(cause === "setup" && changedNothing ? {yields:true} : {})};
        const run = change(id,r => [{type:"waiting",path,wait:{...wait,id:path + "#" + (r.activities[path].waits + 1)}}]);
        const a = run.activities[path], earlier = before.activities[path]?.limited;
        announce(run,a);
        if (earlier !== a.limited) {
            freed(run,earlier);
            if (a.limited !== undefined && !held(run.rule,a.limited,id)) announceLimit(run,a.limited);
        }
        if (run.paused || run.ended) { void takeBack(id); return; }
        if (inRow === 1) change(id,r => r.activities[path].wait?.id === a.wait!.id ? [{type:"woken",path}] : undefined);
    }
    /** Nothing may start outside for a run that the user stopped. */
    async function takeBack(id: string, ready = !active.has(id)) {
        try {
            const run = runs.read(id);
            if (!run || !(run.paused && !run.ended) && run.ended?.outcome !== "cancelled") { owed.delete(id); return; }
            for (const a of Object.values(run.activities)) {
                // A pause keeps questions open. An answer may arrive meanwhile. A step that is at work finishes.
                const waits = a.state === "waiting" ? !!run.ended || !asks(a.wait) : a.state === "ready" ? !!run.ended || a.waits > 0 && !a.answer : a.state === "started" && !!run.ended;
                const operation = waits && !a.withdrawn && !isControl(a.operation) ? ports.operation(a.operation,run.revisions) : undefined;
                if (!operation?.cancel || !run.ended && operation.continues) continue;
                await operation.cancel(a.input,call(run,a.path,operation,a.requestId,ports.aborter().signal));
                // The other side may have stopped with this server. The next one asks again.
                if (closing) return;
                // It may still queue something before it notices, so it is asked once more when it has ended.
                if (a.state === "started" && !ready) continue;
                change(id,r => (r.paused || r.ended) && r.activities[a.path]?.state === a.state ? [{type:"withdrawn",path:a.path}] : undefined);
            }
            owed.delete(id);
        } catch (error) {
            if (closing) return;
            ports.report(error);
            owed.add(id);
            owedAt = ports.now() + noticeAgain;
        }
    }
    function stepTitle(run: Run | undefined, path: string) {
        if (!run) return path;
        const a = run.activities[path], step = stepOf(run,path.split("/")[0]);
        const op = a ? ports.operation(a.operation,run.revisions)?.title : undefined;
        if (path.includes("/")) return op || step?.title || path;
        return step?.title || op || path;
    }
    const unclear = (id: string, path: string, {text:about,session}: {text: string; session?: string} = {text:""}, canRecheck = true) => suspend(id,path,{reason:"unconfirmed",key:"unconfirmed",...(session ? {session} : {}),
        question:"이 단계가 실행됐는지 확인할 수 없습니다. 실제 상태를 확인한 뒤 선택하세요: " + stepTitle(runs.read(id),path) + (about && ". " + about),
        choices:[...(canRecheck ? [{id:"recheck",label:"다시 확인"}] : []),{id:"done",label:"실행됨. 다음으로"},{id:"retry",label:"실행 안 됨. 다시 실행"},{id:"stop",label:"실행 끝내기"}]});
    function fail(id: string, path: string, error: unknown, operation: string) {
        const {code,message,details} = described(error), limited = runs.read(id)?.activities[path]?.limited;
        const run = change(id,r => [{type:"failed",path,code,message,...(details === undefined ? {} : {details}),operation,requestId:r.activities[path]?.requestId ?? ports.uuid(id + "|" + path + "|1")}]);
        announce(run,run.activities[path]);
        freed(run,limited);
    }
    /** Waits for the work, unless the run is cancelled or this server ends. */
    async function interruptible<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
        if (signal.aborted) throw new Suspended();
        let stop = () => { /* replaced below */ };
        const aborted = new Promise<never>((_,no) => { stop = () => no(new Suspended()); signal.addEventListener("abort",stop); });
        try { return await Promise.race([work,aborted]); }
        finally { signal.removeEventListener("abort",stop); }
    }
    function previous({definition,activities}: Run, path: string, operation: string) {
        const steps = allSteps(definition), at = steps.findIndex(s => s.id === path);
        const last = steps.slice(0,Math.max(at,0)).map(s => activities[s.id]).filter(a => a?.operation === operation && a.state === "done" && a.output !== undefined).at(-1);
        return last && {input:last.input,output:last.output!};
    }
    function call(run: Run, path: string, operation: Operation, requestId: string, signal: AbortSignal, answer?: Activity["answer"]): StepCall {
        const {session,late,requestId:current} = run.activities[path] ?? {}, same = current === requestId, before = previous(run,path,operation.id);
        return {run:run.id,automation:run.rule,event:{id:run.event.id,at:run.event.at},step:path,requestId,project:run.project,settings:ports.settings(operation.id),signal,...(before ? {previous:before} : {}),...(answer ? {answer} : {}),...(same && session ? {session} : {}),...(same && late ? {late} : {}),
            // A step works alone. Combining operations is what rules and code steps are for.
            call:() => Promise.reject(new AutomationError("not-allowed","이 단계는 다른 작업을 실행할 수 없습니다."))};
    }

    /** Stores the outcome of one attempt. */
    function settle(id: string, path: string, result: StepOutcome & {stop?: string}, how: "executed" | "reconciled", {write = false, since = events} = {}) {
        if ("wait" in result) return suspend(id,path,{...result.wait},since);
        const top = !path.includes("/"), before = runs.read(id)!.activities[path];
        let value: ReturnType<typeof written>;
        try { value = write ? written(result.output) : {output:output(result.output)}; }
        catch (error) { return fail(id,path,error,before.operation); }
        const run = change(id,() => [{type:"finished",path,...value,how,...(result.stop && top ? {stop:result.stop} : {})},
            ...(result.stop && top ? [{type:"ended" as const,outcome:"stopped" as const,message:result.stop}] : [])]);
        hurried.delete(id + "|" + path);
        freed(run,before.limited);
    }

    /** Runs one operation whose start is already stored. */
    async function perform(id: string, path: string, how: "first" | "ready" | "recover", signal: AbortSignal): Promise<void> {
        let run = runs.read(id)!;
        let a = run.activities[path];
        if (isControl(a.operation)) {
            if (how === "ready") change(id,() => [{type:"again",path}]);
            const step = stepOf(run,path);
            return settle(id,path,control(a.operation,a.input,{startedAt:a.startedAt,now:ports.now(),answer:a.answer,passed:holds(step?.when ?? [],lookup(run))}) as StepOutcome,"executed");
        }
        const operation = ports.operation(a.operation,run.revisions);
        if (!operation) {
            const missing = "단계를 제공하던 플러그인을 찾을 수 없습니다: " + a.operation;
            return how === "recover" ? unclear(id,path) : fail(id,path,new AutomationError("step-missing",missing),a.operation);
        }
        /** What the step says about an outcome that nobody can tell. */
        let about: {text: string; session?: string} | undefined;
        /** What really happened under a request ID. Undefined: nobody can tell. */
        const reality = async (requestId: string) => {
            if (!operation.reconcile) return undefined;
            for (let tries = 1;; tries++) try {
                const found = await interruptible(operation.reconcile(a.input,call(run,path,operation,requestId,signal,a.answer)),signal);
                return found === "not-done" ? found : outcome(found);
            }
            catch (error) {
                if (error instanceof Suspended) throw error;
                const {code,message,details} = described(error), session = isObject(details) ? details.session : undefined;
                if (code === "unconfirmed") { about = {text:message,...(typeof session === "string" ? {session} : {})}; return undefined; }
                if (interrupted(error) && tries < maxTries) continue;
                ports.report(error);
                return undefined;
            }
        };
        const write = operation.effect === "write";
        /** A folder that only the result names is noted afterwards. It is history, so a failure to read it changes nothing. */
        const conclude = async (result: StepOutcome, done: "executed" | "reconciled", since?: number) => {
            settle(id,path,result,done,{write,...(since === undefined ? {} : {since})});
            const now = runs.read(id)!.activities[path];
            if (now.state !== "done" || now.target || !operation.results) return;
            const targets = await interruptible(operation.results(now.output!,call(run,path,operation,a.requestId,signal)),signal).catch(() => []);
            if (targets.length) change(id,() => [{type:"targets",path,targets}]);
        };
        for (;;) {
            if (operation.effect === "write" && how === "recover") {
                const found = await reality(a.requestId);
                if (found === undefined || found === "not-done" && a.tries >= maxTries) return unclear(id,path,about,!!operation.reconcile);
                if (found !== "not-done") return conclude(found,"reconciled");
            } else if (operation.effect === "write" && a.earlier && a.tries === 0) {
                // The user asked for a new attempt. A late result of the earlier one still counts.
                const found = await reality(a.earlier);
                if (found && found !== "not-done") return conclude(found,"reconciled");
            }
            if (how !== "first") {
                run = change(id,r => r.ended || r.paused ? undefined : [{type:"again",path}]);
                if (run.ended || run.paused) throw new Suspended();
                a = run.activities[path];
            }
            const since = events, {requestId,answer} = a;
            const work = (async () => operation.execute(a.input,call(run,path,operation,requestId,signal,answer)))();
            let result: StepOutcome;
            try {
                const given = outcome(await interruptible<unknown>(work,signal));
                if (!given) throw new AutomationError("output","단계가 결과를 돌려주지 않았습니다: " + (operation.title || a.operation));
                result = given;
            }
            catch (error) {
                if (signal.aborted && operation.cancel) void work.then(() => undefined,() => undefined).then(() => closing ? undefined : takeBack(id,true));
                // While this server ends, an error may only say that its helpers ended first.
                if (error instanceof Suspended || closing || signal.aborted) throw new Suspended();
                // The effect of a write may exist. Look before anything is said or repeated.
                if (operation.effect === "read") {
                    // Nothing changed outside.
                    if (interrupted(error) && a.tries < maxTries) { how = "recover"; continue; }
                    return fail(id,path,error,a.operation);
                }
                if (described(error).code !== "unconfirmed") {
                    const found = await reality(a.requestId);
                    return found && found !== "not-done" ? conclude(found,"reconciled") : fail(id,path,error,a.operation);
                }
                how = "recover";
                continue;
            }
            return conclude(result,"executed",since);
        }
    }

    async function begin(run: Run, path: string, operation: string, input: JsonObject, signal: AbortSignal) {
        const found = isControl(operation) || operation === "code" ? undefined : ports.operation(operation,run.revisions);
        const requestId = ports.uuid(run.id + "|" + path + "|1");
        const target = found?.target && await interruptible(found.target(input,call(run,path,found,requestId,signal)),signal).catch(error => {
            if (error instanceof Suspended) throw error;
            return undefined; // only a note for the history
        });
        const after = change(run.id,r => r.ended || r.paused || r.activities[path] ? undefined
            : [{type:"started",path,operation,requestId,input,...(found ? {operationVersion:found.version} : {}),...(target ? {target} : {})}]);
        if (after.ended || after.paused) throw new Suspended();
    }
    function checked(run: Run, operation: string, input: unknown): JsonObject {
        const info = ports.operation(operation,run.revisions);
        if (!info) throw new AutomationError("step-missing","단계를 찾을 수 없습니다. 플러그인이 켜져 있는지 확인하세요: " + operation);
        const whole = accepted(run.definition,info,input,ports.invalid);
        if (JSON.stringify(whole).length > largest) throw new AutomationError("too-large","단계 입력이 너무 큽니다.");
        return whole;
    }

    /** Runs the code from its beginning. Requests that already have a result get the recorded one. */
    async function runCode(id: string, step: StepDefinition, signal: AbortSignal) {
        const run = runs.read(id)!, a = run.activities[step.id];
        const abort = ports.aborter(), end = () => abort.abort();
        signal.addEventListener("abort",end);
        let calls = 0, stopped: unknown;
        let queue: Promise<unknown> = Promise.resolve();
        async function request(operation: string, input: Json): Promise<Json> {
            const path = step.id + "/" + calls++;
            if (calls > maxCalls) throw new AutomationError("limit","코드가 작업을 너무 많이 요청했습니다.");
            let current = runs.read(id)!;
            const known = current.activities[path];
            if (known) {
                // The recorded input has the account of the rule already.
                const info = ports.operation(operation,current.revisions), asked = info && completed(current.definition,info,input) || input;
                if (known.operation !== operation || canonical(known.input) !== canonical(asked))
                    throw new AutomationError("replay","코드가 이어서 실행할 때 다른 작업을 요청했습니다. 시각이나 난수 대신 ccc.now와 입력만 사용하세요.");
            } else {
                if (!callable(operation) || !step.grants?.includes(operation)) throw new AutomationError("not-allowed","이 코드에 허용하지 않은 작업입니다: " + (ports.operation(operation,current.revisions)?.title || operation.slice(0,100)));
                await begin(current,path,operation,checked(current,operation,input),signal);
            }
            if (current.ended || current.paused || signal.aborted) throw new Suspended();
            if (!known || known.state === "ready") await perform(id,path,known ? "ready" : "first",signal);
            current = runs.read(id)!;
            const done = current.activities[path];
            if (done.state !== "done") throw new Suspended();
            return done.output!;
        }
        try {
            const result = await interruptible(ports.code.run({source:step.code ?? "",input:a.input,event:{...run.event} as unknown as Json,now:a.startedAt,signal:abort.signal,
                call:(operation,input) => {
                    // One request at a time, so that their order is the same when the code runs again.
                    const task = queue.then(() => { if (stopped) throw stopped; return request(operation,input); });
                    queue = task.catch(error => { stopped ??= error; abort.abort(); });
                    return task;
                }}),signal);
            // The code may have ended without waiting for its requests. They belong to this step.
            await interruptible(queue,signal);
            if (stopped) throw stopped;
            const problem = step.output && ports.invalid(step.output,result);
            if (problem) throw new AutomationError("output",problem);
            settle(id,step.id,{output:result},"executed");
        } catch (error) {
            await queue;
            const reason = stopped ?? error;
            if (reason instanceof Suspended) return;
            fail(id,step.id,reason,"code");
        } finally { signal.removeEventListener("abort",end); }
    }

    /** One move. False: nothing more to do now. */
    async function carry(run: Run, signal: AbortSignal): Promise<boolean> {
        const move = next(run,ports.now()), {id} = run;
        const codeOf = (path: string) => { const step = stepOf(run,path); return step?.type === "code" ? step : undefined; };
        switch (move.type) {
            case "rest": return false;
            case "admit": return false; // decided for all runs of the rule together
            case "end":
                // Before the end is stored: after it nobody would look at this run again.
                if (run.definition.notify) ports.raise(run,doneNotice(run));
                change(id,r => r.ended ? undefined : [{type:"ended",outcome:"done"}]);
                return true;
            case "wake": change(id,r => r.activities[move.path].state === "waiting" ? [{type:"woken",path:move.path}] : undefined); return true;
            case "begin": {
                const {step} = move;
                try {
                    if (step.type !== "condition" && step.when && !holds(step.when,lookup(run))) { change(id,() => [{type:"skipped",path:step.id}]); return true; }
                    const input = resolve(step.input,lookup(run)) as JsonObject;
                    await begin(run,step.id,step.type,step.type === "code" ? input : checked(run,step.type,input),signal);
                } catch (error) {
                    if (error instanceof Suspended) throw error;
                    fail(id,step.id,error,step.type);
                    return true;
                }
                if (step.type === "code") await runCode(id,step,signal); else await perform(id,step.id,"first",signal);
                return true;
            }
            case "run": case "recover": {
                const step = codeOf(move.path);
                if (!step) { await perform(id,move.path,move.type === "run" ? "ready" : "recover",signal); return true; }
                if (move.type === "run") change(id,() => [{type:"again",path:step.id}]);
                await runCode(id,step,signal);
                return true;
            }
        }
    }

    /** Continues a run until it has to wait. Calling it again while it works is harmless. */
    function drive(id: string): Promise<void> {
        const current = active.get(id);
        if (current) { current.again = true; return current.task; }
        if (closing) return Promise.resolve();
        const entry = {abort:ports.aborter(),again:false,task:Promise.resolve()};
        active.set(id,entry);
        entry.task = (async () => {
            await Promise.resolve();
            let claimed = false;
            try {
                claimed = runs.claim(id);
                while (claimed && !closing) {
                    entry.again = false;
                    const run = runs.read(id);
                    if (!run) return;
                    let more = false;
                    try { more = await carry(run,entry.abort.signal); }
                    catch (error) { if (!(error instanceof Suspended)) throw error; if (!entry.abort.signal.aborted) more = !!runs.read(id)?.ended; }
                    if (!more && !entry.again) break;
                }
            } catch (error) { ports.report(error); }
            finally {
                active.delete(id);
                // Work that ignores its signal may still be under way. Ending the process frees the claim.
                if (claimed && !closing) runs.release(id);
            }
            const run = closing ? undefined : runs.read(id);
            if (!run) return;
            admit(run.rule);
            if (entry.again && !run.ended) proceed(run);
        })().catch(ports.report);
        return entry.task;
    }
    /** Gives the free places of a rule to its oldest waiting runs, in one decision. */
    function admit(rule: string) {
        if (closing) return;
        const own = () => runs.open().filter(r => r.rule === rule);
        const chosen = (all: Run[]) => all.length ? admissible(all,ports.limit(rule) ?? all.at(-1)!.definition.limit) : [];
        if (!chosen(own()).length) return;
        try {
            const started = runs.admission(rule,all => chosen(all).map(({id}) => change(id,r => r.admitted || r.ended || r.paused ? undefined : [{type:"admitted"}])));
            for (const run of started) void drive(run.id);
        } catch (error) { ports.report(error); }
    }
    const proceed = (run: Run) => { if (run.admitted) void drive(run.id); else admit(run.rule); };
    let ticking: Promise<void> | undefined;
    async function round() {
        const open = runs.open(), now = ports.now();
        for (const rule of new Set(open.filter(r => !r.admitted && !r.paused).map(r => r.rule))) admit(rule);
        if (noticesAt !== undefined && noticesAt <= now) { noticesAt = undefined; announceAll(); }
        if (owedAt <= now) for (const id of [...owed]) await takeBack(id);
        for (const run of open) {
            if (closing) return;
            if (active.has(run.id) || ["rest","admit"].includes(next(run,now).type)) continue;
            void drive(run.id);
            await ports.breathe();
        }
        // Read again: the user may have continued one meanwhile.
        const failed = runs.open().filter(r => failureOf(r));
        for (const rule of new Set(failed.map(r => r.rule))) for (const run of failed.filter(r => r.rule === rule).slice(0,-maxFailed)) cancel(run.id,"실패한 실행이 많아 오래된 것부터 끝냈습니다.");
    }
    function cancel(id: string, message?: string) {
        const before = found(id);
        const run = change(id,r => r.ended ? undefined : [{type:"ended",outcome:"cancelled",...(message ? {message} : {})}]);
        active.get(id)?.abort.abort();
        void takeBack(id);
        for (const {wait,limited} of Object.values(before.activities)) {
            if (wait && asks(wait)) ports.close(noticeKey(id,wait.id));
            freed(run,limited);
        }
        ports.close(noticeKey(id,"failed"));
        admit(run.rule);
        return run;
    }
    const found = (id: string) => { const run = runs.read(id); if (!run) throw new AutomationError("not-found","실행 기록을 찾을 수 없습니다."); return run; };
    const closed = () => new AutomationError("changed","이미 처리됐거나 상태가 바뀌었습니다. 새로 고쳐 확인하세요.");

    return {
        drive,
        /** The limit of a rule changed, or a rule is gone. */
        admit,
        /** False if this event already has a run. */
        create(id: string, fact: Omit<Extract<NewFact,{type: "created"}>,"type">) {
            const created = runs.create(id,{type:"created",...fact});
            if (created) { ports.changed(runs.read(id)!); admit(fact.rule); }
            return created;
        },
        /** Something happened outside. Runs that wait for it look again. A paused run does that when it goes on.
         *  `done`: what they wait for exists already, so a run needs no place to take note of it. */
        event(concerns: (wait: Wait) => boolean, done = false) {
            events++;
            heard.push(concerns);
            if (heard.length > maxHeard) heard.shift();
            for (const run of runs.open()) if (!run.paused) for (const a of Object.values(run.activities)) {
                const wait = a.state === "waiting" && !asks(a.wait) ? a.wait : done && a.state === "ready" && !run.admitted ? a.gave : undefined;
                if (wait && concerns(wait)) proceed(change(run.id,r => {
                    const {state,wait:now,gave} = r.activities[a.path];
                    if (r.ended || r.paused || state !== a.state || (now ?? gave)?.id !== wait.id) return undefined;
                    return [...(state === "waiting" ? [{type:"woken" as const,path:a.path}] : []),...(done && wait.yields ? [{type:"admitted" as const}] : [])];
                }));
            }
        },
        answer(id: string, wait: string, answer: {choice?: string; text?: string}) {
            found(id);
            let result: "accepted" | "repeated" = "repeated";
            change(id,run => {
                const a = Object.values(run.activities).find(item => item.wait?.id === wait);
                if (!a || run.ended) {
                    // The same answer may arrive twice. A different, older question must not be answered.
                    const again = runs.facts(id).find(f => f.type === "answered" && f.wait === wait);
                    if (again?.type === "answered" && again.choice === answer.choice && again.text === answer.text) return undefined;
                    throw closed();
                }
                const {reason,choices,fixed} = a.wait!;
                if (!asks(a.wait)) throw closed();
                if (answer.choice !== undefined ? !choices?.some(c => c.id === answer.choice) : reason !== "answer" || fixed || !answer.text?.trim())
                    throw new AutomationError("invalid","제시된 답 가운데 하나를 고르세요.");
                result = "accepted";
                const facts: NewFact[] = [{type:"answered",path:a.path,wait,...answer}];
                if (reason === "unconfirmed" && answer.choice === "done") facts.push({type:"finished",path:a.path,output:{},how:"confirmed"});
                if (reason === "unconfirmed" && answer.choice === "retry") facts.push({type:"retry",path:a.path,requestId:ports.uuid(id + "|" + a.path + "|" + (a.group + 1))});
                if (reason === "unconfirmed" && answer.choice === "stop") facts.push({type:"ended",outcome:"cancelled"});
                return facts;
            });
            ports.close(noticeKey(id,wait));
            // What it started may still run.
            if (runs.read(id)?.ended) void takeBack(id);
            void drive(id);
            return result;
        },
        /** For a receiver that lost track: did this answer reach the run? */
        answered(id: string, wait: string, {choice,text}: {choice?: string; text?: string}) {
            return !!runs.read(id) && runs.facts(id).some(f => f.type === "answered" && f.wait === wait && f.choice === choice && f.text === text);
        },
        /** Shows the open question of a run again. */
        remind(id: string) { const run = runs.read(id); if (run && !run.ended) for (const a of Object.values(run.activities)) if (a.state === "waiting") announce(run,a); },
        pause(id: string) { found(id); const run = change(id,r => { if (r.ended) throw closed(); return r.paused ? undefined : [{type:"paused"}]; }); void takeBack(id); admit(run.rule); return run; },
        /** The user does not want to wait for the next look, for example because Docker runs now. */
        look(id: string) {
            found(id);
            const run = change(id,r => { if (r.ended || r.paused) throw closed(); return Object.values(r.activities).filter(a => a.state === "waiting" && (a.wait?.reason === "limit" || a.wait?.reason === "event")).map(a => ({type:"woken" as const,path:a.path})); });
            proceed(run);
            return run;
        },
        resume(id: string) { found(id); const run = change(id,r => { if (r.ended) throw closed(); return r.paused ? [{type:"resumed"},
                // Its event may have passed, and what was taken back has to be asked for again.
                ...Object.values(r.activities).filter(a => a.state === "waiting" && !asks(a.wait)).map(a => ({type:"woken" as const,path:a.path}))] : undefined; }); proceed(run); return run; },
        /** `group` is what the user saw, so a second click does not start a third attempt. */
        retry(id: string, path: string, group: number) {
            found(id);
            const run = change(id,r => {
                const a = r.activities[path];
                if (r.ended || a?.state !== "failed" || a.group !== group) throw closed();
                return a.unprepared ? [{type:"reset",path}] : [{type:"retry",path,requestId:ports.uuid(id + "|" + path + "|" + (group + 1))}];
            });
            ports.close(noticeKey(id,"failed"));
            proceed(run);
            return run;
        },
        cancel:(id: string) => cancel(id),
        /** Ends a run that never got its turn. One that did meanwhile goes on. */
        overtake(id: string, message: string) {
            const run = change(id,r => isUntouched(r) ? [{type:"ended",outcome:"cancelled",message}] : undefined);
            if (run.ended) void takeBack(id);
        },
        /** After a server start: look at everything that was open. Finished steps stay finished. */
        recover() {
            for (const run of runs.list()) if (run.paused || run.ended?.outcome === "cancelled") void takeBack(run.id);
            announceAll();
            // What it waits for may have happened while no server ran.
            for (const run of runs.open()) for (const a of Object.values(run.activities)) if (a.state === "waiting" && a.wait!.reason === "event")
                change(run.id,r => r.activities[a.path].wait?.id === a.wait!.id ? [{type:"woken",path:a.path}] : undefined);
            return this.tick();
        },
        /** Continues what is due. Cheap when nothing is. */
        tick() { return ticking ??= round().catch(ports.report).finally(() => { ticking = undefined; }); },
        async idle() { while (active.size || ticking) await Promise.all([ticking,...[...active.values()].map(e => e.task)]); },
        stop() { closing = true; for (const {abort} of active.values()) abort.abort(); },
    };
}
export type Engine = ReturnType<typeof createEngine>;
export type { RunEvent };
