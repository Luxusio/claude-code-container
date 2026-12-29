import { useProxy } from "../../local-connections.js";
import { realPath } from "../../real-path.js";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { turnLog } from "../../failure/adapters/log-file.js";
import { noted, reporter } from "../../failure/adapters/incidents.js";
import { agentsCommit, namesFromPrompt, restoresSessions } from "../../home/presentation/settings.js";
import { extendedCommand } from "../../plugin/composition/session-command.js";
import { drives } from "../../project/adapters/drives.js";
import { ProjectError } from "../../project/domain/registry.js";
import { nativeProjects } from "../../project/composition/native.js";
import { ownerClient, type OwnerReplies } from "../../terminal/adapters/owner-client.js";
import { currentEntry, serverProcess } from "../../system/adapters/installation.js";
import { loginLog } from "../../system/adapters/login-item.js";
import { parentWatch, replaceServer } from "../../system/adapters/supervisor.js";
import { preparePrivateDirectory } from "../../terminal/adapters/state.js";
import { CLI_VERSION } from "../../utils.js";
import { withSharedMutationLockAsync } from "@ccc/device-lab/device-lab-shared-state.js";
import { agentsDirectory, openFolder, publishServer, republishServer, runningServer, serverDirectory, serverLock, withdrawServer } from "../adapters/state.js";
import { removeOldBackups } from "../adapters/json-store.js";
import { closedSessions, laterArchives, restoredSessions } from "../adapters/closed.js";
import { sessionNames } from "../adapters/names.js";
import { outputOf, sessionEnd } from "../adapters/jobs.js";
import { conversationIn } from "../../agent/adapters/native.js";
import { createEvents } from "../application/events.js";
import { endKey } from "../presentation/services.js";
import { sessionApi } from "../presentation/api.js";
import { askBeforeDisconnect, type Feature, type FeatureContext } from "../presentation/feature.js";
import { earlierContainers } from "../../folders-of-containers.js";
import { foldersBeingRemoved } from "../../git/adapters/lock.js";
import { createFileFeature } from "../../files/presentation/feature.js";
import { savedAddress, saveAddress } from "../../web/adapters/address.js";
import { createPageFeature } from "../../web/presentation/feature.js";
import { removeUnsent } from "../../talk/adapters/attachments.js";
import { attachedFile } from "../../talk/presentation/attach.js";
import { pastedImage } from "../../web/presentation/images.js";
import { startPage } from "../../web/presentation/server.js";
import { agentHosts } from "./agent-hosts.js";
import { createComputerFeature } from "./computers.js";
import { delegation } from "./delegation.js";
import { offered, withAutomation } from "../../features.js";
import { nativeOperations } from "./operations.js";
import { outsideRequests } from "./outside-requests.js";
import { sessionClosing } from "./closing.js";
import { lossesWhileRunning, restoreSessions } from "./restoring.js";
import { pastTalks } from "./past-talks.js";
import { preparedContainer } from "../adapters/containers.js";
import { runningCommands } from "../adapters/other-terminals.js";
import { createSessions, openedByServer } from "./sessions.js";

/** The app notes beside its copy of CCC which one that is, see desktop/build/build.mjs. Two copies can have the same version. */
function buildOf(entry: string): {build?: string} {
    try {
        const build = readFileSync(join(dirname(entry),"../../build"),"utf8").trim();
        return /^[\w.-]{1,80}$/.test(build) ? {build} : {};
    } catch { return {}; } // it is no copy of the app
}

/** Without a folder it serves the projects that are already connected. `findable`: from now on others can find it, so it must end in order. */
async function become(entry: string, folder: string | undefined, findable: (end: () => void) => void) {
    const startedAt = Date.now();
    // Before the first request to a service.
    useProxy();
    const id = randomUUID(), client = randomUUID(), key = randomBytes(32).toString("hex");
    const projects = nativeProjects();
    projects.keep();
    const owner = ownerClient();
    const first = folder === undefined ? undefined : projects.open(folder);
    // Before anything else touches a folder, because one on a drive that is gone would keep the page from opening.
    await projects.look();
    let closing = false;
    const report = reporter(() => closing);
    removeOldBackups(Date.now(),report);
    removeUnsent(Date.now(),report);
    turnLog(loginLog());
    const events = createEvents(Date.now,report);
    const watched = new Set<string>();
    function observe(project: string, session: string, runtime: string) {
        if (watched.has(session)) return;
        watched.add(session);
        void sessionEnd(owner,project,session).then(async end => {
            // Whoever hears of the end finds the conversation.
            if (!closing && end) await noteRun(project,session,runtime).catch(report);
            watched.delete(session);
            if (!closing && end) events.publish({type:"session.ended",project,session,data:{runtime,known:end.known,...(end.exitCode === undefined ? {} : {exitCode:end.exitCode})}});
        }).catch(report);
    }
    /** A run of Antigravity names its conversation only in what it wrote, see `conversationIn`. */
    async function noteRun(project: string, id: string, runtime: string) {
        const {accounts} = services;
        if (runtime !== "antigravity" || !accounts?.conversation || accounts.conversationsOf?.([id]).has(id)) return;
        const found = (await sessions.list(project)).sessions.find(s => s.id === id && s.source === "ccc");
        if (!found || !("mode" in found) || found.mode !== "pipe") return;
        const conversation = conversationIn(await outputOf(owner,{project,id,client}));
        if (conversation !== undefined) accounts.conversation(id,conversation,{runtime:"antigravity",...(found.refs.environment === "docker" ? {profile:found.refs.profile} : {})});
    }
    const services: FeatureContext["services"] = {};
    const names = sessionNames({enabled:namesFromPrompt,report}), closed = closedSessions(), later = laterArchives(), restored = restoredSessions();
    let stays: ReturnType<typeof setInterval> | undefined;
    const losses = lossesWhileRunning({sessions:{list:project => sessions.list(project)},restored,report});
    const ends = sessionClosing({owner,closed,client,report,changed:(project,session) => { events.publish({type:"session.closed",project,session}); }});
    /** The process of a session or a job exists. Rules recognise by these facts what they caused themselves. */
    function started({project,id,requestId,refs:{runtime,checkouts,parent}}: OwnerReplies["start"]) {
        events.publish({type:"session.started",project,session:id,data:{runtime,checkouts,...(requestId ? {requestId} : {}),...(parent ? {parent} : {})}});
        observe(project,id,runtime);
    }
    const accounts = () => services.accounts, plugins = () => services.plugins, tasks = () => services.tasks, assistant = () => services.assistant, threads = () => services.threads, talk = () => services.talk, environments = () => services.environments, borrow = () => services.borrow, automations = () => services.automations, applets = () => services.applets;
    const work = delegation({projects,events,entry,client,sessions:() => sessions,accounts,plugins,tasks,assistant,threads,talk,environments,borrow,automations,applets,started,report,names,commits:agentsCommit,
        usualProfile:project => services.environments?.standard(project).profile});
    const hosts = agentHosts({projects,owner,client,sessions:() => sessions,inbox:() => services.inbox,coordinate:work.coordinate,report});
    const {refresh,hosted,hosting} = hosts;
    const past = pastTalks({projects,profiles:() => accounts()?.profiles().map(p => p.id) ?? ["default"],report,container:preparedContainer,earlier:earlierContainers});
    const sessions = createSessions({projects,owner,entry,report,past,elsewhere:runningCommands(),names,closed,makeRoom:ends.makeRoom,later,restored,lost:losses.lost,hosted,host:hosting,foldersBeingRemoved,accounts,plugins,started,nameOf:(project,conversation) => threads()?.nameOf(project,conversation),
        archived:(project,session) => events.publish({type:"session.archived",project,session}),
        extended:(request,hold) => extendedCommand(services.contributions,request,hold)});
    services.delegation = work.service(hosted,hosting);

    const page = await startPage({address:savedAddress(),automation:withAutomation()});
    let replace!: () => void;
    const replaced = new Promise<void>(done => { replace = done; });
    const operations = nativeOperations();
    const context: FeatureContext = {server:{id,release:CLI_VERSION,startedAt,entry,replace,end},projects,owner,sessions:openedByServer(sessions),agents:hosts.agents,
        events,operations,services,origin:() => page.origin,origins:() => page.origins,viewAddress:page.views.address,report,
        async beforeRemove(folder) {
            const at = projects.find(folder.path);
            if (at && sessions.isStarting(at.project.id,at.checkout.id)) throw new ProjectError("in-use","End the sessions in this folder first.");
            await askBeforeDisconnect(features,folder);
        },
        holdFolder:sessions.holdFolder,
    };
    const features: Feature[] = [createPageFeature(),createFileFeature,createComputerFeature({page}),...offered()].map(create => create(context));
    // Somebody archived it while it ran. Its CLI can be told only now.
    events.subscribe(({type,project,session}) => {
        if (type !== "session.ended" || !project || !session || closing) return;
        void sessions.list(project).then(async ({sessions:all}) => {
            if (all.some(s => s.id === session && s.source === "ccc" && s.completed)) await sessions.archiveOf(project,session,true);
        }).catch(report);
    });
    // A feature may have connected, moved or removed a folder.
    events.subscribe(event => { if (event.type === "project.changed" && !closing) refresh().catch(report); });
    /** Open pages are told first. Setting up the agents can take long, and a start waits for that itself. */
    async function changed() {
        events.publish({type:"project.changed"});
        await refresh();
    }
    const unwatch = drives.onChange(() => { if (!closing) changed().catch(report); });
    const api = sessionApi({projects,owner,sessions,events,closing:ends,features,operations,agents:project => hosted(project)?.coordinator.registry,changed});
    const outside = outsideRequests({server:{id,key,origins:page.origins,...buildOf(entry)},features,repair,report,async open(path) {
        projects.open(path);
        await changed();
    },async start(session) {
        const {project,checkout} = projects.open(session.folder);
        await changed();
        return sessions.startTyped(session,project.id,checkout.id);
    }});
    page.serve({api:(request,from) => api(request,from !== undefined),happened:() => events.since(Infinity).sequence,image:pastedImage(projects,sessions),file:attachedFile(projects),outside});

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
        try { hosts.look(); } catch (error) { report(error); }
    },3000);
    async function shut() {
        closing = true;
        unwatch();
        ends.stop();
        clearInterval(republish);
        withdrawServer(id);
        clearInterval(stays);
        const ending = features.map(feature => Promise.resolve().then(() => feature.stop?.()).catch(report));
        hosts.close();
        owner.close();
        ending.push(page.close());
        ending.push(page.views.close());
        let limit: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(ending),new Promise(done => { limit = setTimeout(done,5000); })]);
        clearTimeout(limit);
    }
    let stopping: Promise<void> | undefined, unwanted = false;
    /** Resolves when a successor can take over every port and file. */
    function stop() { return stopping ??= shut(); }
    /** The user wants no server, so a restart that was just accepted no longer counts. */
    let over!: () => void;
    const ended = new Promise<void>(done => { over = done; });
    function end() {
        if (unwanted) return;
        unwanted = true;
        // No server follows that could end what the user has closed.
        let limit: ReturnType<typeof setTimeout> | undefined;
        void Promise.race([ends.endAll().catch(report),new Promise(done => { limit = setTimeout(done,5000); })]).finally(() => { clearTimeout(limit); }).then(stop).finally(over);
    }
    try {
        await refresh();
        // The page and other folders must stay usable even if one list cannot be read now.
        // Sessions that an earlier server started are watched again. Nothing is started for this.
        for (const project of projects.list(true)) try {
            for (const s of (await sessions.list(project.id)).sessions) {
                if (s.source === "ccc" && s.state === "running") observe(project.id,s.id,s.refs.runtime);
                // It ended while no server did.
                else if (s.source === "ccc" && s.state === "exited") void noteRun(project.id,s.id,s.refs.runtime).catch(report);
            }
        } catch (error) { report(error); }
        // A feature that cannot recover its own state must not keep the terminals unreachable.
        for (const feature of features) try { await feature.start?.(); } catch (error) { report(error); }
        saveAddress(page.address);
        findable(end);
        publishServer(descriptor);
        // The page asks for them as soon as it opens, and the first look goes through all files.
        void past.everywhere();
        try { ends.resume(); } catch (error) { report(error); }
        void sessions.archiveLeft().catch(report);
        // The page is there meanwhile and shows them one by one.
        void restoreSessions({projects:() => projects.list().map(p => p.id),sessions,restored,names,enabled:restoresSessions,closing:() => closing,report,goesOn:id => { services.inbox?.close(endKey(id)); },finished:found => { losses.begin(found); stays = setInterval(losses.look,60000); stays.unref(); }}).catch(report);
    } catch (error) { await stop(); throw error; }
    return {url:page.url,stop,end,ended,stopped:() => unwanted,agents:!first || hosted(first.project.id) !== undefined,replaced,
        /** Another program has the usual port, so the pages of the server before may not find this one. */
        elsewhere:page.address.ports[0] !== undefined && !page.origins.includes("http://127.0.0.1:" + page.address.ports[0])};
}

const homeNote = "The home folder itself is not added. Run ccc agent serve in a project folder to add it.";
/** `ccc agent serve`: adds this folder to the user's server, or becomes that server. The login item names no folder.
 *  `parent`: the process that starts the next server when this one is replaced. */
export async function serveUser(entry: string, folder?: string, parent?: number) {
    // The shell that started an earlier server may have had a temporary folder of its own, which is gone by now.
    for (const name of ["TMPDIR","TMP","TEMP"]) if (process.env[name] && !existsSync(process.env[name])) delete process.env[name];
    // New terminals open in the home folder. Asking for the address there must not make all of it a project.
    const project = folder === realPath(homedir()) ? undefined : folder;
    preparePrivateDirectory(agentsDirectory());
    preparePrivateDirectory(serverDirectory());
    // Not once: a terminal window that closes can send the same signal twice, and the second one would end this process at once.
    const signals = ["SIGINT","SIGTERM","SIGHUP"] as const;
    let watching = () => {};
    const result = await withSharedMutationLockAsync(serverLock(),async () => {
        const running = await runningServer();
        if (!running) {
            // Not earlier: a start that hangs ends at once, for example with Ctrl+C.
            return {own:await become(entry,project,end => {
                for (const signal of signals) process.on(signal,end);
                watching = () => { for (const signal of signals) process.off(signal,end); };
            })};
        }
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
    // One fault must not end the page, the hooks and the messages of every project.
    process.on("uncaughtException",error => noted("Unexpected",error));
    process.on("unhandledRejection",error => noted("Unexpected",error));
    // Whatever a feature has left open: nobody can reach this process any more, so it must not stay.
    void own.ended.then(() => { setTimeout(() => process.exit(),3000).unref(); });
    const hasParent = parentWatch(parent);
    void own.replaced.then(async () => process.exit(await replaceServer({...own,
        // It ends as soon as its successor has, not some seconds after a signal.
        watching},() => serverProcess(currentEntry(entry)),parent,undefined,hasParent)));
    // The link opens a host shell. Never write it to a log file.
    if (folder === undefined && !process.stdout.isTTY) return;
    console.log("CCC Web  " + own.url + "\nPrivate local link with host shell access. Do not share it. It changes when this server is started again. "
        + (own.elsewhere ? "Another program uses the usual port of CCC, so pages that are still open may need this link." : "Pages that are open then reconnect by themselves."));
    console.log(folder !== undefined && project === undefined ? homeNote : own.agents ? "CCC agent coordinator ready. Run ccc agent open claude or ccc agent open codex from this project."
        : "An earlier CCC server still coordinates agents in this folder. Stop it and restart this one to move them.");
    console.log("Open terminals keep running after this server stops.");
}
