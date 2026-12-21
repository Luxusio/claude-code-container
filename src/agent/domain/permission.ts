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

/** A child never gets more than its parent has. */
export function within(own: CreatePermission, parent: CreatePermission): CreatePermission {
    return {
        enabled:own.enabled && parent.enabled,
        depth:Math.min(own.depth,Math.max(0,parent.depth - 1)),
        children:Math.min(own.children,parent.children),
        runtimes:own.runtimes.filter(r => parent.runtimes.includes(r)),
        environments:own.environments.filter(e => parent.environments.includes(e)),
    };
}
