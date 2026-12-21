import { randomUUID } from "node:crypto";
import type { AutomationStep, Contributed, Contributions, StepContext } from "@ccc/extension-sdk";
import { isProvider } from "../../agent/domain/session.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ExtensionService } from "../../server/presentation/services.js";

export const builtin = "ccc-automation";
const uuid = {type:"string",format:"uuid"}, folder = {...uuid,title:"작업 폴더","x-ccc-choices":"checkouts"}, client = randomUUID();
interface Start { checkout?: string; environment: "local" | "docker"; runtime: "shell" | "claude" | "codex" | "antigravity"; profile?: string; prompt?: string; mode?: "terminal" | "job" }
const projectOf = (context: StepContext) => {
    if (!context.project) throw new ServerError("invalid","이 단계에는 프로젝트가 필요합니다. 자동화에서 프로젝트를 선택하세요.");
    return context.project;
};

/** Steps that use other parts of CCC. They go through the same services as the page. */
export function builtinSteps({projects,sessions,services}: FeatureContext): AutomationStep[] {
    const result = (s: {id: string; project: string; refs: object}, input: Start) =>
        ({session:s.id,project:s.project,checkout:(s.refs as {cwdRef?: string}).cwdRef ?? "",runtime:input.runtime,mode:input.mode ?? "terminal"});
    const started = async (project: string, requestId: string) => (await sessions.list(project)).sessions.find(s => "requestId" in s && s.requestId === requestId);
    const repositories = () => {
        if (!services.repositories) throw new ServerError("unavailable","저장소 기능을 사용할 수 없습니다.");
        return services.repositories;
    };
    const start: AutomationStep = {
        id:"session-start",title:"세션 시작",effect:"write",
        input:{type:"object",additionalProperties:false,required:["runtime","environment"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity","shell"]},environment:{type:"string",title:"실행 환경",enum:["local","docker"]},
            mode:{type:"string",title:"방식",enum:["terminal","job"],description:"terminal은 화면을 열고, job은 작업을 마치면 끝납니다."},
            prompt:{type:"string",title:"첫 메시지",maxLength:32768,"x-ccc-fixed-start":true},checkout:folder,profile:{type:"string",title:"프로필",maxLength:64,"x-ccc-choices":"profiles"}}},
        output:{type:"object",properties:{session:uuid,project:uuid,checkout:{type:"string"},runtime:{type:"string"},mode:{type:"string"}}},
        async preview(value,context) {
            const input = value as Start, {checkout} = projects.resolve(projectOf(context),input.checkout);
            return {checkout:checkout.id,folder:checkout.path,runtime:input.runtime,environment:input.environment,profile:input.profile ?? "default",mode:input.mode ?? "terminal",
                arguments:input.prompt ? [input.prompt] : []};
        },
        async execute(value,context) {
            const input = value as Start, project = projectOf(context);
            if (isProvider(input.runtime) && services.accounts) {
                const room = await services.accounts.capacity(input.profile ?? "default",input.runtime);
                if (!room.available) return {wait:{reason:"limit",key:"account:" + input.runtime,question:room.reason === "login" ? "로그인이 필요합니다." : "계정 한도가 풀리기를 기다립니다.",
                    ...(room.retryAt ? {until:room.retryAt} : {})}};
            }
            const {prompt,mode = "terminal",...choice} = input;
            const session = await sessions.start({...choice,project,client,cols:120,rows:32,requestId:context.requestId,...(prompt ? {prompt:{text:prompt,mode}} : {})});
            return {output:result(session,input)};
        },
        /** The terminal owner keeps the request ID with the session, also when the server or its answer was lost. */
        async reconcile(value,context) {
            const session = await started(projectOf(context),context.requestId);
            return session ? {output:result(session as Parameters<typeof result>[0],value as Start)} : "not-done";
        },
    };
    const wait: AutomationStep = {
        id:"session-wait",title:"세션이 끝날 때까지 기다리기",effect:"read",
        input:{type:"object",additionalProperties:false,required:["session"],properties:{session:{...uuid,title:"세션"}}},
        output:{type:"object",properties:{session:uuid,state:{type:"string"},exitCode:{type:"integer"}}},
        async execute(value,context) {
            const {session} = value as {session: string};
            const found = (await sessions.list(projectOf(context))).sessions.find(s => s.id === session);
            if (!found) throw new ServerError("not-found","세션이 목록에 없습니다. 결과를 확인할 수 없습니다.");
            if (found.state === "running") return {wait:{reason:"event",key:"session.ended:" + session}};
            if (found.state === "unknown") throw new ServerError("unknown-state","세션이 끝났는지 확인할 수 없습니다. 세션을 확인한 뒤 다시 시도하세요.");
            return {output:{session,state:found.state,..."exitCode" in found && found.exitCode !== undefined ? {exitCode:found.exitCode} : {}}};
        },
    };
    const prepare: AutomationStep = {
        id:"repository-prepare",title:"작업 사본 준비",effect:"write",
        input:{type:"object",additionalProperties:false,required:["repositories"],properties:{repositories:{type:"array",title:"저장소",minItems:1,maxItems:50,items:{type:"object",additionalProperties:false,
            required:["repository","mode"],properties:{repository:{type:"string",title:"저장소","x-ccc-choices":"repositories"},mode:{type:"string",title:"방식",enum:["shared","fork"]},base:{type:"string",title:"기준 브랜치",maxLength:250},branch:{type:"string",title:"새 브랜치",maxLength:250}}}}}},
        output:{type:"object",properties:{checkouts:{type:"array",items:{type:"object",properties:{repository:{type:"string"},checkout:uuid,path:{type:"string"},branch:{type:"string"},base:{type:"string"}}}}}},
        async preview(value,context) {
            const known = repositories().list(projectOf(context)), {repositories:wanted} = value as {repositories: {repository: string}[]};
            const missing = wanted.find(w => !known.some(k => k.id === w.repository));
            if (missing) throw new ServerError("invalid","프로젝트에 없는 저장소입니다: " + missing.repository.slice(0,100));
            return {repositories:wanted.map(w => ({...w,name:known.find(k => k.id === w.repository)!.name}))};
        },
        async execute(value,context) {
            const {repositories:wanted} = value as {repositories: Parameters<ReturnType<typeof repositories>["prepare"]>[0]["repositories"]};
            return {output:await repositories().prepare({requestId:context.requestId,project:projectOf(context),repositories:wanted})};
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
        id:"git-summary",title:"Git 상태 확인",effect:"read",
        input:{type:"object",additionalProperties:false,properties:{checkout:folder}},
        output:{type:"object",properties:{checkout:uuid,head:{type:"string"},branch:{type:"string"},dirty:{type:"boolean"},operation:{type:"string"}}},
        preview:summary,
        execute:async (value,context) => ({output:await summary(value,context)}),
    };
    return [start,wait,prepare,git];
}

/** Same interface as the extension service, for a server without one. */
export function localRegistry(): Pick<ExtensionService,"list" | "get" | "registerBuiltin" | "changed"> {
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
        changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
