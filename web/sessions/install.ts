import type { App } from "../app/contract";
import { failure } from "../app/failure";
import { commandOf, installs, needsNpm } from "../app/installs";
import { looseFolder } from "../app/loose";
import { page } from "../app/page";
import type { Session } from "../app/store";
import { button, code, dialog, h, loading, restFocus } from "../ui";
import { startSession } from "./start";

/** Where the makers of Node.js offer it for every system. */
const nodePage = "https://nodejs.org/en/download";

/** Installs the command of a tool, after the user has seen what runs. It runs in a session, so the user watches it and can stop it. */
export async function askInstall(app: App, tool: string, back?: Element | null) {
    if (!Object.hasOwn(installs,tool)) return;
    const origin = back === undefined ? document.activeElement : back;
    const {store} = page(), {name,rather,onlyPast,command:started} = installs[tool], view = store.view();
    /** Stands first: whoever needs the other tool should not install anything before. */
    const instead = (close: () => void) => !rather ? [] : [h("p",{},rather.text),h("div",{class:"ui-actions"},button(installs[rather.tool].name + " 설치",() => { close(); void askInstall(app,rather.tool,origin); }))];
    let npmKind: "path" | "mise" | null | undefined, closed = false, turn = 0;

    const readyNodes = (command: string, close: (value?: string) => void) => {
        const start = button("설치 시작",() => close(command),{kind:"main"});
        start.autofocus = true;
        return [h("p",{},"CCC가 터미널을 열어 아래 명령을 실행합니다. " + name + "를 만든 곳이 안내하는 설치 명령입니다."),
            code(command,"명령"),h("p",{class:"ui-quiet"},onlyPast ? "설치가 끝나면 " + name + "에서 하던 대화를 CCC에서 이어갈 수 있습니다. 새 대화는 터미널에서 " + started + " 명령으로 시작하세요."
                : "설치가 끝나면 새 세션에서 " + name + "를 고르세요. 처음 한 번은 로그인을 묻습니다."),
            h("div",{class:"ui-actions end"},button("설치된 파일 고르기",() => { close(); app.open("tools"); },{kind:"quiet"}),button("취소",() => close()),start)];
    };

    const command = await dialog<string>(name + " 설치",close => {
        const content = h("div",{class:"ui-stack"});
        const cachedPlatform = store.options().platform;
        const fastPlain = cachedPlatform ? commandOf(tool,cachedPlatform) : undefined;
        if (fastPlain !== undefined && !needsNpm(fastPlain)) {
            content.append(...readyNodes(fastPlain,close));
            return [...instead(close),content];
        }
        let waitingNode: HTMLElement | undefined;
        const swap = (nodes: (HTMLElement | string | false | undefined)[], focusTarget?: HTMLElement, alwaysFocus = false) => {
            const active = document.activeElement, held = content.contains(active), wasWaiting = !!waitingNode && active === waitingNode;
            content.replaceChildren(...nodes.filter((n): n is HTMLElement | string => !!n));
            if (held) {
                if (focusTarget && (alwaysFocus || wasWaiting)) focusTarget.focus({preventScroll:true});
                else restFocus(content);
            }
        };
        async function check(again: boolean) {
            const mine = ++turn;
            const wait = h("div",{class:"ui-stack",tabIndex:-1},loading("설치 환경 확인 중"));
            wait.autofocus = true;
            waitingNode = wait;
            swap([wait,h("div",{class:"ui-actions end"},button("취소",() => close()))],wait,true);
            try {
                const {platform} = store.options().platform ? store.options() : await store.loadOptions();
                if (closed || mine !== turn) return;
                const plain = commandOf(tool,platform);
                if (needsNpm(plain)) {
                    const {npm} = await app.request<{npm: "path" | "mise" | null}>("toolNpm");
                    if (closed || mine !== turn) return;
                    npmKind = npm;
                    if (!npm) {
                        const open = button("Node.js 받는 곳 열기",() => { window.open(nodePage,"_blank","noopener,noreferrer"); },{kind:"main"});
                        swap([h("p",{},name + "를 설치하려면 Node.js가 먼저 필요한데, 이 컴퓨터에서 " + (again ? "아직 " : "") + "찾지 못했습니다."),
                            h("p",{},"Node.js를 받아 설치한 뒤 ‘다시 확인’을 누르면 설치로 넘어갑니다."),
                            h("div",{class:"ui-actions end"},button("취소",() => close()),button("다시 확인",() => void check(true)),open)],open);
                        return;
                    }
                }
                // Outside of its own shells mise has to be asked for the Node.js that it manages.
                const full = npmKind === "mise" ? "mise exec -- " + plain : plain;
                const nodes = readyNodes(full,close);
                const startBtn = nodes.at(-1)?.querySelector<HTMLElement>("button.main") ?? undefined;
                swap(nodes,startBtn);
            } catch (error) {
                if (closed || mine !== turn) return;
                swap([failure(app,error,{again:() => void check(again),check:() => void check(again)}) ?? "",h("div",{class:"ui-actions end"},button("취소",() => close()))]);
            }
        }
        void check(false);
        return [...instead(close),content];
    },{back:origin});
    closed = true;
    turn++;
    if (!command) return;
    // A project may have a Node.js of its own. What mise installs there would be found only there.
    const readyCheckout = npmKind !== "mise" && "project" in view ? store.project(view.project)?.checkouts.find(c => c.state === "ready") : undefined;
    const here = readyCheckout && "project" in view ? {project:view.project,checkout:readyCheckout.id} : undefined;
    const before = store.visits();
    const stayed = () => store.visits() === before;
    let opened: Session, left = false;
    try {
        const {value,told} = await app.change<Session>({about:name + " 설치",shown:stayed,
            done:session => ({kind:"info",text:"설치 터미널을 열었습니다.",next:{label:"터미널 열기",run:() => app.select({project:session.project,session:session.id})}}),
            async run(send) {
                const target = here ?? {project:(await looseFolder(send)).id};
                const session = await startSession({...target,environment:"local",runtime:"shell"},"install:" + tool + ":" + command)();
                await store.load().catch(() => undefined);
                return session;
            }});
        opened = value;
        left = told;
    } catch (error) { app.failed(error); return; }
    const go = {label:"터미널 열기",run:() => app.select({project:opened.project,session:opened.id})};
    const about = name + " 설치 (‘" + opened.title + "’ 터미널)";
    try {
        const {told} = await app.change({about,of:{project:opened.project,session:opened.id},shown:() => !left && stayed(),go,
            done:() => ({kind:"info",text:"설치 명령을 보냈습니다.",next:go}),
            run:send => send("sessionInput",{project:opened.project,id:opened.id,client:page().terminal.client,data:command + "\r"})});
        if (told) left = true;
    } catch (error) {
        app.failed(error,{about:about + ":",go});
    } finally {
        if (!left && stayed()) app.select({project:opened.project,session:opened.id});
    }
}
