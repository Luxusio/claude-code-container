import { active, affected, record, unseen, type Action, type Choice, type Observation, type Operation, type Place } from "../domain/environment.js";
import type { EnvironmentPorts } from "../ports/environments.js";

export interface Target { project: string; checkout?: string; profile?: string }
export interface Consent { container: string; accepted: string[] }

/** Built-in environments. Extensions may add more, so nothing may assume that these are all. */
const builtin = [{id:"docker",title:"Docker",prepares:true},{id:"local",title:"Local",prepares:false}];
const follow = 1000, silent = 30000;

export function createEnvironments(ports: EnvironmentPorts) {
    const following = new Map<string,() => void>();
    const reading = new Map<string,Promise<Observation>>();
    const list = () => builtin.map(e => ({...e,source:"ccc"}));

    const profile = (value = "default") => {
        if (!ports.profiles().includes(value)) throw ports.refuse("invalid","Select an existing profile.");
        return value;
    };
    const place = (target: Target, fresh?: boolean) => ports.place(target.project,target.checkout,profile(target.profile),fresh);
    /** Several panels asking at once start one reader. */
    function observe(at: Place) {
        const running = reading.get(at.container) ?? ports.observe(at).finally(() => reading.delete(at.container));
        reading.set(at.container,running);
        return running;
    }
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
    async function review(at: Place, files: boolean) {
        const container = await observe(at);
        const [sessions,lost] = await Promise.all([container.state === "running" ? ports.sessions(at) : [],
            files && container.id && (container.state === "running" || container.state === "stopped") ? ports.files(at,container.id) : undefined]);
        const {claims,...rest} = container;
        return {container:rest,sessions:affected(claims,sessions),...(files ? {files:lost ?? null} : {})};
    }
    function run(action: Action, target: Target, requestId: string, consent?: Consent) {
        const at = place(target,action === "prepare");
        const meaning = JSON.stringify(["environment",action,at.container,at.project,consent?.container ?? null,[...consent?.accepted ?? []].sort()]);
        return ports.once(requestId,meaning,async () => {
            if (consent) {
                const now = await review(at,false);
                if (now.container.state === "unavailable") throw ports.refuse("engine-unavailable","Docker is not available. Start it, then try again.");
                if (now.container.id !== consent.container || unseen(now.sessions,consent.accepted).length)
                    throw ports.refuse("changed","The container or its sessions changed. Check again what is affected.",now);
            }
            const known = latest(at.container);
            if (known && active(known)) await settle(known.id);
            ports.operations.update(all => {
                if (active(all.find(o => o.container === at.container))) throw ports.refuse("busy","Another operation of this container is still running.");
                record(all,{id:requestId,container:at.container,project:at.project,checkout:at.checkout,profile:at.profile,action,state:"running",phase:"waiting",at:ports.now(),updated:ports.now()});
            });
            ports.launch({id:requestId,action,root:at.root,profile:at.profile,container:at.container,...(consent ? {expected:consent.container} : {}),accepted:consent?.accepted ?? []});
            watch(requestId);
            return {operation:requestId};
        },async () => ports.operations.read().some(o => o.id === requestId) ? {result:{operation:requestId}} : "not-done");
    }
    return {
        list(project?: string) {
            const {standard,projects} = ports.settings.read();
            const own = project === undefined ? undefined : projects[project];
            return {environments:list(),profiles:ports.profiles(),standard,project:own ?? null,effective:own ?? standard};
        },
        /** Without a project this is the default of all projects. `null` returns a project to that default. */
        choose(project: string | undefined, choice: Choice | null) {
            if (choice) {
                if (!list().some(e => e.id === choice.environment)) throw ports.refuse("invalid","Select a listed environment.");
                profile(choice.profile);
                // A host CLI uses the host login. Saving a profile here would promise a separation that does not exist.
                if (choice.environment === "local" && choice.profile !== "default") throw ports.refuse("unsupported","Local uses the login of this computer. Select Docker for a CCC profile.");
            }
            ports.settings.update(settings => {
                if (project === undefined) { if (!choice) throw ports.refuse("invalid","Select an environment."); settings.standard = choice; }
                else if (choice) settings.projects[project] = choice;
                else delete settings.projects[project];
                const known = ports.projects();
                for (const id of Object.keys(settings.projects)) if (!known.includes(id)) delete settings.projects[id];
            });
            return this.list(project);
        },
        async state(target: Target) {
            const at = place(target);
            const now = await review(at,false);
            return {checkout:at.checkout,profile:at.profile,...now,operation:shown(latest(at.container))};
        },
        operation: (target: Target) => ({operation:shown(latest(place(target).container))}),
        /** What stopping or replacing would end. Changes nothing. */
        review: (target: Target, action: "stop" | "replace") => review(place(target),action === "replace"),
        prepare: (target: Target, requestId: string) => run("prepare",target,requestId),
        stop: (target: Target, requestId: string, consent: Consent) => run("stop",target,requestId,consent),
        replace: (target: Target, requestId: string, consent: Consent) => run("replace",target,requestId,consent),
        start() { for (const operation of ports.operations.read()) if (active(operation)) watch(operation.id); },
        /** The operations themselves continue. */
        end() { for (const cancel of following.values()) cancel(); following.clear(); },
    };
}
