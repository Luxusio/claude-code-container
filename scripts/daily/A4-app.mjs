// A4: the app on macOS. What a user does with it is in desktop/test/app.mjs; here also its real window and a picture of the screen.
// Needs desktop/out/CCC-darwin-*/CCC.app (node desktop/build/build.mjs).
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { alive, delay, task, until } from "./kit.mjs";
import { trialHome } from "../real-tests/trial-home.cjs";

await task("A4","Mac 앱 열기",async t => {
    if (process.platform !== "darwin") return t.skip("all",process.platform === "win32" ? "see A3" : "there is no app for Linux");
    const desktop = join(import.meta.dirname,"../../desktop"), bundle = join(desktop,`out/CCC-darwin-${process.arch}/CCC.app`), shots = join(process.env.DAILY_OUT,"pictures");
    const project = t.folder("가게 shop",{git:true}), screen = name => spawnSync("screencapture",["-x",join(shots,`A4-darwin-${name}.png`)]);
    const open = () => execFileSync("open",["-n",...Object.entries(trialHome(t.home)).flatMap(([name,value]) => ["--env",name + "=" + value]),"--env","ZDOTDIR=" + t.home,bundle,"--args","--user-data-dir=" + join(t.home,"app")]);
    const app = () => t.running().filter(({command}) => command.includes("MacOS/CCC") && command.includes("--user-data-dir=" + t.home) && !command.includes("--type="));
    let first;
    await t.step("a double click opens CCC",async () => {
        const from = Date.now();
        open();
        first = await until(() => t.server(),"the server",60000);
        console.log("   server after " + (Date.now() - from) / 1000 + " s");
        await delay(5000);
        screen("first");
    });
    await t.step("a session, then the app is quit and opened again",async () => {
        const {open:tab} = await t.browser(), page = await tab(first.url);
        const {id} = await page.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}).then(r => r.json()),project);
        assert(id);
        await t.session(page,"가게 shop","shell");
        await delay(2000);
        screen("session");
        const shell = t.owner().identity.pid;
        // As with a crash. The question at quitting is in desktop/test/app.mjs, which can answer it.
        for (const {pid} of app()) process.kill(pid,"SIGKILL");
        await until(() => !app().length,"the app ends");
        assert(alive(shell) && t.server().id === first.id);
        open();
        await until(() => app().length,"the app");
        await delay(6000);
        screen("again");
        assert.equal(t.server().id,first.id);
    });
    await t.step("closing, quitting with its questions, a server that ends, a server of the terminal",() => {
        const r = spawnSync(process.execPath,[join(desktop,"test/app.mjs"),shots],{encoding:"utf8",env:t.env,timeout:600000});
        console.log(r.stdout + r.stderr);
        assert.equal(r.status,0);
    });
});
