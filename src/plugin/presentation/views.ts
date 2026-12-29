import { createHash } from "node:crypto";
import { z } from "zod";
import { PluginError } from "../domain/index.js";
import { nobodyCanTell } from "../../server/application/operations.js";
import { action, reading, type Feature, type FeatureContext } from "../../server/presentation/feature.js";
import type { InstalledPlugins } from "../composition/installed.js";

const place = {project:z.uuid(),plugin:z.string().min(1).max(64)};
/** Without a revision: a view that says farewell. An open session also calls whatever version is there. */
const shown = {...place,revision:z.string().min(1).max(64).optional()};
const call = {...shown,tool:z.string().min(1).max(128),input:z.record(z.string(),z.unknown())};
const changing = z.strictObject({...call,requestId:z.uuid()});
/** What a request ID stands for. The input itself is private and may be large. */
const meaning = ({project,plugin,tool,input}: z.infer<typeof changing>) =>
    JSON.stringify(["pluginChange",project,plugin,tool,createHash("sha256").update(JSON.stringify(input)).digest("hex")]);

/** What the views of plugins ask for. */
export function viewActions(context: FeatureContext, {servers,enabled,enabledOne}: Pick<InstalledPlugins,"servers" | "enabled" | "enabledOne">): Feature["actions"] {
    const {projects,operations} = context;
    /** A view of an earlier version must not act on the present one. */
    function port({project,plugin,revision}: {project: string; plugin: string; revision?: string}) {
        projects.resolve(project);
        // On elsewhere: the card of the plugin says that it is on, and only the list of projects on it helps.
        if (!enabled(project).some(e => e.plugin.name === plugin)) throw new PluginError("plugin-stopped",enabledOne(plugin)
            ? "이 프로젝트에서는 쓰지 않는 플러그인입니다. 플러그인 설정에서 사용할 프로젝트에 넣으세요." : "이 플러그인은 꺼져 있습니다. 설정에서 켜세요.");
        const found = servers.views(project,plugin);
        if (revision !== undefined && found.revision !== revision) throw new PluginError("plugin-replaced","플러그인이 업데이트되었습니다. 화면을 다시 불러옵니다.");
        return found;
    }
    return {
        pluginViews:reading(z.strictObject({project:z.uuid()}),({project}) => ({views:enabled(project).flatMap(({plugin}) =>
            plugin.views.map(({id,title,place}) => ({plugin:plugin.name,id,title,place})))})),
        pluginOpen:reading(z.strictObject({...place,view:z.string().min(1).max(64)}),async input => {
            const {plugin,revision,views} = port(input), view = plugin.views.find(v => v.id === input.view);
            if (!view) throw new PluginError("not-found","이 버전에 없는 화면입니다.");
            if (!context.viewAddress) throw new PluginError("unsupported","이 서버는 플러그인 화면을 표시할 수 없습니다.");
            const [{domains,...opened},readingTools] = await Promise.all([views.open(view),views.reading()]);
            return {...opened,reading:readingTools,revision,title:view.title,address:context.viewAddress(domains)};
        }),
        pluginRead:reading(z.strictObject({...shown,uri:z.string().min(1).max(1000)}),input => port(input).views.read(input.uri)),
        pluginAsk:reading(z.strictObject(call),input => port(input).views.ask(input.tool,input.input)),
        pluginChange:action(changing,async input => {
            let answer: unknown;
            // The answer may be large and private, so only that there was one is stored.
            await operations.run(input.requestId,meaning(input),async () => {
                answer = await port(input).views.change(input.tool,input.input,input.requestId);
                return {answered:true};
            },nobodyCanTell);
            if (answer === undefined) throw new PluginError("request-used","이미 처리한 요청입니다. 지금 상태를 확인하세요.");
            return answer;
        }),
        /** What became of a change whose answer was lost. One that never arrived is refused from now on, also if it still comes. */
        pluginOutcome:action(changing,async input => {
            await operations.run(input.requestId,meaning(input),async () => { throw new PluginError("cancelled","요청이 서버에 도착하지 않아 실행하지 않았습니다."); },nobodyCanTell);
            return {answered:true};
        }),
    };
}
