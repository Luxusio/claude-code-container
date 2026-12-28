import type { App } from "../app/contract";
import { nameOf } from "../app/labels";
import { page } from "../app/page";
import { rename as askName } from "../app/questions";
import type { Project, Session } from "../app/store";

export async function renameSession(app: App, s: Session) {
    const {name} = nameOf(s), back = document.activeElement;
    await askName(app,{title:"세션 이름",about:s.id,name,hint:"비우면 자동으로 붙은 이름으로 돌아갑니다.",back,async submit(title) {
        if (title.trim() === name) return;
        const params = {project:s.project,session:s.id,title};
        await app.change({about:"‘" + name + "’ 세션 이름",done:() => "바꿨습니다.",run:send => send("sessionRename",params)});
        await page().store.loadSessions(s.project);
    }});
}
export async function renameProject(app: App, project: Project) {
    await askName(app,{title:"프로젝트 이름",about:project.id,name:project.name,back:document.activeElement,async submit(name) {
        const params = {project:project.id,name};
        await app.change({about:project.name + " 프로젝트 이름",done:() => "바꿨습니다.",run:send => send("projectRename",params)});
        await page().store.load();
    }});
}
