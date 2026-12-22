import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { namesFromPrompt } from "../../home/presentation/settings.js";
import { extendedCommand } from "../../extension/composition/session-command.js";
import { ProjectError } from "../../project/domain/registry.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient, type OwnerReplies } from "../../terminal/adapters/owner-client.js";
import { serverProcess } from "../../system/adapters/installation.js";
import { replaceServer } from "../../system/adapters/supervisor.js";
import { preparePrivateDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { agentsDirectory, openFolder, publishServer, republishServer, runningServer, serverDirectory, serverLock, withdrawServer } from "../adapters/state.js";
import { sessionNames } from "../adapters/names.js";
import { delegatedJobs } from "../adapters/jobs.js";
import { createEvents } from "../application/events.js";
import { sessionApi } from "../presentation/api.js";
import { askBeforeDisconnect, type Feature, type FeatureContext } from "../presentation/feature.js";
import { createFileFeature } from "../../files/presentation/feature.js";
import { savedAddress, saveAddress } from "../../web/adapters/address.js";
import { createPageFeature } from "../../web/presentation/feature.js";
import { pastedImage } from "../../web/presentation/images.js";
import { received, reply, startPage } from "../../web/presentation/server.js";
import { agentHosts } from "./agent-hosts.js";
import { delegation } from "./delegation.js";
import { features as factories } from "./features.js";
import { nativeOperations } from "./operations.js";
import { createSessions } from "./sessions.js";

/** Without a folder it serves the projects that are already connected. */
async function become(entry: string, folder?: string) {
    const startedAt = Date.now();
    const id = randomUUID(), client = randomUUID(), key = randomBytes(32).toString("hex");
    const projects = nativeProjects();
    projects.keep();
    const owner = ownerClient();
    const first = folder === undefined ? undefined : projects.open(folder);
    let closing = false;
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
    const names = sessionNames({enabled:namesFromPrompt,report});
    /** The process of a session or a job exists. Rules recognise by these facts what they caused themselves. */
    function started({project,id,requestId,refs:{runtime,checkouts,parent}}: OwnerReplies["start"]) {
        events.publish({type:"session.started",project,session:id,data:{runtime,checkouts,...(requestId ? {requestId} : {}),...(parent ? {parent} : {})}});
        observe(project,id,runtime);
    }
    const accounts = () => services.accounts;
    const work = delegation({projects,events,entry,client,sessions:() => sessions,accounts,started,report,names});
    const hosts = agentHosts({projects,owner,client,sessions:() => sessions,inbox:() => services.inbox,coordinate:work.coordinate,report});
    const {refresh,hosted,hosting} = hosts;
    const sessions = createSessions({projects,owner,entry,report,names,hosted,host:hosting,accounts,started,
        extended:(request,hold) => extendedCommand(services.extensions,request,hold)});
    services.delegation = work.service(hosted,hosting);

    const page = await startPage({address:savedAddress()});
    let replace!: () => void;
    const replaced = new Promise<void>(done => { replace = done; });
    const context: FeatureContext = {server:{id,release:CLI_VERSION,startedAt,entry,replace,end},projects,owner,sessions,agents:hosts.agents,
        events,operations:nativeOperations(),services,origin:() => page.origin,report,
        async beforeDisconnect(project,checkout) {
            if (sessions.isStarting(project,checkout)) throw new ProjectError("in-use","End the sessions in this folder first.");
            await askBeforeDisconnect(features,project,checkout);
        },holdFolder:sessions.holdFolder};
    const features: Feature[] = [createPageFeature(),createFileFeature,...factories].map(create => create(context));
    // A feature may have connected, moved or removed a folder.
    events.subscribe(event => { if (event.type === "project.changed" && !closing) refresh().catch(report); });
    const api = sessionApi({
        projects,owner,sessions,events,features,agents:project => hosted(project)?.coordinator.registry,
        async changed() { await refresh(); events.publish({type:"project.changed"}); },
    });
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
        let large = Number(req.headers["content-length"] ?? 0) > 262144;
        const content = large ? undefined : await received(req,262144).catch((error: {code?: string}) => { large = error.code === "request-large"; return undefined; });
        if (!content) {
            if (large) for (const {hookTooLarge} of features) try { hookTooLarge?.[name]?.(path); } catch (error) { report(error); }
            res.setHeader("Connection","close");
            return reply(res,413,{code:"too-large"});
        }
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
            hosts.saveMissing();
        } catch (error) { report(error); }
    }
    const republish = setInterval(() => {
        repair();
        hosts.look();
    },3000);
    async function shut() {
        closing = true;
        clearInterval(republish);
        withdrawServer(id);
        const ending = features.map(feature => Promise.resolve().then(() => feature.stop?.()).catch(report));
        hosts.close();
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
    return {url:page.url,stop,end,stopped:() => unwanted,agents:!first || hosted(first.project.id) !== undefined,replaced};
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
