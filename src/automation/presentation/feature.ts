import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { definition, name, origin } from "../adapters/state.js";
import { createAutomations } from "../composition/automations.js";
import { AutomationError, canonical, type Json } from "../domain/json.js";
import { refusal } from "../domain/refusal.js";
import { activeVersion, allSteps, type Rule } from "../domain/rule.js";
import { registerAutomationTools } from "./tools.js";
import { lookOf, status, subject, type Run } from "../domain/run.js";

const rule = {rule:z.uuid()}, run = {run:z.uuid()}, request = {requestId:z.uuid()}, revision = {revision:z.int()};
/** The user writes the whole document, in the form or as code, so whatever does not fit is theirs to correct. */
const draft = z.unknown().transform((value,context) => {
    const parsed = definition.safeParse(value);
    if (parsed.success) return parsed.data;
    const [{path,message}] = parsed.error.issues, own = /[가-힣]/.test(message) ? message + " " : "";
    const text = path[0] === "limit" ? "동시 실행 수는 1부터 20까지 정수로 쓰세요."
        : own + "자동화 문서에서 이 부분을 확인하세요: " + (path.join(".").slice(0,200) || "전체");
    context.addIssue({code:"custom",message:text,params:{typed:true}});
    return z.NEVER;
});
const named = {name:typed(name,"자동화 이름은 1자부터 200자까지 쓸 수 있습니다.")}, content = {name:named.name,project:z.uuid().optional(),draft};
const json: z.ZodType<Json> = z.json();

/** What the agent gets for a sentence that the user wrote for a new automation. Never the beginning of a command of its CLI. */
const setUp = (text: string) => "The user wants a new automation in CCC. Set it up and turn it on, with the tools automation_guide, automation_try and automation_save of ccc_agent. "
    + "Change no files. Find out by yourself whatever you can. Ask with ask_user only what nobody but the user can know, one short question without IDs or technical words. "
    + "Your result is for the user: in one or two sentences what happens when, and what they still have to do, if anything.\n\nThe user wrote:\n" + text;

export const createAutomationFeature: FeatureFactory = context => {
    const automations = createAutomations(context);
    const {rules,engine,runs} = automations;
    /** Domain errors become errors of the web API. */
    const guarded = <I,O>(work: (input: I) => O | Promise<O>) => async (input: I) => {
        try { return await work(input); }
        catch (error) { throw error instanceof AutomationError ? new ServerError(error.code,error.message,error.details) : error; }
    };
    const changed = <T>(value: T) => { automations.publishRules(); return value; };
    const project = (id?: string) => { if (id && !context.projects.list(true).some(p => p.id === id)) throw new ServerError("unknown-project","등록한 프로젝트를 선택하세요."); };

    const detail = (r: Rule) => {
        const d = rules.definitionOf(r);
        return {...r,definition:d,problems:d ? rules.check(d,r.project) : [],needsProject:!r.project && !!d && rules.needsProject(d),unread:d ? rules.unread(r,d) : [],next:automations.nextDue(r),
            ...(d?.trigger.type === "webhook" ? {webhook:automations.webhook.address(r.id)} : {})};
    };
    /** Latest first. A run that waited for days is recent when it ends. */
    const recent = (wanted: (run: Run) => boolean, limit: number) => runs.list().filter(wanted).reverse().sort((a,b) => (b.ended?.at ?? b.createdAt) - (a.ended?.at ?? a.createdAt)).slice(0,limit);
    /** Without the ID of the event: its source made it, and the page has no use for it. */
    const brief = (r: Run) => ({id:r.id,rule:r.rule,name:r.name,version:r.version,project:r.project,createdAt:r.createdAt,event:{type:r.event.type},subject:subject(r.event),sessions:lookOf(r).sessions,...status(r),
        ...(r.ended ? {endedAt:r.ended.at,message:r.ended.message} : {})});
    const full = (r: Run) => ({...brief(r),event:{type:r.event.type,at:r.event.at,data:r.event.data},retried:r.retried,
        steps:allSteps(r.definition).flatMap(s => [{id:s.id,type:s.type,title:s.title,...(r.definition.failed?.includes(s) ? {after:"failure"} : {}),activity:r.activities[s.id]},
            ...Object.values(r.activities).filter(a => a.path.startsWith(s.id + "/")).map(a => ({id:a.path,type:a.operation,title:undefined,activity:a}))])});

    context.services.automations = {
        tools:(server,caller) => registerAutomationTools(server,automations,context,caller,() => automations.publishRules()),
        receive:guarded(({id,type,project,data}) => automations.receive({id,type,data:(data ?? {}) as Json,...(project ? {project} : {})})),
        start:(id,requestId,input) => guarded(() => automations.start(id,requestId,(input ?? {}) as Json))(undefined),
        made:(id,requestId) => { const run = rules.runOf(id,"manual:" + requestId); return runs.read(run) ? run : undefined; },
        look:id => { const found = runs.read(id); return found && lookOf(found); },
        madeBy:(session,since) => rules.list().filter(r => r.by?.session === session && r.by.at >= since).map(r => ({rule:r.id,name:r.name})),
        allowed:project => guarded(() => rules.allowed(project))(undefined),
        put:(requestId,{name,project,draft},id) => guarded(() => {
            const content = {name,project,draft:definition.parse(draft)}, same = (r: Rule) => r.name === name && r.project === project && canonical((rules.definitionOf(r) ?? null) as unknown as Json) === canonical(content.draft as unknown as Json);
            const found = rules.list().find(r => r.id === id) ?? rules.create(requestId,content);
            if (found.active !== undefined && !found.draft && same(found)) return found.id;
            const saved = same(found) ? found : rules.save(found.id,found.revision,content);
            return changed(rules.activate(saved.id,saved.revision,found.active === undefined || found.enabled)).id;
        })(undefined),
        drop:id => guarded(() => { if (rules.list().some(r => r.id === id)) automations.remove(id); })(undefined),
        enabled:id => rules.list().find(r => r.id === id)?.enabled,
        rules:() => rules.list().filter(activeVersion).map(r => ({id:r.id,title:r.name,enabled:r.enabled,...(r.project ? {project:r.project} : {})})),
        runs:(limit,project) => recent(r => !project || r.project === project,limit)
            .map(r => ({id:r.id,rule:r.rule,title:r.name,state:status(r).status,at:r.createdAt,...(r.project ? {project:r.project} : {})})),
    };
    return {
        actions:{
            automationList:reading(z.strictObject({}),guarded(() => {
                const all = runs.list();
                return {rules:rules.list().map(r => {
                    const own = all.filter(x => x.rule === r.id), latest = own.at(-1), d = rules.definitionOf(r);
                    return {id:r.id,name:r.name,project:r.project,enabled:r.enabled,revision:r.revision,active:r.active,changed:!!r.draft,origin:r.origin,
                        trouble:r.stopped ?? automations.trouble(r.id),needsProject:!r.project && !!d && rules.needsProject(d),trigger:d?.trigger.type,/** Its condition looks at an issue or at the inputs of an app, so only those can start it. */ needsIssue:/\{\{(?:issue|app)\./.test(JSON.stringify(d?.when ?? [])),event:d?.trigger.settings.event,next:automations.nextDue(r),
                        open:own.filter(x => !x.ended).length,failed:own.filter(x => status(x).status === "failed").length,last:latest && {id:latest.id,at:latest.createdAt,...status(latest)}};
                })};
            })),
            automationCatalog:reading(z.strictObject({}),guarded(() => automations.describe())),
            automationChoices:reading(z.strictObject({project:z.uuid().optional()}),guarded(input => ({
                checkouts:input.project ? (context.projects.list(true).find(p => p.id === input.project)?.checkouts ?? []).map(c => ({id:c.id,label:c.path})) : [],
                repositories:input.project ? (context.services.repositories?.list(input.project) ?? []).map(r => ({id:r.id,label:r.name})) : [],
                profiles:(context.services.accounts?.profiles() ?? [{id:"default",name:"default"}]).map(p => ({id:p.id,label:p.name})),
            }))),
            automationRead:reading(z.strictObject(rule),guarded(input => detail(rules.read(input.rule)))),
            automationCreate:action(z.strictObject({...request,...content,origin:origin.optional()}),guarded(({requestId,...value}) => { project(value.project); return changed(detail(rules.create(requestId,value))); })),
            automationSave:action(z.strictObject({...rule,...revision,...content}),guarded(({rule:id,revision:seen,...value}) => { project(value.project); return changed(detail(rules.save(id,seen,value))); })),
            /** Only the name, while the user is still at work on the rest. */
            automationRename:action(z.strictObject({...rule,...revision,...named}),guarded(input => changed(detail(rules.rename(input.rule,input.revision,input.name))))),
            automationReview:action(z.strictObject({...rule,hashes:z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(50)}),guarded(input => changed(detail(rules.review(input.rule,input.hashes))))),
            automationActivate:action(z.strictObject({...rule,...revision,/** `false`: only makes the version ready. */ enabled:z.literal(false).optional()}),
                guarded(input => changed(detail(rules.activate(input.rule,input.revision,input.enabled ?? true))))),
            automationEnable:action(z.strictObject({...rule,enabled:z.boolean()}),guarded(input => changed(detail(rules.enable(input.rule,input.enabled))))),
            automationDelete:action(z.strictObject(rule),guarded(input => { automations.remove(input.rule); return {}; })),
            /** One sentence of the user. An agent sets the automation up in an ordinary session. */
            automationSetup:action(z.strictObject({...request,project:z.uuid(),text:typed(z.string().trim().min(1).max(4000),"1자부터 4,000자까지 쓸 수 있습니다."),runtime:z.enum(["claude","codex"])}),
                guarded(async ({requestId,project:id,text,runtime}) => {
                    project(id);
                    // The agent turns the rule on, and only the user can allow that for a project.
                    rules.allowed(id);
                    const {environment,profile} = context.services.environments?.standard(id) ?? {environment:"docker",profile:"default"};
                    if (!context.services.delegation || environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 AI가 자동화를 만들 수 없습니다. 직접 만들어 주세요.");
                    // A start waits for Docker for some time. That it is not there is known at once.
                    const at = environment === "docker" ? await context.services.environments?.ready({project:id,environment,profile}) : undefined;
                    if (at && !at.ready && at.code) throw new ServerError(at.code,refusal(at.code)?.text ?? "작업 폴더의 Docker 컨테이너를 사용할 수 없습니다.");
                    return context.services.delegation.start({requestId,project:id,environment,runtime,...(environment === "docker" ? {profile} : {}),prompt:setUp(text),said:true,title:"자동화 만들기"});
                })),
            automationSetupState:reading(z.strictObject({project:z.uuid(),session:z.uuid()}),guarded(async ({project:id,session}) => {
                const outcome = await context.services.delegation?.outcome(id,session), made = rules.list().find(r => r.by?.session === session);
                return {...outcome,...(made ? {rule:made.id} : {})};
            })),
            /** Takes back what an agent did last. Without an earlier version the rule is gone. */
            automationUndo:action(z.strictObject({...rule,...revision}),guarded(input => automations.undo(input.rule,input.revision) ? detail(rules.read(input.rule)) : {gone:true})),
            automationPreview:reading(z.strictObject({rule:z.uuid().optional(),project:z.uuid().optional(),draft,
                event:z.strictObject({type:z.string().min(1).max(200),data:json})}),
                guarded(input => automations.preview(input.draft,input.project,input.event,input.rule))),
            automationStart:action(z.strictObject({...rule,...request,project:z.uuid().optional(),input:json.optional(),off:z.literal(true).optional()}),
                guarded(input => automations.start(input.rule,input.requestId,input.input ?? {},input.project,input.off))),
            automationWebhook:action(z.strictObject(rule),guarded(input => {
                if (rules.definitionOf(rules.read(input.rule))?.trigger.type !== "webhook") throw new AutomationError("invalid","Webhook으로 시작하는 자동화가 아닙니다.");
                return changed(automations.webhook.renew(input.rule));
            })),
            automationWebhookMoved:action(z.strictObject(rule),guarded(input => { const found = rules.read(input.rule); automations.webhook.moved(found.id); return changed(detail(found)); })),
            automationRuns:reading(z.strictObject({rule:z.uuid().optional(),/** Only those that have not ended. */ open:z.literal(true).optional(),limit:z.int().min(1).max(200).optional()}),guarded(input =>
                ({runs:recent(r => (!input.rule || r.rule === input.rule) && !(input.open && r.ended),input.limit ?? 50).map(brief)}))),
            automationRun:reading(z.strictObject(run),guarded(input => full(automations.run(input.run)))),
            automationPause:action(z.strictObject(run),guarded(input => full(engine.pause(input.run)))),
            automationResume:action(z.strictObject(run),guarded(input => full(engine.resume(input.run)))),
            automationLook:action(z.strictObject(run),guarded(input => full(engine.look(input.run)))),
            automationRetry:action(z.strictObject({...run,step:z.string().max(100),group:z.int().positive()}),guarded(input => full(engine.retry(input.run,input.step,input.group)))),
            automationCancel:action(z.strictObject(run),guarded(input => full(engine.cancel(input.run)))),
            automationAnswer:action(z.strictObject({...run,wait:z.string().max(200),choice:z.string().max(200).optional(),
                text:typed(z.string().max(8192),"8,192자까지 쓸 수 있습니다.").optional()}),
                guarded(({run:id,wait,...answer}) => ({result:engine.answer(id,wait,answer)}))),
        },
        hooks:{automation:automations.webhook.receive},
        hookTooLarge:{automation:automations.webhook.refused},
        start:() => automations.open(),
        stop:() => automations.stop(),
    };
};
