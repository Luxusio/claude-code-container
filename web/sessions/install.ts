import type { App } from "../app/contract";
import { commandOf, installs } from "../app/installs";
import { page } from "../app/page";
import { button, dialog, h } from "../ui";
import { startSession } from "./start";

const copy = (app: App, command: string) => navigator.clipboard.writeText(command).then(() => app.say("복사했습니다."),() => app.say("복사하지 못했습니다. 명령을 직접 선택해 복사하세요."));
/** Installs the command of a tool, after the user has seen what runs. It runs in a session, so the user watches it and can stop it. */
export async function askInstall(app: App, tool: string) {
    if (!Object.hasOwn(installs,tool)) return;
    const {name} = installs[tool], command = commandOf(tool), {store} = page(), view = store.view();
    const wanted = await dialog<true>(name + " 설치",close => {
        const start = button("설치 시작",() => close(true),{kind:"main"});
        start.autofocus = true;
        return [h("p",{},"CCC가 셸 세션을 열어 아래 명령을 실행합니다. 만든 회사가 안내하는 설치 명령이고, 이 컴퓨터의 내 계정에 설치됩니다."),
            h("pre",{},h("code",{},command)),h("p",{class:"ui-quiet"},"설치가 끝나면 새 세션에서 " + name + "를 고르세요. 처음 한 번은 로그인을 묻습니다."),
            h("div",{class:"ui-actions end"},button("명령 복사",() => copy(app,command),{kind:"quiet"}),button("취소",() => close()),start)];
    });
    if (!wanted) return;
    const here = "project" in view && store.project(view.project)?.checkouts.some(c => c.state === "ready") ? view.project : undefined;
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
