import { active, affected, mayRun, record, unseen, usualChoice } from "../domain/environment.js";
import type { Action, Observation, Operation, Place, Saved, Wish } from "../domain/environment.js";
import type { LeavingFolder } from "../../project/domain/index.js";
import type { EnvironmentPorts } from "../ports/environments.js";

export interface Target { project: string; checkout?: string; profile?: string }
export interface Consent { container: string; accepted: string[] }

/** Built-in environments. Plugins may add more, so nothing may assume that these are all. */
const builtin = [{id:"docker",title:"Docker",prepares:true},{id:"local",title:"Local",prepares:false}];
const follow = 1000, silent = 30000;

export function createEnvironments(ports: EnvironmentPorts) {
    const following = new Map<string,() => void>();
    const reading = new Map<string,Promise<Observation>>();
    /** Which container was there at the last look. */
    const known = new Map<string,string>();
    const list = () => builtin.map(e => ({...e,source:"ccc"}));

    const profile = (value = "default") => {
        if (!ports.profiles().includes(value)) throw ports.refuse("unknown-profile","Select an existing profile.");
        return value;
    };
    const local = "Local uses the login of this computer. Select Docker for a CCC profile.";
    const place = (target: Target, fresh?: boolean) => ports.place(target.project,target.checkout,profile(target.profile),fresh);
    /** Several panels asking at once start one reader. */
    function observe(at: Place) {
        const running = reading.get(at.container) ?? ports.observe(at).then(seen => {
            if (seen.id) known.set(at.container,seen.id); else known.delete(at.container);
            return seen;
        }).finally(() => reading.delete(at.container));
        reading.set(at.container,running);
        return running;
    }
    /** Undefined if the look itself failed. */
    const attempted = <T>(look: Promise<T>) => look.catch((error): undefined => { ports.report(error); });
    const latest = (container: string) => ports.operations.read().find(o => o.container === container);
    function shown(operation?: Operation) {
        if (!operation) return null;
        const {id,action,state,phase,at,updated,code,message} = operation;
        return {id,action,state,phase,at,updated,...(code ? {code} : {}),...(message ? {message} : {})};
    }

    /** The other process may have died without a word. Then only the container tells what happened. */
    async function settle(id: string) {
        const operation = ports.operations.read().find(o => o.id === id);
        if (!operation || !active(operation)) return operation;
        const dead = operation.process ? await ports.ended(operation.process) : ports.now() - operation.updated > silent;
        if (!dead) return operation;
        return ports.operations.update(all => {
            const current = all.find(o => o.id === id);
            // It may have finished between the two reads.
            if (current && active(current)) Object.assign(current,{state:"unconfirmed",code:"interrupted",updated:ports.now()});
            return current && {...current};
        });
    }
    function watch(id: string) {
        following.get(id)?.();
        following.set(id,ports.later(follow,() => void settle(id).then(operation => {
            if (!following.has(id)) return;
            if (operation && active(operation)) return watch(id);
            following.delete(id);
            if (operation) ports.changed(operation);
        }).catch(error => { ports.report(error); if (following.has(id)) watch(id); })));
    }
    /** `files`: also what a replacement deletes. Reading that takes longer. */
    async function review(at: Place, files = false) {
        // The user waits for the question. The page looked at the container before, so what it holds is read meanwhile.
        const guess = files ? known.get(at.container) : undefined, early = guess === undefined ? undefined : attempted(ports.files(at,guess));
        const container = await observe(at);
        const read = (id: string) => id === guess ? early : ports.files(at,id);
        const [sessions,lost] = await Promise.all([container.state === "running" ? ports.sessions(at) : [],
            files && container.id && (container.state === "running" || container.state === "stopped") ? read(container.id) : undefined]);
        const {claims,...rest} = container;
        return {container:rest,sessions:affected(claims,sessions),...(files ? {files:lost ?? null} : {})};
    }
    /** Folders that were disconnected, moved or deleted, or whose project is archived. No panel shows them, but their containers may still run. */
    function abandoned(): Place[] {
        const roots = ports.roots();
        return ports.operations.read().flatMap(({project,checkout,profile,root,identity,container}) =>
            root === undefined || roots.includes(root) ? [] : [{project,checkout,profile,root,identity,container,left:true}]);
    }
    function run(action: Action, at: Place, requestId: string, consent?: Consent) {
        const meaning = JSON.stringify(["environment",action,at.container,at.project,consent?.container ?? null,[...consent?.accepted ?? []].sort()]);
        return ports.once(requestId,meaning,async () => {
            let accepted: string[] = [], ending: string[] = [];
            if (consent) {
                const now = await review(at);
                if (now.container.state === "unavailable") throw ports.refuse(now.container.reason ?? "engine-unavailable","Docker is not available. Start it, then try again.");
                if (now.container.id !== consent.container || unseen(now.sessions,consent.accepted).length)
                    throw ports.refuse("changed","The container or its sessions changed. Check again what is affected.",now);
                accepted = now.sessions.flatMap(s => s.claims);
                ending = now.sessions.flatMap(s => s.session ?? []);
            }
            const known = latest(at.container);
            if (known && active(known)) await settle(known.id);
            ports.operations.update(all => {
                if (active(all.find(o => o.container === at.container))) throw ports.refuse("busy","Another operation of this container is still running.");
                const {container,project,checkout,profile,root,identity} = at;
                record(all,{id:requestId,container,project,checkout,profile,root,identity,
                    action,state:"running",phase:"waiting",at:ports.now(),updated:ports.now()});
            });
            if (ending.length) ports.ending(at.project,ending);
            ports.launch({id:requestId,action,root:at.root,profile:at.profile,container:at.container,...(at.left ? {left:true} : {}),...(consent ? {expected:consent.container} : {}),accepted});
            watch(requestId);
            return {operation:requestId};
        },async () => ports.operations.read().some(o => o.id === requestId) ? {result:{operation:requestId}} : "not-done");
    }
    const standard = (project: string) => usualChoice(ports.settings.read(),project);
    return {
        standard,
        /** Whether a session could start now. Only Docker needs a preparation. */
        async ready({project,checkout,...wanted}: Target & {environment?: string}) {
            const usual = standard(project), {environment = usual.environment} = wanted;
            const choice = {environment,profile:wanted.profile ?? (environment === "docker" ? usual.profile : "default")};
            // The same refusals as for saving and starting. An answer that every start contradicts would be worthless.
            if (!list().some(e => e.id === environment) && !ports.extended(environment)) throw ports.refuse("invalid","Select a listed environment.");
            if (environment === "local" && choice.profile !== "default") throw ports.refuse("unsupported",local);
            const not = (reason: "busy" | "profile-missing" | "replace-needed" | Exclude<Observation["state"],"running">) => ({...choice,ready:false as const,reason});
            // It may have been deleted after it was saved as the default.
            if (!ports.profiles().includes(choice.profile)) return not("profile-missing");
            const at = ports.place(project,checkout,choice.profile,true);
            if (environment !== "docker") return {...choice,ready:true as const};
            if (active(latest(at.container))) return not("busy");
            const {state,empty,reason,socket} = await observe(at);
            // Every start and every preparation refuses such a container.
            if (socket && !ports.socketAllowed(at)) return not("replace-needed");
            // Preparing an empty one attaches its folders, as after a start.
            if (state === "running") return empty ? not("stopped") : {...choice,ready:true as const};
            return {...not(state),...(state === "unavailable" && reason ? {code:reason} : {})};
        },
        /** `standard` and `project` are what the user chose, without a profile that nobody picked. `effective` is what follows from both. */
        list(project?: string) {
            const settings = ports.settings.read(), own = project === undefined ? undefined : settings.projects[project];
            return {environments:list(),profiles:ports.profiles(),standard:settings.standard,project:own ?? null,effective:usualChoice(settings,project)};
        },
        /** Without a project this is the default of all projects. `null` returns a project to that default.
         *  Without a profile the one that the user picked before stays, or it stays open. The profile `null` opens it again. */
        choose(project: string | undefined, choice: Wish | null) {
            if (choice) {
                if (!list().some(e => e.id === choice.environment)) throw ports.refuse("invalid","Select a listed environment.");
                if (typeof choice.profile === "string") profile(choice.profile);
                // A host CLI uses the host login. Saving a profile here would promise a separation that does not exist.
                if (choice.environment === "local" && (choice.profile ?? "default") !== "default") throw ports.refuse("unsupported",local);
            }
            const saved = ({environment,profile}: Wish, before?: Saved): Saved => {
                const picked = environment === "docker" && profile !== undefined ? profile : before?.profile;
                return {environment,...(typeof picked === "string" ? {profile:picked} : {})};
            };
            ports.settings.update(settings => {
                if (project === undefined) {
                    if (!choice) throw ports.refuse("invalid","Select an environment.");
                    settings.standard = saved(choice,settings.standard);
                } else if (choice) settings.projects[project] = saved(choice,settings.projects[project]);
                else delete settings.projects[project];
                const known = ports.projects();
                for (const id of Object.keys(settings.projects)) if (!known.includes(id)) delete settings.projects[id];
            });
            return this.list(project);
        },
        /** Whether a new container of this folder can control the Docker of this computer. */
        socketAllowed:(target: Target) => ports.socketAllowed(place(target)),
        async state(target: Target) {
            const at = place(target);
            const now = await review(at);
            return {checkout:at.checkout,profile:at.profile,...now,operation:shown(latest(at.container))};
        },
        operation: (target: Target) => ({operation:shown(latest(place(target).container))}),
        /** What stopping or replacing would end. Changes nothing. */
        review: (target: Target, action: "stop" | "replace") => review(place(target),action === "replace"),
        prepare: (target: Target, requestId: string) => run("prepare",place(target,true),requestId),
        stop: (target: Target, requestId: string, consent: Consent) => run("stop",place(target),requestId,consent),
        replace: (target: Target, requestId: string, consent: Consent) => run("replace",place(target),requestId,consent),
        /** Containers of folders the page no longer shows, which would run on with nobody to end them, or of which nobody knows whether they do. */
        async left() {
            const found = [];
            for (const at of abandoned()) {
                // One that cannot be looked at must not hide the others.
                const seen = await attempted(review(at)), now = seen ?? {container:{state:"unverified" as const},sessions:[]};
                const {state,kept} = now.container, operation = latest(at.container);
                const staysRunning = state === "running" && (kept || !now.sessions.length);
                if (staysRunning || mayRun(seen?.container)) found.push({name:at.container,path:at.root,profile:at.profile,...now,operation:shown(operation)});
                // Stopped, or it ends with its last session. Not asked about again, unless the project can come back.
                else if (!active(operation) && !ports.roots(true).includes(at.root) && ["none","stopped","running"].includes(state)) ports.operations.update(all => {
                    const i = all.findIndex(o => o.id === operation?.id);
                    if (i >= 0) all.splice(i,1);
                });
            }
            return {containers:found};
        },
        stopLeft(name: string, requestId: string, consent: Consent) {
            const at = abandoned().find(p => p.container === name);
            if (!at) throw ports.refuse("changed","This container is no longer listed. Check again.");
            return run("stop",at,requestId,consent);
        },
        /** Disconnecting a folder would take its running container out of sight. Deleting it takes the files of every container
         *  away that was prepared there or below, also after a move or a disconnection, so the saved operations tell and not the projects.
         *  Where the directory of one is found decides. Otherwise it belongs to the connection it was prepared for. */
        async beforeDisconnect({path,connections,earlier}: LeavingFolder, folderStays: boolean) {
            const covers = (folder: string, root: string) => folderStays ? root === folder : ports.inside(folder,root);
            function isTaken({project,checkout,identity}: Operation, root: string) {
                const now = identity && ports.whereIs({path:root,identity},path);
                if (now !== undefined) return covers(path,now);
                if (covers(path,root) || connections.some(c => c.project === project && c.id === checkout)) return true;
                // Another folder may have taken the earlier place since then. What was prepared for that one is not of this folder.
                return !ports.connected(project,checkout) && earlier.some(folder => covers(folder,root));
            }
            for (const operation of ports.operations.read()) {
                const {project,checkout,container,profile,root} = operation;
                if (root === undefined || !isTaken(operation,root)) continue;
                const now = await attempted(ports.observe({project,checkout,profile,root,container,left:true}));
                const isRunning = now?.state === "running" && now.kept;
                if (active(latest(container)) || isRunning) throw ports.refuse("environment-running","Stop the container of this folder first.");
                // If the folder stays, `left` lists the container. Only a folder that is deleted needs the answer.
                if (!folderStays && mayRun(now))
                    throw ports.refuse("environment-unknown","CCC could not find out whether the container of this folder still runs.");
            }
        },
        start() { for (const operation of ports.operations.read()) if (active(operation)) watch(operation.id); },
        /** The operations themselves continue. */
        end() { for (const cancel of following.values()) cancel(); following.clear(); },
    };
}
