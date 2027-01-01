import { allSteps } from "../../src/automation/domain/rule.js";
import type { questions } from "../accounts/parts/question";
import { createIntents, mayBeDone } from "../app/change";
import { RequestError, type App, type Send } from "../app/contract";
import { clipText } from "../app/text";
import type { workHead } from "./head";
import { startedFrom, type Json, type Problem, type RuleDetail } from "./model";
import { reviewing, sending } from "./review";
import { content, example, found, renamed, snapshot, unreadIn, type Asked, type Snapshot, type Work } from "./work";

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
    /** What is on screen is no longer what the server has. `incoming`: full rule already returned by the server for `work`. */
    replaced(rule: string, incoming?: {work: Work; rule: RuleDetail}): void;
    /** The server knows that the sender has the new address. */
    moved(w: Work): void;
    removed(w: Work, rule: string, send: Send): Promise<void>;
    list(send: Send): Promise<void>;
    refresh(): Promise<void>;
    failed(error: unknown, actions?: Parameters<App["failed"]>[1]): void;
}
/** How a request ended: for a user who looks at something else by then, and what to say if they are still here. */
interface End { there: string; here?: string }
/** Whether the server may have done it all the same. */
const uncertain = (error: unknown) => mayBeDone(error) || error instanceof RequestError && error.code === "offline";

/** What changes a rule on the server. The request, its lock and its answer belong to the Work that asked, whatever is open by then. */
export function ruleActions(ports: ActionPorts) {
    const {app,head,question,onScreen,stored,list,refresh,failed} = ports, starts = createIntents();
    /** The one request of each Work that runs now, and what the user had done until then. `quiet`: CCC saves by itself. */
    const running = new Map<Work,{done: Promise<void>; used: number; quiet: boolean}>();
    /** Works with a click that waits for the end of such a save. */
    const waiting = new Set<Work>();
    /** Rules that are being created. Until the answer nobody knows which one of the list it is. It is none of `others`. */
    const creating = new Set<{others: string[]; done: Promise<unknown>}>();
    /** What was changed while a request ran is saved after it: all of it, or the name alone. */
    const later = new Map<Work,"all" | "name">();
    const free = (w: Work) => onScreen(w) && running.get(w)?.used === ports.used();

    /** One click, one request. While an earlier one about this Work runs, the user hears that this click did nothing.
     *  Of a save that nobody pressed they know nothing, so the first click after it waits for its end and counts. */
    async function once(w: Work, act: (send: Send) => Promise<End | undefined>, quiet: false | "all" | "name" = false) {
        const used = ports.used();
        if (running.get(w)?.quiet && !waiting.has(w)) {
            waiting.add(w);
            // What was changed during the save is saved right after it.
            for (let now = running.get(w); now; now = running.get(w)) await now.done;
            waiting.delete(w);
        }
        if (running.has(w)) {
            // A switch may show already what was not done.
            head.draw(true);
            head.wait(true);
            return;
        }
        let end!: () => void;
        running.set(w,{done:new Promise<void>(done => { end = done; }),used,quiet:!!quiet});
        // Whoever has just left the name may be pressing something, so nothing moves away above it.
        if (quiet !== "name") head.tell();
        try {
            const {value,told} = await app.change({about:"‘" + w.name + "’ 자동화",shown:() => onScreen(w),done:end => end?.there,run:act});
            if (!told && value?.here) app.say(value.here);
        }
        catch (error) {
            const problems = error instanceof RequestError ? (error.details as {problems?: Problem[]} | undefined)?.problems : undefined;
            if (problems) ports.showProblems(w,problems,free(w));
            // Of what CCC saves by itself there is no button to press again.
            failed(error,{check:refresh,...(quiet ? {again:() => { if (onScreen(w)) void (quiet === "name" ? rename(w) : keep(w)); }} : {})});
        } finally {
            running.delete(w);
            end();
            if (onScreen(w)) head.wait(false);
            // Whoever left it has decided about the rest.
            const rest = later.get(w);
            later.delete(w);
            if (rest && onScreen(w) && content(w) !== w.saved) void (rest === "all" ? keep(w) : rename(w));
        }
    }
    /** Nothing is saved or tried without all that was typed. */
    function refused(w: Work) {
        const reason = unreadIn(w);
        head.tell(reason);
        return !!reason;
    }
    /** After a lost answer the server may have the rule already, as it was asked for then and not as it is now. */
    async function create(w: Work, {value,text}: Asked, send: Send) {
        try {
            const rule = await w.creating.run("",requestId => send<RuleDetail>("automationCreate",{requestId,...value}));
            w.asked = undefined;
            stored(w,rule,text);
            return {rule,text};
        } catch (error) {
            if (!uncertain(error)) w.asked = undefined;
            throw error;
        }
    }
    async function save(w: Work, send: Send, base = w.rule) {
        const now = snapshot(w);
        let rule = base, has: string | undefined;
        if (!rule) {
            const asked = w.asked ??= {...now,others:ports.listed()};
            const made = {others:asked.others,done:create(w,asked,send)};
            creating.add(made);
            try { ({rule,text:has} = await made.done); }
            finally { creating.delete(made); }
        }
        if (has !== now.text) {
            const prev = w.sent;
            w.sent = now.text;
            try { rule = await send<RuleDetail>("automationSave",{rule:rule.id,revision:rule.revision,...now.value}); }
            catch (error) { if (!uncertain(error)) w.sent = prev; throw error; }
            stored(w,rule,now.text);
        }
        await list(send);
        return rule;
    }
    /** `on`: it starts by itself from now on. Otherwise the version is only ready for a start by hand. */
    async function applied(w: Work, send: Send, on: boolean): Promise<End | {rule: RuleDetail} | undefined> {
        // Ends when the user leaves the rule or the page. A question about it never opens over something else.
        const signal = question.next();
        let rule = content(w) !== w.saved || !w.rule ? await save(w,send) : w.rule;
        const sent = w.saved;
        if (rule.problems.some(p => !p.warning)) {
            if (onScreen(w) && !refused(w)) ports.showProblems(w,rule.problems,free(w));
            return {there:"고칠 문제가 있어 적용하지 않았습니다."};
        }
        // The settings of a plugin may have changed since the form was opened.
        const latest = await send<RuleDetail>("automationRead",{rule:rule.id});
        if (latest.revision === rule.revision) rule = latest;
        for (const {step,sent:values,hash} of rule.unread) {
            const code = () => allSteps(rule.definition!).find(s => s.id === step)!;
            const agreed = await (values ? sending(w.name,values,signal) : reviewing(w.name,code(),signal));
            if (signal.aborted) {
                const text = "적용하지 않았습니다. 이 자동화를 열고 다시 적용하면 검토할 내용을 보여줍니다.";
                return {there:text,here:text};
            }
            if (!agreed) return undefined;
            rule = await send<RuleDetail>("automationReview",{rule:rule.id,hashes:[hash]});
        }
        const {id,revision} = rule, next = await send<RuleDetail>("automationActivate",{rule:id,revision,...(on ? {} : {enabled:false})});
        // Shown last, because the new buttons would have to wait while this one still works.
        try { await list(send); }
        finally { stored(w,next,sent); }
        return {rule:next};
    }
    async function apply(w: Work, send: Send): Promise<End | undefined> {
        const end = await applied(w,send,true);
        return end && "rule" in end ? {there:"적용하고 켰습니다.",here:"적용하고 켰습니다."} : end;
    }
    /** Runs what is on screen once. A rule that is off stays off. */
    async function attempt(w: Work, send: Send): Promise<End | undefined> {
        const fresh = w.rule?.active && !w.rule.draft && content(w) === w.saved ? {rule:w.rule} : await applied(w,send,!!w.rule?.enabled);
        return fresh && "rule" in fresh ? start(w,fresh.rule,send) : fresh;
    }
    async function start(w: Work, rule: RuleDetail, send: Send): Promise<End | undefined> {
        const from = startedFrom(w.draft);
        // An example of the user says it.
        if (from && w.sample === undefined) {
            head.tell(from === "issue" ? "이 자동화는 홈의 이슈 목록에서 시작 버튼을 눌러 실행합니다. 여기서는 어떤 이슈인지 알 수 없어 실행하지 않았습니다."
                : "이 자동화는 홈의 앱에서 실행합니다. 여기서는 입력한 내용이 없어 실행하지 않았습니다.",{label:"홈 열기",run:() => app.open("home")});
            return undefined;
        }
        const event = example(w);
        let input: Json;
        try { input = JSON.parse(event) as Json; }
        catch { head.tell("미리보기의 예시 이벤트 내용이 올바른 JSON이 아닙니다."); return undefined; }
        // A time says nothing to the user. An example of an event does, because the blocks work with it.
        const plain = JSON.stringify(input) === "{}" || w.sample === undefined && w.draft.trigger.type === "schedule";
        const text = "연습이 아니라 실제로 실행합니다." + (plain ? "" : "\n\n시작할 때 받은 것으로 칠 예시 내용:\n" + clipText(event,2000));
        const sure = await app.confirm({title:"지금 한 번 실행할까요?",text,action:"실행",signal:question.next()});
        if (!sure) return undefined;
        const place = rule.needsProject ? {project:w.startIn} : {};
        const asked = {rule:rule.id,input,...place,...(rule.enabled ? {} : {off:true})};
        const {run} = await starts(rule.id).run(asked,requestId => send<{run: string}>("automationStart",{...asked,requestId}));
        if (onScreen(w)) ports.started(run,free(w));
        return {there:"직접 시작했습니다. 전체 기록에서 볼 수 있습니다."};
    }
    async function remove(w: Work, rule: RuleDetail, send: Send): Promise<End | undefined> {
        const sure = await app.confirm({title:"자동화 삭제",text:"새 이벤트를 받지 않습니다. 이미 시작한 실행과 기록은 남습니다.",action:"삭제",danger:true,signal:question.next()});
        if (!sure) return undefined;
        await send("automationDelete",{rule:rule.id});
        await ports.removed(w,rule.id,send);
        return {there:"삭제했습니다."};
    }
    /** `on` is what the user wants. The state that they saw may be out of date by now. */
    async function enable(w: Work, rule: RuleDetail, send: Send, on: boolean): Promise<End> {
        let state: ReturnType<typeof found> | undefined, replacedWith: RuleDetail | undefined;
        try {
            const next = await send<RuleDetail>("automationEnable",{rule:rule.id,enabled:on});
            if (w.rule) {
                state = found(w,next);
                if (state === "newer") replacedWith = next;
                if (state === "newer" || state === "both") w.rule = {...w.rule,enabled:next.enabled};
            }
            await list(send);
            return {there:next.enabled ? "켰습니다." : "껐습니다."};
        } finally {
            // Also after a refusal: the switch shows what is true.
            if (onScreen(w)) {
                if (state === "newer" && replacedWith) ports.replaced(rule.id,{work:w,rule:replacedWith});
                else head.draw(true);
            }
        }
    }
    async function renew(w: Work, {id,webhook}: RuleDetail, send: Send) {
        const sure = !webhook!.ready
            || await app.confirm({title:"비밀 값 다시 만들기",text:"지금 쓰는 비밀 값은 바로 무효가 됩니다.",action:"다시 만들기",danger:true,signal:question.next()});
        if (!sure) return undefined;
        const {url,secret} = await send<{url: string; secret: string}>("automationWebhook",{rule:id});
        // Whoever gets the new secret gets the new address with it. The server sees it the same way.
        w.rule!.webhook = {url,ready:true};
        w.secret = {text:secret,shown:false};
        // Tells by itself if nobody sees the secret.
        ports.renewed(w);
        return undefined;
    }
    async function moved(w: Work, {id}: RuleDetail, send: Send): Promise<End> {
        w.rule!.webhook = (await send<RuleDetail>("automationWebhookMoved",{rule:id})).webhook;
        ports.moved(w);
        return {there:"새 주소로 바꾼 것을 기록했습니다."};
    }
    /** Back to what the rule was before an agent changed it. */
    async function undo(w: Work, {id,revision}: RuleDetail, send: Send): Promise<End> {
        await send("automationUndo",{rule:id,revision});
        await list(send);
        if (onScreen(w)) ports.replaced(id);
        return {there:"되돌렸습니다.",here:"되돌렸습니다."};
    }
    /** Saves by itself what the user did. Nobody pressed anything, so nobody is told to press again. */
    const keep = (w: Work) => {
        // While somebody else's version waits, the user says first whose is kept.
        if (w.theirs || w.gone) return undefined;
        return running.has(w) ? void later.set(w,"all") : keeping(w);
    };
    /** The name goes alone, because the user may be in the middle of something else. A rule that was never saved has nothing to rename. */
    function rename(w: Work) {
        if (w.theirs || w.gone || !w.name.trim()) return undefined;
        if (running.has(w)) { if (!later.has(w)) later.set(w,"name"); return undefined; }
        const {rule,name} = w, next = rule && renamed(w);
        if (!rule || !next || next === w.saved) return undefined;
        return once(w,async send => {
            const prev = w.sent;
            w.sent = next;
            let saved: RuleDetail;
            try { saved = await send<RuleDetail>("automationRename",{rule:rule.id,revision:rule.revision,name}); }
            catch (error) { if (!uncertain(error)) w.sent = prev; throw error; }
            stored(w,saved,next);
            await list(send);
            return {there:"저장했습니다."};
        },"name");
    }
    /** Ends with what CCC saves by itself for this Work now. */
    async function kept(w: Work) { for (let now = running.get(w); now?.quiet; now = running.get(w)) await now.done; }
    /** With a complete draft only. */
    const whole = (act: (w: Work, send: Send) => Promise<End | undefined>, quiet: false | "all" = false) => (w: Work) => once(w,async send => refused(w) ? undefined : act(w,send),quiet);
    const stores = async (w: Work, send: Send, base?: RuleDetail) => {
        await save(w,send,base);
        return {there:"저장했습니다."};
    };
    const keeping = whole(stores,"all");
    /** The rule as it is when the click gets its turn. */
    const current = (act: (w: Work, rule: RuleDetail, send: Send) => Promise<End | undefined>) => (w: Work, rule: RuleDetail) => once(w,send => act(w,w.rule ?? rule,send));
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
        /** A request about it runs. */
        busy:(w: Work) => running.has(w),
        keep,kept,rename,save:(w: Work, base?: RuleDetail) => once(w,async send => refused(w) ? undefined : stores(w,send,base)),
        apply:whole(apply),
        attempt:whole(attempt),
        start:current(start),remove:current(remove),undo:current(undo),
        enable:(w: Work, rule: RuleDetail, on: boolean) => once(w,send => enable(w,w.rule ?? rule,send,on)),
        renew:(w: Work) => once(w,send => renew(w,w.rule!,send)),
        moved:(w: Work) => once(w,send => moved(w,w.rule!,send)),
    };
}
