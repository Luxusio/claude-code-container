import { z } from "zod";
import { action, reading, typed } from "../../server/presentation/feature.js";
import { encodePackage } from "../adapters/copies.js";
import { checkRepository } from "../adapters/git-source.js";
import { writeShare } from "../adapters/share-folder.js";
import type { createInstalled } from "../composition/installed.js";
import { shipped } from "../composition/kit.js";
import { findings, packaged, parsePlugin, PluginError, readPrepared, versionOf, type Installed, type Need } from "../domain/index.js";

const share = {name:typed(z.string().regex(/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/),"플러그인 이름은 소문자, 숫자, 줄표로 쓰세요."),title:typed(z.string().trim().min(1).max(100),"제목은 1자부터 100자까지 쓸 수 있습니다."),
    description:typed(z.string().trim().min(1).max(500),"설명은 500자까지 쓸 수 있습니다.").optional(),automation:z.record(z.string(),z.unknown())};
type Share = z.infer<z.ZodObject<typeof share>>;

/** The address others can install it from. */
function origin({source}: Installed): string | undefined {
    if (source.type !== "git") return undefined;
    try { checkRepository(source.url); } catch { return undefined; }
    // A query may hold a token of the user.
    return /[?#]/.test(source.url) ? undefined : source.url;
}

let shippedTitles: Map<string,string> | undefined;
/** Automations that plugins carry, and making such a plugin out of one. Nothing here creates or starts an automation. */
export function automationActions({lifecycle,enabledOne}: ReturnType<typeof createInstalled>) {
    const installed = () => lifecycle.view().plugins;
    const shippedTitle = (id: string) => {
        shippedTitles ??= new Map(shipped(process.platform).map(s => [s.id,s.title]));
        return shippedTitles.get(id);
    };
    function made({name,title,description,automation}: Share) {
        const {id:_,...read} = readPrepared("자동화",{...automation,id:name}), told = findings(read), stop = told.filter(f => f.stops);
        if (stop.length) throw new PluginError("invalid",stop.map(f => f.text).join("\n"));
        const needs = installed().map((e): Need => { const from = origin(e); return {plugin:e.id,...(from ? {from} : {})}; });
        const files = packaged({name,title,...(description ? {description} : {}),automation:read,needs});
        // Exactly what the CCC of somebody else will do with it.
        parsePlugin(files,process.platform);
        return {files,warnings:told.map(f => f.text)};
    }
    return {
        /** Of every plugin that is on. The page makes the copy with `automationCreate`, after the user has filled in the blanks. */
        pluginAutomations:reading(z.strictObject({}),() => {
            const all = installed();
            const titleOf = (id: string) => {
                const entry = all.find(e => e.id === id);
                if (entry) return (versionOf(entry,entry.active) ?? entry.versions.at(-1))?.manifest.title;
                return shippedTitle(id);
            };
            const missingOf = (needs: readonly Need[]) => needs.filter(({plugin}) => !enabledOne(plugin))
                .map(need => {
                    const title = titleOf(need.plugin);
                    return {...need,installed:all.some(e => e.id === need.plugin),...(title ? {title} : {})};
                });
            return {automations:all.flatMap(e => enabledOne(e.id) ?? []).flatMap(({plugin}) =>
                plugin.automations.map(a => ({...a,plugin:plugin.name,from:plugin.title,version:plugin.version,missing:missingOf(plugin.needs)})))};
        }),
        /** Shown to the user before it is saved: every file with its whole content. */
        pluginShare:reading(z.strictObject(share),input => {
            const {files,warnings} = made(input);
            return {warnings,files:files.map(({path,bytes}) => ({path,text:new TextDecoder().decode(bytes)})),name:input.name + "-1.0.0.cccplugin",content:encodePackage(files)};
        }),
        /** As a folder that can become a Git repository. */
        pluginShareFolder:action(z.strictObject({...share,path:typed(z.string().min(1).max(4096),"새 폴더의 전체 경로를 입력하세요.")}),async ({path,...input}) => {
            await writeShare(path,made(input).files);
            return {path};
        }),
    };
}
