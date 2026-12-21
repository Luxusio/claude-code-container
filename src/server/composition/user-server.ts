import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { inboxRequests } from "../../agent/presentation/inbox.js";
import { coordinator } from "../../agent/adapters/server.js";
import { extendedCommand } from "../../extension/composition/session-command.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient } from "../../terminal/adapters/owner-client.js";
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
import { createFileFeature } from "../../files/presentation/feature.js";
import { savedAddress, saveAddress } from "../../web/adapters/address.js";
import { createPageFeature } from "../../web/presentation/feature.js";
import { pastedImage } from "../../web/presentation/images.js";
import { reply, startPage } from "../../web/presentation/server.js";
import { features as factories } from "./features.js";
import { nativeOperations } from "./operations.js";
import { agentCommand, createSessions, type HostedProject } from "./sessions.js";

interface Host extends HostedProject { root: string }

async function become(entry: string, folder: string) {
    const id = randomUUID(), client = randomUUID(), key = randomBytes(32).toString("hex");
    const projects = nativeProjects();
    const owner = ownerClient();
    const first = projects.open(folder);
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
            const others = (from?.checkouts ?? []).filter(c => c !== checkout.id).map(c => projects.resolve(project,c));
            const environment = from?.environment ?? "docker", profile = from?.profile ?? (process.env.CCC_PROFILE || "default");
            return {size:{cols:80,rows:24},label:"Task",refs:{checkouts:[checkout.id,...others.map(o => o.checkout.id)],cwdRef:checkout.id,environment,profile,runtime:provider,...(parent ? {parent} : {})},
                command:agentCommand({environment,provider,cwd:checkout.path,profile,port,key:agentKey,task,folders:others.map(o => o.cwd),entry})};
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
    const services: FeatureContext["services"] = {};
    const sessions = createSessions({projects,owner,entry,hosted:project => hosts.get(project),extended:request => extendedCommand(services.extensions,request),started(session) {
        const {runtime} = session.refs;
        events.publish({type:"session.started",project:session.project,session:session.id,data:{runtime}});
        observe(session.project,session.id,runtime);
    }});

    const page = await startPage({address:savedAddress()});
    const context: FeatureContext = {projects,owner,sessions,events,operations:nativeOperations(),services,origin:() => page.origin,report};
    const features = [createPageFeature(),createFileFeature,...factories].map(create => create(context));
    // A feature may have connected, moved or removed a folder.
    events.subscribe(event => { if (event.type === "project.changed" && !closing) refresh().catch(report); });
    const api = sessionApi({projects,owner,sessions,events,features,async changed() { await refresh(); events.publish({type:"project.changed"}); }});
    page.serve({api,rpc:inboxRequests(),image:pastedImage(projects,sessions),async control(req,res,body) {
        // Another `ccc agent serve` of this user. A browser always sends an Origin.
        const given = Buffer.from(req.headers.authorization ?? ""), expected = Buffer.from("Bearer " + key);
        if (req.headers.origin || given.length !== expected.length || !timingSafeEqual(given,expected)) return void res.writeHead(403).end();
        try {
            const {action,path} = await body() as {action?: string; path?: unknown};
            if (action === "open" && typeof path === "string") { projects.open(path); await refresh(); events.publish({type:"project.changed"}); }
            else if (action !== "hello") throw new Error("Unknown request");
            reply(res,200,{id});
        } catch (error) { reply(res,409,{message:(error as Error).message}); }
    }});
    const {server} = page;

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
    function stop() {
        if (closing) return;
        closing = true;
        clearInterval(republish);
        withdrawServer(id);
        for (const feature of features) void Promise.resolve().then(() => feature.stop?.()).catch(report);
        for (const {root,coordinator:agents} of hosts.values()) {
            withdrawCoordinator(root,agents.admin);
            agents.detach();
        }
        owner.close();
        server.close();
        server.closeAllConnections();
    }
    try {
        await refresh();
        // Sessions that an earlier server started are watched again. Nothing is started for this.
        for (const project of projects.list(true)) for (const s of (await sessions.list(project.id)).sessions)
            if (s.source === "ccc" && s.state === "running") observe(project.id,s.id,s.refs.runtime);
        // A feature that cannot recover its own state must not keep the terminals unreachable.
        for (const feature of features) try { await feature.start?.(); } catch (error) { report(error); }
        saveAddress(page.address);
        publishServer({id,port:page.address.port,key,url:page.url,release:CLI_VERSION});
    } catch (error) { stop(); throw error; }
    return {url:page.url,stop,agents:hosts.has(first.project.id)};
}

/** `ccc agent serve`: adds this folder to the user's server, or becomes that server. */
export async function serveUser(entry: string, folder: string) {
    preparePrivateDirectory(agentsDirectory());
    preparePrivateDirectory(serverDirectory());
    const result = await withSharedMutationLockAsync(serverLock(),async () => {
        const running = await runningServer();
        if (!running) return {own:await become(entry,folder)};
        await openFolder(running,folder);
        return {running};
    },{waitMs:60000});
    if (result.running) {
        console.log("CCC Web  " + result.running.url + "\nThis folder was added to the CCC server that already runs. Private local link with host shell access. Do not share it.");
        if (result.running.release !== CLI_VERSION) console.log("That server runs CCC " + result.running.release + ". Restart it to use " + CLI_VERSION + ". Open terminals keep running.");
        return;
    }
    const {own} = result;
    for (const signal of ["SIGINT","SIGTERM","SIGHUP"] as const) process.once(signal,own.stop);
    console.log("CCC Web  " + own.url + "\nPrivate local link with host shell access. Do not share it.");
    console.log(own.agents ? "CCC agent coordinator ready. Run ccc agent open claude or ccc agent open codex from this project."
        : "An earlier CCC server still coordinates agents in this folder. Stop it and restart this one to move them.");
    console.log("Open terminals keep running after this server stops.");
}
