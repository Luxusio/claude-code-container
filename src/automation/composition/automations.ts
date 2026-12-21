import type { AutomationStep, AutomationTrigger, Contributed } from "@ccc/extension-sdk";
import type { FeatureContext, HookRequest } from "../../server/presentation/feature.js";
import { hash, invalid, knownZone, stableUuid, zoned } from "../adapters/platform.js";
import { fileRuns } from "../adapters/run-store.js";
import { sandbox } from "../adapters/sandbox.js";
import { ruleStore, sessionStore } from "../adapters/state.js";
import { builtin, builtinSteps, localRegistry } from "../adapters/steps.js";
import { dropSecret, hasSecret, renewSecret, verifiedDelivery } from "../adapters/webhook.js";
import { createEngine } from "../application/engine.js";
import { preview } from "../application/preview.js";
import { createRules, type Incoming } from "../application/rules.js";
import { controls } from "../domain/control.js";
import { AutomationError, type Json, type JsonObject } from "../domain/json.js";
import { activeVersion, type Catalog, type Definition, type Rule, type TriggerInfo } from "../domain/rule.js";
import { status, type Run } from "../domain/run.js";
import { dueNow, nextDue, schedule } from "../domain/schedule.js";
import type { Schema } from "../domain/schema.js";
import type { Operation } from "../ports/engine.js";

const session: Schema = {type:"object",properties:{session:{type:"string"},runtime:{type:"string"},known:{type:"boolean"},exitCode:{type:"integer"}}};
/** Events with a known shape. Others are accepted too, without a check of their content. */
export const eventTypes: {type: string; title: string; output: Schema}[] = [
    {type:"session.ended",title:"세션이 끝남",output:session},
    {type:"session.started",title:"세션이 시작됨",output:session},
    {type:"git.changed",title:"저장소가 바뀜",output:{type:"object",additionalProperties:true,properties:{}}},
];
const triggers: TriggerInfo[] = [
    {id:"manual",title:"직접 시작",output:{}},
    {id:"schedule",title:"일정",output:{type:"object",properties:{scheduled:{type:"integer"},late:{type:"boolean"}}}},
    {id:"webhook",title:"Webhook",output:{}},
    {id:"event",title:"CCC 이벤트",output:{}},
];

export function createAutomations(context: FeatureContext, now: () => number = Date.now) {
    const {services,events,report} = context;
    const registry = services.extensions ?? localRegistry();
    const unregister = registry.registerBuiltin(builtin,"1.0.0",{steps:builtinSteps(context)});

    const extensionOf = (id: string) => registry.get("steps",id)?.extension.id;
    const settings = (operation: string) => { const extension = extensionOf(operation); return extension ? registry.settings(extension) : {}; };
    function operation(id: string, revisions: Record<string,string> = {}): Operation | undefined {
        const control = controls.find(c => c.id === id);
        if (control) return {...control,version:"1",execute:() => Promise.reject(new Error("Control steps run in the engine."))};
        const found = registry.get("steps",id,revisions[id.split("/")[0]]);
        if (!found) return undefined;
        const s = found as AutomationStep, {revision} = found.extension;
        return {id,title:s.title,effect:s.effect,input:s.input as Schema,output:s.output as Schema,version:found.extension.version,...(revision ? {source:{extension:found.extension.id,revision}} : {}),
            ...(s.preview ? {preview:s.preview.bind(s)} : {}),execute:s.execute.bind(s),...(s.reconcile ? {reconcile:s.reconcile.bind(s)} : {}),
            async target(input,{project}) {
                if (!project) return undefined;
                const {checkout} = context.projects.resolve(project,(input as {checkout?: string}).checkout);
                const git = await services.git?.summary(project,checkout.id).catch(() => undefined);
                return {checkout:checkout.id,...(git ? {head:git.head,...(git.branch ? {branch:git.branch} : {})} : {})};
            }};
    }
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
            if (type === "event") return typeof settings.event === "string" && /^[a-z][a-zA-Z0-9.-]{0,99}$/.test(settings.event) && !settings.event.startsWith("automation.")
                ? {...known!,output:eventTypes.find(e => e.type === settings.event)?.output ?? {}} : undefined;
            if (type === "schedule" && typeof settings.zone === "string" && !knownZone(settings.zone)) return undefined;
            if (known) return known;
            const found = triggerOf(type);
            return found && {id:type,title:found.title,output:found.output as Schema,secrets:found.settings.filter(s => s.type === "secret").map(s => s.key)};
        },
    };
    const code = sandbox(), runs = fileRuns(now,report), aborter = () => new AbortController();
    const rules = createRules({store:ruleStore(),catalog,codeError:source => code.check(source),hash,uuid:stableUuid,now});
    const engine = createEngine({runs,code,operation,invalid,now,uuid:stableUuid,report,aborter,settings,
        raise(run,{id,key,...notice}) {
            try { services.inbox?.raise({key,...notice,...(run.project ? {project:run.project} : {}),source:{feature:"automation",id}}); } catch (error) { report(error); }
        },
        close(key) { try { services.inbox?.close(key); } catch (error) { report(error); } },
        changed(run) {
            if (run.ended) release(run); else if (!run.admitted) hold(run);
            events.publish({type:"automation.run",...(run.project ? {project:run.project} : {}),data:{run:run.id,rule:run.rule,status:status(run).status}});
        },
    });

    function begin(event: Incoming, chain: string[] = [], only?: string) {
        const text = JSON.stringify(event.data ?? {});
        if (!event.id || event.id.length > 500 || text.length > 65536) throw new AutomationError("invalid","이벤트가 너무 크거나 ID가 없습니다.");
        const given = {...event,data:JSON.parse(text) as Json}, at = now();
        // Two processes may count the open runs at the same time. The storage still decides who creates a run.
        const matched = rules.matches(given,chain,runs.list,only);
        for (const m of matched) engine.create(m.run,{rule:m.rule.id,name:m.rule.name,version:m.version,...(m.project ? {project:m.project} : {}),
            event:{id:event.id,type:event.type,at,data:given.data},definition:m.definition,chain:[...chain,m.rule.id],revisions:revisionsOf(m.definition)});
        return {runs:matched.map(m => m.run)};
    }
    /** Rules that led to a session, so that its end does not start them again. */
    const origin = (id?: string) => id === undefined ? [] : runs.list().find(r => Object.values(r.activities).some(a => (a.output as {session?: unknown} | undefined)?.session === id))?.chain ?? [];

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
                    if (!abort.signal.aborted) try { begin({id:type + ":" + event.id,type,data:event.data as Json},[],id); } catch (error) { report(error); }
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
                begin({id:"schedule:" + found.due,type:"schedule",data:{scheduled:found.due,late:found.late}},[],rule.id);
                handled.set(rule.id,key!);
            } catch (error) { report(error); }
        }
    }

    const open = sessionStore();
    const ended = (project: string, id: string, data: JsonObject) => begin({id:"session.ended:" + id,type:"session.ended",project,data:{...data,session:id}},origin(id));
    async function missedSessions() {
        const running: {project: string; id: string; runtime: string}[] = [], known = open.read();
        for (const {id:project} of context.projects.list(true)) {
            const list = (await context.sessions.list(project)).sessions;
            for (const s of known.filter(k => k.project === project)) {
                const current = list.find(l => l.id === s.id);
                if (current?.state !== "running") ended(project,s.id,{runtime:s.runtime,known:current?.state === "exited",..."exitCode" in (current ?? {}) && typeof (current as {exitCode?: unknown}).exitCode === "number" ? {exitCode:(current as {exitCode: number}).exitCode} : {}});
            }
            running.push(...list.filter(s => s.state === "running").map(s => ({project,id:s.id,runtime:s.refs.runtime})));
        }
        open.update(content => { content.splice(0,content.length,...running); });
    }

    let timer: NodeJS.Timeout | undefined, unsubscribe: (() => void)[] = [];
    const publishRules = () => { watch(); events.publish({type:"automation.rules"}); };
    return {
        rules,engine,runs,catalog,publishRules,begin,
        describe: () => ({
            operations:[...controls,...registry.list("steps").map(s => ({id:s.id,title:s.title,effect:s.effect,input:s.input,output:s.output}))],
            triggers:[...triggers,...registry.list("triggers").map(t => ({id:t.id,title:t.title,output:t.output,settings:t.settings.filter(s => s.type !== "secret")}))],
            events:eventTypes,codeError:code.check("export default 1") ?? null,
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
            const {runs:[run]} = begin({id:"manual:" + requestId,type:"manual",data,...(project ? {project} : {})},[],rule);
            if (!run) throw new AutomationError("no-match","이 입력은 자동화의 조건에 맞지 않습니다.");
            return {run};
        },
        async receive(event: Incoming) {
            if (!/^[a-z][a-zA-Z0-9.-]{0,99}$/.test(event.type) || event.type.startsWith("automation.")) throw new AutomationError("invalid","알 수 없는 이벤트입니다.");
            return begin(event);
        },
        webhook: {
            address: (rule: string) => ({url:context.origin() + "/hooks/automation/" + rule,ready:hasSecret(rule)}),
            renew: (rule: string) => ({url:context.origin() + "/hooks/automation/" + rule,secret:renewSecret(rule)}),
            async receive({path,headers,body}: HookRequest) {
                const sender = verifiedDelivery(path,headers,body);
                if (!sender) return {status:401,body:{code:"unauthorized"}};
                if (!/^[\x21-\x7e]{1,200}$/.test(sender.delivery)) return {status:400,body:{code:"delivery-missing",message:"Send a delivery ID in X-CCC-Delivery."}};
                const rule = rules.list().find(r => r.id === path);
                if (!rule?.enabled || activeVersion(rule)?.definition.trigger.type !== "webhook") return {status:409,body:{code:"disabled"}};
                let data: Json;
                try { data = body.length ? JSON.parse(body.toString("utf8")) as Json : {}; } catch { return {status:400,body:{code:"invalid"}}; }
                try { return {status:202,body:begin({id:"webhook:" + sender.delivery,type:"webhook",data},[],path)}; }
                catch (error) {
                    if (!(error instanceof AutomationError)) throw error;
                    return {status:error.code === "busy" ? 429 : 400,body:{code:error.code}};
                }
            },
        },
        remove(rule: string) { rules.remove(rule); dropSecret(rule); publishRules(); },
        async open() {
            services.inbox?.onAnswer("automation",({id,choice,text}) => {
                const at = id.indexOf("|"), run = id.slice(0,at), wait = id.slice(at + 1);
                if (wait === "failed") return;
                try { engine.answer(run,wait,{...(choice === undefined ? {} : {choice}),...(text === undefined ? {} : {text})}); }
                // Answered elsewhere or no longer asked: there is nothing left to deliver. Other errors try again later.
                catch (error) { if (!(error instanceof AutomationError)) throw error; if (error.code === "invalid") engine.remind(run); }
            });
            unsubscribe = [registry.changed(watch),events.subscribe(e => {
                if (e.type.startsWith("automation.")) return;
                engine.event(w => w.reason === "limit" ? e.type.startsWith("account.") : [e.type,e.type + ":" + e.session,e.type + ":" + e.project].includes(w.key));
                if (e.type === "session.started" && e.session && e.project) { const {session:id,project} = e; open.update(list => { list.push({project,id,runtime:String(e.data?.runtime ?? "")}); }); }
                const id = e.session && e.type.startsWith("session.") ? e.type + ":" + e.session : [e.type,e.project,e.session,e.at,e.sequence].join(":");
                begin({id,type:e.type,...(e.project ? {project:e.project} : {}),data:{...e.data,...(e.session ? {session:e.session} : {})}},origin(e.session));
                if (e.type === "session.ended") open.update(list => { const n = list.findIndex(s => s.id === e.session); if (n >= 0) list.splice(n,1); });
            })];
            // The computer may have slept, so the clock is read again instead of trusting one long timer.
            timer = setInterval(() => { schedules(); engine.tick(); },5000);
            timer.unref();
            runs.trim();
            // The server may have ended between a run and the note about its extensions.
            for (const run of runs.list()) if (run.ended) release(run); else hold(run);
            engine.recover();
            watch();
            schedules();
            await missedSessions();
        },
        stop() {
            clearInterval(timer);
            for (const end of unsubscribe) end();
            for (const {abort} of watchers.values()) abort.abort();
            engine.stop();
            unregister();
        },
        run: (id: string): Run => { const run = runs.read(id); if (!run) throw new AutomationError("not-found","실행 기록을 찾을 수 없습니다."); return run; },
    };
}
