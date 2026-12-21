import { randomUUID } from "node:crypto";
import type { AutomationStep, Contributed, Contributions, StepContext } from "@ccc/extension-sdk";
import { isProvider } from "../../agent/domain/session.js";
import { exhausted } from "../../credentials/domain/quota.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ExtensionService } from "../../server/presentation/services.js";
import type { Operation, StepOutcome } from "../ports/engine.js";

export const builtin = "automation";
const uuid = {type:"string",format:"uuid"}, folder = {...uuid,title:"작업 폴더","x-ccc-choices":"checkouts"}, client = randomUUID();
interface Place { checkout?: string; checkouts?: string[]; environment: "local" | "docker"; profile?: string; account?: string }
interface Start extends Place { runtime: "shell" | "claude" | "codex" | "antigravity"; prompt?: string }
interface Job extends Place { runtime: "claude" | "codex" | "antigravity"; prompt: string; minutes?: number }
/** A step of CCC itself also knows the session it waited for, and can say that it waits for a container or a job. */
type OwnStep = Omit<AutomationStep,"execute" | "reconcile" | "cancel"> & Pick<Operation,"execute" | "reconcile" | "cancel">;
type Waiting = Extract<StepOutcome,{wait: unknown}>;
const places = {checkout:folder,checkouts:{type:"array",title:"함께 쓸 폴더",description:"local에서만 쓸 수 있습니다.",items:folder,maxItems:63}};
/** Text of a model that fits into a text of a later step, see `insert` in the templates. The last part says what came out. */
const longestAnswer = 20000, controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const projectOf = (context: Pick<StepContext,"project">) => {
    if (!context.project) throw new ServerError("invalid","이 단계에는 프로젝트가 필요합니다. 자동화에서 프로젝트를 선택하세요.");
    return context.project;
};

/** Steps that work in the project of their run. */
export const inProject: ReadonlySet<string> = new Set(["session.start","session.delegate","repository.prepare","git.summary"]);

/** Write steps that change nothing in a folder of the project. A session that one of them opens is known by itself. */
export const outsideFolders: ReadonlySet<string> = new Set(["session.start","session.delegate","merge-request.create","issue.merge-requests"]);

/** Steps whose work goes on while their run is paused. */
export const continuing: ReadonlySet<string> = new Set(["session.delegate"]);

/** Steps that use other parts of CCC. They go through the same services as the page. `nameOf`: what the user knows a run by. */
export function builtinSteps({projects,sessions,services,report}: FeatureContext, nameOf: (run: string) => string | undefined, now: () => number = Date.now): AutomationStep[] {
    const result = (s: {id: string; project: string; refs: object}, input: Start) =>
        ({session:s.id,project:s.project,checkout:(s.refs as {cwdRef?: string}).cwdRef ?? "",runtime:input.runtime});
    const started = async (project: string, requestId: string) => (await sessions.list(project)).sessions.find(s => "requestId" in s && s.requestId === requestId);
    const repositories = () => {
        if (!services.repositories) throw new ServerError("unavailable","저장소 기능을 사용할 수 없습니다.");
        return services.repositories;
    };
    const limited = (more: Omit<Waiting["wait"],"reason">): Waiting => ({wait:{reason:"limit",...more}});
    const containers: Record<string,string> = {
        none:"작업 폴더의 Docker 컨테이너가 준비되지 않았습니다. 실행 환경 화면에서 준비하면 이어서 진행합니다.",
        busy:"작업 폴더의 Docker 컨테이너를 준비하거나 바꾸는 중입니다. 끝나면 이어서 진행합니다.",
        unavailable:"Docker가 응답하지 않습니다. Docker를 켜면 이어서 진행합니다.",
        unverified:"작업 폴더의 Docker 컨테이너를 확인하지 못했습니다. 실행 환경 화면에서 확인하세요.",
        "engine-missing":"Docker가 설치되어 있지 않습니다. 설치하고 실행하면 이어서 진행합니다.",
        "engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. 실행하면 이어서 진행합니다.",
        "engine-unsupported":"웹에서는 Docker 컨테이너만 쓸 수 있습니다. CCC_RUNTIME=docker로 CCC 서버를 다시 시작하면 이어서 진행합니다.",
        "profile-missing":"기본으로 저장한 프로필이 없습니다. 실행 환경 화면에서 다시 고르세요.",
    };
    const container = (project: string, reason: string) => limited({cause:"container",key:"environment.changed:" + project,question:containers[reason] ?? containers.none,
        // The event tells what CCC did. A container or Docker can also be started elsewhere.
        until:now() + 300000});
    /** Nothing was started, and the user can change it at any time. No event tells, so it is tried again. */
    const later: Record<string,string | undefined> = {
        limit:"동시에 열 수 있는 터미널이나 작업이 가득 찼습니다. 다른 세션이 끝나면 이어서 진행합니다.",
        "history-full":"세션 기록이 가득 찼습니다. 필요 없는 보관한 세션을 제거하면 이어서 진행합니다.",
        "restart-needed":"새로 설치한 CCC를 쓰려면 설정의 서버에서 서버를 다시 시작하세요. 그 뒤 이어서 진행합니다.",
    };
    const account = (runtime: string, reason: string, retryAt: unknown) => limited({cause:reason === "limit" ? "account" : "login",key:"account:" + runtime,
        question:reason === "limit" ? "계정 한도가 풀리기를 기다립니다." : reason === "renewal" ? "계정 로그인을 갱신하지 못했습니다. 잠시 뒤 다시 시도합니다." : "로그인이 필요합니다.",...(typeof retryAt === "number" ? {until:retryAt} : {})});
    /** In Docker the saved choice of the user counts, like in the page. */
    function placed<T extends Start>(project: string, input: T): T {
        if (input.environment === "local" || input.profile) return input;
        const usual = services.environments?.standard(project);
        return {...input,profile:usual?.environment === "docker" ? usual.profile : "default"};
    }
    /** What a new session would have to wait for. Starts and prepares nothing. */
    async function obstacle(project: string, {checkout,environment,profile = "default",account:chosen,runtime}: Start): Promise<Waiting | undefined> {
        // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
        if (environment === "local") return undefined;
        const at = await services.environments?.ready({project,environment,profile,...(checkout ? {checkout} : {})});
        if (at && !at.ready) return container(project,at.code ?? at.reason);
        if (!isProvider(runtime) || !services.accounts) return undefined;
        const room = await services.accounts.capacity(profile,runtime);
        if (!room.available) return account(runtime,room.reason,room.retryAt);
        // A start with a chosen account goes ahead without room, because a user may know better. A rule does not.
        const usage = chosen === undefined ? undefined : await services.accounts.usageOf?.(chosen);
        // An older answer counts only until the reset that it names.
        const full = usage && exhausted(usage.state === "ready" ? usage.windows : usage.windows.filter(w => w.reset !== undefined),now());
        return full && account(runtime,"limit",full.until);
    }
    /** The same for a refused start. `freed`: the event after which there may be room again. */
    function refused(project: string, {runtime}: Start, freed: string, error: unknown): Waiting {
        const {code,details} = error as {code?: string; details?: {retryAt?: unknown}};
        if (code === "account-limit" || code === "account-login" || code === "account-renewal") return account(runtime,code.slice(8),details?.retryAt);
        if (code === "environment-not-ready") return container(project,"none");
        if (code?.startsWith("engine-") && containers[code]) return container(project,code);
        const question = later[code ?? ""];
        if (question) return limited({key:freed + ":" + project,question,until:now() + 60000});
        throw error;
    }
    const shown = (given: Start, context: Pick<StepContext,"project">) => {
        const input = placed(projectOf(context),given), {checkout} = projects.resolve(projectOf(context),input.checkout);
        return {checkout:checkout.id,folder:checkout.path,runtime:input.runtime,environment:input.environment,profile:input.profile ?? "default",
            ...(input.checkouts?.length ? {folders:input.checkouts.map(c => projects.resolve(projectOf(context),c).checkout.path)} : {})};
    };
    const start: OwnStep = {
        id:"session.start",title:"터미널 세션 열기",effect:"write",
        input:{type:"object",description:"사용자가 이어서 쓸 터미널을 엽니다. 연 뒤 바로 다음 단계로 가고, 에이전트의 답변은 다음 단계로 넘어가지 않습니다. 답변이 필요하면 '에이전트에게 작업 맡기기'를 쓰세요.",additionalProperties:false,required:["runtime","environment"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity","shell"]},environment:{type:"string",title:"실행 환경",enum:["local","docker"]},
            prompt:{type:"string",title:"첫 메시지",description:"Claude와 Codex만 받습니다.",maxLength:32768,"x-ccc-fixed-start":true},...places,profile:{type:"string",title:"프로필",maxLength:64,"x-ccc-choices":"profiles"}}},
        output:{type:"object",properties:{session:uuid,project:uuid,checkout:{type:"string"},runtime:{type:"string"}}},
        async preview(value,context) {
            const input = value as Start;
            return {...shown(input,context),arguments:input.prompt ? [input.prompt] : []};
        },
        async execute(value,context) {
            const project = projectOf(context), input = placed(project,value as Start);
            const wait = await obstacle(project,input);
            if (wait) return wait;
            // The user may have cancelled the run during the check.
            context.signal.throwIfAborted();
            const {prompt,...choice} = input;
            try { return {output:result(await sessions.start({...choice,project,client,cols:120,rows:32,requestId:context.requestId,title:nameOf(context.run),...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})}),input)}; }
            catch (error) { return refused(project,input,"session.ended",error); }
        },
        /** The terminal owner keeps the request ID with the session, also when the server or its answer was lost. */
        async reconcile(value,context) {
            const session = await started(projectOf(context),context.requestId);
            return session ? {output:result(session as Parameters<typeof result>[0],value as Start)} : "not-done";
        },
    };
    const jobs = () => {
        if (!services.delegation) throw new ServerError("unavailable","작업을 맡기는 기능을 사용할 수 없습니다.");
        return services.delegation;
    };
    const checked = (value: unknown) => {
        const input = value as Job;
        if (input.environment === "local" && (input.profile || input.account)) throw new ServerError("invalid","프로필과 계정은 docker에서만 고를 수 있습니다. local은 이 컴퓨터의 로그인을 씁니다.");
        if (input.environment === "docker" && input.checkouts?.length) throw new ServerError("invalid","함께 쓸 폴더는 local에서만 쓸 수 있습니다.");
        return input;
    };
    /** Where a job is now. It is asked for by its session, so it works in every later server too. */
    async function progress(project: string, session: string, {checkout,runtime,minutes}: Job, late = false): Promise<StepOutcome> {
        const unknown = (text: string) => new ServerError("unconfirmed",text + " 세션과 작업 폴더를 확인하세요.",{session});
        const {state,answer,reason} = await jobs().outcome(project,session).catch(error => { report(error); throw unknown("맡긴 작업의 기록을 읽지 못했습니다."); });
        const known = (await sessions.list(project).catch(() => undefined))?.sessions.find(s => s.id === session);
        if (state === "running") {
            const due = minutes && known && "createdAt" in known ? known.createdAt + minutes * 60000 : Infinity, over = late || now() >= due;
            // The run stores first that the time is over, and comes back at once. Later nothing else tells why the job ended.
            if (late) await jobs().cancel(project,session).catch(report);
            // Its end is an event, like any other.
            return {wait:{reason:"event",cause:"job",key:"delegate.changed:" + session,session,...(over ? {late:true} : {}),question:over ? "최대 시간이 지나 에이전트의 작업을 끝내고 있습니다." : "맡긴 작업이 끝나기를 기다립니다.",
                until:late ? now() + 60000 : over ? now() : Math.min(due,now() + 900000)}};
        }
        if (state === "unknown") throw unknown("맡긴 작업이 어떻게 끝났는지 알 수 없습니다.");
        if (state === "cancelled") throw new ServerError(late ? "time-limit" : "cancelled",late ? "최대 시간 " + minutes + "분이 지나 맡긴 작업을 끝냈습니다." : "맡긴 작업이 취소됐습니다.",{session});
        if (state === "failed") throw new ServerError("job-failed","맡긴 작업이 실패했습니다." + (reason ? " " + reason.slice(-600) : " 세션에서 출력을 확인하세요."),{session});
        // It did its work, so it must not run again only because its text is gone.
        if (answer === undefined) throw unknown("맡긴 작업은 끝났지만 답변이 남아 있지 않습니다.");
        const text = answer.replace(controlCharacters,"");
        return {output:{session,project,checkout:known && "cwdRef" in known.refs ? known.refs.cwdRef : checkout ?? "",runtime,answer:text.slice(-longestAnswer).replace(/^[\udc00-\udfff]/,""),
            shortened:text.length > longestAnswer,untrusted:true}};
    }
    const delegate: OwnStep = {
        id:"session.delegate",title:"에이전트에게 작업 맡기기",effect:"write",
        input:{type:"object",description:"터미널 없이 작업 하나를 맡기고, 끝나면 마지막 답변을 다음 단계로 넘깁니다. 도중에 사용자가 대화할 수 없습니다. 직접 이어서 쓰려면 '터미널 세션 열기'를 쓰세요.",additionalProperties:false,required:["runtime","environment","prompt"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity"]},environment:{type:"string",title:"실행 환경",enum:["local","docker"]},
            prompt:{type:"string",title:"맡길 작업",description:"에이전트가 받는 지시입니다. 앞 단계의 값을 넣을 수 있습니다.",minLength:1,maxLength:32768,"x-ccc-fixed-start":true},...places,
            profile:{type:"string",title:"프로필",description:"docker에서만 고를 수 있습니다.",maxLength:64,"x-ccc-choices":"profiles"},account:{...uuid,title:"계정",description:"docker에서만 고를 수 있습니다. 비워 두면 프로필의 계정 가운데 하나를 씁니다.","x-ccc-choices":"accounts"},
            minutes:{type:"integer",title:"최대 시간(분)",description:"지나면 작업을 끝내고 이 단계를 실패로 표시합니다. 비워 두면 끝날 때까지 기다립니다.",minimum:1,maximum:10080}}},
        output:{type:"object",properties:{answer:{type:"string",title:"답변 (에이전트가 쓴 글, 확인되지 않음)"},session:{...uuid,title:"세션"},project:{...uuid,title:"프로젝트"},checkout:{type:"string",title:"작업 폴더"},runtime:{type:"string",title:"도구"},
            shortened:{type:"boolean",title:"답변의 앞부분이 잘림"},untrusted:{type:"boolean",title:"확인되지 않은 글"}}},
        async preview(value,context) {
            const input = checked(value);
            return {...shown(input,context),...(input.account ? {account:input.account} : {}),...(input.minutes ? {minutes:input.minutes} : {}),prompt:input.prompt};
        },
        /** Started once under the request ID, which the run stored before. Every later attempt only looks. */
        async execute(value,context) {
            const project = projectOf(context), input = placed(project,checked(value)), {requestId} = context;
            let session = context.session ?? await jobs().find(project,requestId);
            if (session === undefined) {
                const wait = await obstacle(project,input);
                if (wait) return wait;
                context.signal.throwIfAborted();
                const {minutes:_minutes,...work} = input;
                try { ({session} = await jobs().start({...work,project,requestId,title:nameOf(context.run)})); }
                catch (error) { return refused(project,input,"delegate.changed",error); }
            }
            return progress(project,session,input,context.late);
        },
        async reconcile(value,context) {
            const project = projectOf(context), session = context.session ?? await jobs().find(project,context.requestId);
            if (session === undefined) return "not-done";
            // A job that failed gave no result. The user may try again.
            const {state} = await jobs().outcome(project,session).catch(() => ({state:"unknown"}));
            return state === "failed" || state === "cancelled" ? "not-done" : progress(project,session,value as Job,context.late);
        },
        async cancel(_value,context) {
            const project = projectOf(context), session = context.session ?? await jobs().find(project,context.requestId);
            if (session !== undefined) await jobs().cancel(project,session);
        },
    };
    const wait: OwnStep = {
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
            if (found.state === "running" && until === "completed") return "completed" in found && found.completed ? {output:{session,state:"completed"}} : {wait:{reason:"event",key:"session:" + session,session}};
            if (found.state === "running") return {wait:{reason:"event",key:"session.ended:" + session,session}};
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
    return [start,delegate,wait,prepare,git] as AutomationStep[];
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
