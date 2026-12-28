// Runs the synchronous container code of CCC outside the server. `run` outlives the server
// and, once a container is prepared, stays until that container ends. `shell` stays as long as one shell of the page.
import "@ccc/device-lab/program-search.js";
import { ownProcessRecord } from "@ccc/device-lab/device-lab-process-identity.js";
import { containerFiles, observeContainer } from "../adapters/container.js";
import { operationStore } from "../adapters/state.js";
import type { FolderChange, Job, Operation } from "../domain/environment.js";

/** The first lines tell the reason. Later ones may repeat a whole command. */
function reason(error: unknown): string {
    // A failed cleanup follows the failure that matters.
    if (error instanceof AggregateError && error.errors.length) return reason(error.errors[0]);
    return (error instanceof Error ? error.message : String(error)).split("\n").slice(0,3).join(" ").trim().slice(0,400);
}

async function run(job: Job) {
    const store = operationStore();
    const update = (change: Partial<Operation>) => store.update(all => {
        const own = all.find(o => o.id === job.id);
        // The server gave up on this operation, or the user started a newer one.
        if (!own || own.state !== "running") return false;
        Object.assign(own,change,{updated:Date.now()});
        return true;
    });
    const identity = ownProcessRecord();
    if (!identity) throw new Error("Unable to identify this process.");
    const {pid,startToken,commandHash,stable} = identity;
    if (!update({process:{pid,startToken,commandHash,...(stable ? {stable} : {})}})) return;
    const progress = (phase: Operation["phase"]) => { update({phase}); };
    let finished = false;
    const ready = () => { finished = true; update({state:"done"}); };
    try {
        const jobs = await import("./container-jobs.js");
        if (job.action === "prepare") await jobs.prepare(job,progress,ready);
        else if (job.action === "replace") await jobs.replace(job,progress,ready);
        else { await jobs.stop(job,progress); ready(); }
    } catch (error) {
        if (finished) throw error;
        const code = (error as {code?: unknown}).code;
        update({state:code === "unconfirmed" ? "unconfirmed" : "failed",code:typeof code === "string" ? code : "prepare-failed",message:reason(error)});
        process.exitCode = 1;
    }
}

const [mode,first = "",second = "",third,fourth = ""] = process.argv.slice(2);
if (mode === "observe" || mode === "files") {
    // Container code may print hints. Only the answer belongs on stdout.
    const {log} = console;
    console.log = console.error;
    log(JSON.stringify(mode === "observe" ? observeContainer(first,second,third === "left") : containerFiles(first)));
} else if (mode === "folder") {
    const {log} = console;
    console.log = console.error;
    const {changeFolder} = await import("./folder-change.js");
    log(JSON.stringify(await changeFolder(JSON.parse(first) as FolderChange).then(changed => ({changed}),(error: unknown) => ({problem:reason(error),...(error instanceof Error && error.name === "FolderInUseError" ? {inUse:true} : {})}))));
} else if (mode === "discard") {
    const {log} = console;
    console.log = console.error;
    const {discard} = await import("./container-jobs.js");
    log(JSON.stringify(discard(first,JSON.parse(second) as string[])));
} else if (mode === "shell") {
    const {endWithShell} = await import("./page-shell.js");
    await endWithShell(first,second,Number(third),fourth).finally(() => process.exit());
} else if (mode === "run") await run(JSON.parse(first) as Job).finally(() => process.exit());
else throw new Error("Unknown mode");
