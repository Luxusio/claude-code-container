/** The command of a Git call without the setting that `worktree.ts` puts before each one. */
export const gitArguments = (args: unknown) => {
    const all = (args ?? []) as string[];
    return all[1] === "core.fsmonitor=false" ? all.slice(2) : all;
};
