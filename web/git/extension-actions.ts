import type { MenuItem } from "../ui";
import type { ExtensionAction } from "./folder";
import type { Git } from "./git";

/** Commands that extensions add to the menus of commits and working copies. */
export class ExtensionActions {
    constructor(private readonly git: Git) {}
    items(target: ExtensionAction["target"], commits: string[]): MenuItem[] {
        const about = commits.length > 1 ? ` (커밋 ${commits.length}개)` : "";
        return this.git.folder.actions.filter(a => a.target === target).map(a => ({label:a.title + about,run:() => this.run(a,commits)}));
    }
    private async run({id,title,effect,extension}: ExtensionAction, commits: string[]) {
        const {app,folder,message} = this.git, {checkout} = folder, {project} = folder.scope;
        const question = {title,text:`Extension ${extension.id}이(가) 이 저장소나 외부 서비스를 바꿀 수 있습니다.`,action:"실행"};
        if (effect === "write" && !await app.confirm(question)) return;
        if (checkout !== folder.checkout) return;
        message.say(title + " 실행 중…");
        try {
            const {text} = await app.request<{text: string}>("extensionGitAction",{project,checkout,name:id,commits,requestId:crypto.randomUUID()});
            if (checkout === folder.checkout) message.say(title,{output:text});
        } catch (error) { this.git.failed(error); }
        await folder.poll();
    }
}
