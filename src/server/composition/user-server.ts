import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { coordinator } from "../../agent/adapters/server.js";
import { extendedCommand } from "../../extension/composition/session-command.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient } from "../../terminal/adapters/owner-client.js";
import { requireHelper } from "../../system/adapters/helpers.js";
import { serverProcess } from "../../system/adapters/installation.js";
import { replaceServer } from "../../system/adapters/supervisor.js";
import { survivor } from "../../terminal/adapters/node-pty.js";
import { preparePrivateDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { agentsDirectory, coordinatorIsPublished, folderIsServed, openFolder, coordinatorIsSaved, publishCoordinator, publishServer, republishServer, readCoordinator, runningServer, saveCoordinator,
    serverDirectory, serverLock, withdrawCoordinator, withdrawServer } from "../adapters/state.js";
import { delegatedJobs } from "../adapters/jobs.js";
import { createEvents } from "../application/events.js";
import { ServerError } from "../adapters/errors.js";
import { sessionApi } from "../presentation/api.js";
import { askBeforeDisconnect, type Feature, type FeatureContext } from "../presentation/feature.js";
import type { AccountAssignment } from "../presentation/services.js";
import { createFileFeature } from "../../files/presentation/feature.js";
import { savedAddress, saveAddress } from "../../web/adapters/address.js";
import { createPageFeature } from "../../web/presentation/feature.js";
import { pastedImage } from "../../web/presentation/images.js";
import { received, reply, startPage } from "../../web/presentation/server.js";
import { features as factories } from "./features.js";
import { nativeOperations } from "./operations.js";
import { agentCommand, agentContainer, createSessions, type HostedProject } from "./sessions.js";

interface Host extends HostedProject { root: string; project: string }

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
        const agents = coordinator((agentKey,provider,task,finish,session,parent) => {
            let account: AccountAssignment | undefined;
            return jobs.launch(session,provider,finish,async () => {
                // A child works where its parent works. Without a parent it uses the project defaults.
                const refs = parent && (await sessions.list(project)).sessions.find(s => s.id === parent)?.refs;
                const from = refs && "cwdRef" in refs ? refs : undefined;
                const {checkout} = projects.resolve(project,from?.cwdRef);
                const others = (from?.checkouts ?? []).filter(c => c !== checkout.id).map(c => projects.resolve(project,c));
                const environment = from?.environment ?? "docker", profile = from?.profile ?? (process.env.CCC_PROFILE || "default");
                if (environment === "docker") {
                    await requireHelper("session");
                    account = await context.services.accounts?.assign({session,profile,runtime:provider});
                }
                // Work for an agent of the user's own terminal starts there as before, through the ordinary command.
                const container = environment === "docker" && from ? agentContainer({provider,cwd:checkout.path,profile,account}) : undefined;
                return {size:{cols:80,rows:24},label:"Task",refs:{checkouts:[checkout.id,...others.map(o => o.checkout.id)],cwdRef:checkout.id,environment,profile,runtime:provider,...(parent ? {parent} : {})},
                    command:agentCommand({environment,provider,cwd:checkout.path,profile,port,key:agentKey,task,folders:others.map(o => o.cwd),entry,account,container})};
            },pid => pid === undefined ? account?.failed() : account?.started(pid));
        },undefined,{saved,save:value => { try { saveCoordinator(project,value); } catch (error) { console.error("Agent links not saved: " + (error as Error).message); } },
            resume:(session,provider,finish) => jobs.resume(session,provider,finish)},(session,id) => void sessions.list(project).then(({sessions:open}) => {
            const refs = open.find(s => s.id === session && s.source === "ccc")?.refs;
            if (refs && "environment" in refs) services.accounts?.conversation?.(session,id,{runtime:refs.runtime,...(refs.environment === "docker" ? {profile:refs.profile} : {})});
        }).catch(report));
        // Running agents know this port. Keep it, or say that they lost messaging.
        const listen = async (wanted: number) => { agents.server.listen(wanted,"127.0.0.1"); await once(agents.server,"listening"); };
        if (saved) await listen(saved.port).catch(async () => {
            console.error("Agents that already run in " + root + " cannot exchange messages: their port is in use. They keep running.");
            await listen(0);
        });
        else await listen(0);
        port = (agents.server.address() as {port: number}).port;
        const watch = (session: string) => void jobs.ended(session).then(end => { if (end && !closing) agents.close(session); });
        hosts.set(project,{coordinator:agents,port,root,watch,project});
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
    const sessions = createSessions({projects,owner,entry,hosted:project => hosts.get(project),async host(project) {
        if (!hosts.has(project)) await refresh();
        const found = hosts.get(project);
        if (found) return found;
        const root = projects.resolve(project).checkout.path;
        if (await folderIsServed(root)) throw new ServerError("older-server","An earlier CCC server still serves this project. Stop it, then try again.");
        throw new ServerError("agents-unavailable","Agents cannot be started in this project now. Details are in the output of the CCC server.");
    },accounts:() => services.accounts,extended:request => extendedCommand(services.extensions,request),started(session) {
        const {runtime,checkouts,parent} = session.refs;
        events.publish({type:"session.started",project:session.project,session:session.id,data:{runtime,checkouts,...(session.requestId ? {requestId:session.requestId} : {}),...(parent ? {parent} : {})}});
        observe(session.project,session.id,runtime);
    }});

    const page = await startPage({address:savedAddress()});
    let replace!: () => void;
    const replaced = new Promise<void>(done => { replace = done; });
    const context: FeatureContext = {server:{id,release:CLI_VERSION,startedAt,entry,replace,end},projects,owner,sessions,agents:() => Array.from(hosts,([project,{coordinator}]) => ({project,registry:coordinator.registry})),
        events,operations:nativeOperations(),services,origin:() => page.origin,report,beforeDisconnect:(project,checkout) => askBeforeDisconnect(features,project,checkout)};
    const features: Feature[] = [createPageFeature(),createFileFeature,...factories].map(create => create(context));
    // A feature may have connected, moved or removed a folder.
    events.subscribe(event => { if (event.type === "project.changed" && !closing) refresh().catch(report); });
    const api = sessionApi({projects,owner,sessions,events,features,async changed() { await refresh(); events.publish({type:"project.changed"}); }});
    /** Another `ccc agent serve` of this user. */
    async function control(req: IncomingMessage, res: ServerResponse) {
        const given = Buffer.from(req.headers.authorization ?? ""), expected = Buffer.from("Bearer " + key);
        if (req.headers["content-type"] !== "application/json" || given.length !== expected.length || !timingSafeEqual(given,expected)) return void res.writeHead(403).end();
        try {
            const {action,path} = JSON.parse((await received(req,131072)).toString("utf8")) as {action?: string; path?: unknown};
            if (action === "open" && typeof path === "string") { projects.open(path); await refresh(); events.publish({type:"project.changed"}); }
            else if (action === "hello") repair();
            else throw new Error("Unknown request");
            reply(res,200,{id});
        } catch (error) { reply(res,409,{message:(error as Error).message}); }
    }
    const hooks = new Map(features.flatMap(f => Object.entries(f.hooks ?? {})));
    async function hook(req: IncomingMessage, res: ServerResponse) {
        const [,name,path] = /^\/hooks\/([a-z-]{1,40})\/([A-Za-z0-9-]{1,100})$/.exec(req.url ?? "") ?? [];
        const handle = hooks.get(name);
        if (!handle) return void res.writeHead(403).end();
        const content = Number(req.headers["content-length"] ?? 0) > 262144 ? undefined : await received(req,262144).catch(() => undefined);
        if (!content) { res.setHeader("Connection","close"); return reply(res,413,{code:"too-large"}); }
        const {status,body} = await handle({path,headers:req.headers,body:content});
        reply(res,status,body);
    }
    page.serve({api,image:pastedImage(projects,sessions),
        outside:(req,res) => req.url === "/control" ? control(req,res) : hook(req,res).catch(error => { report(error); res.destroy(); })});
    const {server} = page;

    const descriptor = {id,port:page.port,key,url:page.url,release:CLI_VERSION};
    /** The server's own address and saved links, wherever they were deleted. */
    function repair() {
        try {
            republishServer(descriptor);
            for (const {coordinator:agents,project} of hosts.values()) if (!coordinatorIsSaved(project)) agents.save(true);
        } catch (error) { report(error); }
    }
    // Clients of every version find coordinators in run/, which may be deleted at any time.
    const republish = setInterval(() => {
        if (closing) return;
        repair();
        for (const {root,port,coordinator:agents} of hosts.values()) if (!closing && !coordinatorIsPublished(root,agents.admin)) {
            void folderIsServed(root).then(taken => {
                if (closing || taken) return;
                preparePrivateDirectory(agentsDirectory());
                publishCoordinator(root,{port,admin:agents.admin});
            }).catch(report);
        }
    },3000);
    async function shut() {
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
    let stopping: Promise<void> | undefined, unwanted = false;
    /** Resolves when a successor can take over every port and file. */
    function stop() { return stopping ??= shut(); }
    /** The user wants no server, so a restart that was just accepted no longer counts. */
    function end() { unwanted = true; void stop(); }
    try {
        await refresh();
        // The page and other folders must stay usable even if one list cannot be read now.
        // Sessions that an earlier server started are watched again. Nothing is started for this.
        for (const project of projects.list(true)) try {
            for (const s of (await sessions.list(project.id)).sessions) if (s.source === "ccc" && s.state === "running") observe(project.id,s.id,s.refs.runtime);
        } catch (error) { report(error); }
        // A feature that cannot recover its own state must not keep the terminals unreachable.
        for (const feature of features) try { await feature.start?.(); } catch (error) { report(error); }
        saveAddress(page.address);
        publishServer(descriptor);
    } catch (error) { await stop(); throw error; }
    return {url:page.url,stop,end,stopped:() => unwanted,agents:!first || hosts.has(first.project.id),replaced};
}

const homeNote = "The home folder itself is not added. Run ccc agent serve in a project folder to add it.";
/** `ccc agent serve`: adds this folder to the user's server, or becomes that server. The login item names no folder.
 *  `parent`: the process that starts the next server when this one is replaced. */
export async function serveUser(entry: string, folder?: string, parent?: number) {
    // The shell that started an earlier server may have had a temporary folder of its own, which is gone by now.
    for (const name of ["TMPDIR","TMP","TEMP"]) if (process.env[name] && !existsSync(process.env[name])) delete process.env[name];
    // New terminals open in the home folder. Asking for the address there must not make all of it a project.
    const project = folder === realpathSync(homedir()) ? undefined : folder;
    preparePrivateDirectory(agentsDirectory());
    preparePrivateDirectory(serverDirectory());
    const result = await withSharedMutationLockAsync(serverLock(),async () => {
        const running = await runningServer();
        if (!running) return {own:await become(entry,project)};
        if (project !== undefined) await openFolder(running,project);
        return {running};
    },{waitMs:60000});
    if (result.running) {
        if (folder === undefined) return;
        console.log("CCC Web  " + result.running.url + "\n" + (project === undefined ? homeNote : "This folder was added to the CCC server that already runs.") + " Private local link with host shell access. Do not share it.");
        if (result.running.release !== CLI_VERSION) console.log("That server runs CCC " + result.running.release + ". Restart it in the server settings of the page to use " + CLI_VERSION + ". Open terminals keep running.");
        return;
    }
    const {own} = result;
    for (const signal of ["SIGINT","SIGTERM","SIGHUP"] as const) process.once(signal,own.end);
    void own.replaced.then(async () => process.exit(await replaceServer(own,serverProcess(entry),parent)));
    // The link opens a host shell. Never write it to a log file.
    if (folder === undefined && !process.stdout.isTTY) return;
    console.log("CCC Web  " + own.url + "\nPrivate local link with host shell access. Do not share it. It changes when this server is started again. Pages that are open then reconnect by themselves.");
    console.log(folder !== undefined && project === undefined ? homeNote : own.agents ? "CCC agent coordinator ready. Run ccc agent open claude or ccc agent open codex from this project."
        : "An earlier CCC server still coordinates agents in this folder. Stop it and restart this one to move them.");
    console.log("Open terminals keep running after this server stops.");
}
