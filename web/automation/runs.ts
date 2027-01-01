import { kindOf } from "../../src/failure/domain/index.js";
import { accountsNext } from "../accounts/parts/blocked";
import { RequestError, type App } from "../app/contract";
import { explain, register } from "../app/errors";
import { badge, button, details, empty, h, input, notice, section, setButton, timeText, type ButtonOptions, type Child, type Tone } from "../ui";
import { unsendable } from "../ui/atoms/input";
import type { Activity, RunDetail, RunSummary } from "./model";
import { runBadge, runRow } from "./parts/run";

export interface RunPorts {
    app: App;
    title(operation: string): string;
    startedBy(event: string): string;
    /** One request that changes the run, and the new state afterwards. */
    act(action: string, params?: object): Promise<unknown>;
    leave(): void;
    /** Answers that are written but not sent, by run and wait. They survive a new drawing. */
    replies: Map<string,string>;
    ask?(): AbortSignal;
}
type Shown = RunDetail["steps"][number];

// The message of this failure comes from the program of the user. All others are sentences of CCC.
register("automation",{code:"TypeScript 코드가 오류로 끝났습니다. 받은 오류를 보고 코드를 고치세요."});

const about = ({subject}: Pick<RunSummary,"subject">) => subject ? [subject.key,subject.title].filter(Boolean).join(" ") : "";
/** With seconds, for the record of what happened. */
const exactly = (at: number) => new Date(at).toLocaleString("ko-KR",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit"});
/** A value as it is, with its name. */
export const raw = (label: string, value: unknown) => h("div",{class:"auto-raw"},h("small",{class:"ui-quiet"},label),
    h("pre",{tabIndex:0},typeof value === "string" ? value : JSON.stringify(value,null,2)));

/** What the run is about comes first. The content of the event is in the detail. */
export const runList = (runs: RunSummary[], named: boolean, startedBy: RunPorts["startedBy"], open: (id: string) => void) => {
    const line = (r: RunSummary) => {
        const made = runRow({title:[named && r.name,about(r) || startedBy(r.event.type)].filter(Boolean).join(" · "),
            status:r.status,wait:r.wait,at:r.createdAt,open:() => open(r.id)});
        made.querySelector("button")!.dataset.key = "run " + r.id;
        return made;
    };
    return runs.length ? h("div",{class:"auto-runs"},...runs.map(line)) : empty("실행 기록이 없습니다.");
};

function stateOf(a: Activity | undefined, ended: boolean) {
    if (!a) return badge("실행 전");
    if (a.state === "waiting" && ended) return badge("끝내지 않음");
    if (a.state === "waiting") return runBadge({status:a.wait!.reason,wait:a.wait});
    const done = {executed:"완료",reconciled:"완료 · 이전 결과 확인",confirmed:"완료 · 사용자가 확인"}[a.how ?? "executed"];
    const [text,tone]: [string,Tone] = {
        started:ended ? ["결과 확인 안 됨","wait"] : ["실행 중","good"],ready:["실행 대기","off"],done:[done,"good"],failed:["실패","bad"],skipped:["건너뜀","off"],
    }[a.state] as [string,Tone];
    return badge(text,tone);
}
const attempt = (t: Activity["attempts"][number]) => {
    const result = t.result ? {finished:"완료",failed:"실패",waiting:"대기"}[t.result] : "결과 없음";
    return `${exactly(t.at)}${t.endedAt ? " – " + exactly(t.endedAt) : ""} ${result} ${t.message ?? ""}`;
};

export function runDetail(r: RunDetail, {app,title,startedBy,act,leave,replies,ask}: RunPorts) {
    let main = !r.endedAt;
    /** Only the first thing that the run needs is the main one. */
    const first = (): ButtonOptions => { const kind = main ? "main" : "plain"; main = false; return {kind}; };

    async function cancel() {
        const sure = await app.confirm({title:"이 실행을 취소할까요?",action:"실행 취소",keep:"계속 실행",danger:true,
            text:"다음 단계를 실행하지 않고, 맡긴 작업이 아직 진행 중이면 끝냅니다. 이미 연 터미널 세션과 외부 작업은 그대로 남습니다.",...(ask ? {signal:ask()} : {})});
        if (sure) await act("automationCancel");
    }
    function answers(wait: NonNullable<Activity["wait"]>): Child[] {
        const key = r.id + " " + wait.id, reply = replies.get(key) ?? "", missing = "답변을 입력하세요.";
        const choices = (wait.choices ?? []).map(c => button(c.label,() => act("automationAnswer",{wait:wait.id,choice:c.id}),{data:{key:`${r.id} ${wait.id} ${c.id}`}}));
        if (wait.reason !== "answer" || wait.fixed) return [h("div",{class:"ui-actions"},...choices)];
        async function answer() {
            await act("automationAnswer",{wait:wait.id,text:replies.get(key) ?? ""});
        }
        const send = button("답변 보내기",answer,{...first(),blocked:unsendable(reply,8192,missing),data:{key:key + " send"}});
        const text = input({label:"답변",value:reply,placeholder:wait.choices?.length ? "직접 쓰기" : "답변",oninput(v) {
            if (v) replies.set(key,v); else replies.delete(key);
            setButton(send,{blocked:unsendable(v,8192,missing)});
        }});
        text.dataset.key = key;
        text.addEventListener("keydown",event => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) send.click(); });
        return [choices.length > 0 && h("div",{class:"ui-actions"},...choices),h("div",{class:"ui-actions auto-reply"},text,send)];
    }
    /** What the user can do about it, and a way not to wait for the next look. */
    function waysOn({reason,cause,account}: NonNullable<Activity["wait"]>): Child {
        const looks = reason === "limit" && r.status !== "paused" && button("지금 다시 확인",() => act("automationLook"));
        const place = account ? button(accountsNext.label,() => app.open(accountsNext.panel))
            : cause === "container" && button("실행 환경 열기",() => app.open("environments",r.project ? {project:r.project} : {}));
        return (place || looks) && h("div",{class:"ui-actions"},place,looks);
    }
    /** The failure was stored with the run, in the words of its time. */
    function failure(stepId: string, {error}: Activity, lost: unknown): Child[] {
        if (!error) return [];
        const {code,message:original,details:more} = error;
        // The program of the user may speak Korean too, and must not be taken for CCC.
        const program = code === "code", failed = {kind:kindOf(code) ?? "outside",action:"automationRun",...(r.project ? {about:{project:r.project}} : {}),original:program ? "" : original} as const;
        const words = explain(new RequestError(code,"",more,failed)), next = words?.next;
        const shown = words && (program ? {...words,title:"TypeScript 코드 오류"} : words);
        // What a program or a plugin said itself is not in the words of CCC, and the user may need it.
        const foreign = original && (program || !shown?.text.includes(original)), given = more !== undefined && lost === undefined;
        const detail = (foreign || given) ? details("자세한 내용",[foreign && raw("받은 오류",original),given && raw("내용",more)],!!foreign) : undefined;
        if (detail) detail.dataset.key = "error " + stepId;
        return [shown && notice(shown,next && {next:{label:next.label,run:() => app.open(next.panel,next.scope)}}),detail];
    }
    function step(s: Shown) {
        const a = s.activity, nested = s.id.includes("/"), content: Child[] = [];
        if (a && a.state !== "skipped") {
            const lost = (a.error?.details as {session?: unknown} | undefined)?.session;
            // A step such as the start of an issue may choose the project itself. A step that waits or failed may name its session too.
            const out = (a.output ?? {}) as Record<string,unknown>;
            const session = out.session ?? a.session ?? lost, project = out.project ?? r.project, {answer,untrusted} = out;
            // Nothing goes on in a run that has ended, whatever it waited for.
            const wait = r.endedAt ? undefined : a.wait, targets = a.target ? [a.target] : a.targets ?? [];
            content.push(
                ...failure(s.id,a,lost),
                a.note && h("p",{class:"ui-quiet"},a.note),
                wait?.question && h("p",{class:"auto-question"},wait.question),
                !!wait?.until && h("p",{class:"ui-quiet"},"다시 확인: " + timeText(wait.until)),
                wait && waysOn(wait),
                ...(wait && ["answer","approval","unconfirmed"].includes(wait.reason) ? answers(wait) : []),
                untrusted === true && typeof answer === "string" && raw("에이전트의 답변 · CCC가 확인하지 않은 글입니다",answer),
            );
            const again = a.state === "failed" && !r.endedAt && button("이 단계부터 다시 실행",() => act("automationRetry",{step:s.id,group:a.group}),{...first(),data:{key:`${r.id} ${s.id} ${a.group} retry`}});
            const place = typeof session === "string" && session && typeof project === "string"
                && button("세션 열기",() => app.select({project,session}));
            if (again || place) content.push(h("div",{class:"ui-actions"},again,place));
            const record = details(`기록 · 시도 ${a.attempts.length}회`,[
                ...targets.map(t => h("p",{class:"ui-quiet"},`대상 ${t.branch ?? ""} ${t.head ?? "커밋 확인 안 됨"} · 작업 폴더 ${t.checkout}`)),
                raw("단계 ID",s.id),raw("입력",a.input),a.output !== undefined && raw("결과",a.output),raw("요청 ID",a.requestId),raw("시도",a.attempts.map(attempt).join("\n")),
            ]);
            record.dataset.key = s.id;
            // The number of attempts grows.
            record.querySelector("summary")!.dataset.key = "record";
            content.push(record);
        }
        const made = section(s.title || title(s.type),content,{actions:[stateOf(a,!!r.endedAt)]});
        made.dataset.step = s.id;
        made.classList.add("auto-card",...(nested ? ["auto-nested"] : []));
        return made;
    }

    const go = r.status === "paused" ? button("계속",() => act("automationResume"),first()) : button("일시정지",() => act("automationPause"));
    const cancelling = button("실행 취소",cancel);
    cancelling.classList.add("auto-end");
    const origin = details("이벤트 내용과 실행 ID",[raw("이벤트 내용",r.event.data),raw("실행 ID",r.id)]);
    origin.dataset.key = "event";
    return [
        h("div",{class:"auto-bar"},button("← 목록",leave,{kind:"quiet"}),h("h3",{},[r.name,about(r)].filter(Boolean).join(" · ")),runBadge(r)),
        h("p",{class:"ui-quiet"},`${startedBy(r.event.type)} · ${timeText(r.createdAt)}${r.endedAt ? " – " + timeText(r.endedAt) : ""} · 적용한 버전 ${r.version}`),
        r.message && h("p",{},r.message),
        !r.endedAt && h("div",{class:"auto-bar"},go,cancelling),
        ...r.steps.map(step),
        origin,
    ];
}
