import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CccError } from "../../failure/domain/index.js";
import { askRule } from "../../board/domain/index.js";
import { portableSettings } from "../../home/presentation/settings.js";
import { comparisonIn } from "../../several/adapters/comparison.js";
import { severalState } from "../../several/adapters/state.js";
import { createSeveral, type Outcome } from "../../several/application/index.js";
import { askable, limits, roundOf, type Place } from "../../several/domain/index.js";
import { keepFile } from "../../talk/adapters/attachments.js";
import { filesIn, spoken, withFiles } from "../../talk/domain/index.js";
import { createHandover } from "../../talk/presentation/attach.js";
import { ServerError } from "../adapters/errors.js";
import { jsonStore } from "../adapters/json-store.js";
import { action, reading, typed, type FeatureFactory } from "../presentation/feature.js";

const project = z.uuid(), question = z.uuid(), tool = z.enum(askable);
const words = typed(z.string().transform(spoken).pipe(z.string().min(1).max(limits.text)),"1자부터 32,000자까지 보낼 수 있습니다.");

/** One file for each project, with the questions and the answers: the run that gave an answer is forgotten sooner than the user needs it. */
export const severalStore = (project: string) => jsonStore({file:"several/" + project + ".json",version:1,schema:severalState,initial:() => ({questions:[]})});
/** One question to several AIs at once, and the comparison of what they answered. */
export const createSeveralFeature: FeatureFactory = ({projects,services,events,report}) => {
    const stores = new Map<string,ReturnType<typeof severalStore>>(), handover = createHandover(projects);
    const store = (id: string) => { const found = stores.get(id) ?? severalStore(id); stores.set(id,found); return found; };
    /** Every AI gets its question, and gives its answer, the way that all work given away inside of CCC does. */
    function delegation() {
        if (!services.delegation) throw new ServerError("unavailable","작업을 맡기는 기능을 사용할 수 없습니다.");
        return services.delegation;
    }
    async function outcome(id: string, session: string): Promise<Outcome> {
        const {state,answer,reason,conversation} = await delegation().outcome(id,session).catch((error: unknown) => { if (error instanceof CccError && error.code === "not-found") return {state:"unknown" as const,answer:undefined,reason:undefined,conversation:undefined}; throw error; });
        if (state === "running") return undefined;
        const more = conversation === undefined ? {} : {talk:conversation};
        if (answer?.trim()) return {answer:answer.trim(),...more};
        return {failure:{code:state === "failed" ? "no-answer" : "run-lost",text:state === "failed" ? reason ?? "" : ""},...more};
    }
    const several = createSeveral({store,outcome,report,now:Date.now,id:randomUUID,
        run:async (id, {tool:runtime,place:{environment,profile},text,title,request,talk}) => (await delegation().start({project:id,runtime,environment,...(environment === "docker" ? {profile} : {}),
            requestId:request,title,/** A dash at the start would name an option. */ prompt:text.startsWith("-") ? "\n" + text : text,answers:talk === undefined ? {} : {conversation:talk}})).session,
        hand(id,place,said) { const {text,paths} = filesIn(said); return handover(id,{project:id,...place},withFiles(text + askRule,paths)); },
        comparison:comparisonIn,
        pack(id,place,{rule,question:asked,answers}) {
            const all = [rule,asked,answers].join("\n\n");
            if (all.length <= limits.inline) return Promise.resolve(all);
            const {path} = keepFile(id,"answers.md",Buffer.from(asked + "\n\n" + answers));
            return handover(id,{project:id,...place},withFiles(rule + "\n\nThe question and the answers are in the attached file.",[path]));
        },
        end:(id,session) => delegation().cancel(id,session),
        prefers:() => portableSettings().defaultTool === "codex" ? ["codex","claude","antigravity"] : ["claude","codex","antigravity"],
        changed:id => { events.publish({type:"several.changed",project:id}); },
    });
    services.several = {opened:id => several.read(id).flatMap(q => q.opened.flatMap(runtime => { const talk = q.talks[runtime]; return talk === undefined ? [] : [{id:talk,at:roundOf(q).at,title:q.title,runtime,...q.place}]; }))};
    async function placeOf(id: string, here?: boolean): Promise<Place> {
        const {environment,profile} = here ? {environment:"local",profile:"default"} : await services.threads?.place(id) ?? {environment:"local",profile:"default"};
        if (environment !== "docker" && environment !== "local") throw new ServerError("unsupported","이 프로젝트의 실행 환경에서는 여러 AI에게 물을 수 없습니다. 실행 환경을 이 컴퓨터나 Docker로 바꾸세요.");
        return {environment,profile};
    }
    const one = z.strictObject({project,question}), part = z.strictObject({project,question,tool});
    let stop: (() => void) | undefined;
    return {
        actions:{
            severalRead:reading(z.strictObject({project}),async ({project}) => ({questions:several.read(project),place:await placeOf(project).catch(() => undefined)})),
            /** `question`: a new ID. A repeated request asks nobody twice. */
            severalAsk:action(z.strictObject({project,question,text:words,tools:z.array(tool).min(2).max(askable.length),/** On this computer, because the user chose that when the container was not ready. */ here:z.boolean().optional()}),
                async ({project,question,text,tools,here}) => { await several.ask(project,{question,text,tools,place:await placeOf(project,here)}); return {question}; }),
            /** The next words to all of them. */
            severalMore:action(z.strictObject({project,question,text:words}),({project,question,text}) => several.more(project,question,text)),
            severalAgain:action(part,({project,question,tool}) => several.again(project,question,tool)),
            severalLeave:action(part,({project,question,tool}) => several.leave(project,question,tool)),
            severalCompare:action(one,({project,question}) => several.compareAgain(project,question)),
            /** The conversation with one of them becomes a thread. */
            severalOpen:action(part,({project,question,tool}) => { const thread = several.open(project,question,tool); events.publish({type:"thread.changed",project}); return {thread}; }),
            severalRemove:action(one,({project,question}) => several.remove(project,question)),
        },
        start() {
            const waits = (id: string) => several.read(id).some(q => { const {parts,merging,merged} = roundOf(q); return parts.some(p => p.answer === undefined && !p.failure && !p.left) || !!merging && !merged && !merging.failed; });
            stop = events.subscribe(({type,project:id}) => { if (type === "delegate.changed" && id && waits(id)) void several.look(id).catch(report); });
            // Runs that ended while no server did.
            for (const {id} of projects.list()) try { if (several.read(id).length) void several.look(id).catch(report); } catch (error) { report(error); }
        },
        stop() { stop?.(); },
    };
};
