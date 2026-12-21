import type { AutomationStep, AutomationTrigger, Contributed } from "@ccc/extension-sdk";
import type { ServerEvent } from "../../server/application/events.js";
import type { FeatureContext, HookRequest } from "../../server/presentation/feature.js";
import { hash, invalid, knownZone, stableUuid, zoned } from "../adapters/platform.js";
import { fileRuns, type Kept } from "../adapters/run-store.js";
import { sandbox } from "../adapters/sandbox.js";
import { ruleStore, sessionStore, type OpenSession } from "../adapters/state.js";
import { builtin, builtinSteps, continuing, inProject, localRegistry, outsideFolders } from "../adapters/steps.js";
import { dropSecret, hasSecret, renewSecret, tellOrigin, toldOrigin, verifiedDelivery } from "../adapters/webhook.js";
import { createEngine } from "../application/engine.js";
import { preview } from "../application/preview.js";
import { createRules, type Incoming } from "../application/rules.js";
import { controls, isControl } from "../domain/control.js";
import { AutomationError, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, type Catalog, type Definition, type Rule, type TriggerInfo } from "../domain/rule.js";
import { status, subject, type Run, type Target } from "../domain/run.js";
import { dueNow, nextDue, schedule } from "../domain/schedule.js";
import type { Schema } from "../domain/schema.js";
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
const triggers: TriggerInfo[] = [
    // The user chooses a project at the start if the rule has none.
    {id:"manual",title:"직접 시작",output:{},project:true},
    {id:"schedule",title:"일정",output:{type:"object",properties:{scheduled:{type:"integer"},late:{type:"boolean"}}}},
    {id:"webhook",title:"Webhook",output:{}},
    {id:"event",title:"CCC 이벤트",output:{},project:true},
];

export function createAutomations(context: FeatureContext, now: () => number = Date.now, {maxQueued = 500,kept}: {maxQueued?: number; kept?: Kept} = {}) {
    const {services,events,report} = context;
    const registry = services.extensions ?? localRegistry();
    const unregister = registry.registerBuiltin(builtin,"1.0.0",{steps:builtinSteps(context,id => { const run = runs.read(id); return run && [run.name,subject(run.event)?.key].filter(Boolean).join(" "); },now)});

    const extensionOf = (id: string) => registry.get("steps",id)?.extension.id;
    const settings = (operation: string) => { const extension = extensionOf(operation); return extension ? registry.settings(extension) : {}; };
    function operation(id: string, revisions: Record<string,string> = {}): Operation | undefined {
        const control = controls.find(c => c.id === id);
        if (control) return {...control,version:"1",execute:() => Promise.reject(new Error("Control steps run in the engine."))};
        const found = registry.get("steps",id,revisions[id.split("/")[0]]);
        if (!found) return undefined;
        const s = found as AutomationStep, {revision} = found.extension;
        const names = Object.hasOwn((s.input as Schema).properties ?? {},"checkout");
        return {id,title:s.title,effect:s.effect,input:s.input as Schema,output:s.output as Schema,version:found.extension.version,...(revision ? {source:{extension:found.extension.id,revision}} : {}),
            ...(s.preview ? {preview:s.preview.bind(s)} : {}),
            execute:s.effect === "write" && !outsideFolders.has(id) ? (input,call) => watched(call,() => s.execute(input,call)) : s.execute.bind(s),...(s.reconcile ? {reconcile:s.reconcile.bind(s)} : {}),
            ...(s.cancel ? {cancel:s.cancel.bind(s)} : {}),...(inProject.has(id) ? {project:true} : {}),...(continuing.has(id) ? {continues:true} : {}),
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
    /** Copies that a new run stays with, for its own steps and for those its code may ask for. */
    const revisionsOf = (d: Definition) => Object.fromEntries(d.steps.flatMap(s => s.type === "code" ? s.grants ?? [] : [s.type]).flatMap(id => { const source = operation(id)?.source; return source ? [[source.extension,source.revision]] : []; }));
    const holder = (run: Run) => "automation:" + run.id;
    const hold = (run: Run) => { for (const [extension,revision] of Object.entries(run.revisions)) try { registry.hold(holder(run),extension,revision); } catch (error) { report(error); } };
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
            if (type === "schedule" && typeof settings.zone === "string" && !knownZone(settings.zone)) return undefined;
            if (known) return known;
            const found = triggerOf(type);
            return found && {id:type,title:found.title,output:found.output as Schema,secrets:found.settings.filter(s => s.type === "secret").map(s => s.key)};
        },
    };
    const code = sandbox(), runs = fileRuns(now,report,kept), aborter = () => new AbortController();
    const rules = createRules({store:ruleStore(),catalog,codeError:source => code.check(source),hash,uuid:stableUuid,now,maxQueued});
    const engine = createEngine({runs,code,operation,invalid,now,uuid:stableUuid,report,aborter,settings,limit:rules.limit,breathe:() => new Promise(setImmediate),
        raise(run,{id,key,...notice}) {
            try { services.inbox?.raise({key,...notice,...(run.project ? {project:run.project} : {}),source:{feature:"automation",id}}); return true; } catch (error) { report(error); return false; }
        },
        close(key) { try { services.inbox?.close(key); } catch (error) { report(error); } },
        changed(run) {
            if (run.ended) release(run); else if (!run.admitted) hold(run);
            events.publish({type:"automation.run",...(run.project ? {project:run.project} : {}),data:{run:run.id,rule:run.rule,status:status(run).status}});
        },
    });

    /** Rules that could not take an event. */
    const dropped = new Set<string>();
    const queued = (rule: string) => runs.open().filter(r => r.rule === rule && !r.admitted).length;
    function drop(rule: Rule, event: string) {
        dropped.add(rule.id);
        try {
            services.inbox?.raise({key:"automation:full:" + rule.id,kind:"failed",title:rule.name,...(rule.project ? {project:rule.project} : {}),source:{feature:"automation",id:rule.id + "|full"},
                text:`기다리는 실행이 ${maxQueued}개라 새 이벤트를 받지 못했습니다: ${event}. 실행 기록에서 기다리는 실행을 확인하세요.`});
        } catch (error) { report(error); }
    }
    function begin(event: Incoming, chainOf: () => string[] = () => [], only?: string) {
        const text = JSON.stringify(event.data ?? {});
        if (!event.id || event.id.length > 500 || text.length > 65536) throw new AutomationError("invalid","이벤트가 너무 크거나 ID가 없습니다.");
        const given = {...event,data:JSON.parse(text) as Json}, at = now();
        // Two processes may count the open runs at the same time. The storage still decides who creates a run.
        const {matched,full,chain} = rules.matches(given,chainOf,(rule,run) => runs.read(run) ? 0 : queued(rule),only);
        for (const rule of full) drop(rule,event.type);
        if (only !== undefined && full.length) throw new AutomationError("busy","기다리는 실행이 너무 많습니다: " + full[0].name);
        for (const m of matched) engine.create(m.run,{rule:m.rule.id,name:m.rule.name,version:m.version,...(m.project ? {project:m.project} : {}),
            event:{id:event.id,type:event.type,at,data:given.data},definition:m.definition,chain:[...chain,m.rule.id],revisions:revisionsOf(m.definition)});
        return {runs:matched.map(m => m.run)};
    }

    const open = sessionStore();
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
        const known = open.read().find(s => s.id === session);
        if (known?.chain?.length) return known.chain;
        const from = parent ?? known?.parent ?? context.agents?.().flatMap(a => a.registry.list()).find(s => s.id === session)?.parent;
        return from ? origin(from,undefined,undefined,looked) : [];
    }

    /** A trigger may report hundreds of events at once. Requests of the page and terminals go in between. */
    const reported: (() => void)[] = [];
    let feeding = false, stopped = false;
    async function feed() {
        if (feeding) return;
        feeding = true;
        for (let next = reported.shift(); next; next = reported.shift()) { next(); await new Promise(setImmediate); }
        feeding = false;
    }
    const watchers = new Map<string,{key: string; abort: AbortController}>();
    /** Extension triggers run exactly while a rule that uses them is on. */
    function watch() {
        const wanted = new Map<string,{key: string; rule: Rule; settings: JsonObject; trigger: Contributed<AutomationTrigger>; type: string}>();
        for (const rule of rules.list()) {
            const {type,settings} = activeVersion(rule)?.definition.trigger ?? {type:"",settings:{}};
            const trigger = rule.enabled ? triggerOf(type) : undefined;
            if (trigger) wanted.set(rule.id,{key:rule.active + "@" + (trigger.extension.revision ?? trigger.extension.version),rule,settings,trigger,type});
        }
        for (const [id,{key,abort}] of watchers) if (wanted.get(id)?.key !== key) { abort.abort(); watchers.delete(id); }
        for (const [id,{key,settings,trigger,type}] of wanted) {
            if (watchers.has(id)) continue;
            const abort = new AbortController();
            watchers.set(id,{key,abort});
            try {
                trigger.watch({...registry.settings(trigger.extension.id),...settings},event => {
                    reported.push(() => { if (!abort.signal.aborted && !stopped) try { begin({id:type + ":" + event.id,type,data:event.data as Json},undefined,id); }
                    catch (error) { if ((error as {code?: string}).code !== "busy") report(error); } });
                    void feed();
                },abort.signal);
            } catch (error) { report(error); }
        }
    }

    const handled = new Map<string,string>();
    function schedules() {
        for (const rule of rules.list()) {
            const trigger = activeVersion(rule)?.definition.trigger;
            if (!rule.enabled || trigger?.type !== "schedule") continue;
            try {
                const found = dueNow(schedule(trigger.settings),rule.since,now(),zoned);
                const key = found && rule.active + ":" + found.due;
                if (!found || handled.get(rule.id) === key) continue;
                // The due time is the event ID. After a restart the same time finds the run it already has.
                begin({id:"schedule:" + found.due,type:"schedule",data:{scheduled:found.due,late:found.late}},undefined,rule.id);
                handled.set(rule.id,key!);
            } catch (error) {
                if ((error as {code?: string}).code !== "busy") { report(error); continue; }
                handled.set(rule.id,rule.active + ":" + dueNow(schedule(trigger.settings),rule.since,now(),zoned)?.due);
            }
        }
    }

    /** Folders of sessions that ended a moment ago. Their last change may not have been seen yet. */
    let left: {checkouts: string[]; chain: string[]; at: number}[] = [];
    function ended(project: string, id: string, data: JsonObject) {
        const chain = origin(id), checkouts = open.read().find(s => s.id === id)?.checkouts;
        if (chain.length && checkouts) left.push({checkouts,chain,at:now()});
        begin({id:"session.ended:" + id,type:"session.ended",project,data:{...data,session:id}},() => chain);
    }
    async function missedSessions() {
        const running: OpenSession[] = [], known = open.read();
        for (const {id:project} of context.projects.list(true)) {
            const list = (await context.sessions.list(project)).sessions;
            for (const s of known.filter(k => k.project === project)) {
                const current = list.find(l => l.id === s.id);
                if (current?.state !== "running") ended(project,s.id,{runtime:s.runtime,known:current?.state === "exited",..."exitCode" in (current ?? {}) && typeof (current as {exitCode?: unknown}).exitCode === "number" ? {exitCode:(current as {exitCode: number}).exitCode} : {}});
            }
            running.push(...list.filter(s => s.state === "running").map(s => known.find(k => k.id === s.id) ??
                {project,id:s.id,runtime:s.refs.runtime,...(s.parent ? {parent:s.parent} : {}),...("checkouts" in s.refs ? {checkouts:s.refs.checkouts} : {})}));
        }
        open.update(content => { content.splice(0,content.length,...running); });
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
    /** Folders that a rule follows, in one project or in all. */
    const followed = (project?: string) => context.projects.list().filter(p => (!project || p.id === project) && follows(p.id)).flatMap(p => p.checkouts.map(c => ({project:p.id,checkout:c.id,ready:c.state === "ready"})));
    async function lookAt(places: ReturnType<typeof followed>) {
        for (const {project,checkout,ready} of places) if (ready && !stopped) try { await look(project,checkout); } catch (error) { report(error); }
    }
    /** Looks right before and right after a step that may change folders. Only what changed in between counts as the work of its rules. */
    async function watched<T>({run,project,signal}: StepCall, work: () => Promise<T>): Promise<T> {
        // A problem with the rules must not change what is known about the step.
        const places = () => { try { return followed(project); } catch (error) { report(error); return []; } };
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
        // Nobody noted what happened while no rule followed a folder.
        for (const id of states.keys()) if (!places.some(f => f.checkout === id)) states.delete(id);
        if (!places.length || now() - lookedAt < gitEvery) return;
        looking = true;
        await lookAt(places);
        looking = false; lookedAt = now();
    }
    function happened(e: ServerEvent) {
        if (e.type.startsWith("automation.")) return;
        const keys = [e.type,e.type + ":" + e.session,e.type + ":" + e.project,"session:" + e.session,...(typeof e.data?.id === "string" ? [(e.type + ":" + e.data.id).slice(0,200)] : [])];
        engine.event(w => keys.includes(w.key) || w.reason === "limit" && e.type.startsWith("account."),e.type === "integration.issue" && e.data?.state === "started");
        if (internal.test(e.type)) return;
        const {project,session:id} = e, text = (name: string) => typeof e.data?.[name] === "string" ? e.data[name] : undefined;
        const once = [e.type,project,id,e.at,e.sequence].join(":");
        if (id && project && e.type === "session.ended") {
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
    /** The server keeps its port. When another program took it, senders would fail without a word. */
    function addresses() {
        for (const rule of rules.list()) if (hasSecret(rule.id)) try {
            const told = toldOrigin(rule.id);
            if (!told) tellOrigin(rule.id,context.origin());
            else if (told === context.origin()) services.inbox?.close(movedKey(rule.id));
            else if (rule.enabled && activeVersion(rule)?.definition.trigger.type === "webhook") services.inbox?.raise({key:movedKey(rule.id),kind:"failed",title:rule.name,...(rule.project ? {project:rule.project} : {}),
                source:{feature:"automation",id:rule.id + "|address"},text:"이전 포트를 쓸 수 없어 Webhook 주소가 바뀌었습니다. 보내는 쪽의 주소를 바꾸세요: " + hookAddress(rule.id)});
        } catch (error) { report(error); }
    }
    let timer: NodeJS.Timeout | undefined, unsubscribe: (() => void)[] = [], failure = "";
    function publishRules() {
        watch();
        // A new limit counts at once, and a rule about Git needs a state to compare with.
        for (const rule of unique(runs.open().filter(r => !r.admitted).map(r => r.rule))) engine.admit(rule);
        lookedAt = 0;
        void repositories();
        events.publish({type:"automation.rules"});
    }
    function round() {
        schedules();
        void repositories();
        for (const id of dropped) if (queued(id) < maxQueued / 2) {
            dropped.delete(id);
            // A trigger that starts again reports everything it finds. Known events find their runs.
            watchers.get(id)?.abort.abort();
            if (watchers.delete(id)) watch();
        }
        void engine.tick();
        const running = new Set(open.read().map(s => s.id));
        runs.trim(r => Object.values(r.activities).some(a => running.has(String((a.output as {session?: unknown} | null | undefined)?.session))));
    }
    /** Runs every few seconds, so one lasting problem is reported once. */
    function check() {
        try { round(); failure = ""; } catch (error) { if ((error as Error).message !== failure) { failure = (error as Error).message; report(error); } }
    }
    return {
        rules,engine,runs,catalog,publishRules,begin,
        /** What the timer does. */
        round:check,
        describe: () => ({
            operations:[...controls,...registry.list("steps").map(s => ({id:s.id,title:s.title,effect:s.effect,input:s.input,output:s.output}))],
            triggers:[...triggers,...registry.list("triggers").map(t => ({id:t.id,title:t.title,output:t.output,settings:t.settings.filter(s => s.type !== "secret")}))],
            events:offered().map(({type,title,output,note}) => ({type,title,output,...(note ? {note} : {})})),codeError:code.check("export default 1") ?? null,
        }),
        preview(d: Definition, project: string | undefined, event: {type: string; data: Json}, reviewed: string[]) {
            return preview(d,{id:"preview",at:now(),...event},project,{operation,settings,invalid,code,aborter,now,reviewed:text => reviewed.includes(hash(text))});
        },
        nextDue(rule: Rule) {
            const trigger = activeVersion(rule)?.definition.trigger;
            return rule.enabled && trigger?.type === "schedule" ? nextDue(schedule(trigger.settings),now(),zoned) : undefined;
        },
        start(rule: string, requestId: string, data: Json, project?: string) {
            const found = rules.read(rule);
            if (!found.enabled) throw new AutomationError("disabled","자동화가 꺼져 있습니다.");
            if (!project && !found.project && rules.needsProject(activeVersion(found)!.definition)) throw new AutomationError("project-needed","프로젝트가 정해지지 않은 자동화입니다. 자동화 화면에서 프로젝트를 고른 뒤 시작하세요.");
            const {runs:[run]} = begin({id:"manual:" + requestId,type:"manual",data,...(project ? {project} : {})},undefined,rule);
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
                return {url:hookAddress(rule),ready:hasSecret(rule),...(told && told !== context.origin() ? {before:hookAddress(rule,told)} : {})};
            },
            renew(rule: string) { const secret = renewSecret(rule,context.origin()); services.inbox?.close(movedKey(rule)); return {url:hookAddress(rule),secret}; },
            /** The user gave the sender the new address. */
            moved(rule: string) { if (hasSecret(rule)) tellOrigin(rule,context.origin()); services.inbox?.close(movedKey(rule)); },
            async receive({path,headers,body}: HookRequest) {
                const sender = verifiedDelivery(path,headers,body);
                if (!sender) return {status:401,body:{code:"unauthorized"}};
                if (!/^[\x21-\x7e]{1,200}$/.test(sender.delivery)) return {status:400,body:{code:"delivery-missing",message:"Send a delivery ID in X-CCC-Delivery."}};
                const rule = rules.list().find(r => r.id === path);
                if (!rule?.enabled || activeVersion(rule)?.definition.trigger.type !== "webhook") return {status:409,body:{code:"disabled"}};
                let data: Json;
                try { data = body.length ? JSON.parse(body.toString("utf8")) as Json : {}; } catch { return {status:400,body:{code:"invalid"}}; }
                try { return {status:202,body:begin({id:"webhook:" + sender.delivery,type:"webhook",data},undefined,path)}; }
                catch (error) {
                    if (!(error instanceof AutomationError)) throw error;
                    return {status:error.code === "busy" ? 429 : 400,body:{code:error.code}};
                }
            },
        },
        remove(rule: string) { rules.remove(rule); dropSecret(rule); services.inbox?.close(movedKey(rule)); publishRules(); },
        async open() {
            services.inbox?.onAnswer("automation",({id,choice,text}) => {
                const at = id.indexOf("|"), run = id.slice(0,at), wait = id.slice(at + 1);
                if (wait === "failed" || wait === "done") return;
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
                // The run itself knows. If it does not have the answer, sending it again is safe.
                return engine.answered(id.slice(0,at),id.slice(at + 1),{...(choice === undefined ? {} : {choice}),...(text === undefined ? {} : {text})}) ? "done" : "not-done";
            });
            unsubscribe = [registry.changed(watch),events.subscribe(happened)];
            // The computer may have slept, so the clock is read again instead of trusting one long timer.
            timer = setInterval(check,5000);
            timer.unref();
            // The server may have ended between a run and the note about its extensions.
            for (const run of runs.list()) if (run.ended) release(run); else hold(run);
            void engine.recover();
            addresses();
            watch();
            schedules();
            void repositories();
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
