import type { questions } from "../accounts/parts/question";
import { RequestError, type App } from "../app/contract";
import type { workHead } from "./head";
import type { Json, Problem, RuleDetail } from "./model";
import { reviewing, sending } from "./review";
import { content, example, unreadIn, type Work } from "./work";

export interface ActionPorts {
    app: App;
    head: Pick<ReturnType<typeof workHead>,"tell" | "draw">;
    question: ReturnType<typeof questions>;
    work(): Work | undefined;
    /** Nothing else was chosen meanwhile. */
    onScreen(w: Work | undefined): boolean;
    /** The server has `sent` now, as this version. */
    stored(w: Work, rule: RuleDetail, sent: string): void;
    showProblems(problems: Problem[]): void;
    started(run: string): void;
    removed(w: Work | undefined, rule: string): Promise<void>;
    list(): Promise<void>;
    refresh(): Promise<void>;
    failed(error: unknown, actions?: Parameters<App["failed"]>[1]): void;
}

/** What changes a rule on the server. The answer belongs to the Work that asked, whatever is open by then. */
export function ruleActions({app,head,question,work,onScreen,stored,showProblems,started,removed,list,refresh,failed}: ActionPorts) {
    /** The one request that runs now, and what it is about. */
    let acting: {work?: Work; done: Promise<void>} | undefined;

    /** One click, one request. */
    async function once(act: () => Promise<unknown>) {
        if (acting) return;
        const w = work();
        let end!: () => void;
        acting = {work:w,done:new Promise<void>(done => { end = done; })};
        head.tell();
        try { await act(); }
        catch (error) {
            const problems = error instanceof RequestError ? (error.details as {problems?: Problem[]} | undefined)?.problems : undefined;
            if (problems && onScreen(w)) showProblems(problems);
            failed(error,{check:refresh,...(w && !onScreen(w) ? {about:"‘" + w.name + "’ 자동화의 작업을 끝내지 못했습니다."} : {})});
        } finally {
            acting = undefined;
            end();
        }
    }
    /** Nothing is saved or tried without all that was typed. */
    function refused(w: Work) {
        const reason = unreadIn(w);
        if (reason) head.tell(reason);
        return !!reason;
    }
    async function save(w: Work) {
        const {name,project,draft} = w, sent = content(w);
        const rule = w.rule ? await app.request<RuleDetail>("automationSave",{rule:w.rule.id,revision:w.rule.revision,name,project,draft})
            : await app.request<RuleDetail>("automationCreate",{requestId:w.requestId,name,project,draft});
        stored(w,rule,sent);
        await list();
        return rule;
    }
    async function apply(w: Work) {
        // Ends when the user leaves the rule or the page. A question about it never opens over something else.
        const signal = question.next();
        let rule = content(w) !== w.saved || !w.rule ? await save(w) : w.rule;
        const sent = w.saved;
        if (rule.problems.some(p => !p.warning)) {
            if (!onScreen(w) || refused(w)) return;
            showProblems(rule.problems);
            head.tell("표시된 문제를 먼저 고치세요.");
            return;
        }
        // The settings of an extension may have changed since the form was opened.
        const latest = await app.request<RuleDetail>("automationRead",{rule:rule.id});
        if (latest.revision === rule.revision) rule = latest;
        for (const {step,sent:values,hash} of rule.unread) {
            const code = () => rule.definition!.steps.find(s => s.id === step)!;
            const agreed = await (values ? sending(w.name,values,signal) : reviewing(w.name,code(),signal));
            if (signal.aborted) {
                app.say("‘" + w.name + "’ 자동화는 적용하지 않았습니다. 이 자동화를 열고 다시 적용하면 검토할 내용을 보여줍니다.");
                return;
            }
            if (!agreed) return;
            rule = await app.request<RuleDetail>("automationReview",{rule:rule.id,hashes:[hash]});
        }
        const applied = await app.request<RuleDetail>("automationActivate",{rule:rule.id,revision:rule.revision});
        // Shown last, because a click on the new buttons does nothing while this one still works.
        await list();
        stored(w,applied,sent);
        app.say(onScreen(w) ? "적용하고 켰습니다." : "‘" + w.name + "’ 자동화를 적용하고 켰습니다.");
    }
    async function start(w: Work, rule: RuleDetail) {
        const event = example(w);
        let input: Json;
        try { input = JSON.parse(event) as Json; }
        catch { head.tell("미리보기의 예시 이벤트 내용이 올바른 JSON이 아닙니다."); return; }
        const sure = await app.confirm({title:"직접 시작",text:"적용된 버전을 이 내용으로 실제 실행합니다.\n\n" + event.slice(0,2000),action:"실행"});
        if (!sure) return;
        const place = rule.needsProject ? {project:w.startIn} : {};
        const {run} = await app.request<{run: string}>("automationStart",{rule:rule.id,requestId:crypto.randomUUID(),input,...place});
        if (onScreen(w)) started(run);
    }
    async function remove(rule: RuleDetail) {
        const w = work();
        const sure = await app.confirm({title:"자동화 삭제",text:"새 이벤트를 받지 않습니다. 이미 시작한 실행과 기록은 남습니다.",action:"삭제",danger:true});
        if (!sure) return;
        await app.request("automationDelete",{rule:rule.id});
        await removed(w,rule.id);
    }
    /** With a complete draft only. */
    const whole = (act: (w: Work) => Promise<unknown>) => () => once(async () => {
        const w = work()!;
        if (!refused(w)) await act(w);
    });
    return {
        once,refused,
        /** Ends with what still changes this rule, if something does. */
        settled:(rule: string) => acting?.work?.rule?.id === rule ? acting.done : undefined,
        save:whole(save),
        apply:whole(apply),
        start:(w: Work, rule: RuleDetail) => once(() => start(w,rule)),
        remove:(rule: RuleDetail) => once(() => remove(rule)),
        async enable(rule: RuleDetail) {
            await once(async () => {
                const next = await app.request<RuleDetail>("automationEnable",{rule:rule.id,enabled:!rule.enabled});
                Object.assign(rule,{enabled:next.enabled,revision:next.revision});
                await list();
            });
            // Also after a refusal: the switch shows what is true.
            if (work()?.rule === rule) head.draw(true);
        },
    };
}
