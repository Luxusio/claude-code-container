import { randomUUID } from "node:crypto";
import type { AutomationStep, Contributed, Contributions, StepContext } from "@ccc/extension-sdk";
import { isProvider } from "../../agent/domain/session.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ExtensionService } from "../../server/presentation/services.js";

export const builtin = "automation";
const uuid = {type:"string",format:"uuid"}, folder = {...uuid,title:"작업 폴더","x-ccc-choices":"checkouts"}, client = randomUUID();
interface Start { checkout?: string; checkouts?: string[]; environment: "local" | "docker"; runtime: "shell" | "claude" | "codex" | "antigravity"; profile?: string; prompt?: string }
const full: Record<string,string | undefined> = {
    limit:"열린 터미널이 너무 많습니다. 사용하지 않는 세션을 종료하면 시작합니다.",
    "history-full":"세션 기록이 가득 찼습니다. 필요 없는 보관한 세션을 제거하면 시작합니다.",
};
const projectOf = (context: StepContext) => {
    if (!context.project) throw new ServerError("invalid","이 단계에는 프로젝트가 필요합니다. 자동화에서 프로젝트를 선택하세요.");
    return context.project;
};

/** Steps that work in the project of their run. */
export const inProject: ReadonlySet<string> = new Set(["session.start","repository.prepare","git.summary"]);

/** Write steps that change nothing in a folder of the project. A session that one of them opens is known by itself. */
export const outsideFolders: ReadonlySet<string> = new Set(["session.start","merge-request.create","issue.merge-requests"]);

/** Steps that use other parts of CCC. They go through the same services as the page. `nameOf`: what the user knows a run by. */
export function builtinSteps({projects,sessions,services}: FeatureContext, now: () => number, nameOf: (run: string) => string | undefined): AutomationStep[] {
    const result = (s: {id: string; project: string; refs: object}, input: Start) =>
        ({session:s.id,project:s.project,checkout:(s.refs as {cwdRef?: string}).cwdRef ?? "",runtime:input.runtime});
    const started = async (project: string, requestId: string) => (await sessions.list(project)).sessions.find(s => "requestId" in s && s.requestId === requestId);
    const repositories = () => {
        if (!services.repositories) throw new ServerError("unavailable","저장소 기능을 사용할 수 없습니다.");
        return services.repositories;
    };
    const start: AutomationStep = {
        id:"session.start",title:"세션 시작",effect:"write",
        input:{type:"object",additionalProperties:false,required:["runtime","environment"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity","shell"]},environment:{type:"string",title:"실행 환경",enum:["local","docker"]},
            prompt:{type:"string",title:"첫 메시지",description:"Claude와 Codex만 받습니다.",maxLength:32768,"x-ccc-fixed-start":true},checkout:folder,
            checkouts:{type:"array",title:"함께 쓸 폴더",description:"local에서만 쓸 수 있습니다.",items:folder,maxItems:63},profile:{type:"string",title:"프로필",maxLength:64,"x-ccc-choices":"profiles"}}},
        output:{type:"object",properties:{session:uuid,project:uuid,checkout:{type:"string"},runtime:{type:"string"}}},
        async preview(value,context) {
            const input = value as Start, {checkout} = projects.resolve(projectOf(context),input.checkout);
            return {checkout:checkout.id,folder:checkout.path,runtime:input.runtime,environment:input.environment,profile:input.profile ?? "default",
                ...(input.checkouts?.length ? {folders:input.checkouts.map(c => projects.resolve(projectOf(context),c).checkout.path)} : {}),arguments:input.prompt ? [input.prompt] : []};
        },
        async execute(value,context) {
            const input = value as Start, project = projectOf(context);
            // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
            if (isProvider(input.runtime) && input.environment !== "local" && services.accounts) {
                const room = await services.accounts.capacity(input.profile ?? "default",input.runtime);
                if (!room.available) return {wait:{reason:"limit",cause:room.reason === "login" ? "login" : "account",key:"account:" + input.runtime,question:room.reason === "login" ? "로그인이 필요합니다." : "계정 한도가 풀리기를 기다립니다.",
                    ...(room.retryAt ? {until:room.retryAt} : {})}};
            }
            // The user may have cancelled the run during the check.
            context.signal.throwIfAborted();
            const {prompt,...choice} = input;
            const session = await sessions.start({...choice,project,client,cols:120,rows:32,requestId:context.requestId,title:nameOf(context.run),...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})});
            return {output:result(session,input)};
        },
        /** The terminal owner keeps the request ID with the session, also when the server or its answer was lost. */
        async reconcile(value,context) {
            const session = await started(projectOf(context),context.requestId);
            return session ? {output:result(session as Parameters<typeof result>[0],value as Start)} : "not-done";
        },
    };
    const wait: AutomationStep = {
        id:"session.wait",title:"세션을 기다리기",effect:"read",
        input:{type:"object",additionalProperties:false,required:["session"],properties:{session:{...uuid,title:"세션"},
            until:{type:"string",title:"기다릴 때",description:"ended: 세션이 끝날 때까지. completed: 작업을 완료로 표시할 때까지. 그 전에 세션이 끝나도 다음으로 갑니다.",enum:["ended","completed"]}}},
        output:{type:"object",properties:{session:uuid,state:{type:"string"},exitCode:{type:"integer"}}},
        async execute(value,context) {
            const {session,until} = value as {session: string; until?: "ended" | "completed"};
            // Without a project, as in a rule for issues of every project, an earlier step chose it.
            const lists = await Promise.all((context.project ? [context.project] : projects.list(true).map(p => p.id)).map(p => sessions.list(p)));
            const found = lists.flatMap(l => l.sessions).find(s => s.id === session);
            if (!found) throw new ServerError("not-found","세션이 목록에 없습니다. 결과를 확인할 수 없습니다.");
            if (found.state === "running" && until === "completed") return "completed" in found && found.completed ? {output:{session,state:"completed"}} : {wait:{reason:"event",key:"session:" + session}};
            if (found.state === "running") return {wait:{reason:"event",key:"session.ended:" + session}};
            if (found.state === "unknown") throw new ServerError("unknown-state","세션이 끝났는지 확인할 수 없습니다. 세션을 확인한 뒤 다시 시도하세요.");
            return {output:{session,state:found.state,..."exitCode" in found && found.exitCode !== undefined ? {exitCode:found.exitCode} : {}}};
        },
    };
    const prepare: AutomationStep = {
        id:"repository.prepare",title:"작업 사본 준비",effect:"write",
        input:{type:"object",additionalProperties:false,required:["repositories"],properties:{repositories:{type:"array",title:"저장소",minItems:1,maxItems:50,items:{type:"object",additionalProperties:false,
            required:["repository","mode"],properties:{repository:{type:"string",title:"저장소","x-ccc-choices":"repositories"},mode:{type:"string",title:"방식",enum:["shared","fork"]},base:{type:"string",title:"기준 브랜치",description:"fork에서만 쓸 수 있습니다.",maxLength:250},branch:{type:"string",title:"새 브랜치",description:"fork에서만 쓸 수 있습니다.",maxLength:250}}}}}},
        output:{type:"object",properties:{folders:{type:"array",title:"작업 폴더 ID",items:uuid},checkouts:{type:"array",items:{type:"object",properties:{repository:{type:"string"},checkout:uuid,path:{type:"string"},branch:{type:"string"},base:{type:"string"}}}}}},
        async preview(value,context) {
            const known = repositories().list(projectOf(context)), {repositories:wanted} = value as {repositories: {repository: string; mode: string; base?: string; branch?: string}[]};
            const missing = wanted.find(w => !known.some(k => k.id === w.repository));
            if (missing) throw new ServerError("invalid","프로젝트에 없는 저장소입니다: " + missing.repository.slice(0,100));
            if (wanted.some(w => w.mode === "shared" && (w.base || w.branch))) throw new ServerError("invalid","기준 브랜치와 새 브랜치는 fork에서만 정할 수 있습니다.");
            return {repositories:wanted.map(w => ({...w,name:known.find(k => k.id === w.repository)!.name}))};
        },
        async execute(value,context) {
            const {repositories:wanted} = value as {repositories: Parameters<ReturnType<typeof repositories>["prepare"]>[0]["repositories"]};
            const {checkouts} = await repositories().prepare({requestId:context.requestId,project:projectOf(context),repositories:wanted});
            return {output:{checkouts,folders:checkouts.map(c => c.checkout)}};
        },
        /** The service itself recognises a repeated request ID. */
        reconcile:async () => services.repositories ? "not-done" : undefined,
    };
    const summary = async (value: unknown, context: StepContext) => {
        if (!services.git) throw new ServerError("unavailable","Git 기능을 사용할 수 없습니다.");
        const project = projectOf(context), {checkout} = projects.resolve(project,(value as {checkout?: string}).checkout);
        return {checkout:checkout.id,...await services.git.summary(project,checkout.id)};
    };
    const git: AutomationStep = {
        id:"git.summary",title:"Git 상태 확인",effect:"read",
        input:{type:"object",additionalProperties:false,properties:{checkout:folder}},
        output:{type:"object",properties:{checkout:uuid,head:{type:"string"},branch:{type:"string"},dirty:{type:"boolean"},operation:{type:"string"}}},
        preview:summary,
        execute:async (value,context) => ({output:await summary(value,context)}),
    };
    /** Nothing was started, and the user can make room at any time. */
    const untilRoom: AutomationStep["execute"] = async (value,context) => {
        try { return await start.execute(value,context); }
        catch (error) {
            const question = full[(error as {code?: string}).code ?? ""];
            if (!question) throw error;
            return {wait:{reason:"limit",key:"sessions:" + context.project,question,until:now() + 60000}};
        }
    };
    return [{...start,execute:untilRoom},wait,prepare,git];
}

/** Same interface as the extension service, for a server without one. */
export function localRegistry(): ExtensionService {
    const added = new Set<{extension: {id: string; version: string}; contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>}>(), listeners = new Set<() => void>();
    const notify = () => { for (const listener of listeners) listener(); };
    const list = <K extends keyof Contributions>(kind: K) => [...added].flatMap(({extension,contributions}) =>
        ((contributions[kind] ?? []) as Contributions[K][]).map(c => ({...c,extension}) as Contributed<Contributions[K]>));
    return {
        list,
        get:(kind,id) => list(kind).find(c => c.id === id),
        registerBuiltin(id,version,contributions) {
            const entry = {extension:{id,version},contributions};
            added.add(entry); notify();
            return () => { added.delete(entry); notify(); };
        },
        // Nothing here has copies or settings.
        hold() { /* nothing to keep */ },release() { /* nothing to free */ },settings:() => ({}),
        changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
