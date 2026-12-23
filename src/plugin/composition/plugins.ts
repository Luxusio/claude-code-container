import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ExtensionError } from "../../extension/domain/index.js";
import { relay, type Caller } from "../adapters/relay.js";
import { viewPort } from "../adapters/views.js";
import { pluginServer, type RunningServer } from "../adapters/server.js";
import { connectionName, type Plugin } from "../domain/index.js";

/** One plugin as a session sees it. `root`: its verified copy. */
export interface Enabled { plugin: Plugin; root: string; /** Names the content of the copy. */ revision: string }
interface Ports {
    /** The plugins that are on in this project. */
    enabled(project: string): readonly Enabled[];
    /** Whom the project belongs to. Content of different spaces never meets in one server. */
    space(project: string): string;
    /** Parent of the data of all spaces. */
    data(): string;
    report(error: unknown): void;
    /** A resource that a view shows is different now. */
    changed?(plugin: string, uri: string): void;
}
interface Connection extends Enabled { name: string; server: string }

/** Runs each server once per space and connects sessions to it. */
export function createPlugins({enabled,space,data,report,changed}: Ports) {
    const running = new Map<string,RunningServer>();
    function connections(project: string): Connection[] {
        const all = enabled(project).flatMap(e => Object.keys(e.plugin.servers).map(server => ({...e,server,name:connectionName(e.plugin.name,server)})));
        const twice = all.find((c,i) => all.findIndex(o => o.name === c.name) !== i);
        if (twice) throw new ExtensionError("conflict","두 플러그인의 서버 이름이 같습니다: " + twice.name);
        return all;
    }
    function runningServer(project: string, {plugin,root,server}: Connection) {
        const owner = space(project);
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(owner)) throw new ExtensionError("invalid","공간 이름을 확인하세요.");
        const key = JSON.stringify([owner,root,server]);
        const known = running.get(key);
        if (known) return known;
        const started = pluginServer(plugin.servers[server],{root,data:join(data(),owner,plugin.name)},report,uri => changed?.(plugin.name,uri));
        running.set(key,started);
        return started;
    }
    return {
        /** Names under which a new session of this project finds the servers. */
        names:(project: string) => connections(project).map(c => c.name),
        /** False if the project has no such plugin. */
        async answer(name: string, caller: Caller, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<boolean> {
            const connection = connections(caller.project).find(c => c.name === name);
            if (!connection) return false;
            await relay(connection.plugin,runningServer(caller.project,connection),caller,req,res,body);
            return true;
        },
        /** What the views of a plugin can reach. */
        views(project: string, name: string) {
            const found = enabled(project).find(e => e.plugin.name === name), server = found?.plugin.server;
            if (!found || server === undefined) throw new ExtensionError("extension-stopped","이 프로젝트에서 플러그인이 꺼져 있습니다.");
            const {plugin,revision} = found;
            return {plugin,revision,views:viewPort(plugin,runningServer(project,{...found,server,name}),project)};
        },
        async stop() { await Promise.all([...running.values()].map(s => s.stop())); },
    };
}
export type Plugins = ReturnType<typeof createPlugins>;
