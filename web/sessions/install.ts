import type { App } from "../app/contract";
import { commandOf, installs, needsNpm } from "../app/installs";
import { looseFolder } from "../app/loose";
import { page } from "../app/page";
import { button, code, dialog, h } from "../ui";
import { startSession } from "./start";

/** Where the makers of Node.js offer it for every system. */
const nodePage = "https://nodejs.org/en/download";
/** Asks until npm is there or the user gives up. */
async function npmOf(app: App, name: string, instead: (close: () => void) => HTMLElement[]) {
    for (let again = false; ; again = true) {
        const {npm} = await app.request<{npm: "path" | "mise" | null}>("toolNpm");
        if (npm) return npm;
        const more = await dialog<true>(name + " 설치",close => {
            const open = button("Node.js 받는 곳 열기",() => { window.open(nodePage,"_blank","noopener,noreferrer"); },{kind:"main"});
            open.autofocus = true;
            return [...instead(close),h("p",{},name + "를 설치하려면 Node.js가 먼저 필요한데, 이 컴퓨터에서 " + (again ? "아직 " : "") + "찾지 못했습니다."),
                h("p",{},"Node.js를 받아 설치한 뒤 ‘다시 확인’을 누르면 설치로 넘어갑니다."),
                h("div",{class:"ui-actions end"},button("취소",() => close()),button("다시 확인",() => close(true)),open)];
        });
        if (!more) return undefined;
    }
}

/** Installs the command of a tool, after the user has seen what runs. It runs in a session, so the user watches it and can stop it. */
export async function askInstall(app: App, tool: string) {
    if (!Object.hasOwn(installs,tool)) return;
    const {store} = page();
    let platform: string | undefined;
    try { ({platform} = store.options().platform ? store.options() : await store.loadOptions()); } catch (error) { return app.failed(error); }
    const {name,rather,onlyPast,command:started} = installs[tool], plain = commandOf(tool,platform), view = store.view();
    /** Stands first: whoever needs the other tool should not install anything before. */
    const instead = (close: () => void) => !rather ? [] : [h("p",{},rather.text),h("div",{class:"ui-actions"},button(installs[rather.tool].name + " 설치",() => { close(); void askInstall(app,rather.tool); }))];
    let npm: Awaited<ReturnType<typeof npmOf>>;
    if (needsNpm(plain)) {
        try { npm = await npmOf(app,name,instead); } catch (error) { return app.failed(error); }
        if (!npm) return;
    }
    // Outside of its own shells mise has to be asked for the Node.js that it manages.
    const command = npm === "mise" ? "mise exec -- " + plain : plain;
    const wanted = await dialog<true>(name + " 설치",close => {
        const start = button("설치 시작",() => close(true),{kind:"main"});
        start.autofocus = true;
        return [...instead(close),h("p",{},"CCC가 터미널을 열어 아래 명령을 실행합니다. " + name + "를 만든 곳이 안내하는 설치 명령입니다."),
            code(command,"명령"),h("p",{class:"ui-quiet"},onlyPast ? "설치가 끝나면 " + name + "에서 하던 대화를 CCC에서 이어갈 수 있습니다. 새 대화는 터미널에서 " + started + " 명령으로 시작하세요."
                : "설치가 끝나면 새 세션에서 " + name + "를 고르세요. 처음 한 번은 로그인을 묻습니다."),
            h("div",{class:"ui-actions end"},button("설치된 파일 고르기",() => { close(); app.open("tools"); },{kind:"quiet"}),button("취소",() => close()),start)];
    });
    if (!wanted) return;
    // A project may have a Node.js of its own. What mise installs there would be found only there.
    const here = npm !== "mise" && "project" in view && store.project(view.project)?.checkouts.some(c => c.state === "ready") ? view.project : undefined;
    try {
        const {value:session,told} = await app.change({about:name + " 설치",done:() => "터미널 세션에서 설치를 시작했습니다. 프로젝트의 스레드 목록에서 여세요.",async run(send) {
            const project = here ?? (await looseFolder(send)).id;
            const opened = await startSession({project,environment:"local",runtime:"shell"})();
            await send("sessionInput",{project,id:opened.id,client:page().terminal.client,data:command + "\r"});
            await store.load();
            return opened;
        }});
        if (!told) app.select({project:session.project,session:session.id});
    } catch (error) { app.failed(error); }
}
