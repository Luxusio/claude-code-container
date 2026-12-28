import type { App } from "../app/contract";
import { commandOf, installs } from "../app/installs";
import { looseFolder } from "../app/loose";
import { page } from "../app/page";
import { button, code, dialog, h } from "../ui";
import { startSession } from "./start";

/** Installs the command of a tool, after the user has seen what runs. It runs in a session, so the user watches it and can stop it. */
export async function askInstall(app: App, tool: string) {
    if (!Object.hasOwn(installs,tool)) return;
    const {store} = page();
    let platform: string | undefined;
    try { ({platform} = store.options().platform ? store.options() : await store.loadOptions()); } catch (error) { return app.failed(error); }
    const {name} = installs[tool], command = commandOf(tool,platform), view = store.view();
    const wanted = await dialog<true>(name + " 설치",close => {
        const start = button("설치 시작",() => close(true),{kind:"main"});
        start.autofocus = true;
        return [h("p",{},"CCC가 셸 세션을 열어 아래 명령을 실행합니다. 만든 회사가 안내하는 설치 명령이고, 이 컴퓨터의 내 계정에 설치됩니다."),
            code(command,"명령"),h("p",{class:"ui-quiet"},"설치가 끝나면 새 세션에서 " + name + "를 고르세요. 처음 한 번은 로그인을 묻습니다."),
            h("p",{class:"ui-quiet"},"이미 설치했는데 이 창이 나왔다면 CCC가 찾은 곳을 확인하고 파일을 직접 고를 수 있습니다."),
            h("div",{class:"ui-actions end"},button("이미 설치했어요",() => { close(); app.open("tools"); },{kind:"quiet"}),button("취소",() => close()),start)];
    });
    if (!wanted) return;
    const here = "project" in view && store.project(view.project)?.checkouts.some(c => c.state === "ready") ? view.project : undefined;
    try {
        const {value:session,told} = await app.change({about:name + " 설치",done:() => "셸 세션에서 설치를 시작했습니다. 왼쪽 목록에서 여세요.",async run(send) {
            const project = here ?? (await looseFolder(send)).id;
            const opened = await startSession({project,environment:"local",runtime:"shell"})();
            await send("sessionInput",{project,id:opened.id,client:page().terminal.client,data:command + "\r"});
            await store.load();
            return opened;
        }});
        if (!told) app.select({project:session.project,session:session.id});
    } catch (error) { app.failed(error); }
}
