import type { AutomationStep, AutomationTrigger, Contributed, StepContext } from "@ccc/plugin-sdk";
import type { ServerEvent } from "../../server/application/events.js";
import type { FeatureContext, HookRequest } from "../../server/presentation/feature.js";
import { hash, invalid, knownZone, stableUuid, zoned } from "../adapters/platform.js";
import { pastEvents } from "../adapters/past-events.js";
import { pastSteps } from "../adapters/past-steps.js";
import { fileRuns, type Kept } from "../adapters/run-store.js";
import { sandbox } from "../adapters/sandbox.js";
import { beforeStore, ruleStore, sessionStore, type OpenSession } from "../adapters/state.js";
import { builtin, builtinSteps, continuing, inProject, localRegistry, outsideFolders } from "../adapters/steps.js";
import { dropSecret, hasSecret, renewSecret, tellOrigin, toldOrigin, verifiedDelivery } from "../adapters/webhook.js";
import { createEngine } from "../application/engine.js";
import { preview, type PreviewPorts } from "../application/preview.js";
import { trial } from "../application/trial.js";
import { createRules, type Incoming } from "../application/rules.js";
import { controls, isControl } from "../domain/control.js";
import { answered, isEmpty, looked, nothingBefore, unasked, type Before } from "../domain/first-look.js";
import { tooOften } from "../domain/frequency.js";
import { AutomationError, canonical, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, allSteps, countsFrom, type Catalog, type Definition, type Rule, type TriggerInfo, opensWork } from "../domain/rule.js";
import { isUntouched, status, subject, trackedIssue, type Run, type Target } from "../domain/run.js";
import { dueNow, nextDue, schedule } from "../domain/schedule.js";
import type { Schema } from "../domain/schema.js";
import { triggerValues, type Declared } from "../domain/trigger.js";
import type { Operation, StepCall } from "../ports/engine.js";

const session: Schema = {type:"object",properties:{session:{type:"string"},runtime:{type:"string"},known:{type:"boolean"},exitCode:{type:"integer"}}};
const uuid: Schema = {type:"string",format:"uuid"};
/** Events with a known shape, and the feature that publishes them. Others are accepted too, without a check of their content. */
const eventTypes: {type: string; title: string; output: Schema; note?: string; from?: "git" | "repositories"}[] = [
    {type:"session.ended",title:"세션이 끝남",output:session},
    {type:"session.completed",title:"작업을 완료로 표시함",output:session,note:"세션 화면에서 작업을 완료로 표시하면 시작합니다. 세션은 계속 열려 있을 수 있습니다."},
    {type:"session.started",title:"세션이 시작됨",output:{type:"object",properties:{session:uuid,runtime:{type:"string"},checkouts:{type:"array",title:"작업 폴더",items:uuid}}}},
    {type:"git.changed",title:"Git 상태가 바뀜",from:"git",note:"커밋, 브랜치, 변경 유무, 병합 같은 진행 상태가 바뀌면 시작합니다. 터미널이나 다른 프로그램이 한 변경은 30초마다 확인합니다. 이 자동화가 시작한 세션이 일하는 폴더의 변경과 이 자동화의 쓰기 단계가 일하는 동안 생긴 변경은 세지 않습니다.",
        output:{type:"object",properties:{checkout:{...uuid,title:"작업 폴더"},outside:{type:"boolean",title:"CCC 밖에서 바꿈"},action:{type:"string",title:"CCC에서 한 작업"},head:{type:"string",title:"커밋"},branch:{type:"string",title:"브랜치"},dirty:{type:"boolean",title:"커밋하지 않은 변경 있음"},operation:{type:"string",title:"진행 중인 작업"}}}},
    {type:"repository.changed",title:"프로젝트의 저장소 구성이 바뀜",output:{type:"object",properties:{}},from:"repositories"},
];
/** Runs cause these themselves, for example with a question. */
const internal = /^(automation|inbox)\./, eventName = /^[a-z][a-zA-Z0-9.-]{0,99}$/;
const gitEvery = 30000;
/** The server accepts webhooks of the same size. */
const maxEvent = 262144;
/** How long a trigger may fail for a reason that can pass, and a plugin may be missing while it starts, before the Inbox tells it. */
const passes = 30 * 60000, starts = 60000;
/** Rounds in which an event is tried again: five minutes. */
const mostTries = 60;
const triggers: TriggerInfo[] = [
    // The user chooses a project at the start if the rule has none.
    {id:"manual",title:"직접 시작",output:{},project:true},
    {id:"schedule",title:"일정",output:{type:"object",properties:{scheduled:{type:"integer"},late:{type:"boolean"}}}},
    {id:"webhook",title:"Webhook",output:{}},
    {id:"event",title:"CCC 이벤트",output:{},project:true},
];

export function createAutomations(context: FeatureContext, now: () => number = Date.now, {maxQueued = 500,kept}: {maxQueued?: number; kept?: Kept} = {}) {
    const {services,events,report} = context;
    const registry = services.contributions ?? localRegistry();
    const unregister = registry.registerBuiltin(builtin,"1.0.0",{steps:[...builtinSteps(context,id => { const run = runs.read(id); return run && [run.name,subject(run.event)?.key].filter(Boolean).join(" "); },now),...pastSteps as AutomationStep[]]});

    const pluginOf = (id: string) => registry.get("steps",id)?.plugin.id;
    const settings = (operation: string) => { const plugin = pluginOf(operation); return plugin ? registry.settings(plugin) : {}; };
    function operation(id: string, revisions: Record<string,string> = {}): Operation | undefined {
        const control = controls.find(c => c.id === id);
        if (control) return {...control,version:"1",execute:() => Promise.reject(new Error("Control steps run in the engine."))};
        const found = registry.get("steps",id,revisions[id.split("/")[0]]);
        if (!found) return undefined;
        const s = found as AutomationStep, {revision} = found.plugin;
        const names = Object.hasOwn((s.input as Schema).properties ?? {},"checkout");
        return {id,title:s.title,effect:s.effect,input:s.input as Schema,output:s.output as Schema,version:found.plugin.version,...(revision ? {source:{plugin:found.plugin.id,revision}} : {}),
            ...(s.preview ? {preview:(input: unknown, call: StepCall) => s.preview!(input,call as StepContext)} : {}),
            execute:s.effect === "write" && !outsideFolders.has(id) ? (input,call) => watched(call,() => s.execute(input,call as StepContext)) : (input,call) => s.execute(input,call as StepContext),...(s.reconcile ? {reconcile:(input: unknown, call: StepCall) => s.reconcile!(input,call as StepContext)} : {}),
            ...(s.cancel ? {cancel:(input: unknown, call: StepCall) => s.cancel!(input,call as StepContext)} : {}),...(inProject.has(id) ? {project:true} : {}),...(continuing.has(id) ? {continues:true} : {}),
            async target(input,{project}) {
                const {checkout} = input as {checkout?: unknown};
                // Without a `checkout` in its form, nobody knows where the step works until it says so.
                return project && (names || typeof checkout === "string") ? targetOf(project,typeof checkout === "string" ? checkout : undefined) : undefined;
            },
            results:async (value,{project}) => resultTargets(value,project)};
    }
    async function targetOf(project: string, wanted?: string): Promise<Target> {
        const {checkout} = context.projects.resolve(project,wanted), git = await services.git?.summary(project,checkout.id).catch(() => undefined);
        return {checkout:checkout.id,...(git ? {head:git.head,...(git.branch ? {branch:git.branch} : {})} : {})};
    }
    /** Folders that a result names itself, or through its session. */
    async function resultTargets(value: Json, given?: string): Promise<Target[]> {
        const {checkout,checkouts,session,project} = (value ?? {}) as {[name: string]: Json | undefined}, ids = (list: unknown[]) => list.filter(id => typeof id === "string");
        let place = typeof project === "string" ? project : given;
        let found = ids([checkout,...(Array.isArray(checkouts) ? checkouts.map(c => (c as {checkout?: unknown} | null)?.checkout ?? c) : [])]);
        if (!found.length && typeof session === "string") for (const p of place ? [place] : context.projects.list(true).map(p => p.id)) {
            const refs = (await context.sessions.list(p)).sessions.find(s => s.id === session)?.refs;
            if (refs) { place = p; found = "checkouts" in refs ? refs.checkouts : []; break; }
        }
        const targets: Target[] = [];
        for (const id of place ? new Set(found.slice(0,64)) : []) try { targets.push(await targetOf(place!,id)); } catch { /* it is gone, or it is no folder of this project */ }
        return targets;
    }
    const offered = () => eventTypes.filter(e => !e.from || services[e.from]);
    const triggerOf = (type: string) => registry.get("triggers",type);
    /** What a trigger gets for the settings of a rule, and what is wrong with them. */
    function valuesFor(trigger: Contributed<AutomationTrigger>, settings: JsonObject) {
        const {id} = trigger.plugin;
        const shared: Declared[] = registry.list("settings").filter(s => s.plugin.id === id);
        return triggerValues(trigger.settings,shared,registry.settings(id),settings);
    }
    /** Copies that a new run stays with, for its own steps and for those its code may ask for. */
    const revisionsOf = (d: Definition) => Object.fromEntries(allSteps(d).flatMap(s => s.type === "code" ? s.grants ?? [] : [s.type]).flatMap(id => { const source = operation(id)?.source; return source ? [[source.plugin,source.revision]] : []; }));
    /** Values by which its steps count earlier events. */
    const comparedIn = (d: Definition) => allSteps(d).filter(s => s.type.startsWith("events.")).flatMap(s => typeof s.input.field === "string" ? [s.input.field] : []);
    const holder = (run: Run) => "automation:" + run.id;
    const hold = (run: Run) => { for (const [plugin,revision] of Object.entries(run.revisions)) try { registry.hold(holder(run),plugin,revision); } catch (error) { report(error); } };
    const release = (run: Run) => { if (Object.keys(run.revisions).length) try { registry.release(holder(run)); } catch (error) { report(error); } };
    const catalog: Catalog = {
        operation,
        trigger(type,settings) {
            const known = triggers.find(t => t.id === type);
            if (type === "event") {
                const {event} = settings;
                if (typeof event !== "string" || !eventName.test(event) || internal.test(event)) return undefined;
                const found = offered().find(e => e.type === event);
                return {...known!,output:found?.output ?? {},...(found ? {} : {doubt:"CCC에 없는 이벤트입니다: " + event + ". 이름을 확인하세요. 이 이벤트가 오지 않으면 시작하지 않습니다."})};
            }
            if (known && type === "schedule" && typeof settings.zone === "string" && settings.zone && !knownZone(settings.zone))
                return {...known,problems:["일정의 시간대를 찾을 수 없습니다: " + settings.zone.slice(0,100) + ". Asia/Seoul 같은 이름을 적으세요."]};
            if (known) return known;
            const found = triggerOf(type);
            if (!found) return undefined;
            const {problems,sent} = valuesFor(found,settings);
            return {id:type,title:found.title,output:found.output as Schema,problems,sent};
        },
    };
    const code = sandbox(), runs = fileRuns(now,report,kept), aborter = () => new AbortController();
    let unreadProjects = "";
    /** Also the archived ones. Undefined: the list cannot be read now. It is read for every event, so one lasting problem is reported once. */
    function allProjects() {
        try {
            const all = context.projects.list(true);
            unreadProjects = "";
            return all;
        } catch (error) {
            const {message} = error as Error;
            if (message !== unreadProjects) report(error);
            unreadProjects = message;
            return undefined;
        }
    }
    const rules = createRules({store:ruleStore(),catalog,codeError:source => code.check(source),hash,uuid:stableUuid,now,maxQueued,
        untrusted(id) { const found = context.projects.list(true).find(p => p.id === id); return found && !found.trusted ? found.name : undefined; },
        archived() { const all = allProjects(); return all && new Set(all.filter(p => p.archived).map(p => p.id)); }});
    const engine = createEngine({runs,code,operation,invalid,now,uuid:stableUuid,report,aborter,settings,limit:rules.limit,breathe:() => new Promise(setImmediate),
        raise(run,{id,key,...notice}) {
            try { services.inbox?.raise({key,...notice,...(run.project ? {project:run.project} : {}),source:{feature:"automation",id},about:{run:run.id}}); return true; } catch (error) { report(error); return false; }
        },
        close(key) { try { services.inbox?.close(key); } catch (error) { report(error); } },
        changed(run) {
            if (run.ended) release(run); else if (!run.admitted) hold(run);
            events.publish({type:"automation.run",...(run.project ? {project:run.project} : {}),data:{run:run.id,rule:run.rule,status:status(run).status}});
        },
    });

    /** Rules that could not take an event, and since when. */
    const dropped = new Map<string,string>();
    /** In a notice it makes the next loss news, also if the user has read about the one before. */
    const moment = (more: Intl.DateTimeFormatOptions = {hour:"2-digit",minute:"2-digit"}) => new Date(now()).toLocaleString("ko-KR",{month:"long",day:"numeric",...more});
    const waitingRuns = (rule: string) => runs.open().filter(r => r.rule === rule && !r.admitted);
    /** Earlier times of a clock that did not get their turn. The next time takes their place, so they never pile up. */
    const overtaken = (rule: string) => waitingRuns(rule).filter(r => r.event.type === "schedule" && isUntouched(r));
    /** Tells that a rule missed something. False if the Inbox could not store it. */
    function tellAbout(rule: Rule, what: "full" | "dropped" | "trigger", text: string) {
        const place = rule.project ? {project:rule.project} : {}, source = {feature:"automation",id:rule.id + "|" + what}, about = {automation:rule.id};
        try {
            services.inbox?.raise({key:"automation:" + what + ":" + rule.id,kind:"failed",title:rule.name,...place,source,about,text});
            return true;
        } catch (error) {
            report(error);
            return false;
        }
    }
    function drop(rule: Rule, event: string) {
        const since = dropped.get(rule.id) ?? moment();
        dropped.set(rule.id,since);
        tellAbout(rule,"full",`${since}부터 기다리는 실행이 ${maxQueued}개라 새 이벤트를 받지 못했습니다: ${event}. 실행 기록에서 기다리는 실행을 확인하세요.`);
    }
    /** Turns off a rule that suddenly starts far more often than usual, before it spends the usage of the user. True if it did. */
    function calmed(rule: Rule) {
        const often = tooOften(runs.list().filter(r => r.rule === rule.id && r.event.type !== "manual" && !r.backlog).map(r => r.createdAt),now(),countsFrom(rule,rule.on ?? 0));
        if (!often) return false;
        const why = `한 시간에 ${often.count}번 시작해 멈췄습니다. ` + (often.usual ? `그전에는 많아도 한 시간에 ${often.usual}번이었습니다. ` : "")
            + "이미 시작한 실행은 계속하고, 꺼져 있는 동안 온 이벤트로는 시작하지 않습니다. 이만큼 실행하는 것이 맞으면 다시 켜세요.";
        rules.stop(rule.id,why);
        services.inbox?.raise({key:"automation:often:" + rule.id,kind:"failed",title:rule.name,...(rule.project ? {project:rule.project} : {}),source:{feature:"automation",id:rule.id + "|often"},about:{automation:rule.id},text:why});
        publishRules();
        return true;
    }
    /** The trigger does not offer this event again, so the user has to know. */
    const tooLarge = (rule: Rule, more = "", at = moment()) => tellAbout(rule,"dropped",`${at}에 ${maxEvent / 1024}KB보다 큰 이벤트를 받지 못했습니다. 이 이벤트로는 실행하지 않습니다.${more}`);
    /** Whether the rule heard this event before that time. A memory that cannot be read must not hold up the event: its ID keeps a run from starting twice. */
    function heardBefore(rule: string, event: string, time: number) {
        try { return pastEvents.read(rule).some(e => e.id === event && e.at < time); } catch (error) { report(error); return false; }
    }
    function begin(event: Incoming, chainOf: () => string[] = () => [], only?: string, off = false, backlog = false) {
        const text = JSON.stringify(event.data ?? {});
        if (!event.id || event.id.length > 500) throw new AutomationError("invalid","이벤트 ID가 없거나 너무 깁니다.");
        if (Buffer.byteLength(text) > maxEvent) throw new AutomationError("too-large",`이벤트는 ${maxEvent / 1024}KB까지 받을 수 있습니다.`);
        const given = {...event,data:JSON.parse(text) as Json}, at = now();
        // Two processes may count the open runs at the same time. The storage still decides who creates a run.
        const {matched,full,chain} = rules.matches(given,chainOf,(rule,run) => runs.read(run) ? 0 : waitingRuns(rule).length - (event.type === "schedule" ? overtaken(rule).length : 0),only,off,(rule,project) => {
            // Times of a clock and what the user starts by hand tell nothing about how often something happens.
            if (event.type === "schedule" || event.type === "manual") return;
            // A memory that cannot be written must not hold up the run.
            try { pastEvents.keep(rule,{id:event.id,type:event.type,at,data:given.data,...(project ? {project} : {})},comparedIn(activeVersion(rules.read(rule))!.definition)); } catch (error) { report(error); }
        });
        for (const rule of full) drop(rule,event.type);
        if (only !== undefined && full.length) throw new AutomationError("busy","기다리는 실행이 너무 많습니다: " + full[0].name);
        // A clock and the user themselves start as often as the user wants.
        const started = event.type === "schedule" || event.type === "manual" || backlog ? matched : matched.filter(m => runs.read(m.run) || !calmed(m.rule));
        for (const m of started) {
            const before = event.type === "schedule" && !runs.read(m.run) ? overtaken(m.rule.id) : [];
            engine.create(m.run,{rule:m.rule.id,name:m.rule.name,version:m.version,...(m.project ? {project:m.project} : {}),
            event:{id:event.id,type:event.type,at,data:given.data},definition:m.definition,chain:[...chain,m.rule.id],...(backlog ? {backlog} : {}),revisions:revisionsOf(m.definition)});
            for (const {id} of before) engine.overtake(id,"앞선 실행이 끝나기 전에 다음 예정 시각이 되어 건너뛰었습니다.");
        }
        return {runs:started.map(m => m.run)};
    }

    const open = sessionStore();
    /** Rules that led to sessions which ended while this server runs or before it. */
    const former = new Map<string,string[]>();
    const unique = (list: string[]) => [...new Set(list)];
    /** Rules whose runs are doing something right now that may have caused an event without a session. */
    const busy = (project?: string, external = false) => unique(runs.open().filter(r => !project || !r.project || r.project === project).flatMap(r => Object.values(r.activities)
        .some(a => a.state === "started" && a.operation !== "code" && !isControl(a.operation) && (!external || a.operation.split("/")[0] in r.revisions)) ? r.chain : []));
    /** Rules that led to a session, so that it does not start them again. The request ID is stored before the session exists.
     *  A session that another one started belongs to the same rules. */
    function origin(session: string, requestId?: string, parent?: string, looked = new Set<string>()): string[] {
        if (looked.has(session)) return [];
        looked.add(session);
        const run = runs.list().find(r => Object.values(r.activities).some(a => requestId !== undefined && (a.requestId === requestId || a.earlier === requestId)
            || a.operation === "session.delegate" && a.session === session
            || a.operation !== "code" && a.operation !== "session.wait" && !isControl(a.operation) && (a.output as {session?: unknown} | null | undefined)?.session === session));
        if (run) return run.chain;
        const known = open.read().find(s => s.id === session), before = known?.chain ?? former.get(session);
        if (before?.length) return before;
        // After a restart of the computer CCC opens a session again, with the ID of the earlier one as its request.
        const restored = requestId === undefined ? [] : origin(requestId,undefined,undefined,looked);
        if (restored.length) return restored;
        const from = parent ?? known?.parent ?? context.agents?.().flatMap(a => a.registry.list()).find(s => s.id === session)?.parent;
        return from ? origin(from,undefined,undefined,looked) : [];
    }

    /** A trigger may report hundreds of events at once. Requests of the page and terminals go in between. */
    interface Reported { tries: number; take(): void }
    const reported: Reported[] = [], postponed: Reported[] = [];
    /** The trigger does not offer it again, so an event that could not be stored is tried again with the next rounds, for some minutes. */
    function postpone(event: Reported, error: unknown) {
        if (!event.tries++ || event.tries === mostTries) report(error);
        if (event.tries < mostTries) postponed.push(event);
    }
    let feeding = false, stopped = false;
    async function feed() {
        if (feeding) return;
        feeding = true;
        try {
            while (reported.length) {
                // Also before the first one: the dates of a whole report tell whether the clock is right.
                await new Promise(setImmediate);
                const next = reported.shift()!;
                // One event that cannot be taken must not keep the others from starting.
                try { next.take(); } catch (error) { postpone(next,error); }
            }
        } finally { feeding = false; }
    }
    /** Why a rule that is on cannot start by itself now. */
    interface Trouble { rule: Rule; text: string; tellAt: number; told: boolean }
    const troubles = new Map<string,Trouble>(), troubleKey = (rule: string) => "automation:trigger:" + rule;
    function tell(trouble: Trouble) {
        if (trouble.told || now() < trouble.tellAt) return;
        trouble.told = tellAbout(trouble.rule,"trigger","자동화가 지금 시작하지 못합니다. " + trouble.text);
    }
    /** `after`: how long the same trouble may last before the Inbox tells it. */
    function troubled(rule: Rule, text: string, after: number) {
        const known = troubles.get(rule.id), same = known?.text === text;
        const tellAt = Math.min(known?.tellAt ?? Infinity,now() + after);
        const trouble = {rule,text,tellAt,told:same && known.told};
        troubles.set(rule.id,trouble);
        tell(trouble);
        if (!same) events.publish({type:"automation.rules"});
    }
    function works(rule: string) {
        const known = troubles.delete(rule);
        // An earlier server may have left its notice open.
        try { services.inbox?.close(troubleKey(rule)); } catch (error) { report(error); }
        if (known) events.publish({type:"automation.rules"});
    }
    const archived = "보관한 프로젝트의 자동화라 저절로 시작하지 않습니다. 프로젝트를 다시 꺼내면 그때부터 오는 것으로 시작합니다.";
    const unconfirmed = "규칙의 값이 플러그인 설정과 다릅니다. 저장한 비밀 값을 이 값과 함께 써도 되면 '적용하고 켜기'를 눌러 확인하세요.";
    const watchers = new Map<string,{key: string; abort: AbortController}>();
    /** Triggers that did not begin to watch. They are asked again, like the ones that report their trouble themselves. */
    let refusedAt: number | undefined;
    /** What was there before CCC began to watch, and what the user says about it. */
    const before = beforeStore(), beforeKey = (rule: string) => "automation:before:" + rule;
    /** Rules whose question the Inbox could not store yet. */
    const unheard = new Set<string>();
    /** Asks about what waits for an answer, or takes the question back. The same question again is no news. */
    function askBefore(rule: Rule, {asked}: Before) {
        try {
            if (!asked.length) services.inbox?.close(beforeKey(rule.id));
            else services.inbox?.raise({key:beforeKey(rule.id),kind:"question",title:rule.name,...(rule.project ? {project:rule.project} : {}),source:{feature:"automation",id:rule.id + "|before"},about:{automation:rule.id},
                text:`이미 있던 ${asked[0].startsWith("issue.") ? "이슈" : "이벤트"} ${asked.length}개도 시작할까요? 답할 때까지 시작하지 않습니다. 새로 오는 것은 그대로 시작합니다.`,
                choices:[{id:"all",label:"모두 시작"},{id:"new",label:"새로 오는 것만"}]});
            unheard.delete(rule.id);
        } catch (error) { if (!unheard.has(rule.id)) report(error); unheard.add(rule.id); }
    }
    const beforeOf = (rule: string) => before.read()[rule] ?? nothingBefore;
    function changeBefore(rule: string, next: (now: Before) => Before) {
        const {[rule]:now = nothingBefore} = before.read(), then = next(now);
        if (canonical(now as unknown as Json) !== canonical(then as unknown as Json)) before.update(all => { if (isEmpty(then)) delete all[rule]; else all[rule] = then; });
        return then;
    }
    /** Decides about everything that the first look found. */
    function lookedFirst(rule: Rule, events: Incoming[]) {
        // One that is too large starts nothing, and `begin` tells that.
        const wouldStart = (e: Incoming) => !runs.read(rules.runOf(rule.id,e.id)) && rules.matches(e,() => [],() => 0,rule.id).matched.length > 0;
        const found = events.filter(wouldStart).map(e => e.id), open = new Set(found);
        let start: string[] = [];
        const agreed = new Set(beforeOf(rule.id).agreed);
        const left = changeBefore(rule.id,known => { const result = looked(known,found); start = result.start; return result.next; }), wanted = new Set(start);
        askBefore(rule,left);
        // The others start nothing, but they still count as events that the rule has seen.
        // What the user agreed to starts like a new one, also after earlier work of theirs.
        return events.filter(e => wanted.has(e.id) || !open.has(e.id)).map(event => agreed.has(event.id) ? {event,there:false,since:now()} : {event,there:true});
    }
    /** False: nobody waits for this answer any more. */
    function answerBefore(id: string, all: boolean) {
        const rule = rules.list().find(r => r.id === id);
        if (!rule?.enabled || !beforeOf(id).asked.length) return false;
        changeBefore(id,now => answered(now,all));
        // It starts to watch anew, so the service offers them again.
        if (all) { watchers.get(id)?.abort.abort(); watchers.delete(id); watch(); }
        return true;
    }
    interface Watched { key: string; rule: Rule; trigger: Contributed<AutomationTrigger>; type: string; values: ReturnType<typeof triggerValues> }
    /** Plugin triggers run exactly while a rule that uses them is on. */
    function watch() {
        const wanted = new Map<string,Watched>(), missing = new Map<string,{rule: Rule; type: string}>(), resting = new Map<string,Rule>();
        for (const rule of rules.list()) {
            if (rule.enabled && rules.resting(rule)) { resting.set(rule.id,rule); continue; }
            const active = rule.enabled ? activeVersion(rule)?.definition : undefined, given = active?.trigger;
            if (!active || !given || triggers.some(t => t.id === given.type)) continue;
            const trigger = triggerOf(given.type);
            if (!trigger) {
                missing.set(rule.id,{rule,type:given.type});
                continue;
            }
            const values = valuesFor(trigger,given.settings);
            // The settings of the plugin changed since the user turned the rule on.
            if (values.secret && values.sent.some(s => s.kept) && rules.unread(rule,active).some(r => r.sent)) values.problems.push(unconfirmed);
            const key = JSON.stringify([rule.active,rule.on,trigger.plugin.revision ?? trigger.plugin.version,values]);
            wanted.set(rule.id,{key,rule,trigger,type:given.type,values});
        }
        for (const [id,{key,abort}] of watchers) if (wanted.get(id)?.key !== key) {
            abort.abort();
            watchers.delete(id);
        }
        for (const id of [...troubles.keys()]) if (!wanted.has(id) && !missing.has(id) && !(resting.has(id) && troubles.get(id)!.text === archived)) works(id);
        // The user did this, so the Inbox has nothing to tell.
        for (const [id,rule] of resting) if (!troubles.has(id)) troubled(rule,archived,Infinity);
        for (const [id,{asked}] of Object.entries(before.read())) if (asked.length && !wanted.has(id) && !missing.has(id)) {
            changeBefore(id,unasked);
            unheard.delete(id);
            try { services.inbox?.close(beforeKey(id)); } catch (error) { report(error); }
        }
        for (const {rule,type} of missing.values())
            troubled(rule,"시작 조건을 제공하는 플러그인을 찾을 수 없습니다. 플러그인이 켜져 있는지 확인하세요: " + type,starts);
        refusedAt = undefined;
        for (const [id,item] of wanted) if (!watchers.has(id)) begins(id,item);
    }
    function begins(id: string, {key,rule,trigger,type,values}: Watched) {
        if (values.problems.length) return troubled(rule,values.problems[0],0);
        const abort = new AbortController(), {signal} = abort;
        const current = () => !signal.aborted && !stopped, start = canonical(rule.versions.find(v => v.version === rule.active)!.definition.trigger as unknown as Json);
        /** The rule, as long as it has been on with this start. Its trigger may begin again meanwhile, and does not report the same twice. */
        const meant = () => {
            const now = stopped ? undefined : rules.list().find(r => r.id === id), active = now && activeVersion(now);
            return now?.enabled && now.on === rule.on && !rules.resting(now) && active && canonical(active.definition.trigger as unknown as Json) === start ? now : undefined;
        };
        watchers.set(id,{key,abort});
        let heard = false, newest = 0;
        /** When it last looked at everything. What it reports later was not there then. */
        let complete: number | undefined;
        /** What the first look finds. A trigger that tells its state has looked once when it says that all is well. One of an installed plugin never says it. */
        let first: Incoming[] | undefined = trigger.plugin.revision ? undefined : [];
        const later = (take: (failed: (error: unknown) => void) => void) => {
            const own: Reported = {tries:0,take:() => take(error => postpone(own,error))};
            reported.push(own);
            void feed();
        };
        try {
            trigger.watch(values.values,event => {
                const incoming = {id:type + ":" + event.id,type,data:event.data as Json};
                const there = first !== undefined, since = complete;
                if (event.at !== undefined) newest = Math.max(newest,event.at);
                if (first && event.at === undefined) { first.push(incoming); return; }
                later(failed => {
                    // What was there before the user turned the rule on is not new.
                    const from = meant();
                    if (!from || event.at !== undefined && rules.isOld(from,event.at,newest)) return;
                    // It was heard before the user changed the rule, and did not start it then. A rule that is on goes on being on with a new version.
                    const changed = Math.max(from.since,activeVersion(from)!.at);
                    if (trigger.plugin.revision && event.at !== undefined && event.at < changed && heardBefore(id,incoming.id,changed)) return;
                    const {asked,declined} = beforeOf(id);
                    if (!asked.includes(incoming.id) && !declined.includes(incoming.id)) offer(rule,incoming,{there,backlog:false,since},failed);
                });
            },signal,problem => {
                if (!current()) return;
                if (problem) troubled(rule,problem.message,problem.user ? 0 : passes);
                else if (!heard || troubles.has(id)) works(id);
                heard = true;
                if (!problem) complete = now();
                if (problem || !first) return;
                const events = first;
                first = undefined;
                if (events.length || Object.hasOwn(before.read(),id)) later(() => {
                    if (current()) for (const {event,...news} of lookedFirst(rule,events)) later(failed => { if (current()) offer(rule,event,{...news,backlog:true},failed); });
                });
            });
            // A trigger of an installed plugin says nothing about its state. Its plugin does.
            if (trigger.plugin.revision || !heard && troubles.has(id)) works(id);
        } catch (error) {
            abort.abort();
            watchers.delete(id);
            refusedAt = now();
            troubled(rule,(error as Error).message,0);
        }
    }
    /** `there`: the trigger found it when it began to watch. `backlog`: nobody knows when it happened, so it does not count as a rush. */
    function offer(rule: Rule, event: Incoming, {there,since,backlog}: {there: boolean; since?: number; backlog: boolean}, failed: (error: unknown) => void) {
        const start = () => {
            try { return begin(event,undefined,rule.id,false,backlog).runs.find(id => runs.read(id)); }
            catch (error) {
                const {code} = error as {code?: string};
                if (code === "too-large") tooLarge(rule);
                else if (code !== "busy") failed(error);
                return undefined;
            }
        };
        const issue = activeVersion(rule)?.definition.steps.some(s => opensWork.has(s.type)) ? trackedIssue(event.data) : undefined;
        if (issue && services.board) services.board.automatic(rule.id,issue,{id:event.id,there,...(since === undefined ? {} : {since})},start).catch(failed);
        else start();
    }

    const handled = new Map<string,string>();
    function schedules() {
        for (const rule of rules.list()) {
            const trigger = activeVersion(rule)?.definition.trigger;
            if (!rule.enabled || trigger?.type !== "schedule" || rules.resting(rule)) continue;
            const from = countsFrom(rule,rule.since);
            try {
                const found = dueNow(schedule(trigger.settings),from,now(),zoned);
                const key = found && rule.active + ":" + found.due;
                if (!found || handled.get(rule.id) === key) continue;
                // The due time is the event ID. After a restart the same time finds the run it already has.
                begin({id:"schedule:" + found.due,type:"schedule",data:{scheduled:found.due,late:found.late}},undefined,rule.id);
                handled.set(rule.id,key!);
            } catch (error) {
                if ((error as {code?: string}).code !== "busy") { report(error); continue; }
                handled.set(rule.id,rule.active + ":" + dueNow(schedule(trigger.settings),from,now(),zoned)?.due);
            }
        }
    }

    /** Folders of sessions that ended a moment ago. Their last change may not have been seen yet. */
    let left: {checkouts: string[]; chain: string[]; at: number}[] = [];
    function ended(project: string, id: string, data: JsonObject) {
        const chain = origin(id), checkouts = open.read().find(s => s.id === id)?.checkouts;
        if (chain.length) former.set(id,chain);
        for (const old of [...former.keys()].slice(0,-1000)) former.delete(old);
        if (chain.length && checkouts) left.push({checkouts,chain,at:now()});
        begin({id:"session.ended:" + id,type:"session.ended",project,data:{...data,session:id}},() => chain);
    }
    /** Sessions that ended while the lists below were read. */
    let endedMeanwhile: Set<string> | undefined, unsure = false, sessionsAt = 0;
    /** Projects whose sessions could not be read, and why. */
    const unlisted = new Map<string,string>();
    /** Notices sessions that ended while no server saw it. Whatever happens while it reads the lists stays as it was stored then. */
    async function missedSessions() {
        if (endedMeanwhile) return;
        const over = endedMeanwhile = new Set<string>(), known = open.read();
        try {
            const gone = new Set<string>(), running: OpenSession[] = [], projects = allProjects()?.map(p => p.id);
            if (!projects) { unsure = true; return; }
            let unknown = false;
            for (const project of projects) {
                let list;
                try { list = (await context.sessions.list(project)).sessions; }
                catch (error) {
                    if (stopped) return;
                    // Its sessions stay as they were stored, and CCC looks again. One lasting problem is reported once.
                    unknown = true;
                    if (unlisted.get(project) !== (error as Error).message) report(error);
                    unlisted.set(project,(error as Error).message);
                    continue;
                }
                unlisted.delete(project);
                if (stopped) return;
                for (const s of known.filter(k => k.project === project && !over.has(k.id))) {
                    const current = list.find(l => l.id === s.id);
                    // An unknown one may still run. Its end counts when somebody knows it.
                    if (current?.state === "unknown") unknown = true;
                    if (current?.state === "running" || current?.state === "unknown") continue;
                    const data: JsonObject = {runtime:s.runtime,known:current?.state === "exited"};
                    if (current && "exitCode" in current && typeof current.exitCode === "number") data.exitCode = current.exitCode;
                    gone.add(s.id);
                    ended(project,s.id,data);
                }
                running.push(...list.filter(s => s.state === "running").map(s => ({project,id:s.id,runtime:s.refs.runtime,
                    ...(s.parent ? {parent:s.parent} : {}),...("checkouts" in s.refs ? {checkouts:s.refs.checkouts} : {})})));
            }
            open.update(content => {
                const kept = content.filter(s => !gone.has(s.id) && projects.includes(s.project));
                const added = running.filter(s => !over.has(s.id) && !kept.some(k => k.id === s.id));
                content.splice(0,content.length,...kept,...added);
            });
            unsure = unknown;
        } finally {
            endedMeanwhile = undefined;
            sessionsAt = now();
        }
    }

    /** Last known state of each folder that a rule follows. `turn`: a slower, older look does not count. `causes`: rules whose step has worked since then. */
    const states = new Map<string,{state?: string; turn: number; causes: string[]}>();
    /** Steps that may be changing folders right now. */
    const atWork = new Set<{project?: string; chain: string[]}>();
    const workers = (project: string) => [...atWork].filter(w => !w.project || w.project === project).flatMap(w => w.chain);
    const folder = (checkout: string) => { const known = states.get(checkout) ?? {turn:0,causes:[]}; states.set(checkout,known); return known; };
    let looking = false, lookedAt = 0;
    const follows = (project: string) => rules.list().some(r => r.enabled && activeVersion(r)?.definition.trigger.settings.event === "git.changed" && (!r.project || r.project === project));
    /** `told`: CCC itself made this change. Otherwise only a difference to the last look counts. */
    async function look(project: string, checkout: string, told?: {id: string; data: JsonObject}) {
        const known = folder(checkout), turn = ++known.turn, before = known.state, working = workers(project);
        if (told) known.state = undefined;
        const git = await services.git?.summary(project,checkout).catch(() => undefined);
        if (stopped) return;
        const data = git ? {head:git.head,dirty:git.dirty,...(git.branch ? {branch:git.branch} : {}),...(git.operation ? {operation:git.operation} : {})} : {}, state = JSON.stringify(data);
        const latest = known.turn === turn, {causes} = known;
        if (git && latest) Object.assign(known,{state,causes:[]});
        if (told) begin({id:told.id,type:"git.changed",project,data:{...told.data,...data,checkout,outside:false}},() => unique([...working,...causes,...workers(project)]));
        else if (git && latest && before !== undefined && before !== state) begin({id:["git.changed",checkout,now(),state].join(":").slice(0,500),type:"git.changed",project,data:{...data,checkout,outside:true}},
            // A step or a session of a rule works here. Its commits must not start the rule again.
            () => unique([...causes,...workers(project),...open.read().filter(s => s.checkouts?.includes(checkout)).flatMap(s => origin(s.id)),...left.filter(l => l.checkouts.includes(checkout)).flatMap(l => l.chain)]));
    }
    /** Folders that a rule follows, in one project or in all. Undefined: nobody can tell now. */
    const followed = (project?: string) => allProjects()?.filter(p => !p.archived && (!project || p.id === project) && follows(p.id)).flatMap(p => p.checkouts.map(c => ({project:p.id,checkout:c.id,ready:c.state === "ready"})));
    async function lookAt(places: NonNullable<ReturnType<typeof followed>>) {
        for (const {project,checkout,ready} of places) if (ready && !stopped) try { await look(project,checkout); } catch (error) { report(error); }
    }
    /** Looks right before and right after a step that may change folders. Only what changed in between counts as the work of its rules. */
    async function watched<T>({run,project,signal}: StepCall, work: () => Promise<T>): Promise<T> {
        // A problem with the rules must not change what is known about the step.
        const places = () => { try { return followed(project) ?? []; } catch (error) { report(error); return []; } };
        await lookAt(places());
        signal.throwIfAborted();
        const entry = {project,chain:runs.read(run)?.chain ?? []};
        atWork.add(entry);
        try { return await work(); }
        finally {
            atWork.delete(entry);
            const touched = places();
            // Kept until a look succeeds that began after the step. One that is under way may have read the folder before its commit.
            for (const {checkout} of touched) { const known = folder(checkout); known.turn++; known.causes = unique([...known.causes,...entry.chain]); }
            void lookAt(touched);
        }
    }
    async function repositories() {
        left = left.filter(l => now() - l.at < 3 * gitEvery);
        if (looking || !services.git) return;
        const places = followed();
        if (!places) return;
        // Nobody noted what happened while no rule followed a folder.
        for (const id of states.keys()) if (!places.some(f => f.checkout === id)) states.delete(id);
        if (!places.length || Math.abs(now() - lookedAt) < gitEvery) return;
        looking = true;
        await lookAt(places);
        looking = false; lookedAt = now();
    }
    let unread = "";
    /** Nobody waits for this. One lasting problem, such as a damaged list of rules, is reported once. */
    function lookAround() {
        void repositories().then(() => { unread = ""; },error => {
            const {message} = error as Error;
            if (message !== unread) report(error);
            unread = message;
        });
    }
    /** A project was archived or is back. What came meanwhile does not count. */
    function rest() { if (rules.rest()) watch(); }
    function happened(e: ServerEvent) {
        if (e.type.startsWith("automation.")) return;
        if (e.type === "project.changed") rest();
        // New settings change what a trigger gets, and whether it may run at all.
        if (e.type === "plugin.changed") watch();
        const keys = [e.type,e.type + ":" + e.session,e.type + ":" + e.project,"session:" + e.session,...(typeof e.data?.id === "string" ? [(e.type + ":" + e.data.id).slice(0,200)] : [])];
        engine.event(w => keys.includes(w.key) || w.reason === "limit" && e.type.startsWith("account."),e.type === "integration.issue" && e.data?.state === "started");
        if (internal.test(e.type)) return;
        const {project,session:id} = e, text = (name: string) => typeof e.data?.[name] === "string" ? e.data[name] : undefined;
        const once = [e.type,project,id,e.at,e.sequence].join(":");
        if (id && project && e.type === "session.ended") {
            endedMeanwhile?.add(id);
            ended(project,id,{...e.data});
            open.update(list => { const n = list.findIndex(s => s.id === id); if (n >= 0) list.splice(n,1); });
        } else if (id && e.type.startsWith("session.")) {
            const {requestId:_request,parent:_parent,...data} = e.data ?? {}, parent = text("parent");
            const found = origin(id,text("requestId"),parent), chain = found.length ? found : e.type === "session.started" ? busy(project,true) : [];
            if (project && e.type === "session.started") open.update(list => { list.push({project,id,runtime:text("runtime") ?? "",...(chain.length ? {chain} : {}),...(parent ? {parent} : {}),
                ...(Array.isArray(data.checkouts) ? {checkouts:data.checkouts} : {})}); });
            begin({id:e.type === "session.started" ? e.type + ":" + id : once,type:e.type,...(project ? {project} : {}),data:{...data,session:id}},() => chain);
        } else if (e.type === "git.changed" && project && text("checkout")) {
            if (follows(project)) void look(project,text("checkout")!,e.data?.outside ? undefined : {id:once,data:{...e.data}}).catch(report);
        } else begin({id:once,type:e.type,...(project ? {project} : {}),data:{...e.data,...(id ? {session:id} : {})}},() => unique([...busy(project),...(id ? origin(id) : [])]));
    }

    const hookAddress = (rule: string, origin = context.origin()) => origin + "/hooks/automation/" + rule, movedKey = (rule: string) => "automation:webhook:" + rule;
    /** Whether senders that know this address still reach CCC. */
    const reaches = (told: string) => told === context.origin() || context.origins?.().includes(told) === true;
    /** The server keeps its port. When another program took it, senders would fail without a word. */
    function addresses() {
        for (const rule of rules.list()) if (hasSecret(rule.id)) try {
            const told = toldOrigin(rule.id);
            if (!told) tellOrigin(rule.id,context.origin());
            else if (reaches(told)) services.inbox?.close(movedKey(rule.id));
            else if (rule.enabled && activeVersion(rule)?.definition.trigger.type === "webhook") services.inbox?.raise({key:movedKey(rule.id),kind:"failed",title:rule.name,...(rule.project ? {project:rule.project} : {}),
                source:{feature:"automation",id:rule.id + "|address"},about:{automation:rule.id},text:"이전 포트를 쓸 수 없어 Webhook 주소가 바뀌었습니다. 보내는 쪽의 주소를 바꾸세요: " + hookAddress(rule.id)});
        } catch (error) { report(error); }
    }
    let timer: NodeJS.Timeout | undefined, unsubscribe: (() => void)[] = [], failure = "";
    /** Rules that CCC had turned off. */
    const halted = new Set<string>();
    const settle = (rule: string, kinds: ("often" | "full" | "dropped" | "trigger")[]) => { for (const kind of kinds) try { services.inbox?.close("automation:" + kind + ":" + rule); } catch (error) { report(error); } };
    function publishRules() {
        // The user turned it on again, so its notice asks for nothing any more.
        for (const {id,stopped:why} of rules.list()) if (why) halted.add(id); else if (halted.delete(id)) settle(id,["often"]);
        rules.rest();
        watch();
        // A new limit counts at once, and a rule about Git needs a state to compare with.
        for (const rule of unique(runs.open().filter(r => !r.admitted).map(r => r.rule))) engine.admit(rule);
        lookedAt = 0;
        lookAround();
        events.publish({type:"automation.rules"});
    }
    function round() {
        rest();
        schedules();
        lookAround();
        for (const id of unheard) { const rule = rules.list().find(r => r.id === id); if (rule?.enabled) askBefore(rule,beforeOf(id)); else unheard.delete(id); }
        if (postponed.length) { reported.push(...postponed.splice(0)); void feed(); }
        for (const id of dropped.keys()) if (waitingRuns(id).length < maxQueued / 2) {
            dropped.delete(id);
            // A trigger that starts again reports everything it finds. Known events find their runs.
            watchers.get(id)?.abort.abort();
            if (watchers.delete(id)) watch();
        }
        for (const trouble of troubles.values()) tell(trouble);
        if (refusedAt !== undefined && Math.abs(now() - refusedAt) >= starts) watch();
        if (unsure && Math.abs(now() - sessionsAt) >= gitEvery) void missedSessions().catch(report);
        void engine.tick();
        const running = new Set(open.read().map(s => s.id));
        runs.trim(r => Object.values(r.activities).some(a => running.has(String((a.output as {session?: unknown} | null | undefined)?.session))));
    }
    /** Runs every few seconds, so one lasting problem is reported once. */
    function check() {
        try { round(); failure = ""; } catch (error) { if ((error as Error).message !== failure) { failure = (error as Error).message; report(error); } }
    }
    /** `rule`: the saved one that is meant. Its earlier events count and what the user has read of it. */
    const looks = (rule?: string): PreviewPorts => ({operation,settings,invalid,code,aborter,now,...(rule === undefined ? {} : {rule}),reviewed:text => rule !== undefined && rules.read(rule).reviewed.includes(hash(text))});
    const mostPast = 50, noData: Json = {};
    /** Events that would have reached a rule like this one lately, the newest first: from the service itself, or what CCC has seen for rules with the same start. */
    async function pastFor({trigger:{type,settings}}: Definition, project: string | undefined) {
        if (type === "manual" || type === "schedule") return [{id:"preview",type,at:now(),data:type === "schedule" ? {scheduled:now(),late:false} : noData}];
        const start = canonical({type,settings} as unknown as Json), found = triggerOf(type);
        const kept = rules.list().filter(r => { const t = rules.definitionOf(r)?.trigger; return t && canonical(t as unknown as Json) === start && (!project || !r.project || r.project === project); })
            .flatMap(r => pastEvents.read(r.id)).flatMap(({data,...e}) => data === undefined || project && e.project && e.project !== project ? [] : [{...e,data}]);
        const told = found?.past ? await found.past(valuesFor(found,settings).values,mostPast,AbortSignal.timeout(30000)) : [];
        const all = [...told.map(({id,data,at}) => ({id,type,at:at ?? now(),data:JSON.parse(JSON.stringify(data ?? null)) as Json})),...kept];
        return [...new Map(all.map(e => [e.id,e])).values()].sort((a,b) => b.at - a.at).slice(0,mostPast);
    }
    return {
        rules,engine,runs,catalog,publishRules,begin,
        /** What a rule would have done lately. `event`: only for this one. Nothing is started, written or stored. */
        async trial(d: Definition, project: string | undefined, event?: {type: string; data: Json}, rule?: string) {
            const events = event ? [{id:"preview",at:now(),...event}] : await pastFor(d,project);
            return {events:events.length,outcomes:await trial(d,events.map(e => ({...e,...(project ? {project} : {})})),looks(rule))};
        },
        /** Takes back what an agent did last. */
        undo(id: string, revision: number) {
            const kept = rules.undo(id,revision);
            if (kept) publishRules(); else this.remove(id);
            return kept;
        },
        /** Why this rule cannot start by itself now. */
        trouble: (rule: string) => troubles.get(rule)?.text,
        /** What the timer does. */
        round:check,
        describe: () => ({
            operations:[...controls,...registry.list("steps").map(s => ({id:s.id,title:s.title,effect:s.effect,input:s.input,output:s.output}))],
            triggers:[...triggers,...registry.list("triggers").map(t => ({id:t.id,title:t.title,output:t.output,settings:t.settings.filter(s => s.type !== "secret")}))],
            events:offered().map(({type,title,output,note}) => ({type,title,output,...(note ? {note} : {})})),codeError:code.check("export default 1") ?? null,
        }),
        preview(d: Definition, project: string | undefined, event: {type: string; data: Json}, rule?: string) {
            return preview(d,{id:"preview",at:now(),...event},project,looks(rule));
        },
        nextDue(rule: Rule) {
            const trigger = activeVersion(rule)?.definition.trigger;
            return rule.enabled && trigger?.type === "schedule" && !rules.resting(rule) ? nextDue(schedule(trigger.settings),now(),zoned) : undefined;
        },
        /** `off`: the user tries a rule that is not turned on. */
        start(rule: string, requestId: string, data: Json, project?: string, off = false) {
            const found = rules.read(rule);
            if (!activeVersion(found)) throw new AutomationError("invalid","먼저 내용을 적용하세요.");
            if (!found.enabled && !off) throw new AutomationError("disabled","자동화가 꺼져 있습니다.");
            if (!project && !found.project && rules.needsProject(activeVersion(found)!.definition)) throw new AutomationError("project-needed","프로젝트가 정해지지 않은 자동화입니다. 자동화 화면에서 프로젝트를 고른 뒤 시작하세요.");
            rules.trusted(found,activeVersion(found)!.definition,found.project ?? project);
            const {runs:[run]} = begin({id:"manual:" + requestId,type:"manual",data,...(project ? {project} : {})},undefined,rule,off);
            if (!run) throw new AutomationError("no-match","이 입력은 자동화의 조건에 맞지 않습니다.");
            return {run};
        },
        async receive(event: Incoming) {
            if (!eventName.test(event.type) || internal.test(event.type)) throw new AutomationError("invalid","알 수 없는 이벤트입니다.");
            return begin(event);
        },
        webhook: {
            address(rule: string) {
                const told = hasSecret(rule) ? toldOrigin(rule) : undefined;
                return {url:hookAddress(rule),ready:hasSecret(rule),...(told && !reaches(told) ? {before:hookAddress(rule,told)} : {})};
            },
            renew(rule: string) { const secret = renewSecret(rule,context.origin()); services.inbox?.close(movedKey(rule)); return {url:hookAddress(rule),secret}; },
            /** The user gave the sender the new address. */
            moved(rule: string) { if (hasSecret(rule)) tellOrigin(rule,context.origin()); services.inbox?.close(movedKey(rule)); },
            /** The server refused the body before anybody could check its signature. The key of the notice allows one per rule. */
            refused(path: string) {
                const rule = rules.list().find(r => r.id === path);
                if (!rule?.enabled || !hasSecret(path) || activeVersion(rule)?.definition.trigger.type !== "webhook") return;
                tooLarge(rule," 너무 커서 읽지 않았으므로 누가 보냈는지는 확인하지 못했습니다.",moment({}));
            },
            async receive({path,headers,body}: HookRequest) {
                const sender = verifiedDelivery(path,headers,body);
                if (!sender) return {status:401,body:{code:"unauthorized"}};
                if (!/^[\x21-\x7e]{1,200}$/.test(sender.delivery)) return {status:400,body:{code:"delivery-missing",message:"Send a delivery ID in X-CCC-Delivery."}};
                const rule = rules.list().find(r => r.id === path);
                if (!rule?.enabled || activeVersion(rule)?.definition.trigger.type !== "webhook") return {status:409,body:{code:"disabled"}};
                if (rules.resting(rule)) return {status:409,body:{code:"archived"}};
                // GitHub sends this once for a new webhook, to see whether somebody answers.
                if (headers["x-github-event"] === "ping") return {status:200,body:{}};
                let data: Json;
                try { data = body.length ? JSON.parse(body.toString("utf8")) as Json : {}; } catch { return {status:400,body:{code:"invalid"}}; }
                try { return {status:202,body:begin({id:"webhook:" + sender.delivery,type:"webhook",data},undefined,path)}; }
                catch (error) {
                    if (!(error instanceof AutomationError)) throw error;
                    if (error.code === "too-large") tooLarge(rule);
                    const refusals: Record<string,number> = {busy:429,"too-large":413};
                    return {status:refusals[error.code] ?? 400,body:{code:error.code,message:error.message}};
                }
            },
        },
        remove(rule: string) { rules.remove(rule); halted.delete(rule); dropped.delete(rule); settle(rule,["often","full","dropped","trigger"]); pastEvents.clear(rule); changeBefore(rule,() => nothingBefore); askBefore({id:rule} as Rule,nothingBefore); dropSecret(rule); services.inbox?.close(movedKey(rule)); publishRules(); },
        async open() {
            services.inbox?.onAnswer("automation",({id,choice,text}) => {
                const at = id.indexOf("|"), run = id.slice(0,at), wait = id.slice(at + 1);
                if (wait === "before") {
                    if (!answerBefore(run,choice === "all")) throw Object.assign(new Error("이 질문은 더 이상 답할 수 없습니다."),{code:"gone"});
                    return;
                }
                if (wait === "failed" || wait === "done" || wait === "often") return;
                try { engine.answer(run,wait,{...(choice === undefined ? {} : {choice}),...(text === undefined ? {} : {text})}); }
                catch (error) {
                    // An error of the storage tries again later.
                    if (!(error instanceof AutomationError)) throw error;
                    if (error.code === "invalid") return engine.remind(run);
                    // Answered elsewhere, or the run is over: this answer reached nobody.
                    throw Object.assign(new Error(error.message),{code:"gone"});
                }
            },({id,choice,text}) => {
                const at = id.indexOf("|");
                if (id.slice(at + 1) === "before") return beforeOf(id.slice(0,at)).asked.length ? "not-done" : "done";
                // The run itself knows. If it does not have the answer, sending it again is safe.
                return engine.answered(id.slice(0,at),id.slice(at + 1),{...(choice === undefined ? {} : {choice}),...(text === undefined ? {} : {text})}) ? "done" : "not-done";
            });
            unsubscribe = [registry.changed(watch),events.subscribe(happened)];
            // The computer may have slept, so the clock is read again instead of trusting one long timer.
            timer = setInterval(check,5000);
            timer.unref();
            // The server may have ended between a run and the note about its plugins.
            for (const run of runs.list()) if (run.ended) release(run); else hold(run);
            void engine.recover();
            addresses();
            rules.rest();
            watch();
            schedules();
            lookAround();
            await missedSessions();
        },
        stop() {
            stopped = true;
            clearInterval(timer);
            for (const end of unsubscribe) end();
            for (const {abort} of watchers.values()) abort.abort();
            engine.stop();
            unregister();
        },
        run: (id: string): Run => { const run = runs.read(id); if (!run) throw new AutomationError("not-found","실행 기록을 찾을 수 없습니다."); return run; },
    };
}
export type Automations = ReturnType<typeof createAutomations>;
