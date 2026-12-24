import { renameSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { RepositorySummary } from "../git/domain/model.js";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox;
// Windows does not move a folder in which a program runs.
const inFolder = it.skipIf(process.platform === "win32");
beforeEach(() => { box = gitSandbox(); });
afterEach(() => box.close());

/** What the user is told when the folder goes away at any moment of the question. */
async function answersOf(ask: () => Promise<string>) {
    const away = box.root + "-moved", answers = new Set<string>();
    for (let wait = 0; wait < 150; wait += 3) {
        const asked = ask().catch(error => (error as {code?: string}).code ?? String(error));
        await new Promise(done => setTimeout(done,wait));
        renameSync(box.root,away);
        answers.add(await asked);
        renameSync(away,box.root);
    }
    answers.delete("read");
    return [...answers];
}
function changedFile() {
    box.put("a.txt","one\n");
    box.git("add",".");
    box.git("commit","-qm","one");
    box.put("a.txt","two\n");
    return box.feature();
}

inFolder("says that the folder is gone, wherever a reading was when the user moved it",async () => {
    const f = changedFile();
    expect(await answersOf(() => f.status().then(() => "read"))).toEqual(["folder-missing"]);
});
inFolder("says so also for the preview of a change",async () => {
    const f = changedFile(), files = (await f.rows("a.txt")).map(r => r.id);
    expect(await answersOf(() => f.preview({kind:"stage",files}).then(() => "read"))).toEqual(["folder-missing"]);
});
inFolder("says so also in the list of the repositories",async () => {
    const f = changedFile();
    const ask = () => f.api<{repositories: RepositorySummary[]}>("gitRepositories").then(({repositories:[one]}) => one.problem ?? "read");
    expect(await answersOf(ask)).toEqual(["folder-missing"]);
});
inFolder("says so also when the action itself was about to start",async () => {
    const f = changedFile(), files = (await f.rows("a.txt")).map(r => r.id);
    // With another state than the confirmed one it always stops before it changes anything.
    const answers = await answersOf(() => f.run({kind:"stage",files},{[files[0]]:"another state"}).then(() => "ran"));
    expect(answers.filter(code => code !== "changed")).toEqual(["folder-missing"]);
});
