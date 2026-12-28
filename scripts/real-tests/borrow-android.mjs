// New Androids for agents on a real emulator: the first start, an app that is installed, typed into, crashed and read, two at once,
// one thrown away and new again, and none left after the server was killed. Real server and emulator; the CLI is a stand-in.
// Needs the emulator with an Android for this processor, build-tools and a platform below ANDROID_HOME, a JDK and virtualization. Not part of the page checks.
//   ANDROID_HOME=<folder> node scripts/real-tests/borrow-android.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp, sdk } from "./android-app.mjs";
import { sandbox, terminals, until } from "./messages-support.mjs";

const start = Date.now(), pass = name => console.log("PASS " + name + " (" + Math.round((Date.now() - start) / 1000) + " s)");
await sandbox(async ({serve,home,root,env}) => {
    env.ANDROID_HOME = sdk;
    copyFileSync(buildApp(join(home,"build")),join(root,"shop.apk"));
    let server = await serve();
    /** Android takes its time. */
    const patient = who => ({...who,tool:(name,input) => who.tool(name,input,120_000)});
    const current = () => server, project = (await server.api("projectList")).projects[0].id, all = terminals(current,project), one = patient(await all.open("claude")), two = patient(await all.open("codex"));
    const running = () => execFileSync("ps",["-eo","args"],{encoding:"utf8"}).split("\n").filter(l => l.includes("qemu-system") && l.includes("ccc-clean")).length;
    const ref = ({text}, name) => { const found = new RegExp(name + "[^\\n]*ref=(\\w+)").exec(text); assert.ok(found,name + " is in " + text); return found[1]; };
    /** The first one takes longer than an agent waits. */
    const borrow = async who => { const answer = await who.tool("device_borrow",{device:"android"}); if (answer.state !== "starting") return answer; await until(async () => !(await server.api("borrowList")).android.running.some(r => r.session === who.id && r.waits),"an Android",10 * 60_000); return who.tool("borrowed_see",{}); };

    const first = await borrow(one);
    assert.equal(first.state,"open",JSON.stringify(first));
    pass("the first Android runs");
    const app = await one.tool("borrowed_install",{path:"shop.apk"});
    assert.deepEqual([app.state,app.installed],["started","t.app"],JSON.stringify(app));
    assert.match(app.text,/Signed out/);
    const typed = await one.tool("borrowed_act",{reason:"r",steps:[{do:"type",ref:ref(app,"EditText"),text:"홍길동 & 'q'"},{do:"tap",ref:ref(app,"Sign in")}]});
    assert.match(typed.text,/Hello 홍길동 & 'q'/,JSON.stringify(typed));
    assert.match((await one.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    await one.tool("borrowed_act",{reason:"r",steps:[{do:"tap",ref:ref(await one.tool("borrowed_see",{}),"Crash")}]});
    assert.match((await one.tool("borrowed_log",{})).log.join("\n"),/RuntimeException: boom/);
    pass("an app is installed, typed into, and its crash is read");

    const at = Date.now(), second = await borrow(two), took = Math.round((Date.now() - at) / 1000);
    assert.equal(second.state,"open",JSON.stringify(second));
    assert.doesNotMatch((await two.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    assert.equal(running(),2);
    assert.doesNotMatch(execFileSync(join(sdk,"platform-tools/adb"),["devices"],{encoding:"utf8"}),/emulator-/,"the adb of the user does not see them");
    pass("a second one is new, beside the first, after " + took + " s");
    await one.tool("borrowed_return",{});
    await until(() => running() === 1,"the first one ends");
    assert.equal((await borrow(one)).state,"open");
    assert.doesNotMatch((await one.tool("borrowed_run",{command:"pm list packages t.app"})).output,/package:t\.app/);
    pass("one that was given back is gone with its app");

    await server.end("SIGKILL");
    server = await serve();
    await until(() => running() === 0,"what the killed server left is turned off",30_000);
    assert.match(await one.line("!take"),/your Android is gone/);
    assert.equal((await borrow(one)).state,"open");
    await server.end("SIGTERM");
    assert.equal(running(),0);
    pass("neither a killed nor a stopped server leaves one behind");
});
