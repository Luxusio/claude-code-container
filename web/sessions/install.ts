import type { App } from "../app/contract";
import { commandOf, installs, needsNpm } from "../app/installs";
import { page } from "../app/page";
import { button, code, dialog, h } from "../ui";
import { startSession } from "./start";

/** Where the makers of Node.js offer it for every system. */
const nodePage = "https://nodejs.org/en/download";
/** Asks until npm is there or the user gives up. */
async function npmOf(app: App, name: string, note?: string) {
    for (let again = false; ; again = true) {
        const {npm} = await app.request<{npm: "path" | "mise" | null}>("toolNpm");
        if (npm) return npm;
        const more = await dialog<true>(name + " 설치",close => {
            const open = button("Node.js 받는 곳 열기",() => { window.open(nodePage,"_blank","noopener,noreferrer"); },{kind:"main"});
            open.autofocus = true;
            return [h("p",{},name + "를 설치하려면 Node.js가 먼저 필요한데, 이 컴퓨터에서 " + (again ? "아직 " : "") + "찾지 못했습니다."),
                h("p",{},"Node.js를 받아 설치한 뒤 ‘다시 확인’을 누르면 이어서 설치합니다."),!!note && h("p",{class:"ui-quiet"},note),
                h("div",{class:"ui-actions end"},button("취소",() => close()),button("다시 확인",() => close(true)),open)];
        });
        if (!more) return undefined;
    }
}

/** Installs the command of a tool, after the user has seen what runs. It runs in a session, so the user watches it and can stop it. */
export async function askInstall(app: App, tool: string) {
    if (!Object.hasOwn(installs,tool)) return;
    const {name,note,onlyPast,command:started} = installs[tool], plain = commandOf(tool), {store} = page(), view = store.view();
    let npm: Awaited<ReturnType<typeof npmOf>>;
    if (needsNpm(plain)) {
        try { npm = await npmOf(app,name,note); } catch (error) { return app.failed(error); }
        if (!npm) return;
    }
    // Outside of its own shells mise has to be asked for the Node.js that it manages.
    const command = npm === "mise" ? "mise exec -- " + plain : plain;
    const wanted = await dialog<true>(name + " 설치",close => {
        const start = button("설치 시작",() => close(true),{kind:"main"});
        start.autofocus = true;
        return [h("p",{},"CCC가 셸 세션을 열어 아래 명령을 실행합니다. 만든 회사가 안내하는 설치 명령이고, 이 컴퓨터의 내 계정에 설치됩니다."),
            code(command,"명령"),!!note && h("p",{},note),h("p",{class:"ui-quiet"},onlyPast ? "설치가 끝나면 " + name + "에서 하던 대화를 CCC에서 이어갈 수 있습니다. 새 대화는 터미널에서 " + started + " 명령으로 시작하세요."
                : "설치가 끝나면 새 세션에서 " + name + "를 고르세요. 처음 한 번은 로그인을 묻습니다."),
            h("p",{class:"ui-quiet"},"이미 설치했는데 이 창이 나왔다면 CCC가 찾지 못한 것입니다. 프로그램 파일을 직접 고를 수 있습니다."),
            h("div",{class:"ui-actions end"},button("이미 설치했어요",() => { close(); app.open("tools"); },{kind:"quiet"}),button("취소",() => close()),start)];
    });
    if (!wanted) return;
    // A project may have a Node.js of its own. What mise installs there would be found only there.
    const here = npm !== "mise" && "project" in view && store.project(view.project)?.checkouts.some(c => c.state === "ready") ? view.project : undefined;
    try {
        const {value:session,told} = await app.change({about:name + " 설치",done:() => "셸 세션에서 설치를 시작했습니다. 왼쪽 목록에서 여세요.",async run(send) {
            const project = here ?? (await send<{id: string}>("projectLoose")).id;
            const opened = await startSession({project,environment:"local",runtime:"shell"})();
            await send("sessionInput",{project,id:opened.id,client:page().terminal.client,data:command + "\r"});
            await store.load();
            return opened;
        }});
        if (!told) app.select({project:session.project,session:session.id});
    } catch (error) { app.failed(error); }
}
