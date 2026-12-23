export const permissions = ["project.read","session.read","session.events","session.start","session.provide","git.read","notice.write","automation.start"] as const;
/** What the `main` of a plugin can register. */
export const provided = ["steps","triggers","issueTrackers","repositoryProviders","sessionListeners","gitActions","runtimes","environments","choices"] as const;
/** Modules of CCC also bring widgets and settings of their own. A plugin declares both in its manifest. */
export const kinds = [...provided,"widgets","settings"] as const;
export const platforms = ["darwin","linux","win32"] as const;
export type Permission = typeof permissions[number];
export type Provided = typeof provided[number];
export type Kind = typeof kinds[number];

/** `needed` is the lowest version of the API a plugin works with. A new major version may have removed something. */
export function compatible(needed: string, offered: string) {
    const [major,minor] = needed.split(".").map(Number), [ownMajor,ownMinor] = offered.split(".").map(Number);
    return major === ownMajor && minor <= ownMinor;
}
