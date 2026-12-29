import { withParticle } from "../app/particle";
import { createIntent } from "../app/change";
import type { MenuItem } from "../ui";
import type { PluginAction } from "./folder";
import type { Git } from "./git";

/** Commands that plugins add to the menus of commits and working copies. */
export class PluginActions {
    constructor(private readonly git: Git) {}
    items(target: PluginAction["target"], commits: string[]): MenuItem[] {
        const about = commits.length > 1 ? ` (커밋 ${commits.length}개)` : "";
        return this.git.folder.actions.filter(a => a.target === target).map(a => ({label:a.title + about,run:() => this.run(a,commits)}));
    }
    private async run({id,title,effect,plugin}: PluginAction, commits: string[]) {
        const {app,folder,message} = this.git, target = folder.target(), here = this.git.choices.now("folder");
        if (!target) return;
        const question = {title,text:`플러그인 ${withParticle(plugin.id,"이","가")} 이 저장소나 외부 서비스를 바꿀 수 있습니다.`,action:"실행"};
        if (effect === "write" && !await app.confirm(question)) return;
        if (!here()) return;
        const end = message.progress(title + " 실행 중…");
        try {
            const {value,told} = await folder.change<{text: string}>(title,({text}) => ({kind:"info",text}),
                (send,at) => createIntent().run("",requestId => send("pluginGitAction",{...at,name:id,commits,requestId})),undefined,target);
            if (!told && folder.isShown(target)) message.say(title,{output:value.text});
        } catch (error) { this.git.failed(error,target,title); }
        end();
        await folder.poll(target);
    }
}
