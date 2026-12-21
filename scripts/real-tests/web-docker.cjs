// Docker in the new-session dialog: the way to the execution environments while no container runs, and an agent
// that joins a running container although the image of this CCC is not there. A stand-in answers for docker.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/web-docker.cjs
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { sandbox, center } = require("./web-support.cjs");

sandbox(async t => {
    const one = t.folder("one"), two = t.folder("two");
    // Knows the container of `two` once container.json is there. Its image is from an old CCC, and nothing can be downloaded.
    t.program("docker",`const fs=require("node:fs"),a=process.argv.slice(2),home=process.env.HOME;
while(a.length>1&&a[0].startsWith("--"))a.splice(0,a[0].includes("=")?1:2);
const all=a.join(" ");fs.appendFileSync(home+"/docker.log",all+"\\n");
let c;try{c=JSON.parse(fs.readFileSync(home+"/container.json","utf8"))}catch{}
if(a[0]==="--version")console.log("Docker version 27.0.0");
else if(all.includes("context inspect"))console.log(JSON.stringify({Name:"default",Endpoints:{docker:{Host:"unix:///none"}}}));
else if(a[0]==="info")console.log("{}");
else if(a[0]==="ps")console.log(c?c.Id:"");
else if(a[0]==="images")console.log("sha256:"+"1".repeat(64));
else if(a[0]==="inspect"&&all.includes("cli.version"))console.log("0.0.1");
else if(c&&all.startsWith("container inspect"))console.log(JSON.stringify([c]));
else if(a[0]==="inspect"&&c&&(a.includes(c.Id)||a.includes(c.Name)))console.log(all.includes("{{json .}}")?JSON.stringify(c):[c.Id,"true",c.Image].slice(0,all.split("|").length).join("|"));
else if(a[0]==="inspect"&&a[1]==="ccc")console.log("sha256:"+"1".repeat(64));
else if(a[0]==="exec"&&c)process.exit(0);
else{console.error("Error: No such object");process.exit(1)}`);
    t.folder(".ccc/profiles/work/claude");
    const server = await t.serve(one);
    await server.api("projectOpen",{path:two});
    const {projects} = await server.api("projectList"), project = projects.find(p => p.name === "two");
    const {browser} = await t.browser();
    const page = await t.page(await browser.newContext({viewport:{width:1360,height:860}}),server.url), l = s => page.locator(s);
    const dialog = async () => { await page.getByLabel("two에 새 세션").click(); await l("dialog select[name=runtime]").selectOption("codex"); await l("dialog select[name=environment]").selectOption("docker"); };
    const chosen = () => l('.environments select[data-key="project"] option:checked').textContent();
    const shown = () => l('.environments select[data-key="profile"]').inputValue();
    const answered = () => /^container inspect a{64}$/m.test(t.content("docker.log"));

    for (let round = 0; round < 2; round++) {
        await dialog();
        await l("dialog .prepare").getByText(/default 프로필 컨테이너가 실행 중이 아닙니다/).waitFor();
        if (process.env.SHOTS && !round) await page.screenshot({path:join(process.env.SHOTS,"dialog-docker.png")});
        await l('dialog [data-action="environments"]').click();
        await l("dialog").waitFor({state:"detached"});
        await t.until(async () => await chosen() === "two","the environments of the project",8000);
        // Another project chosen there by hand does not survive the next request.
        await l('.environments select[data-key="project"]').selectOption({label:"one"});
        await t.until(async () => await chosen() === "one","the own choice");
        if (!round) await l('[data-section="general"]').click();
    }
    // The container of the chosen profile, first in a panel that shows another one, then in a new page.
    for (const fresh of [false,true]) {
        if (fresh) { await l('[data-section="general"]').click(); await page.reload(); await l(".dot.running").first().waitFor(); }
        await dialog();
        await l("dialog select[name=profile]").selectOption("work");
        await l("dialog .prepare").getByText(/work 프로필 컨테이너가 실행 중이 아닙니다/).waitFor();
        const asked = page.waitForRequest(r => { const body = r.method() === "POST" && r.url().endsWith("/api") && r.postDataJSON(); return body?.action === "environmentState"; });
        await l('dialog [data-action="environments"]').click();
        await l("dialog").waitFor({state:"detached"});
        assert.equal((await asked).postDataJSON().profile,"work");
        await t.until(async () => await chosen() === "two" && await shown() === "work","the environments of the profile",8000);
        await l('.environments [data-key="prepare"]').waitFor();
    }
    // Without the early answer the refused start offers the same.
    await page.route("**/api",route => route.request().postDataJSON()?.action === "environmentState" ? route.fulfill({status:409,contentType:"application/json",body:'{"code":"invalid","message":""}'}) : route.continue());
    await dialog();
    await t.delay(300);
    assert.equal(await l("dialog .prepare").isVisible(),false);
    await l("dialog button[type=submit]").click();
    await l("dialog .problem").getByText(/컨테이너가 실행 중이 아닙니다/).waitFor();
    assert(await l("dialog .prepare").isVisible());
    await page.unroute("**/api");
    await page.keyboard.press("Escape");
    console.log("PASS the dialog leads to the execution environments of its project");

    const {captureBindMountSourceIdentity,bindMountSourceIdentityDigest} = await import(join(process.cwd(),"dist/container/adapters/container-mount-observations.js"));
    const names = t.content("docker.log").match(/ccc-two-[a-z0-9]+/);
    writeFileSync(join(t.home,"container.json"),JSON.stringify({Id:"a".repeat(64),Name:names[0],Image:"sha256:" + "3".repeat(64),State:{Running:true,Status:"running"},Mounts:[],HostConfig:{},
        Config:{Env:[],Labels:{"ccc.managed":"true","ccc.project.path":two,"ccc.project.mount-identity":bindMountSourceIdentityDigest(captureBindMountSourceIdentity(two))}}}));
    writeFileSync(join(t.home,"docker.log"),"");
    await dialog();
    await t.until(answered,"the container was looked at");
    await t.delay(1000);
    assert.equal(await l("dialog .prepare").isVisible(),false);
    await l("dialog button[type=submit]").click();
    await l("dialog").waitFor({state:"detached"});
    const session = await t.until(async () => (await server.api("sessionList",{project:project.id})).sessions.find(s => s.state === "exited"),"the stand-in cannot run an agent",30000);
    assert.equal(session.refs.environment,"docker");
    const log = t.content("docker.log");
    // It got as far as joining the container.
    assert.match(log,/^exec a{64} /m);
    assert.doesNotMatch(log,/^(pull|tag|build|run|create|start|stop|rm|rmi) /m);
    assert.doesNotMatch(await t.screen(page,center),/Pulling|mismatch \(have/);
    console.log("PASS an agent joins a running container without downloading an image");
});
