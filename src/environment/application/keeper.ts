export interface KeeperPorts {
    /** Ends when the container does, but also when only the connection to Docker is lost. */
    waited(): Promise<void>;
    /** Undefined: Docker did not answer. */
    running(): boolean | undefined;
    /** While Docker did not answer, the container may have been started again by another process that keeps it since. */
    replaced(): boolean;
    pause(milliseconds: number): Promise<void>;
}
/** Leaving stops the container, so only a proven end counts. Silence means asking again, less and less often. */
export async function untilEnded({waited,running,replaced,pause}: KeeperPorts) {
    for (let delay = 1000; !replaced();) {
        await waited();
        const now = running();
        if (now === false) return;
        delay = now ? 1000 : Math.min(delay * 2,30000);
        await pause(delay);
    }
}
