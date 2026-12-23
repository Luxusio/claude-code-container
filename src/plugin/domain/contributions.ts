import { PluginError } from "./errors.js";
import type { Permission, Provided } from "./kinds.js";
import type { Plugin } from "./plugin.js";

/** A contribution as it crosses the process boundary: its data, and which functions it has. */
export interface Described { kind: Provided; id: string; data: Record<string,unknown>; methods: string[] }

/** Functions the host may call. The first list is required. */
export const methods: Record<Provided,[required: string[], optional: string[]]> = {
    steps:[["execute"],["preview","reconcile","cancel"]],
    triggers:[["watch"],["past"]],
    issueTrackers:[["search","get"],[]],
    repositoryProviders:[["search"],["findMergeRequest","createMergeRequest"]],
    sessionListeners:[["handle"],[]],
    gitActions:[["run"],[]],
    runtimes:[["command"],[]],
    environments:[["command"],[]],
    choices:[["list"],[]],
};
const eventPermission: Record<string,Permission> = {session:"session.events",git:"git.read",project:"project.read"};

/** A lost answer of such a call may hide a finished change. */
export const writes = ({kind,data}: Pick<Described,"kind" | "data">, method: string) =>
    (kind === "steps" && method === "execute" && data.effect === "write") || (kind === "gitActions" && data.effect === "write") || method === "createMergeRequest";

/** Refuses everything the user did not see in the manifest. */
export function admit(plugin: Pick<Plugin,"permissions" | "provides">, items: Described[]): Described[] {
    const refuse = (item: Described, reason: string): never => { throw new PluginError("contribution-refused",item.kind + " " + item.id + ": " + reason); };
    const seen = new Set<string>();
    if (items.length > 200) throw new PluginError("contribution-refused","플러그인 하나는 기능 200개까지 등록할 수 있습니다.");
    for (const item of items) {
        const {kind,id,data} = item;
        const needs = (permission: Permission) => { if (!plugin.permissions.includes(permission)) refuse(item,permission + " 권한을 선언해야 합니다."); };
        if (!plugin.provides.includes(kind)) refuse(item,"provides에 선언하지 않은 기능입니다.");
        if (seen.has(kind + "\n" + id)) refuse(item,"같은 ID를 두 번 등록했습니다.");
        seen.add(kind + "\n" + id);
        const [required,optional] = methods[kind];
        for (const name of required) if (!item.methods.includes(name)) refuse(item,name + " 함수가 필요합니다.");
        for (const name of item.methods) if (!required.includes(name) && !optional.includes(name)) refuse(item,"모르는 함수입니다: " + name);
        if (kind === "sessionListeners") for (const event of data.events as string[]) {
            const area = event.split(".")[0];
            if (!Object.hasOwn(eventPermission,area)) refuse(item,"구독할 수 없는 이벤트입니다: " + event);
            needs(eventPermission[area]);
        }
        if (kind === "runtimes" || kind === "environments") needs("session.provide");
    }
    return items;
}
