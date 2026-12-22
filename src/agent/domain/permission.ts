import type { Provider } from "./session.js";

/** What a session may create by itself. The user can always create a child for it on the page. */
export interface CreatePermission {
    enabled: boolean;
    /** Generations below this session. 1: children, but no grandchildren. */
    depth: number;
    /** Children that work at the same time. */
    children: number;
    runtimes: Provider[];
    environments: string[];
}
export const maximumDepth = 3;
export const maximumChildren = 8;
/** Sessions that one session may start within `startWindow`. */
export const maximumStarts = 10;
export const startWindow = 60000;

/** A session starts with its own environment only: leaving a container needs the user's consent. */
export const initialPermission = (environment?: string): CreatePermission =>
    ({enabled:true,depth:maximumDepth,children:3,runtimes:["claude","codex","antigravity"],environments:environment ? [environment] : []});

/** What both of them allow. */
export function common(a: CreatePermission, b: CreatePermission): CreatePermission {
    return {
        enabled:a.enabled && b.enabled,
        depth:Math.min(a.depth,b.depth),
        children:Math.min(a.children,b.children),
        runtimes:a.runtimes.filter(r => b.runtimes.includes(r)),
        environments:a.environments.filter(e => b.environments.includes(e)),
    };
}
/** Whether `a` allows nothing that `b` does not allow. */
export const covered = (a: CreatePermission, b: CreatePermission) => JSON.stringify(common(a,b)) === JSON.stringify(common(a,a));

/** A child never gets more than its parent has. */
export const within = (own: CreatePermission, parent: CreatePermission) => common(own,{...parent,depth:Math.max(0,parent.depth - 1)});
