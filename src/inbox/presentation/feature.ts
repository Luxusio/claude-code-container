import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ServerError } from "../../server/adapters/errors.js";
import { action, type FeatureFactory } from "../../server/presentation/feature.js";
import { agentNotices, endKey } from "../adapters/agents.js";
import { noticeStore } from "../adapters/store.js";
import { createInbox } from "../application/index.js";
import { needsAnswer, needsAttention, type Notice } from "../domain/index.js";

const id = {id:z.uuid()};
const pollInterval = 1000;

export const createInboxFeature: FeatureFactory = context => {
    const {events,report} = context;
    const timers = new Set<NodeJS.Timeout>();
    const inbox = createInbox({
        store:noticeStore(),now:Date.now,id:randomUUID,report,
        changed:({id,kind,state,project,session}) => events.publish({type:"inbox.changed",project,session,data:{id,kind,state}}),
        later(ms,task) {
            const timer = setTimeout(() => { timers.delete(timer); task(); },ms);
            timer.unref();
            timers.add(timer);
        },
        refuse:(code,message,details) => new ServerError(code,message,details),
    });
    const agents = agentNotices(inbox,() => context.agents?.() ?? []);
    context.services.inbox = {raise:inbox.raise,close:inbox.close,onAnswer:inbox.onAnswer};

    /** Without internal keys. The text of an open question is shown only here. */
    const shown = (n: Notice) => ({id:n.id,kind:n.kind,project:n.project,session:n.session,title:n.title,text:n.text,choices:n.choices,reply:n.reply,feature:n.source.feature,
        at:n.at,revision:n.revision,read:n.read,state:n.state,choice:n.answer?.choice,answerable:needsAnswer(n),attention:needsAttention(n)});
    let failure = "";
    /** Runs every second, so one lasting problem is reported once. */
    function check() {
        try { agents.poll(); failure = ""; }
        catch (error) { if ((error as Error).message !== failure) { failure = (error as Error).message; report(error); } }
    }
    let poll: NodeJS.Timeout | undefined, unwatch = () => {};
    return {
        actions:{
            inboxList:action(z.strictObject({project:z.uuid().optional()}),({project}) => {
                const notices = inbox.list().filter(n => !project || n.project === project).reverse();
                return {notices:notices.map(shown),attention:notices.filter(needsAttention).length};
            }),
            inboxRead:action(z.strictObject({ids:z.array(z.uuid()).min(1).max(1000),read:z.boolean().optional()}),({ids,read}) => inbox.markRead(ids,read)),
            inboxAnswer:action(z.strictObject({...id,requestId:z.uuid(),revision:z.int().positive(),choice:z.string().max(200).optional(),text:z.string().max(8192).optional()}),
                ({id,requestId,revision,choice,text}) => ({state:inbox.answer({id,request:requestId,revision,choice,text})})),
            inboxDismiss:action(z.strictObject(id),({id}) => {
                const notice = inbox.dismiss(id);
                if (notice?.source.feature === "agent") agents.acknowledge(notice.project,notice.source.id);
            }),
            inboxRedeliver:action(z.strictObject(id),({id}) => inbox.redeliver(id)),
            /** Final text of a delegated job. Read from the running coordinator, never stored here. */
            inboxResult:action(z.strictObject(id),({id}) => {
                const notice = inbox.list().find(n => n.id === id);
                const result = notice?.source.feature === "agent" ? agents.result(notice.project,notice.session) : undefined;
                if (result === undefined) throw new ServerError("not-found","이 작업의 결과는 더 이상 보관되지 않습니다. 세션에서 확인하세요.");
                return {result};
            }),
        },
        start() {
            check();
            inbox.start();
            unwatch = events.subscribe(({type,project,session,data}) => {
                // Only a lost process is news. Closing a terminal is what the user just did.
                if (type !== "session.ended" || data?.known !== false || !session || inbox.list().some(n => n.key === endKey(session))) return;
                inbox.raise({key:endKey(session),kind:"failed",project,session,title:"세션의 종료 상태를 확인하지 못했습니다",source:{feature:"session",id:session}});
            });
            poll = setInterval(check,pollInterval);
            poll.unref();
        },
        stop() {
            clearInterval(poll);
            unwatch();
            inbox.stop();
            for (const timer of timers) clearTimeout(timer);
        },
    };
};
