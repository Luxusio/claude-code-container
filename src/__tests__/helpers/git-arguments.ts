/** The command of a Git call without the settings that `worktree.ts` puts before each one. */
export const gitArguments = (args: unknown) => {
    const all = (args ?? []) as string[];
    return all[1] === "core.fsmonitor=false" ? all.slice(4) : all;
};
