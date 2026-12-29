import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resultForUser } from "../../agent/domain/index.js";
import { ServerError } from "../../server/adapters/errors.js";
import { action, reading, typed, type FeatureFactory } from "../../server/presentation/feature.js";
import { agentNotices } from "../adapters/agents.js";
import { conflictNotices } from "../adapters/conflicts.js";
import { sessionNotices } from "../adapters/sessions.js";
import { noticeStore } from "../adapters/store.js";
import { createInbox } from "../application/index.js";
import { needsAnswer, needsAttention, type Notice } from "../domain/index.js";

const id = {id:z.uuid()};
const pollInterval = 1000, conflictInterval = 20000;

export const createInboxFeature: FeatureFactory = context => {
    const {events,report} = context;
    const timers = new Set<NodeJS.Timeout>();
    let stopped = false;
    const inbox = createInbox({
        store:noticeStore(),now:Date.now,id:randomUUID,report,
        changed:({id,kind,state,project,session}) => events.publish({type:"inbox.changed",project,session,data:{id,kind,state}}),
        marked:(project,count) => events.publish({type:"inbox.changed",project,data:{read:count}}),
        later(ms,task) {
            const timer = setTimeout(() => { timers.delete(timer); task(); },ms);
            timer.unref();
            timers.add(timer);
        },
        refuse:(code,message,details) => new ServerError(code,message,details),
    });
    const agents = agentNotices(inbox,() => context.agents?.() ?? [],async (project,session) => {
        try {
            const found = (await context.sessions.list(project)).sessions.find(s => s.id === session);
            return found ? found.state === "running" || (found.state === "exited" ? false : undefined) : false;
        } catch { return undefined; }
    });
    const sessions = sessionNotices(inbox,context,() => !stopped), conflicts = conflictNotices(inbox,context,() => !stopped);
    context.services.inbox = {raise:inbox.raise,close:inbox.close,onAnswer:inbox.onAnswer};

    /** The user has put these projects away, and what happened there with them. Nothing is stored, so it is back with the project. */
    const putAway = () => new Set(context.projects.list(true).flatMap(p => p.archived ? [p.id] : []));
    /** Only an agent that waits for an answer still calls from there, because its session goes on. */
    const calls = (n: Notice, away: Set<string>) => needsAttention(n) && (needsAnswer(n) || n.project === undefined || !away.has(n.project));
    let away = new Set<string>();
    /** Whoever shows the notices of a project hears that it was put away or came back. */
    function compareAway() {
        const before = away;
        away = putAway();
        for (const project of new Set([...before,...away])) if (before.has(project) !== away.has(project)) events.publish({type:"inbox.changed",project});
    }

    /** Without internal keys. The text of an open question is shown only here. */
    const shown = (n: Notice, away: Set<string>) => ({id:n.id,kind:n.kind,project:n.project,session:n.session,title:n.title,text:n.text,choices:n.choices,reply:n.reply,feature:n.source.feature,about:n.about,
        checkout:n.source.feature === "git" ? n.source.id : undefined,
        at:n.at,revision:n.revision,read:n.read,state:n.state,choice:n.answer?.choice,answerable:needsAnswer(n),attention:calls(n,away)});
    let failure = "";
    /** Runs every second, so one lasting problem is reported once. */
    function check() {
        try { agents.poll(); failure = ""; }
        catch (error) { if ((error as Error).message !== failure) { failure = (error as Error).message; report(error); } }
    }
    const look = () => { if (!stopped) void conflicts().catch(report); };
    const settle = () => { if (!stopped) void agents.settle().catch(report); };
    const again = () => { sessions.retry(); settle(); look(); };
    let poll: NodeJS.Timeout | undefined, slow: NodeJS.Timeout | undefined, unwatch = () => {};
    return {
        actions:{
            inboxList:reading(z.strictObject({project:z.uuid().optional()}),({project}) => {
                const notices = inbox.list().filter(n => !project || n.project === project).reverse(), away = putAway();
                return {notices:notices.map(n => shown(n,away)),attention:notices.filter(n => calls(n,away)).length};
            }),
            inboxRead:action(z.strictObject({ids:z.array(z.uuid()).min(1).max(1000),read:z.boolean().optional()}),({ids,read}) => inbox.markRead(ids,read)),
            inboxAnswer:action(z.strictObject({...id,requestId:z.uuid(),revision:z.int().positive(),choice:z.string().max(200).optional(),
                text:typed(z.string().max(8192),"답변은 8,192자까지 쓸 수 있습니다.").optional()}),
                ({id,requestId,revision,choice,text}) => ({state:inbox.answer({id,request:requestId,revision,choice,text})})),
            inboxDismiss:action(z.strictObject(id),({id}) => {
                const notice = inbox.dismiss(id);
                if (notice?.source.feature === "agent") agents.acknowledge(notice.project,notice.source.id);
            }),
            inboxRedeliver:action(z.strictObject(id),({id}) => inbox.redeliver(id)),
            /** Final text of a delegated job. Read from the running coordinator, never stored here. */
            inboxResult:reading(z.strictObject(id),({id}) => {
                const notice = inbox.list().find(n => n.id === id);
                const result = notice?.source.feature === "agent" ? agents.result(notice.project,notice.session) : undefined;
                if (result === undefined) throw new ServerError("not-found","이 작업의 결과는 더 이상 보관되지 않습니다. 세션에서 확인하세요.");
                return {result:resultForUser(result)};
            }),
        },
        async start() {
            check();
            inbox.start();
            away = putAway();
            unwatch = events.subscribe(event => {
                sessions.event(event);
                if (event.type === "project.changed") compareAway();
                // A new project has a coordinator whose questions must be stored from the start.
                if (event.type === "project.changed" || event.type === "session.started") check();
                if (["git.changed","session.ended","project.changed"].includes(event.type)) look();
            });
            poll = setInterval(check,pollInterval);
            slow = setInterval(again,conflictInterval);
            poll.unref();
            slow.unref();
            look();
            settle();
            await sessions.start();
        },
        stop() {
            stopped = true;
            clearInterval(poll);
            clearInterval(slow);
            unwatch();
            agents.stop();
            inbox.stop();
            for (const timer of timers) clearTimeout(timer);
        },
    };
};
