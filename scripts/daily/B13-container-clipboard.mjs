// B13: Ctrl+V in a terminal, into the real Claude Code and Codex in a container of CCC. Linux with Docker, a display and xclip.
// The display must not be :99. That is the one of the container, which shares the network with a computer of Linux.
// Pictures come from the clipboard of the computer, which the container itself cannot see.
import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as claude from "../real-tests/fixtures/claude-model.mjs";
import * as codex from "../real-tests/fixtures/codex-model.mjs";
import { copy, png, sizeOf } from "./clipboard.mjs";
import { engine } from "./containers.mjs";
import { delay, task, until } from "./kit.mjs";

await task("B13","컨테이너 안에 그림 붙여넣기",async t => {
    if (process.platform !== "linux" || engine === "none") return t.skip("all","needs a container engine on Linux");
    const project = t.folder("shop",{git:true,files:{"mise.toml":"[tools]\n"}}), picture = join(project,"sign.png"), other = join(project,"menu.png");
    writeFileSync(picture,png(321,123));
    writeFileSync(other,png(222,111));
    // The runner has Podman too, which CCC would prefer.
    const terminal = t.terminal(project,{env:{CCC_RUNTIME:engine}}), profile = join(t.home,".ccc/profiles/default");
    const inside = await t.step("ccc runs a command in the container",async () => { const {text,code} = await terminal.run("ccc pwd",900000); assert.equal(code,0,text); return /^\/project\/\S+$/m.exec(text)[0]; });
    for (const name of ["claude","codex"]) mkdirSync(join(profile,name),{recursive:true});
    // On Linux the container has the network of the computer, so it reaches the models that stand in.
    writeFileSync(join(profile,"claude.json"),JSON.stringify(claude.settled(inside)));
    writeFileSync(join(profile,"codex/config.toml"),codex.settings(t.models.codex.port,inside));
    for (const tool of ["claude","codex"]) {
        const seen = t.said[tool], pictures = t.pictures[tool];
        /** What the program shows below its last answer. */
        const line = () => terminal.screen().split(/답: [^\n]*/).at(-1);
        const ready = await t.also(tool + " starts in the container",async () => {
            terminal.enter("ccc " + tool);
            await until(() => /Yes, I accept|manual mode|bypass permissions on|for shortcuts|Ask Codex/.test(terminal.screen()),tool + " is ready",180000);
            if (terminal.screen().includes("Yes, I accept")) { terminal.type("\x1b[B"); await delay(500); terminal.enter(); }
            await delay(4000);
            if (terminal.screen().includes("Make auto mode your default")) { terminal.type("\x1b"); await delay(1000); }
            return true;
        });
        if (!ready) { terminal.interrupt(); continue; }
        const paste = (name, what, values, sizes) => t.also(tool + ": " + name,async () => {
            await copy(what,...values);
            // Nobody is back in the terminal sooner. The container learns of a copy up to about half a second later.
            await delay(1000);
            terminal.type("\x16");
            if (sizes.length) await until(() => /\[Image[^\]]*\]/.test(line()),"the picture is in the line",10000); else await delay(3000);
            terminal.type("이걸 봐 줘");
            await delay(500);
            const words = seen.length, shots = pictures.length;
            terminal.enter();
            await until(() => seen.length > words,"the message reaches the AI",15000);
            await delay(1500);
            assert.deepEqual(pictures.slice(shots).map(sizeOf),sizes);
        });
        await paste("a copied picture","picture",[picture],["321x123"]);
        await paste("a screenshot after it","screen",[],["640x400"]);
        await paste("a copied picture file","files",[other],["222x111"]);
        await paste("the path of a picture stays no picture","text",[picture],[]);
        await t.also(tool + " ends",async () => {
            terminal.interrupt(); await delay(300); terminal.interrupt();
            const from = Date.now();
            await until(() => /\$ *$/.test(terminal.screen().trimEnd()),"the shell is back",120000);
            console.log(`   the shell is back after ${((Date.now() - from) / 1000).toFixed(1)} s`);
            const {text} = await terminal.run("echo fertig"); assert.match(text,/fertig/); });
    }
    await t.also("ccc rm",async () => { const {code,text} = await terminal.run("ccc rm --yes",120000); assert.equal(code,0,text); });
});
