import type { AutomationStep, Contributed, Contributions, StepContext } from "@ccc/plugin-sdk";
import { blockedBy, blockedText, type Blocked } from "../../account/domain/index.js";
import { maximumFields, notKnown, type Field, type SkillCall } from "../../agent/domain/assignment.js";
import { hasChannel, isProvider } from "../../agent/domain/session.js";
import { exhausted } from "../../credentials/domain/quota.js";
import { ServerError } from "../../server/adapters/errors.js";
import type { FeatureContext } from "../../server/presentation/feature.js";
import type { ContributionService } from "../../server/presentation/services.js";
import { refusal, retryPause } from "../domain/refusal.js";
import { trustText } from "../domain/rule.js";
import type { Operation, StepCall, StepOutcome } from "../ports/engine.js";

export const builtin = "automation";
const uuid = {type:"string",format:"uuid"}, folder = {...uuid,title:"작업 폴더","x-ccc-choices":"checkouts"};
interface Place { checkout?: string; checkouts?: string[]; environment: "local" | "docker"; profile?: string; account?: string }
interface Start extends Place { runtime: "shell" | "claude" | "codex" | "antigravity"; prompt?: string }
interface Job extends Place { runtime: "claude" | "codex" | "antigravity"; prompt: string; minutes?: number; fields?: Field[]; skill?: { plugin?: string; skill: string }; fresh?: boolean }
/** A step of CCC itself also knows the session it waited for, and can say that it waits for a container or a job. */
type OwnStep = Omit<AutomationStep,"execute" | "reconcile" | "cancel"> & Pick<Operation,"execute" | "reconcile" | "cancel">;
type Waiting = Extract<StepOutcome,{wait: unknown}>;
const environment = {type:"string",title:"실행 환경",enum:["local","docker"],
    description:"이 컴퓨터를 고르면 사용자 권한 전체로 실행됩니다. CCC가 파일, 로그인, 네트워크 접근을 제한할 수 없습니다."};
const places = {checkout:folder,checkouts:{type:"array",title:"함께 쓸 폴더",description:"이 컴퓨터에서 실행할 때만 쓸 수 있습니다.",items:folder,maxItems:63}};
/** Text of a model that fits into a text of a later step, see `insert` in the templates. The last part says what came out. */
const longestAnswer = 20000, controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const projectOf = (context: Pick<StepContext,"project">) => {
    if (!context.project) throw new ServerError("invalid","이 단계에는 프로젝트가 필요합니다. 자동화에서 프로젝트를 선택하세요.");
    return context.project;
};

/** Steps that work in the project of their run. */
export const inProject: ReadonlySet<string> = new Set(["session.start","session.delegate","repository.prepare","git.summary","git.push"]);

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
        "replace-needed":refusal("replace-needed")!.text + " 교체하면 이어서 진행합니다.",
        "profile-missing":"기본으로 저장한 프로필이 없습니다. 실행 환경 화면에서 다시 고르세요.",
    };
    const goesOn = " 해결되면 이어서 진행합니다.";
    const container = (project: string, reason: string) => limited({cause:"container",key:"environment.changed:" + project,
        question:containers[reason] ?? (reason.startsWith("engine-") ? (refusal(reason) ?? refusal("engine-unavailable")!).text + goesOn : containers.none),
        // The event tells what CCC did. A container or Docker can also be started elsewhere.
        until:now() + 300000});
    const account = (runtime: string, blocked: Blocked) => limited({cause:blocked.reason === "limit" ? "account" : "login",account:blocked.reason,
        key:"account:" + runtime,question:blockedText(blocked,"이 단계의 프로필에 연결된 계정") + goesOn,
        ...(blocked.retryAt === undefined ? {} : {until:blocked.retryAt})});
    /** In Docker the saved choice of the user counts, like in the page. */
    function placed<T extends Start>(project: string, input: T): T {
        if (input.environment === "local" || input.profile) return input;
        return {...input,profile:services.environments?.standard(project).profile ?? "default"};
    }
    /** Looked up at every step, because the user may take the trust back while a run goes on. */
    function untrusted(project: string): Waiting | undefined {
        if (projects.trusts(project)) return undefined;
        const {name = ""} = projects.list(true).find(p => p.id === project) ?? {};
        return limited({cause:"trust",key:"project.changed",question:trustText(name) + " 프로젝트 화면에서 허용하면 이어서 진행합니다."});
    }
    /** What a new session would have to wait for. Starts and prepares nothing. */
    async function obstacle(project: string, {checkout,environment,profile = "default",account:chosen,runtime}: Start): Promise<Waiting | undefined> {
        const trust = untrusted(project);
        if (trust) return trust;
        // An agent on this computer uses the login of the computer. No CCC profile tells its limit.
        if (environment === "local") return undefined;
        const at = await services.environments?.ready({project,environment,profile,...(checkout ? {checkout} : {})});
        if (at && !at.ready) return container(project,at.code ?? at.reason);
        if (!isProvider(runtime) || !services.accounts) return undefined;
        const room = await services.accounts.capacity(profile,runtime);
        if (!room.available) return account(runtime,room);
        // A start with a chosen account goes ahead without room, because a user may know better. A rule does not.
        const usage = chosen === undefined ? undefined : await services.accounts.usageOf?.(chosen);
        const full = usage && exhausted(usage.windows,now(),usage.checkedAt);
        return full && account(runtime,{reason:"limit",...(full.until === undefined ? {} : {retryAt:full.until})});
    }
    /** The same for a refused start. `freed`: the event after which there may be room again. */
    function refused(project: string, runtime: string, freed: string, error: unknown): Waiting {
        const {code = "",details} = error as {code?: string; details?: unknown}, known = refusal(code), blocked = blockedBy(code,details);
        // The input belongs to the version of the rule, so waiting would not change it.
        if (!known || known.means === "final") throw error;
        if (blocked) return account(runtime,blocked);
        if (known.about === "container") return container(project,code === "environment-not-ready" ? "none" : code);
        return limited({key:freed + ":" + project,question:known.text + goesOn,until:now() + retryPause(known)});
    }
    const shown = (given: Start, context: Pick<StepContext,"project">) => {
        const input = placed(projectOf(context),given), {checkout} = projects.resolve(projectOf(context),input.checkout);
        return {checkout:checkout.id,folder:checkout.path,runtime:input.runtime,environment:input.environment,profile:input.profile ?? "default",
            ...(input.checkouts?.length ? {folders:input.checkouts.map(c => projects.resolve(projectOf(context),c).checkout.path)} : {})};
    };
    const start: OwnStep = {
        id:"session.start",title:"터미널 세션 열기",effect:"write",
        input:{type:"object",description:"사용자가 이어서 쓸 터미널을 엽니다. 연 뒤 바로 다음 단계로 가고, 에이전트의 답변은 다음 단계로 넘어가지 않습니다. 답변이 필요하면 '에이전트에게 작업 맡기기'를 쓰세요.",additionalProperties:false,required:["runtime","environment"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity","shell"]},environment,
            prompt:{type:"string",title:"첫 메시지",description:"Claude와 Codex만 받습니다.",maxLength:32768,"x-ccc-fixed-start":true},...places,profile:{type:"string",title:"프로필",maxLength:64,"x-ccc-choices":"profiles"}}},
        output:{type:"object",properties:{session:{...uuid,title:"세션"},project:{...uuid,title:"프로젝트"},checkout:{type:"string",title:"작업 폴더"},runtime:{type:"string",title:"도구"}}},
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
            try { return {output:result(await sessions.start({...choice,project,origin:"automation",cols:120,rows:32,requestId:context.requestId,title:nameOf(context.run),...(prompt === undefined ? {} : {prompt:{text:prompt,mode:"terminal"}})}),input)}; }
            catch (error) { return refused(project,input.runtime,"session.ended",error); }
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
    /** What a session of the project will find under the name that the block keeps, or what to wait for. The user's own skills are in no list of CCC. */
    async function skillOf(project: string, {skill:wanted}: Job): Promise<{skill?: SkillCall} | Waiting> {
        if (!wanted) return {};
        const {plugin,skill} = wanted;
        if (!plugin) return {skill:{command:skill}};
        const list = await services.plugins?.skillList(project) ?? [], found = list.find(s => s.plugin === plugin && s.skill === skill);
        if (found && !found.callable) throw new ServerError("invalid",`플러그인 ${plugin}의 스킬 ${skill}은 직접 부를 수 없게 만들어졌습니다. 다른 스킬을 고르세요.`);
        if (found) return {skill:{plugin,command:found.command}};
        return limited({cause:"plugin",key:"plugin.changed",question:list.some(s => s.plugin === plugin) || services.plugins?.names(project).includes(plugin)
            ? `플러그인 ${plugin}에 스킬 ${skill}이 없습니다. 플러그인을 확인하세요.` + goesOn : `‘${plugin}’ 플러그인을 이 프로젝트에서 켜세요. 켜면 이어서 진행합니다.`});
    }
    /** The session whose conversation goes on: that of the AI block before, if it worked in the same place. `Waiting`: until its CLI has ended. */
    async function before(project: string, input: Job, previous: StepCall["previous"]): Promise<{continues?: string} | Waiting> {
        const place = ({runtime,environment,profile,account,checkout,checkouts}: Job) => JSON.stringify([runtime,environment,profile,account,checkout,checkouts]);
        if (!previous || input.fresh || !hasChannel(input.runtime) || place(placed(project,previous.input as unknown as Job)) !== place(input)) return {};
        const {session} = previous.output as {session: string}, known = (await sessions.list(project)).sessions.find(s => s.id === session);
        // Its text may speak of what was said before. A new agent would not know that.
        if (!known || known.state === "unknown") throw new ServerError("job-failed","앞 블록의 세션이 목록에 없거나 끝났는지 알 수 없어 대화를 이어 갈 수 없습니다. 자동화를 처음부터 다시 실행하세요.");
        return known.state === "running" ? {wait:{reason:"event",cause:"job",key:"session.ended:" + session,question:"앞 블록의 세션이 아직 열려 있습니다. 세션을 끝내면 같은 대화에서 이어서 진행합니다."}} : {continues:session};
    }
    const checked = (value: unknown) => {
        const input = {...value as Job,prompt:(value as Partial<Job>).prompt ?? ""};
        if (!input.skill && !input.prompt.trim()) throw new ServerError("invalid","맡길 작업: 값이 필요합니다.");
        if (input.skill && !hasChannel(input.runtime)) throw new ServerError("invalid","Antigravity에는 스킬을 전달하지 않습니다. Claude나 Codex를 고르세요.");
        if (input.environment === "local" && (input.profile || input.account))
            throw new ServerError("invalid","프로필과 계정은 Docker 컨테이너에서 실행할 때만 고를 수 있습니다. 이 컴퓨터에서 실행하면 이 컴퓨터의 로그인을 씁니다.");
        if (input.environment === "docker" && input.checkouts?.length) throw new ServerError("invalid","함께 쓸 폴더는 이 컴퓨터에서 실행할 때만 쓸 수 있습니다.");
        const names = (input.fields ?? []).map(f => f.name);
        if (names.length && !hasChannel(input.runtime)) throw new ServerError("invalid","Antigravity는 답변 하나만 돌려줍니다. 정해진 값이 필요하면 Claude나 Codex를 고르세요.");
        if (new Set(names).size < names.length) throw new ServerError("invalid","받을 값의 이름이 겹칩니다.");
        if (input.fields?.some(f => f.type === "choice" && !f.choices?.length)) throw new ServerError("invalid","고를 수 있는 값을 하나 이상 적으세요.");
        return input;
    };
    /** Where a job is now. It is asked for by its session, so it works in every later server too. */
    async function progress(project: string, session: string, {checkout,runtime,minutes,fields:wanted = []}: Job, {late,answer:told}: Pick<StepContext,"answer"> & {late?: boolean} = {}): Promise<StepOutcome> {
        const unknown = (text: string) => new ServerError("unconfirmed",text + " 세션과 작업 폴더를 확인하세요.",{session});
        const {state,answer,reason,fields,waiting} = await jobs().outcome(project,session).catch(error => { report(error); throw unknown("맡긴 작업의 기록을 읽지 못했습니다."); });
        const known = (await sessions.list(project).catch(() => undefined))?.sessions.find(s => s.id === session);
        if (state === "running") {
            const due = minutes && known && "createdAt" in known ? known.createdAt + minutes * 60000 : Infinity, over = late || now() >= due;
            // The run stores first that the time is over, and comes back at once. Later nothing else tells why the job ended.
            if (late) await jobs().cancel(project,session).catch(report);
            // Its end is an event, like any other.
            return {wait:{reason:"event",cause:"job",key:"delegate.changed:" + session,session,...(over ? {late:true} : {}),question:over ? "최대 시간이 지나 에이전트의 작업을 끝내고 있습니다." : waiting ? "에이전트가 확인을 기다립니다. 홈의 확인 필요에서 질문에 답하거나 세션을 열어 직접 이어 가면 계속합니다." : "맡긴 작업이 끝나기를 기다립니다.",
                until:late ? now() + 60000 : over ? now() : Math.min(due,now() + 900000)}};
        }
        if (state === "unknown") throw unknown("맡긴 작업이 어떻게 끝났는지 알 수 없습니다.");
        if (state === "cancelled") throw new ServerError(late ? "time-limit" : "cancelled",late ? "최대 시간 " + minutes + "분이 지나 맡긴 작업을 끝냈습니다." : "맡긴 작업이 취소됐습니다.",{session});
        if (state === "failed") throw new ServerError("job-failed","맡긴 작업이 실패했습니다." + (reason ? " " + reason.slice(-600) : " 세션에서 출력을 확인하세요."),{session});
        // It did its work, so it must not run again only because its text is gone.
        if (answer === undefined) throw unknown("맡긴 작업은 끝났지만 답변이 남아 있지 않습니다.");
        const text = answer.replace(controlCharacters,"");
        // A condition must not take what nobody knows for a no. The choice names its value, so a repeated answer fills no other one.
        const open = () => wanted.find(f => f.type === "boolean" && fields?.[f.name] === notKnown);
        const [,name,says] = /^(\w+)=(yes|no)$/.exec(told?.choice ?? "") ?? [];
        if (name && open()?.name === name) {
            await jobs().decide(project,session,name,says === "yes");
            fields![name] = says === "yes";
        }
        const unclear = open();
        if (unclear) return {wait:{reason:"answer",key:"field",session,fixed:true,question:`에이전트가 알아내지 못했습니다. 직접 골라 주세요.\n${unclear.title}\n\n에이전트의 답변: ${text.slice(-1500)}`,
            choices:[{id:unclear.name + "=yes",label:"예"},{id:unclear.name + "=no",label:"아니요"}]}};
        return {output:{session,project,checkout:known && "cwdRef" in known.refs ? known.refs.cwdRef : checkout ?? "",runtime,answer:text.slice(-longestAnswer).replace(/^[\udc00-\udfff]/,""),
            shortened:text.length > longestAnswer,...(fields ? {fields} : {}),untrusted:true}};
    }
    const delegate: OwnStep = {
        id:"session.delegate",title:"에이전트에게 작업 맡기기",effect:"write",
        input:{type:"object",description:"세션을 열어 작업 하나를 맡기고, 에이전트가 알린 결과를 다음 단계로 넘깁니다. 도중에 그 세션을 열어 보고 직접 이어서 지시할 수 있습니다. 결과를 기다리지 않으려면 '터미널 세션 열기'를 쓰세요. Antigravity는 터미널 없이 실행하고 답변만 돌려줍니다.",additionalProperties:false,required:["runtime","environment"],properties:{
            runtime:{type:"string",title:"도구",enum:["claude","codex","antigravity"]},environment,
            prompt:{type:"string",title:"맡길 작업",description:"에이전트가 받는 지시입니다. 앞 단계의 값을 넣을 수 있습니다. 스킬을 고르면 비워 둘 수 있습니다.",maxLength:32768,"x-ccc-fixed-start":true,"x-ccc-command-in":"skill"},
            skill:{type:"object",title:"스킬",description:"고르면 이 스킬을 바로 부르고, 맡길 작업을 입력으로 줍니다. Claude와 Codex만 쓸 수 있습니다.",additionalProperties:false,required:["skill"],properties:{
                plugin:{type:"string",title:"플러그인",pattern:"^[a-z0-9][a-z0-9.-]{0,63}$"},skill:{type:"string",title:"스킬 이름",pattern:"^[^\\s/:$\"'`<>-][^\\s/:$\"'`<>]{0,63}$"}}},...places,
            fresh:{type:"boolean",title:"새 대화에서 시작",description:"켜면 앞의 AI 블록이 나눈 대화를 모르는 에이전트가 맡습니다. 검토처럼 새로운 눈으로 봐야 하는 일에 켜세요. 끄면 같은 도구, 계정과 폴더에서 일한 앞 블록의 대화를 이어 갑니다."},
            profile:{type:"string",title:"프로필",description:"Docker 컨테이너에서 실행할 때만 고를 수 있습니다.",maxLength:64,"x-ccc-choices":"profiles"},account:{...uuid,title:"계정",description:"Docker 컨테이너에서 실행할 때만 고를 수 있습니다. 비워 두면 프로필의 계정 가운데 하나를 씁니다.","x-ccc-choices":"accounts"},
            minutes:{type:"integer",title:"최대 시간(분)",description:"지나면 작업을 끝내고 이 단계를 실패로 표시합니다. 비워 두면 끝날 때까지 기다립니다.",minimum:1,maximum:10080},
            fields:{type:"array",title:"받을 값",description:"답변과 함께 받을 값입니다. 다음 단계의 조건과 입력에 쓸 수 있습니다. Claude와 Codex만 알려 줍니다.",maxItems:maximumFields,items:{type:"object",additionalProperties:false,required:["name","title","type"],properties:{
                name:{type:"string",title:"이름",pattern:"^[a-z][A-Za-z0-9_]{0,39}$"},title:{type:"string",title:"뜻",minLength:1,maxLength:200},type:{type:"string",title:"종류",enum:["text","number","boolean","choice"]},
                choices:{type:"array",title:"고를 수 있는 값",items:{type:"string",minLength:1,maxLength:200},maxItems:20}}}}}},
        output:{type:"object",properties:{answer:{type:"string",title:"답변 (에이전트가 쓴 글, 확인되지 않음)"},session:{...uuid,title:"세션"},project:{...uuid,title:"프로젝트"},checkout:{type:"string",title:"작업 폴더"},runtime:{type:"string",title:"도구"},
            shortened:{type:"boolean",title:"답변의 앞부분이 잘림"},fields:{type:"object",title:"받은 값"},untrusted:{type:"boolean",title:"확인되지 않은 글"}}},
        async preview(value,context) {
            const input = checked(value);
            return {...shown(input,context),...(input.account ? {account:input.account} : {}),...(input.minutes ? {minutes:input.minutes} : {}),...(input.fields?.length ? {fields:input.fields.map(f => f.title)} : {}),...(input.skill ? {skill:[input.skill.plugin,input.skill.skill].filter(Boolean).join(":")} : {}),prompt:input.prompt};
        },
        /** Started once under the request ID, which the run stored before. Every later attempt only looks. */
        async execute(value,context) {
            const project = projectOf(context), input = placed(project,checked(value)), {requestId} = context;
            let session = context.session ?? await jobs().find(project,requestId);
            if (session === undefined) {
                const wait = await obstacle(project,input);
                if (wait) return wait;
                const call = await skillOf(project,input);
                if ("wait" in call) return call;
                const conversation = await before(project,input,context.previous);
                if ("wait" in conversation) return conversation;
                context.signal.throwIfAborted();
                const {minutes:_minutes,skill:_skill,fresh:_fresh,...work} = input;
                try { ({session} = await jobs().start({...work,...call,...conversation,project,requestId,title:nameOf(context.run)})); }
                catch (error) { return refused(project,input.runtime,"delegate.changed",error); }
            }
            return progress(project,session,input,context);
        },
        async reconcile(value,context) {
            const project = projectOf(context), session = context.session ?? await jobs().find(project,context.requestId);
            if (session === undefined) return "not-done";
            // A job that failed gave no result. The user may try again.
            const {state} = await jobs().outcome(project,session).catch(() => ({state:"unknown"}));
            return state === "failed" || state === "cancelled" ? "not-done" : progress(project,session,value as Job,context);
        },
        async cancel(_value,context) {
            const project = projectOf(context), session = context.session ?? await jobs().find(project,context.requestId);
            if (session !== undefined) await jobs().cancel(project,session);
        },
    };
    const wait: OwnStep = {
        id:"session.wait",title:"세션을 기다리기",effect:"read",
        input:{type:"object",additionalProperties:false,required:["session"],properties:{session:{...uuid,title:"세션"},
            until:{type:"string",title:"기다릴 때",description:"작업을 완료로 표시하기 전에 세션이 끝나도 다음으로 갑니다.",enum:["ended","completed"]}}},
        output:{type:"object",properties:{session:{...uuid,title:"세션"},state:{type:"string",title:"상태"},exitCode:{type:"integer",title:"종료 코드"}}},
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
    const prepare: OwnStep = {
        id:"repository.prepare",title:"작업 사본 준비",effect:"write",
        input:{type:"object",additionalProperties:false,required:["repositories"],properties:{repositories:{type:"array",title:"저장소",minItems:1,maxItems:50,items:{type:"object",additionalProperties:false,
            required:["repository","mode"],properties:{repository:{type:"string",title:"저장소","x-ccc-choices":"repositories"},mode:{type:"string",title:"방식",enum:["shared","fork"]},base:{type:"string",title:"기준 브랜치",description:"새 작업 사본을 만들 때만 쓸 수 있습니다.",maxLength:250},branch:{type:"string",title:"새 브랜치",description:"새 작업 사본을 만들 때만 쓸 수 있습니다.",maxLength:250}}}}}},
        output:{type:"object",properties:{folders:{type:"array",title:"작업 폴더 ID",items:uuid},checkouts:{type:"array",title:"작업 폴더",items:{type:"object",properties:{repository:{type:"string",title:"저장소"},checkout:{...uuid,title:"작업 폴더 ID"},path:{type:"string",title:"경로"},branch:{type:"string",title:"브랜치"},base:{type:"string",title:"기준 브랜치"}}}}}},
        async preview(value,context) {
            const known = repositories().list(projectOf(context)), {repositories:wanted} = value as {repositories: {repository: string; mode: string; base?: string; branch?: string}[]};
            const missing = wanted.find(w => !known.some(k => k.id === w.repository));
            if (missing) throw new ServerError("invalid","프로젝트에 없는 저장소입니다: " + missing.repository.slice(0,100));
            if (wanted.some(w => w.mode === "shared" && (w.base || w.branch))) throw new ServerError("invalid","기준 브랜치와 새 브랜치는 새 작업 사본을 만들 때만 정할 수 있습니다.");
            return {repositories:wanted.map(w => ({...w,name:known.find(k => k.id === w.repository)!.name}))};
        },
        async execute(value,context) {
            const {repositories:wanted} = value as {repositories: Parameters<ReturnType<typeof repositories>["prepare"]>[0]["repositories"]};
            const service = repositories(), project = projectOf(context), trust = untrusted(project);
            if (trust) return trust;
            try {
                const {checkouts} = await service.prepare({requestId:context.requestId,project,repositories:wanted});
                return {output:{checkouts,folders:checkouts.map(c => c.checkout)}};
            } catch (error) { return refused(project,"","repository.changed",error); }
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
        output:{type:"object",properties:{checkout:{...uuid,title:"작업 폴더"},head:{type:"string",title:"커밋"},branch:{type:"string",title:"브랜치"},dirty:{type:"boolean",title:"커밋하지 않은 변경 있음"},operation:{type:"string",title:"진행 중인 작업"}}},
        preview:summary,
        execute:async (value,context) => ({output:await summary(value,context)}),
    };
    const publish: OwnStep = {
        id:"git.push",title:"브랜치 올리기",effect:"write",
        input:{type:"object",description:"작업한 브랜치의 커밋을 원격 저장소에 올립니다. 기본 브랜치에는 올리지 않고, 다른 사람의 커밋을 덮어쓰지 않습니다.",additionalProperties:false,properties:{checkout:folder}},
        output:{type:"object",required:["checkout","branch","base","head","dirty"],properties:{checkout:{...uuid,title:"작업 폴더"},branch:{type:"string",title:"올린 브랜치"},base:{type:"string",title:"기본 브랜치"},head:{type:"string",title:"커밋"},
            dirty:{type:"boolean",title:"커밋하지 않은 변경이 남아 있음"}}},
        preview:summary,
        async execute(value,context) {
            const project = projectOf(context), trust = untrusted(project);
            if (trust) return trust;
            if (!services.git?.publish) throw new ServerError("unavailable","Git 기능을 사용할 수 없습니다.");
            return {output:await services.git.publish(project,projects.resolve(project,(value as {checkout?: string}).checkout).checkout.id)};
        },
        /** The step looks at the remote first, so a repetition sends only what is missing there. */
        reconcile:async () => services.git?.publish ? "not-done" : undefined,
    };
    return [start,delegate,wait,prepare,git,publish] as AutomationStep[];
}

/** Same interface as the plugin service, for a server without one. */
export function localRegistry(): ContributionService {
    const added = new Set<{plugin: {id: string; version: string}; contributions: Partial<{[K in keyof Contributions]: Contributions[K][]}>}>(), listeners = new Set<() => void>();
    const notify = () => { for (const listener of listeners) listener(); };
    const list = <K extends keyof Contributions>(kind: K) => [...added].flatMap(({plugin,contributions}) =>
        ((contributions[kind] ?? []) as Contributions[K][]).map(c => ({...c,plugin}) as Contributed<Contributions[K]>));
    return {
        list,
        get:(kind,id) => list(kind).find(c => c.id === id),
        registerBuiltin(id,version,contributions) {
            const entry = {plugin:{id,version},contributions};
            added.add(entry); notify();
            return () => { added.delete(entry); notify(); };
        },
        // Nothing here has copies or settings.
        hold() { /* nothing to keep */ },release() { /* nothing to free */ },settings:() => ({}),
        changed(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}
