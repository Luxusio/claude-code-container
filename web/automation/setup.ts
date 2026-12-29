import type { Intent } from "../app/change";
import { RequestError, type App } from "../app/contract";
import { explain, register } from "../app/errors";
import { button, h, notice, select, working, type Child } from "../ui";
import { keepPlace } from "./focus";

const elsewhere = " Docker 없이 쓰려면 실행 환경에서 ‘이 컴퓨터’를 고르세요.";
register("automationSetup",{"engine-unavailable":"Docker가 꺼져 있거나 응답하지 않습니다. Docker를 실행한 뒤 다시 시도하세요." + elsewhere,"engine-missing":"Docker가 설치되어 있지 않습니다. Docker를 설치하고 실행한 뒤 다시 시도하세요." + elsewhere});

export interface Asked { text: string; /** Unknown if the sentence names none and there are several. */ project?: string; /** Offered first when the user has to say which one. */ likely?: string; runtime: "claude" | "codex" }
interface State { state?: "running" | "completed" | "failed" | "cancelled" | "unknown"; waiting?: boolean; answer?: string; reason?: string; rule?: string }
export interface SetupPorts {
    app: App;
    /** Outlives this view, so that the same sentence stays the same request when the user comes back to it. */
    starting: Intent;
    projects: {id: string; name: string}[];
    /** The agent has set up this rule and is done. */
    made(rule: string): void;
    /** Goes back to the question, with what the user wrote. */
    again(text: string): void;
    /** Leads to the other automations. The agent goes on. */
    back(): void;
    /** Makes a first version without an agent. */
    alone(text: string, project?: string): void;
    /** Draws for a late answer once the user presses nothing. */
    calm(draw: () => void): void;
}
/** An agent sets up what the user asked for in one sentence. It works in an ordinary session, so leaving this view ends nothing. */
export function setupView({text,project,likely,runtime}: Asked, {app,starting,projects,made,again,back,alone,calm}: SetupPorts) {
    const title = h("h2"), body = h("div",{attrs:{role:"status"}});
    let session: string | undefined, picked: string | undefined, gone = false, reading = false, stale = false, startingNow = false, shown = "";
    const seeSession = () => session !== undefined && button("세션 보기",() => app.select({project,session}));
    const offers = () => h("div",{class:"auto-actions"},button("문장 고치기",() => again(text)),button("AI 없이 만들기",() => alone(text,picked),{kind:"quiet"}),seeSession());
    function put(name: string, ...content: Child[]) {
        const back = keepPlace(body,() => title);
        title.textContent = name;
        body.replaceChildren(...content.filter((c): c is Node => c instanceof Node));
        shown = "";
        back();
    }
    /** Only the user knows it, and one answer is enough. */
    function ask() {
        const chosen = select(projects.map(p => ({value:p.id,label:p.name})),{label:"프로젝트",...(likely ? {value:likely} : {})});
        put("새 자동화",h("p",{},"어느 프로젝트의 일인가요?"),h("div",{class:"auto-actions"},chosen,button("계속",() => { project = picked = chosen.value; return start(); },{kind:"main"}),
            button("문장 고치기",() => again(text),{kind:"quiet"})));
    }
    function draw(s: State) {
        const next = JSON.stringify([s,session]);
        // Most of what happens meanwhile changes nothing here.
        if (gone || next === shown) return;
        if (s.state === "running" || s.state === undefined) put("자동화를 만들고 있습니다",s.waiting
            ? notice({kind:"input",text:"AI가 확인을 기다립니다. 세션에서 답하면 이어서 만듭니다."}) : working("AI가 자동화를 만들고 지난 일로 시험하고 있습니다. 다른 화면을 봐도 계속합니다."),
        h("div",{class:"auto-actions"},seeSession()));
        else put("새 자동화",notice({kind:"state",title:"자동화를 만들지 않았습니다",text:s.answer ?? s.reason ?? "AI가 결과를 알리지 않고 끝났습니다."}),offers());
        shown = next;
    }
    async function look() {
        if (session === undefined || gone) return;
        if (reading) { stale = true; return; }
        reading = true;
        try {
            do {
                stale = false;
                const s = await app.request<State>("automationSetupState",{project,session});
                if (gone) return;
                if (s.rule && s.state !== "running") { const id = s.rule; return calm(() => { if (gone) return; dispose(); made(id); }); }
                calm(() => draw(s));
            } while (stale);
        } catch (error) { if (!gone) app.failed(error,{check:look}); }
        finally { reading = false; }
    }
    async function start() {
        if (startingNow || gone) return;
        startingNow = true;
        draw({});
        try {
            const {value} = await app.change({about:"새 자동화",shown:() => !gone,done:() => "AI가 만들고 있습니다. 끝나면 자동화 목록에 나타납니다.",
                run:send => starting.run({project,text,runtime},requestId => send<{session: string}>("automationSetup",{requestId,project,text,runtime}))});
            ({session} = value);
            draw({});
            await look();
        } catch (error) {
            if (gone) return;
            // They have just said no, so that is no failure.
            const declined = error instanceof RequestError && error.code === "trust-needed";
            // Asked for again, the server answers with the session that it may have started already.
            if (starting.open()) return put("새 자동화",notice({kind:"unsure",text:"AI를 시작했는지 확인하지 못했습니다. 다시 확인하면 이미 시작한 세션을 이어서 보여 줍니다."},{next:{label:"다시 확인",run:start}}),offers());
            const told = declined ? undefined : explain(error), next = told?.next;
            // The reason and the way on stand where the user looks.
            put("새 자동화",notice(told ?? {kind:"state",text:declined ? "이 프로젝트에서 자동화를 허용하지 않아 AI를 시작하지 않았습니다." : "AI 세션을 시작하지 못했습니다."},
                {again:start,next:next && {label:next.label,run:() => app.open(next.panel,next.scope)}}),offers());
        } finally { startingNow = false; }
    }
    const stop = app.onEvents(["delegate.changed","session.ended","automation.rules","inbox.changed"],() => { void look(); });
    function dispose() { gone = true; stop(); }
    if (project !== undefined) void start();
    else if (projects.length) ask();
    else put("새 자동화",notice({kind:"state",text:"먼저 프로젝트를 추가하세요. 자동화는 프로젝트 안에서 일합니다."}),offers());
    return {root:h("div",{class:"auto-start"},button("← 자동화 목록",back,{kind:"quiet"}),title,h("blockquote",{class:"auto-said"},text),body),
        draw() { /* It reads its own state. */ },dirty:() => false,dispose};
}
