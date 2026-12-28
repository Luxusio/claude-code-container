const advice = "Another ccc is still creating or changing a container. The first container of a new version can take 10 minutes. "
    + "Wait until it has finished and run the same command again.";

/** Says in place of the name of the lock what the wait was for. Any other failure, also of a lock inside, stays as it is. */
export function namedContainerWait(error: unknown, lock: string): unknown {
    const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
    if (code !== "shared-mutation-lock-timeout" || !String(message).includes(lock)) return error;
    return Object.assign(new Error(advice, { cause: error }), { code, remedy: advice });
}
