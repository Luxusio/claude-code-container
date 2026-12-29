/** A process that is being ended, with its foreground job. */
export interface Ending {
    /** Whether it is known to be gone. Asked many times, so it must not start a program or wait. */
    exited(): boolean;
    /** Whether its number belongs to another process by now. Takes a program of its own on some systems, so it is asked only if the number is still in use. */
    replaced(): Promise<boolean>;
    jobGone(): boolean;
    hangUp(): void;
    kill(): void;
    /** With everything that it started. */
    killJob(): Promise<void>;
    now(): number;
    pause(milliseconds: number): Promise<void>;
}

/** Hang up, allow a moment to save, then end the process and its job. True only if both are known to be gone.
 *  The moment is measured by the clock: on a busy computer a pause takes longer than asked for. */
export async function endProcess(p: Ending, graceMs: number): Promise<boolean> {
    let another = false;
    const exited = () => another || p.exited(), done = () => exited() && p.jobGone();
    async function wait(step: number) {
        for (const end = p.now() + graceMs; !done() && p.now() < end;) await p.pause(step);
    }
    p.hangUp();
    await wait(50);
    // Never end a process that only got the number of this one.
    if (!exited()) another = await p.replaced();
    if (!exited()) p.kill();
    if (!p.jobGone()) await p.killJob();
    await wait(20);
    if (!exited()) another = await p.replaced();
    return done();
}
