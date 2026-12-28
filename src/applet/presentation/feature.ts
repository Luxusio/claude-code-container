import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { appletStore, draft, proposalStore, suggestion, values } from "../adapters/store.js";
import { createApplets } from "../application/index.js";
import { problemOf } from "../domain/index.js";

/** What the agent gets for a sentence of the user. Never the beginning of a command of its CLI. */
const setUp = (text: string) => "The user wants a small app on the home page of CCC for work that they keep giving to an agent. Design it and hand it in once with the tool propose_app of ccc_agent. "
    + "Do not do the work itself and change no files. An app has a short name, a few inputs, one button and shows the result of an agent. "
    + "Make inputs only of what differs from time to time, as few as possible, with a choice wherever the possible values are known. Look into the project to find them. "
    + "Use one of the skills of the project if it does this work, otherwise write the instructions for the agent yourself. "
    + "The user sees the app before it is added, so ask nothing that you can decide. If it cannot be an app, say why as your result.\n\nThe user wrote:\n" + text;

/** Small apps on 홈. Each runs one block of the automations, with their permissions and their history. */
export const createAppletFeature: FeatureFactory = context => {
    const {services,events,projects} = context;
    const automations = () => {
        const found = services.automations;
        if (!found?.put || !found.drop || !found.allowed) throw new ServerError("unavailable","자동화 기능을 사용할 수 없습니다.");
        return {...found,put:found.put,drop:found.drop,allowed:found.allowed};
    };
    function place(project: string) {
        const {environment,profile} = services.environments?.standard(project) ?? {environment:"docker",profile:"default"};
        if (environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 앱을 실행할 수 없습니다. 실행 환경을 이 컴퓨터나 Docker로 바꾸세요.");
        return {environment,profile} as const;
    }
    const applets = createApplets({store:appletStore(),proposals:proposalStore(),now:Date.now,refuse:(code,message,details) => new ServerError(code,message,details),place,
        rule:async (requestId,content,rule) => {
            const {allowed,put} = automations();
            // Before anything is kept, so a user who does not allow it leaves nothing behind.
            await allowed(content.project);
            return put(requestId,content,rule);
        },hasRule:rule => automations().enabled?.(rule) !== undefined,dropRule:rule => automations().drop(rule),
        start:(rule,requestId,input) => automations().start(rule,requestId,input)});
    const changed = <T>(value: T) => { events.publish({type:"applet.changed"}); return value; };
    const known = (project: string) => { if (!projects.list(true).some(p => p.id === project)) throw new ServerError("unknown-project","등록한 프로젝트를 선택하세요."); };
    const id = {id:z.uuid()}, request = {requestId:z.uuid()};

    services.applets = {
        tools(server,{session,project}) {
            const answer = (text: string, isError = false) => ({isError,content:[{type:"text" as const,text}]});
            server.registerTool("app_skills",{description:"The skills of this project that an app on the home page of CCC can use, and what each takes.",inputSchema:{},annotations:{readOnlyHint:true}},
                async () => answer(JSON.stringify({skills:(await services.plugins?.skillList(project) ?? []).filter(s => s.callable).map(({plugin,skill,description,hint}) => ({plugin,skill,description,...(hint ? {input:hint} : {})}))})));
            server.registerTool("propose_app",{
                description:"Hands in the design of an app for the home page of CCC. Only when the user asked for an app. They see it and add it themselves. A second call replaces the first one.",
                inputSchema:{...suggestion,
                    name:suggestion.name.describe("Two or three words in the language of the user."),
                    action:suggestion.action.describe("The word on the button, in the language of the user, such as 보고서 쓰기."),
                    work:suggestion.work.describe("Either {skill:{plugin,skill}} from app_skills, or {task}: the complete instructions for the agent that does the work each time. The inputs follow behind them as lines `name: value`."),
                    inputs:suggestion.inputs.describe("What the user gives each time. kind: text for a line, long for a longer text, choice with choices. hint: an example. bare: true passes a single input without its name, as the argument that a skill expects."),
                },
            },async given => {
                const wrong = problemOf(given);
                if (wrong) return answer(wrong,true);
                if ("skill" in given.work && given.work.skill.plugin) {
                    const {plugin,skill} = given.work.skill;
                    if (!(await services.plugins?.skillList(project) ?? []).some(s => s.callable && s.plugin === plugin && s.skill === skill)) return answer("There is no such skill. Read app_skills.",true);
                }
                applets.propose(session,{...given,project,runtime:"claude"});
                changed(undefined);
                return answer("The user sees it now.");
            });
        },
    };
    return {actions:{
        appletList:reading(z.strictObject({}),() => ({applets:applets.list().map(a => ({...a,enabled:services.automations?.enabled?.(a.rule) ?? false}))})),
        appletCreate:action(z.strictObject({...request,draft}),async ({requestId,draft}) => { known(draft.project); return changed(await applets.create(requestId,draft)); }),
        appletSave:action(z.strictObject({...id,revision:z.int(),draft}),async ({id,revision,draft}) => { known(draft.project); return changed(await applets.save(id,revision,draft)); }),
        appletRemove:action(z.strictObject(id),async ({id}) => { await applets.remove(id); return changed({}); }),
        /** The same request starts one run. */
        appletRun:action(z.strictObject({...id,...request,values}),async ({id,requestId,values}) => changed(await applets.run(id,requestId,values))),
        /** One sentence of the user. An agent designs the app in an ordinary session, and nothing is added before the user has seen it. */
        appletSetup:action(z.strictObject({...request,project:z.uuid(),text:typed(z.string().trim().min(1).max(4000),"1자부터 4,000자까지 쓸 수 있습니다."),runtime:z.enum(["claude","codex"])}),
            async ({requestId,project,text,runtime}) => {
                known(project);
                await automations().allowed(project);
                if (!services.delegation) throw new ServerError("unavailable","작업을 맡기는 기능을 사용할 수 없습니다.");
                const {environment,profile} = place(project);
                return services.delegation.start({requestId,project,environment,runtime,...(environment === "docker" ? {profile} : {}),prompt:setUp(text),said:true,title:"앱 만들기"});
            }),
        appletSetupState:reading(z.strictObject({project:z.uuid(),session:z.uuid()}),async ({project,session}) =>
            ({...await services.delegation?.outcome(project,session),draft:applets.proposal(session)})),
    }};
};
