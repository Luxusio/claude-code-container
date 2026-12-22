import { vi } from "vitest";

/** One Git command of a test. Longer means that it hangs, for example because it asks for something. */
export const commandLimit = 60000;
/** For something that another process or a queue of CCC has to do first. Tests wait for the thing itself and go on at once. This only ends a hang. */
export const waitLimit = 60000;

/** Milliseconds that this process computed for something. Unlike the time that passed, they hardly change when other programs need the processor too. */
export function work(run: () => void) {
    const before = process.cpuUsage();
    run();
    return process.cpuUsage(before).user / 1000;
}

/** For files whose tests start many real processes one after the other. Next to other work on this computer, with a load of 80 and a scanner that
 *  looks at every new process, each start takes up to a second, and a test of such a file starts up to 300. The limit fits their sum. A single one
 *  that hangs still ends after its own limit: the ones above, or those of the product. */
export function startsManyProcesses() { vi.setConfig({testTimeout:300000,hookTimeout:120000}); }
