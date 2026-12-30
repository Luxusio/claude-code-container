import { createIntents } from "../app/change";
import { RequestError, type App, type Scope } from "../app/contract";
import { failure } from "../app/failure";
import { load, page } from "../app/page";
import { repairable, repairLabel, repairs } from "../environments/repair";
import type { Review } from "../environments/end";
import { phases, problems, whyFailed } from "../environments/words";
import { checking, containerOf, startButton, unusable, type Container, type Place, type Ready } from "./place";
import { button, details, h, leaveDialog, restFocus } from "../ui";
import { undecided } from "./start";
import "./create.css";

interface Preparation { id: string; action: string; state: string; phase: string; code?: string; message?: string }
const working: Record<string,string> = {prepare:"컨테이너를 준비하는 중입니다.",stop:"컨테이너를 중지하는 중입니다.",replace:"컨테이너를 교체하는 중입니다."};
/** Why a start does not go on, if the state below the choice says it already. */
export const said = new Error("The state of the container says why.");

/** Tells whether a session could start in Docker now, and prepares the container on the way to a start.
 *  `name` is the project, `target` the container, `place` leads to it with only what the user chose.
 *  `local` chooses the way that needs nothing, where there is one. The start itself checks again. */
export function createContainer(app: App, name: string, target: () => {project: string; checkout?: string; profile: string}, place: () => Scope,
    tell: {changed(state: Container): void; local?(): void; /** What follows on the preparation, for a place that is no dialog. */ after?: string}) {
    const text = h("span",{tabIndex:-1,attrs:{role:"status"}}), trouble = h("div",{class:"ui-stack"}), actions = h("div",{class:"ui-actions"});
    const root = h("div",{class:"container-state",hidden:true},text,trouble,actions);
    let state: Container = checking;
    let asking: AbortController | undefined;
    let shown = "", offered = "", turn = 0, ended = false, timer: ReturnType<typeof setTimeout> | undefined;
    /** One of each container. The answer about one says nothing about the wish for another. */
    const wishes = createIntents();
    /** A start that waits for the next state that lasts. */
    let waiting: {done(): void; failed(error: Error): void} | undefined;

    const offer = (label: string, action: string, run: (event: MouseEvent) => void) => button(label,run,{data:{action}});
    const instead = () => tell.local ? [offer("이 컴퓨터에서 실행","local",tell.local)] : [];
    const settings = ({currentTarget}: MouseEvent) => { if (leaveDialog(currentTarget as Element)) app.open("environments",place()); };
    function show(next: Container, ...offers: HTMLElement[]) {
        state = next;
        if (text.textContent !== next.text) text.textContent = next.text;
        trouble.replaceChildren(next.trouble ?? "");
        // While the progress is read again, a button stays the same one under the pointer.
        const labels = offers.map(o => o.textContent).join(), at = document.activeElement, held = actions.contains(at) ? (at as HTMLElement).dataset.action : undefined;
        if (labels !== offered) {
            offered = labels;
            actions.replaceChildren(...offers);
            if (held !== undefined) restFocus(offers.find(o => o.dataset.action === held) ?? text);
        }
        if (next.state !== "checking" && next.state !== "working") {
            waiting?.done();
            waiting = undefined;
        }
        tell.changed(next);
    }
    const repair = repairs(app);
    /** The same question as in the execution environments. The choices of the new session stay behind it. */
    async function replace() {
        if (ended) return;
        asking?.abort();
        const at = target(), mine = turn, {signal} = asking = new AbortController(), review = () => app.request<Review>("environmentReview",{...at,purpose:"replace"},signal);
        try {
            const [{confirmEnd,named},shown] = await Promise.all([load(() => import("../environments/end")),review()]);
            if (ended || mine !== turn || signal.aborted) return;
            const about = named(name,at.profile);
            // Not awaited: the button that opened the question is not busy while the user reads.
            void confirmEnd(app,{signal,purpose:"replace",name:about,shown,look:review,check:() => Promise.resolve(look()),
                send:consent => app.change({about:about + " 컨테이너",of:{project:at.project},shown:() => !ended && mine === turn && !signal.aborted,done:() => "교체를 시작했습니다.",
                    run:send => send("environmentReplace",{...at,...consent})})}).then(agreed => { if (agreed && !ended && mine === turn && !signal.aborted) follow(); });
        } catch (error) {
            if (ended || mine !== turn || signal.aborted) return;
            refuse(refusal(error));
        }
    }
    /** Without Docker itself there is nothing to do in the execution environments, but an agent may get it to work. */
    function refuse(next: Container, engine?: string) {
        const environments = engine === undefined ? [offer("실행 환경 열기","environments",settings)] : !repairable(engine) ? []
            : [offer(repairLabel,"repair",({currentTarget}) => { if (leaveDialog(currentTarget as Element)) { const at = target(); void repair(at.project,at.checkout); } })];
        show(next,offer("다시 확인","check",() => { look(true); }),...environments,...instead());
    }
    /** The container is of an earlier version or has other settings. Only the user may replace it. */
    const outdated = (next: Container) => { show(next,offer("컨테이너 교체","replace",() => replace()),
        offer("다시 확인","check",() => { look(true); }),...instead()); };
    /** Forgets answers that are on their way, and the start that waits for them. */
    function leave() {
        clearTimeout(timer);
        turn++;
        asking?.abort();
        waiting?.failed(said);
        waiting = undefined;
    }
    function refusal(error: unknown): Container {
        const {code = "",kind} = error as {code?: string; kind?: string};
        const known = kind !== "defect" && Object.hasOwn(problems,code);
        return known ? unusable(problems[code]) : {...unusable(""),trouble:failure(app,error,{scope:place()})};
    }
    /** Calls `run` with the answer unless the user chose another container meanwhile. */
    async function ask<T>(asked: Promise<T>, run: (answer: T) => void) {
        const mine = turn;
        try {
            const answer = await asked;
            if (!ended && mine === turn) run(answer);
        } catch (error) {
            // The request may belong to another container by now.
            if (ended || mine !== turn) return;
            refuse(refusal(error));
        }
    }
    /** `pressed`: by the user, who has to see that something was checked also if the answer is there at once and says the same. */
    function look(pressed = false) {
        if (ended) return;
        clearTimeout(timer);
        asking?.abort();
        turn++;
        show(checking);
        const asked = app.request<Ready>("environmentReady",{...target(),environment:"docker"});
        void ask(pressed ? Promise.allSettled([asked,new Promise(done => setTimeout(done,600))]).then(() => asked) : asked,answer => {
            const next = containerOf(answer);
            if (next.state === "working") return follow();
            if (next.state === "blocked" && answer.reason === "replace-needed") return outdated(next);
            if (next.state === "blocked") return refuse(next,answer.reason === "unavailable" ? answer.code ?? "engine-unavailable" : undefined);
            show(next);
        });
    }
    function prepare() {
        if (ended) return;
        show({state:"working",label:"준비 중",text:working.prepare},...instead());
        const params = target(), preparing = wishes(JSON.stringify(params));
        // Whoever closes the dialog or chooses another place knows that the preparation goes on, but not that it failed.
        // It is shown here exactly as long as `ask` takes the answer.
        const mine = turn;
        const asked = app.change({about:"컨테이너 준비",of:{project:params.project},shown:() => !ended && mine === turn,done:() => undefined,
            async run(send) {
                // An earlier press may have come through without an answer, and its preparation may have ended since then.
                if (preparing.open()) {
                    const {operation} = await progress(params);
                    if (operation && operation.state !== "running") preparing.ended(operation.id);
                }
                return preparing.run(params,requestId => send("environmentPrepare",{...params,requestId}));
            }});
        void ask(asked,follow);
    }
    const progress = (at: object) => app.request<{operation: Preparation | null}>("environmentOperation",at);
    /** Reads the saved progress. The work itself goes on without this dialog. */
    function follow() {
        if (ended) return;
        clearTimeout(timer);
        void ask(progress(target()),({operation}) => {
            if (operation?.state === "running") {
                const phase = phases[operation.phase] ?? operation.phase;
                const text = (working[operation.action] ?? working.prepare) + " " + phase + ". " + (tell.after ?? "이 창을 닫으면 준비만 계속하고 세션은 시작하지 않습니다.");
                show({state:"working",label:"준비 중",text},...instead());
                timer = setTimeout(follow,1000);
            } else if (operation?.code === "replace-needed") outdated(unusable([problems["replace-needed"],whyFailed(operation)].filter(Boolean).join(" ")));
            else if (operation?.action === "prepare" && operation.state !== "done") {
                const why = whyFailed(operation);
                refuse({...unusable([problems[operation.code ?? ""] ?? problems["prepare-failed"],why].filter(Boolean).join(" ")),label:"준비 필요",
                    // What Docker or CCC said, as in the execution environments.
                    ...(!why && operation.message ? {trouble:details("자세히",[h("p",{class:"ui-quiet"},operation.message)])} : {})});
            }
            else look();
        });
    }
    const settled = () => new Promise<void>((done,failed) => {
        if (state.state === "checking" || state.state === "working") waiting = {done,failed}; else done();
    });
    return {
        root,look:() => { look(); },settings,
        state:() => state,
        /** Asks only when the container is another one. */
        show(docker: boolean) {
            if (ended) return;
            root.hidden = !docker;
            const next = docker ? JSON.stringify(target()) : "";
            if (next === shown) return;
            shown = next;
            leave();
            if (docker) look();
            else {
                state = {...checking,label:""};
                tell.changed(state);
            }
        },
        /** Prepares the container once if that is needed. Fails without a message if the state on the screen says why. */
        async ensure() {
            for (let prepared = false; ; prepared = true) {
                await settled();
                if (state.state === "ready") return;
                if (state.state === "blocked") throw said;
                if (prepared) throw new RequestError("environment-not-ready","The container was prepared but cannot be used.",undefined,
                    {original:"컨테이너를 준비했지만 사용할 수 없습니다. 실행 환경에서 상태를 확인하세요."});
                prepare();
            }
        },
        end() { ended = true; leave(); },
    };
}

/** The container of a start whose place is settled already, for a dialog that asks for nothing else about it. */
export function containerFor(app: App, {project,checkout,profile = "default"}: Place, changed: (main: {blocked: string}) => void) {
    const at = {project,checkout,profile};
    const container = createContainer(app,page().store.project(project)?.name ?? "",() => at,() => at,
        {changed:state => { changed({blocked:startButton("docker",state,true).blocked}); }});
    container.show(true);
    return container;
}
