import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionWork } from "../../board/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { claudeEngine, codeOf } from "../adapters/engine.js";
import { assistantState, conversationLog } from "../adapters/store.js";
import { onlyWords } from "../../agent/domain/slash-words.js";
import { createAssistant } from "../application/index.js";
import { automaticTurns, instructions, limits, repeatLimits, type Entry, type Place } from "../domain/index.js";
import { registerMainTools } from "./tools.js";

const text = typed(z.string().trim().min(1).max(limits.text),"한 번에 1자부터 " + limits.text + "자까지 보낼 수 있습니다.");
/** The same parts always give the same entry. */
const entryOf = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32);
const entry = z.string().max(100), size = z.int().min(1).max(limits.page).default(40);
const ended = z.object({answer:z.string(),reason:z.string().max(40),turn:z.string().max(200).optional()}), given = z.object({ids:z.array(entry).max(1000)});
const noticeOf = (question: string) => "assistant:" + question;
/** What can change how the work of a session goes. */
const facts = new Set(["task.changed","agent.activity","session.ended","session.started","inbox.changed","delegate.changed","message.changed"]);

/** The conversation of the user with their main agent, and the session that answers there. */
export const createAssistantFeature: FeatureFactory = context => {
    const {services,events,report} = context, engine = claudeEngine(context,instructions(!!services.automations));
    async function work(places: (Place & {moved?: number})[]) {
        const found = new Map<string,SessionWork>();
        await Promise.all([...new Set(places.map(p => p.project))].map(async project => {
            const own = places.filter(p => p.project === project).map(p => p.session);
            try { (await services.tasks?.work(project,own))?.forEach((w,i) => found.set(own[i],w)); } catch (error) { report(error); }
        }));
        const registries = new Map(context.agents?.().map(a => [a.project,{prompted:a.registry.prompted,listed:new Map(a.registry.list().map(s => [s.id,s]))}]));
        return places.map(p => {
            const now = found.get(p.session) ?? {...p,asks:false,tasks:[]}, registry = registries.get(p.project), {activity,subagents} = registry?.listed.get(now.session) ?? {};
            // One that was opened again waits until it gets a prompt.
            const isUnasked = p.moved !== undefined && !activity && (registry?.prompted(now.session) ?? 0) <= p.moved, isOver = activity?.state === "ready" || activity?.state === "idle";
            const rests = subagents?.some(a => a.state === "running") ? undefined : isUnasked ? p.moved : isOver ? activity.since : undefined;
            return {...now,begun:registry?.prompted(p.session) !== undefined,...(rests === undefined ? {} : {rests})};
        });
    }
    const assistant = createAssistant({log:conversationLog(report),state:assistantState(automaticTurns),engine,work,later:(ms,run) => { setTimeout(run,ms).unref(); },now:Date.now,dayOf:at => new Date(at).toDateString(),id:randomUUID,report,codeOf,onlyWords,
        changed:() => { events.publish({type:"assistant.changed"}); },
        ask:({id,text,choices}) => { services.inbox?.raise({key:noticeOf(id),kind:"question",title:"메인 에이전트가 묻습니다",text,
            choices:choices.map((label,i) => ({id:String(i),label})),reply:true,source:{feature:"assistant",id}}); },
        made:(session,since) => services.automations?.madeBy?.(session,since) ?? [],
        answered:question => services.inbox?.close(noticeOf(question))});
    services.inbox?.onAnswer("assistant",({id,choice,text}) => {
        const question = assistant.question(id), said = [choice === undefined ? undefined : question?.choices[Number(choice)],text?.trim()].filter(Boolean).join("\n");
        if (!question || !said) throw new ServerError("gone","이 질문은 더 이상 답할 수 없습니다.");
        assistant.answer(id,said);
    },({id}) => assistant.question(id)?.answer === undefined ? "not-done" : "done");
    services.assistant = {
        is:assistant.isMain,
        tools:server => registerMainTools(server,assistant,context,engine.home),
        context:assistant.context,
        async link(path,session,data,signal) {
            if (path === "next") return assistant.cli.next(session,z.object({busy:z.boolean()}).parse(data).busy,signal);
            if (path === "entered") assistant.cli.entered(given.parse(data).ids);
            else if (path === "refused") assistant.cli.refused(given.parse(data).ids);
            else if (path === "ended") { const {answer,reason,turn} = ended.parse(data); assistant.cli.ended(answer,reason,turn === undefined ? undefined : part => entryOf([session,turn,part])); }
        },
    };
    /** How the work goes now belongs to every entry about it. */
    async function shown(entries: Entry[]) {
        const places = [...new Map(entries.flatMap(e => e.kind === "work" || e.kind === "report" ? [[e.session,{project:e.project,session:e.session}] as const] : [])).values()];
        const progress = await assistant.progress(places);
        const rules = [...new Set(entries.flatMap(e => e.kind === "automation" ? [e.rule] : []))].map(id => [id,services.automations?.enabled?.(id)] as const);
        return {entries,work:Object.fromEntries(places.map((p,i) => [p.session,progress[i]])),/** Whether each automation is on. One that is missing was deleted. */ rules:Object.fromEntries(rules.filter(([,on]) => on !== undefined))};
    }
    let stop: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    return {
        actions:{
            /** The newest page, or the one before an entry. */
            assistantRead:reading(z.strictObject({before:entry.optional(),size}),async ({before,size}) => {
                const {entries,more} = assistant.page(before,size);
                return {agreed:assistant.agreed(),status:await assistant.status(),working:await assistant.working(),missed:assistant.missed(),seen:assistant.lastSeen(),more,...await shown(entries)};
            }),
            assistantSearch:reading(z.strictObject({words:z.string().max(200),size}),({words,size}) => shown(assistant.search(words,size))),
            /** The user knows that it starts sessions, which use up their quota. */
            assistantAgree:action(z.strictObject({}),() => assistant.agree()),
            assistantSay:action(z.strictObject({id:z.uuid(),text}),({id,text}) => assistant.say(id,text)),
            assistantAnswer:action(z.strictObject({question:z.uuid(),answer:text}),({question,answer}) => {
                if (!assistant.answer(question,answer)) throw new ServerError("changed","이 질문에는 이미 다른 답을 보냈습니다.");
            }),
            /** What the agent offered to automate. `text`: the wish as the user changed it. */
            assistantOffer:action(z.strictObject({offer:z.uuid(),accept:z.boolean(),text:z.string().trim().min(1).max(repeatLimits.wish).optional()}),async ({offer,accept,text}) => {
                // The agent turns it on, and only the user can allow that for a project.
                if (accept) await services.automations?.allowed?.(assistant.offered(offer));
                if (!assistant.decide(offer,accept,text)) throw new ServerError("changed","이 질문에는 이미 다른 답을 보냈습니다.");
            }),
            assistantStop:action(z.strictObject({}),() => assistant.stop()),
            assistantResume:action(z.strictObject({}),() => assistant.resume()),
            assistantSeen:action(z.strictObject({entry}),({entry}) => assistant.seen(entry)),
        },
        start() {
            // Many facts come together, and one look answers all of them.
            stop = events.subscribe(e => { if (facts.has(e.type)) timer ??= setTimeout(() => { timer = undefined; assistant.follow(); },200).unref(); });
            assistant.start();
        },
        stop() { stop?.(); clearTimeout(timer); },
    };
};
