import { randomUUID } from "node:crypto";
import { z } from "zod";
import { conversationIn, failureIn, finalText } from "../../agent/adapters/native.js";
import { portableSettings } from "../../home/presentation/settings.js";
import { ServerError } from "../../server/adapters/errors.js";
import { endUnlessHeld, outputOf } from "../../server/adapters/jobs.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { keepFile } from "../../talk/adapters/attachments.js";
import { spoken, withFiles } from "../../talk/domain/index.js";
import { createHandover } from "../../talk/presentation/attach.js";
import { severalStore, type SeveralStore } from "../adapters/store.js";
import { createSeveral, type Outcome } from "../application/index.js";
import { askable, limits, roundOf, type Asked, type Place } from "../domain/index.js";

const project = z.uuid(), question = z.uuid(), tool = z.enum(askable), size = {cols:120,rows:32};
const words = typed(z.string().transform(spoken).pipe(z.string().min(1).max(limits.text)),"1자부터 32,000자까지 보낼 수 있습니다.");

/** One question to several AIs at once, and the comparison of what they answered. */
export const createSeveralFeature: FeatureFactory = ({projects,sessions,services,events,owner,report}) => {
    const stores = new Map<string,SeveralStore>(), client = randomUUID(), handover = createHandover(projects);
    const store = (id: string) => { const found = stores.get(id) ?? severalStore(id); stores.set(id,found); return found; };
    const find = async (id: string, session: string) => (await sessions.list(id)).sessions.find(s => s.id === session);
    async function outcome(id: string, session: string, by: Asked): Promise<Outcome> {
        const found = await find(id,session);
        if (found?.state === "running" || found?.state === "unknown") return undefined;
        if (found?.state !== "exited") return {failure:{code:"run-lost",text:""}};
        const text = await outputOf(owner,{project:id,id:session,client}).catch((error: unknown) => { if ((error as {code?: unknown}).code === "closing") return undefined; report(error); return ""; });
        // The next server reads it.
        if (text === undefined) return undefined;
        const answer = finalText(by,text)?.trim(), talk = conversationIn(by,text), more = talk === undefined ? {} : {talk};
        return answer ? {answer,...more} : {failure:{code:"no-answer",text:failureIn(by,text) ?? ""},...more};
    }
    const several = createSeveral({store,outcome,report,now:Date.now,id:randomUUID,
        async run(id, {tool:runtime,place:{environment,profile},text,title,request,talk}) {
            // Nobody lists it as a session of the user: what it said stands on the page of the question.
            const {id:session} = await sessions.start({project:id,runtime,environment,...(environment === "docker" ? {profile} : {}),origin:"agent",...size,requestId:request,title,...(talk === undefined ? {} : {conversation:talk}),prompt:{text,mode:"job",reads:true}});
            return session;
        },
        hand:(id,place,text) => handover(id,{project:id,...place},text),
        pack(id,place,{rule,question:asked,answers}) {
            const all = [rule,asked,answers].join("\n\n");
            if (all.length <= limits.inline) return Promise.resolve(all);
            const {path} = keepFile(id,"answers.md",Buffer.from(asked + "\n\n" + answers));
            return handover(id,{project:id,...place},withFiles(rule + "\n\nThe question and the answers are in the attached file.",[path]));
        },
        talkOf:session => services.accounts?.conversationsOf?.([session]).get(session),
        end:(id,session) => endUnlessHeld(owner,{project:id,id:session,client}),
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
            severalRead:reading(z.strictObject({project}),({project}) => ({questions:several.read(project)})),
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
            stop = events.subscribe(({type,project:id}) => { if (type === "session.ended" && id && waits(id)) void several.look(id).catch(report); });
            // Runs that ended while no server did.
            for (const {id} of projects.list()) try { if (several.read(id).length) void several.look(id).catch(report); } catch (error) { report(error); }
        },
        stop() { stop?.(); },
    };
};
