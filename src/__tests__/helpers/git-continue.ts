import { openRepository, trusted } from "../../git/adapters/repository.js";
import { write } from "../../git/adapters/run.js";

/** What the panel does for "계속", for a process that a test ends hard. */
export async function goOn(cwd: string) {
    const repo = await openRepository(cwd);
    if (!trusted(repo)) throw new Error("Nobody has allowed this repository.");
    return (await write(repo,["rebase","--continue"])).code;
}
