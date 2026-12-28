import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { PluginError } from "../domain/index.js";
import { relay, type Caller } from "../adapters/relay.js";
import { callOwnTool, viewPort } from "../adapters/views.js";
import { toolsOf } from "../adapters/tools.js";
import { pluginServer, type RunningServer } from "../adapters/server.js";
import { connectionName, type Plugin } from "../domain/index.js";

/** One plugin as a session sees it. */
export interface Enabled {
    plugin: Plugin;
    /** Its copy. */
    root: string;
    /** Names the content of the copy. */
    revision: string;
    /** Settings for its servers. */
    env?: Readonly<Record<string,string>>;
    /** Those of them that must not appear in messages. */
    secrets?(): readonly string[];
    /** Before a server starts: whether the copy is still what the user confirmed. */
    verify?(): Promise<unknown>;
}
interface Ports {
    /** The plugins that are on in this project. */
    enabled(project: string): readonly Enabled[];
    /** Whom the project belongs to. Content of different spaces never meets in one server. */
    space(project: string): string;
    /** Parent of the data of all spaces. */
    data(): string;
    /** Before the first server starts: what an earlier CCC left running is gone. */
    ready?: Promise<unknown>;
    /** The process of a server runs. The answer is called once it is gone. */
    started?(pid: number): () => void;
    report(error: unknown): void;
    /** A resource that a view shows is different now. */
    changed?(plugin: string, uri: string): void;
    /** A server did not start, or ended by itself. */
    failed?(plugin: string, revision: string, error: unknown): void;
}
interface Connection extends Enabled { name: string; server: string }

/** Runs each server once per space and connects sessions to it. */
export function createServers({enabled,space,data,ready,started,report,changed,failed}: Ports) {
    /** By space, plugin and server. `version` is the copy with its settings. */
    const running = new Map<string,{plugin: string; revision: string; version: string; server: RunningServer}>();
    const ending = new Map<string,Promise<unknown>>();
    /** Conflicts that a card shows already. Every request looks for the servers, and a card is told only once. */
    const told = new Set<string>();
    const versionOf = ({revision,env = {}}: Enabled) => revision + "\n" + JSON.stringify(env);
    function end(key: string) {
        const known = running.get(key);
        if (!known) return;
        running.delete(key);
        const gone = Promise.all([ending.get(key),known.server.stop()]).catch(report).finally(() => { if (ending.get(key) === gone) ending.delete(key); });
        ending.set(key,gone);
    }
    function connections(project: string): Connection[] {
        const all = enabled(project).flatMap(e => Object.keys(e.plugin.servers).map(server => ({...e,server,name:connectionName(e.plugin.name,server)})));
        // Names that two plugins give their servers alike. The first plugin keeps it, and the other one says so on its card. No session waits for that.
        return all.filter((c,i) => {
            const first = all.findIndex(o => o.name === c.name) === i, conflict = JSON.stringify([c.plugin.name,c.revision,c.name]);
            if (!first && !told.has(conflict)) {
                told.add(conflict);
                failed?.(c.plugin.name,c.revision,new PluginError("conflict","다른 플러그인이 같은 서버 이름을 먼저 쓰고 있어 이 서버를 켜지 않았습니다: " + c.name));
            }
            return first;
        });
    }
    function runningServer(project: string, connection: Connection) {
        const {plugin,root,revision,server,env,secrets,verify} = connection, owner = space(project), version = versionOf(connection);
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(owner)) throw new PluginError("invalid","공간 이름을 확인하세요.");
        const key = JSON.stringify([owner,plugin.name,server]);
        const known = running.get(key);
        if (known?.version === version) return known.server;
        end(key);
        const place = {root,data:join(data(),owner,plugin.name),env,secrets,started,prepare:() => Promise.all([ready,ending.get(key),verify?.()])};
        const own = pluginServer(plugin.servers[server],place,{report,changed:uri => changed?.(plugin.name,uri),failed:error => failed?.(plugin.name,revision,error)});
        running.set(key,{plugin:plugin.name,revision,version,server:own});
        return own;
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
            if (!found || server === undefined) throw new PluginError("plugin-stopped","이 프로젝트에서 플러그인이 꺼져 있습니다.");
            const {plugin,revision} = found;
            return {plugin,revision,views:viewPort(plugin,runningServer(project,{...found,server,name}),project)};
        },
        /** Names of the tools of one server. Starts it. */
        async tools(project: string, name: string, server: string) {
            const connection = connections(project).find(c => c.plugin.name === name && c.server === server);
            if (!connection) throw new PluginError("not-found","이 플러그인에 없는 서버입니다: " + server);
            return (await runningServer(project,connection).use(client => toolsOf(client,connection.plugin))).map(t => t.name);
        },
        /** For the `main` of a plugin. */
        call(project: string, name: string, tool: string, input: Record<string,unknown>, signal?: AbortSignal) {
            const found = enabled(project).find(e => e.plugin.name === name), server = found?.plugin.server;
            if (!found || server === undefined) throw new PluginError("plugin-stopped","이 프로젝트에서 플러그인의 서버가 꺼져 있습니다.");
            return callOwnTool(found.plugin,runningServer(project,{...found,server,name}),project,tool,input,signal);
        },
        /** What the servers of this version printed as errors. */
        output:(name: string, revision: string) => [...running.values()].filter(r => r.plugin === name && r.revision === revision).map(r => r.server.output()).filter(Boolean).join("\n"),
        /** Ends the servers of this plugin that are not the ones `now` names, or whose space has none of its `projects`. Resolves once they are gone. */
        async settle(name: string, now?: Enabled, projects: "all" | readonly string[] = "all") {
            told.clear();
            const owners = projects === "all" ? undefined : new Set(projects.map(space));
            for (const [key,{plugin,version}] of [...running]) if (plugin === name && (!now || version !== versionOf(now) || owners && !owners.has((JSON.parse(key) as string[])[0]))) end(key);
            await Promise.all([...ending].filter(([key]) => (JSON.parse(key) as string[])[1] === name).map(([,gone]) => gone));
        },
        async stop() {
            for (const key of [...running.keys()]) end(key);
            await Promise.all(ending.values());
        },
    };
}
export type Servers = ReturnType<typeof createServers>;
