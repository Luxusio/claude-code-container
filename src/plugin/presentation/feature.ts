import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { ExtensionError } from "../../extension/domain/index.js";
import { nobodyCanTell } from "../../server/application/operations.js";
import { featureDirectory } from "../../server/adapters/json-store.js";
import { action, reading, type FeatureFactory } from "../../server/presentation/feature.js";
import { createPlugins, type Enabled } from "../composition/plugins.js";

export interface PluginOptions {
    /** The plugins that are on in a project. */
    enabled?(project: string): readonly Enabled[];
    space?(project: string): string;
}
const place = {project:z.uuid(),plugin:z.string().min(1).max(64)};
/** Without a revision: a view that says farewell. An open session also calls whatever version is there. */
const shown = {...place,revision:z.string().min(1).max(64).optional()};
const call = {...shown,tool:z.string().min(1).max(128),input:z.record(z.string(),z.unknown())};
const changing = z.strictObject({...call,requestId:z.uuid()});
/** What a request ID stands for. The input itself is private and may be large. */
const meaning = ({project,plugin,tool,input}: z.infer<typeof changing>) =>
    JSON.stringify(["pluginChange",project,plugin,tool,createHash("sha256").update(JSON.stringify(input)).digest("hex")]);

export const pluginFeature = ({enabled = () => [],space = () => "personal"}: PluginOptions = {}): FeatureFactory => context => {
    const {projects,events,operations,services,report} = context;
    const plugins = createPlugins({enabled,space,data:() => join(featureDirectory("plugins"),"data"),report,
        changed:(plugin,uri) => events.publish({type:"plugin.changed",data:{plugin,uri}})});
    services.plugins = plugins;
    /** A view of an earlier version must not act on the present one. */
    function port({project,plugin,revision}: {project: string; plugin: string; revision?: string}) {
        projects.resolve(project);
        const found = plugins.views(project,plugin);
        if (revision !== undefined && found.revision !== revision) throw new ExtensionError("extension-replaced","플러그인이 업데이트되었습니다. 화면을 다시 불러옵니다.");
        return found;
    }
    return {
        actions:{
            pluginViews:reading(z.strictObject({project:z.uuid()}),({project}) => ({views:enabled(project).flatMap(({plugin}) =>
                plugin.views.map(({id,title}) => ({plugin:plugin.name,id,title})))})),
            pluginOpen:reading(z.strictObject({...place,view:z.string().min(1).max(64)}),async input => {
                const {plugin,revision,views} = port(input), view = plugin.views.find(v => v.id === input.view);
                if (!view) throw new ExtensionError("not-found","이 버전에 없는 화면입니다.");
                if (!context.viewAddress) throw new ExtensionError("unsupported","이 서버는 플러그인 화면을 표시할 수 없습니다.");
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
                if (answer === undefined) throw new ExtensionError("request-used","이미 처리한 요청입니다. 지금 상태를 확인하세요.");
                return answer;
            }),
            /** What became of a change whose answer was lost. One that never arrived is refused from now on, also if it still comes. */
            pluginOutcome:action(changing,async input => {
                await operations.run(input.requestId,meaning(input),async () => { throw new ExtensionError("cancelled","요청이 서버에 도착하지 않아 실행하지 않았습니다."); },nobodyCanTell);
                return {answered:true};
            }),
        },
        stop:() => plugins.stop(),
    };
};
export const createPluginFeature = pluginFeature();
