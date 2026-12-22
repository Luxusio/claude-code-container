import { renameSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { gitSandbox, type GitSandbox } from "./helpers/git-repository.js";

let box: GitSandbox;
beforeEach(() => { box = gitSandbox(); });
afterEach(() => box.close());

it("says that the folder is gone, wherever a reading was when the user moved it",async () => {
    box.put("a.txt","one\n");
    box.git("add",".");
    box.git("commit","-qm","one");
    box.put("a.txt","two\n");
    const f = box.feature(), away = box.root + "-moved", answers = new Set<string>();
    for (let wait = 0; wait < 120; wait += 3) {
        const asked = f.status().then(() => "read",error => (error as {code?: string}).code ?? String(error));
        await new Promise(done => setTimeout(done,wait));
        renameSync(box.root,away);
        answers.add(await asked);
        renameSync(away,box.root);
    }
    answers.delete("read");
    expect([...answers]).toEqual(["folder-missing"]);
});
