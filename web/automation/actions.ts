import type { questions } from "../accounts/parts/question";
import { RequestError, type App } from "../app/contract";
import type { workHead } from "./head";
import type { Json, Problem, RuleDetail } from "./model";
import { reviewing, sending } from "./review";
import { content, example, snapshot, unreadIn, type Snapshot, type Work } from "./work";

export interface ActionPorts {
    app: App;
    head: Pick<ReturnType<typeof workHead>,"tell" | "wait" | "draw">;
    question: ReturnType<typeof questions>;
    /** Nothing else was chosen meanwhile. */
    onScreen(w: Work): boolean;
    /** Grows with everything the user does in the opened rule. */
    used(): number;
    /** The rules that the list has now. */
    listed(): string[];
    /** The server has `sent` now, as this version. */
    stored(w: Work, rule: RuleDetail, sent: string): void;
    /** `free`: the user has done nothing here since the request, so another view may open. */
    showProblems(w: Work, problems: Problem[], free: boolean): void;
    started(run: string, free: boolean): void;
    /** The Work has a new secret. */
    renewed(w: Work): void;
    /** The server knows that the sender has the new address. */
    moved(w: Work): void;
    removed(w: Work, rule: string): Promise<void>;
    list(): Promise<void>;
    refresh(): Promise<void>;
    failed(error: unknown, actions?: Parameters<App["failed"]>[1]): void;
}
/** Whether the server may have done it all the same. */
const uncertain = (error: unknown) => !(error instanceof RequestError) || error.kind === "unsure" || error.uncertain
    || error.code === "aborted" || error.code === "offline";

/** What changes a rule on the server. The request, its lock and its answer belong to the Work that asked, whatever is open by then. */
export function ruleActions(ports: ActionPorts) {
    const {app,head,question,onScreen,stored,list,refresh,failed} = ports;
    /** The one request of each Work that runs now, and what the user had done until then. */
    const running = new Map<Work,{done: Promise<void>; used: number}>();
    /** Rules that are being created. Until the answer nobody knows which one of the list it is. It is none of `others`. */
    const creating = new Set<{others: string[]; done: Promise<unknown>}>();
    const free = (w: Work) => onScreen(w) && running.get(w)?.used === ports.used();

    /** One click, one request. While an earlier one about this Work runs, the user hears that this click did nothing. */
    async function once(w: Work, act: () => Promise<unknown>) {
        if (running.has(w)) {
            // A switch may show already what was not done.
            head.draw(true);
            head.wait(true);
            return;
        }
        let end!: () => void;
        running.set(w,{done:new Promise<void>(done => { end = done; }),used:ports.used()});
        head.tell();
        try { await act(); }
        catch (error) {
            const problems = error instanceof RequestError ? (error.details as {problems?: Problem[]} | undefined)?.problems : undefined;
            if (problems) ports.showProblems(w,problems,free(w));
            failed(error,{check:refresh,...(onScreen(w) ? {} : {about:"‘" + w.name + "’ 자동화의 작업을 끝내지 못했습니다."})});
        } finally {
            running.delete(w);
            end();
            if (onScreen(w)) head.wait(false);
        }
    }
    /** Nothing is saved or tried without all that was typed. */
    function refused(w: Work) {
        const reason = unreadIn(w);
        head.tell(reason);
        return !!reason;
    }
    /** After a lost answer the server may have the rule already, as it was asked for then and not as it is now. */
    async function create(w: Work, now: Snapshot) {
        const {value,text} = w.asked ??= now;
        try {
            const rule = await app.request<RuleDetail>("automationCreate",{requestId:w.requestId,...value});
            w.asked = undefined;
            stored(w,rule,text);
            return {rule,text};
        } catch (error) {
            if (!uncertain(error)) w.asked = undefined;
            throw error;
        }
    }
    async function save(w: Work) {
        const now = snapshot(w);
        let {rule} = w, has: string | undefined;
        if (!rule) {
            const made = {others:ports.listed(),done:create(w,now)};
            creating.add(made);
            try { ({rule,text:has} = await made.done); }
            finally { creating.delete(made); }
        }
        if (has !== now.text) {
            rule = await app.request<RuleDetail>("automationSave",{rule:rule.id,revision:rule.revision,...now.value});
            stored(w,rule,now.text);
        }
        await list();
        return rule;
    }
    async function apply(w: Work) {
        // Ends when the user leaves the rule or the page. A question about it never opens over something else.
        const signal = question.next();
        let rule = content(w) !== w.saved || !w.rule ? await save(w) : w.rule;
        const sent = w.saved;
        if (rule.problems.some(p => !p.warning)) {
            if (!onScreen(w)) app.say("‘" + w.name + "’ 자동화는 고칠 문제가 있어 적용하지 않았습니다.");
            else if (!refused(w)) ports.showProblems(w,rule.problems,free(w));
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
        // Shown last, because the new buttons would have to wait while this one still works.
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
        if (onScreen(w)) ports.started(run,free(w));
        else app.say("‘" + w.name + "’ 자동화를 직접 시작했습니다. 전체 기록에서 볼 수 있습니다.");
    }
    async function remove(w: Work, rule: RuleDetail) {
        const sure = await app.confirm({title:"자동화 삭제",text:"새 이벤트를 받지 않습니다. 이미 시작한 실행과 기록은 남습니다.",action:"삭제",danger:true});
        if (!sure) return;
        await app.request("automationDelete",{rule:rule.id});
        await ports.removed(w,rule.id);
    }
    async function enable(w: Work, rule: RuleDetail) {
        try {
            const next = await app.request<RuleDetail>("automationEnable",{rule:rule.id,enabled:!rule.enabled});
            Object.assign(rule,{enabled:next.enabled,revision:next.revision});
            await list();
        } finally {
            // Also after a refusal: the switch shows what is true.
            if (onScreen(w)) head.draw(true);
        }
    }
    async function renew(w: Work, {id,webhook}: RuleDetail) {
        const sure = !webhook!.ready
            || await app.confirm({title:"비밀 값 다시 만들기",text:"지금 쓰는 비밀 값은 바로 무효가 됩니다.",action:"다시 만들기",danger:true});
        if (!sure) return;
        const {url,secret} = await app.request<{url: string; secret: string}>("automationWebhook",{rule:id});
        // Whoever gets the new secret gets the new address with it. The server sees it the same way.
        w.rule!.webhook = {url,ready:true};
        w.secret = {text:secret,shown:false};
        ports.renewed(w);
    }
    async function moved(w: Work, {id}: RuleDetail) {
        w.rule!.webhook = (await app.request<RuleDetail>("automationWebhookMoved",{rule:id})).webhook;
        ports.moved(w);
    }
    /** With a complete draft only. */
    const whole = (act: (w: Work) => Promise<unknown>) => (w: Work) => once(w,async () => {
        if (!refused(w)) await act(w);
    });
    return {
        refused,
        /** Ends when it is known of every Work whether it is this rule. */
        async known(rule: string) {
            const possible = [...creating].filter(({others}) => !others.includes(rule));
            await Promise.allSettled(possible.map(({done}) => done));
        },
        /** Ends with everything that still changes this rule. */
        async settled(rule: string) {
            await Promise.all([...running].filter(([w]) => w.rule?.id === rule).map(([,{done}]) => done));
        },
        save:whole(save),
        apply:whole(apply),
        start:(w: Work, rule: RuleDetail) => once(w,() => start(w,rule)),
        remove:(w: Work, rule: RuleDetail) => once(w,() => remove(w,rule)),
        enable:(w: Work, rule: RuleDetail) => once(w,() => enable(w,rule)),
        renew:(w: Work) => once(w,() => renew(w,w.rule!)),
        moved:(w: Work) => once(w,() => moved(w,w.rule!)),
    };
}
