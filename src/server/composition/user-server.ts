import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { startInbox } from "../../agent/presentation/inbox.js";
import { coordinator } from "../../agent/adapters/server.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient } from "../../terminal/adapters/owner-client.js";
import { serverProcess } from "../../system/adapters/installation.js";
import { replaceCode, superviseServers } from "../../system/adapters/supervisor.js";
import { survivor } from "../../terminal/adapters/node-pty.js";
import { preparePrivateDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { agentsDirectory, coordinatorIsPublished, folderIsServed, openFolder, publishCoordinator, publishServer, readCoordinator, runningServer, saveCoordinator,
    serverDirectory, serverLock, withdrawCoordinator, withdrawServer } from "../adapters/state.js";
import { delegatedJobs } from "../adapters/jobs.js";
import { createEvents } from "../application/events.js";
import { sessionApi } from "../presentation/api.js";
import type { FeatureContext } from "../presentation/feature.js";
import { features as factories } from "./features.js";
import { nativeOperations } from "./operations.js";
import { agentCommand, createSessions, type HostedProject } from "./sessions.js";

interface Host extends HostedProject { root: string }

async function body(req: IncomingMessage) {
    let text = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
        text += chunk;
        if (text.length > 131072) throw new Error("Request too large");
    }
    return JSON.parse(text) as unknown;
}
function reply(res: ServerResponse, status: number, value: unknown) {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.writeHead(status,{"Content-Type":"application/json"}).end(JSON.stringify(value));
}

/** Without a folder it serves the projects that are already connected. */
async function become(entry: string, folder?: string) {
    const startedAt = Date.now();
    const id = randomUUID(), client = randomUUID(), key = randomBytes(32).toString("hex");
    const projects = nativeProjects();
    const owner = ownerClient();
    const first = folder === undefined ? undefined : projects.open(folder);
    const hosts = new Map<string,Host>();
    let closing = false;

    async function host(project: string, root: string) {
        if (await folderIsServed(root)) return;
        const jobs = delegatedJobs(owner,project,client);
        const saved = readCoordinator(project);
        let port = 0;
        const agents = coordinator((agentKey,provider,task,finish,session,parent) => jobs.launch(session,provider,finish,async () => {
            // A child works where its parent works. Without a parent it uses the project defaults.
            const refs = parent && (await sessions.list(project)).sessions.find(s => s.id === parent)?.refs;
            const from = refs && "cwdRef" in refs ? refs : undefined;
            const {checkout} = projects.resolve(project,from?.cwdRef);
            const environment = from?.environment ?? "docker", profile = from?.profile ?? (process.env.CCC_PROFILE || "default");
            return {size:{cols:80,rows:24},label:"Task",refs:{checkouts:[checkout.id],cwdRef:checkout.id,environment,profile,runtime:provider,...(parent ? {parent} : {})},
                command:agentCommand({environment,provider,cwd:checkout.path,profile,port,key:agentKey,task,entry})};
        }),undefined,{saved,save:value => { try { saveCoordinator(project,value); } catch (error) { console.error("Agent links not saved: " + (error as Error).message); } },
            resume:(session,provider,finish) => jobs.resume(session,provider,finish)});
        // Running agents know this port. Keep it, or say that they lost messaging.
        const listen = async (wanted: number) => { agents.server.listen(wanted,"127.0.0.1"); await once(agents.server,"listening"); };
        if (saved) await listen(saved.port).catch(async () => {
            console.error("Agents that already run in " + root + " cannot exchange messages: their port is in use. They keep running.");
            await listen(0);
        });
        else await listen(0);
        port = (agents.server.address() as {port: number}).port;
        const watch = (session: string) => void jobs.ended(session).then(end => { if (end && !closing) agents.close(session); });
        hosts.set(project,{coordinator:agents,port,root,watch});
        agents.save();
        // Terminals that ended while no server ran are closed now.
        const external = new Map(agents.external());
        for (const s of agents.registry.list()) if (s.phase === "open") {
            const terminal = external.get(s.id);
            if (!external.has(s.id)) watch(s.id);
            else if (terminal && survivor(terminal) === "gone") agents.close(s.id);
        }
        publishCoordinator(root,{port,admin:agents.admin});
    }
    /** One coordinator per project. */
    let refreshing = Promise.resolve();
    const refresh = () => refreshing = refreshing.catch(() => undefined).then(async () => {
        for (const project of projects.list(true)) {
            const known = hosts.get(project.id);
            const checkout = project.checkouts.find(c => c.path === known?.root && c.state === "ready") ?? project.checkouts.find(c => c.state === "ready");
            if (closing || !checkout) continue;
            if (!known) {
                // Archiving hides a project. Agents that still work in it keep their connection.
                if (project.archived && !readCoordinator(project.id)?.sessions.some(s => s.phase === "open" || s.phase === "running")) continue;
                await host(project.id,checkout.path).catch(error => console.error("Agents are unavailable in " + checkout.path + ": " + (error as Error).message));
            } else if (known.root !== checkout.path && !await folderIsServed(checkout.path)) {
                withdrawCoordinator(known.root,known.coordinator.admin);
                publishCoordinator(checkout.path,{port:known.port,admin:known.coordinator.admin});
                known.root = checkout.path;
            }
        }
    });
    const report = (error: unknown) => console.error("Background work: " + ((error as Error)?.message ?? String(error)).split("\n")[0]);
    const events = createEvents(Date.now,report);
    const watched = new Set<string>();
    function observe(project: string, session: string, runtime: string) {
        if (watched.has(session)) return;
        watched.add(session);
        void delegatedJobs(owner,project,client).ended(session).then(end => {
            watched.delete(session);
            if (!closing && end) events.publish({type:"session.ended",project,session,data:{runtime,known:end.known,...(end.exitCode === undefined ? {} : {exitCode:end.exitCode})}});
        }).catch(report);
    }
    const sessions = createSessions({projects,owner,entry,hosted:project => hosts.get(project),started(session) {
        const {runtime} = session.refs;
        events.publish({type:"session.started",project:session.project,session:session.id,data:{runtime}});
        observe(session.project,session.id,runtime);
    }});

    const dashboard = await startInbox(undefined,undefined,first?.checkout.path ?? homedir());
    const page = new URL(dashboard.url);
    let replace!: () => void;
    const replaced = new Promise<void>(done => { replace = done; });
    const control = {id,release:CLI_VERSION,startedAt,entry,replace,end:() => void stop()};
    const context: FeatureContext = {server:control,projects,owner,sessions,events,operations:nativeOperations(),services:{},origin:() => page.origin,report};
    const features = factories.map(create => create(context));
    const api = sessionApi({projects,owner,sessions,events,features,async changed() { await refresh(); events.publish({type:"project.changed"}); }});
    /** Requests this server adds. Everything else stays with the existing page handler. */
    async function extra(req: IncomingMessage, res: ServerResponse) {
        if (req.method !== "POST" || req.headers.host !== page.host || req.headers["content-type"] !== "application/json") return res.writeHead(403).end();
        if (req.url === "/control") {
            // Another `ccc agent serve` of this user. A browser always sends an Origin.
            const given = Buffer.from(req.headers.authorization ?? ""), expected = Buffer.from("Bearer " + key);
            if (req.headers.origin || given.length !== expected.length || !timingSafeEqual(given,expected)) return res.writeHead(403).end();
            try {
                const {action,path} = await body(req) as {action?: string; path?: unknown};
                if (action === "open" && typeof path === "string") { projects.open(path); await refresh(); }
                else if (action !== "hello") throw new Error("Unknown request");
                return reply(res,200,{id});
            } catch (error) { return reply(res,409,{message:(error as Error).message}); }
        }
        if (req.headers.origin !== page.origin) return res.writeHead(403).end();
        try {
            const {status,body:value} = await api(await body(req));
            return reply(res,status,value);
        } catch { return reply(res,409,{code:"invalid",message:"Invalid request."}); }
    }
    const server: Server = dashboard.server;
    const existing = server.listeners("request") as ((req: IncomingMessage, res: ServerResponse) => void)[];
    server.removeAllListeners("request");
    server.on("request",(req: IncomingMessage,res: ServerResponse) => {
        if (req.url === "/control" || req.url === page.pathname + "/api") void extra(req,res).catch(() => res.destroy());
        else for (const listener of existing) listener.call(server,req,res);
    });

    // Clients of every version find coordinators in run/, which may be deleted at any time.
    const republish = setInterval(() => {
        for (const {root,port,coordinator:agents} of hosts.values()) if (!closing && !coordinatorIsPublished(root,agents.admin)) {
            void folderIsServed(root).then(taken => {
                if (closing || taken) return;
                preparePrivateDirectory(agentsDirectory());
                publishCoordinator(root,{port,admin:agents.admin});
            }).catch(report);
        }
    },3000);
    /** Resolves when a successor can take over every port and file. */
    async function stop() {
        if (closing) return;
        closing = true;
        clearInterval(republish);
        withdrawServer(id);
        const ending = features.map(feature => Promise.resolve().then(() => feature.stop?.()).catch(report));
        for (const {root,coordinator:agents} of hosts.values()) {
            withdrawCoordinator(root,agents.admin);
            agents.detach();
        }
        owner.close();
        ending.push(new Promise<void>(done => server.close(() => done())));
        server.closeAllConnections();
        let limit: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(ending),new Promise(done => { limit = setTimeout(done,5000); })]);
        clearTimeout(limit);
    }
    try {
        await refresh();
        // Sessions that an earlier server started are watched again. Nothing is started for this.
        for (const project of projects.list(true)) for (const s of (await sessions.list(project.id)).sessions)
            if (s.source === "ccc" && s.state === "running") observe(project.id,s.id,s.refs.runtime);
        // A feature that cannot recover its own state must not keep the terminals unreachable.
        for (const feature of features) try { await feature.start?.(); } catch (error) { report(error); }
        publishServer({id,port:Number(page.port),key,url:dashboard.url,release:CLI_VERSION});
    } catch (error) { await stop(); throw error; }
    return {url:dashboard.url,stop,agents:!first || hosts.has(first.project.id),replaced};
}

/** `ccc agent serve`: adds this folder to the user's server, or becomes that server.
 *  `supervised`: the parent process starts the next server when this one is replaced. */
export async function serveUser(entry: string, folder?: string, supervised = false) {
    preparePrivateDirectory(agentsDirectory());
    preparePrivateDirectory(serverDirectory());
    const result = await withSharedMutationLockAsync(serverLock(),async () => {
        const running = await runningServer();
        if (!running) return {own:await become(entry,folder)};
        if (folder !== undefined) await openFolder(running,folder);
        return {running};
    },{waitMs:60000});
    if (result.running) {
        if (folder === undefined) return;
        console.log("CCC Web  " + result.running.url + "\nThis folder was added to the CCC server that already runs. Private local link with host shell access. Do not share it.");
        if (result.running.release !== CLI_VERSION) console.log("That server runs CCC " + result.running.release + ". Restart it in the server settings of the page to use " + CLI_VERSION + ". Open terminals keep running.");
        return;
    }
    const {own} = result;
    for (const signal of ["SIGINT","SIGTERM","SIGHUP"] as const) process.once(signal,() => void own.stop());
    void own.replaced.then(async () => {
        await own.stop();
        process.exit(supervised ? replaceCode : await superviseServers(serverProcess(entry)));
    });
    // The link opens a host shell. Never write it to a log file.
    if (folder === undefined && !process.stdout.isTTY) return;
    console.log("CCC Web  " + own.url + "\nPrivate local link with host shell access. Do not share it.");
    console.log(own.agents ? "CCC agent coordinator ready. Run ccc agent open claude or ccc agent open codex from this project."
        : "An earlier CCC server still coordinates agents in this folder. Stop it and restart this one to move them.");
    console.log("Open terminals keep running after this server stops.");
}
