// Conversations of sessions in a container: a real CCC server and page, a container that CCC itself prepares, and the real CLIs in it.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/session-talk-container.mjs [picture folder]     (after a build)
// Only the models are stand-ins, so no account is used. Image, volumes, home folder and containers belong to this run and are removed.
// The CLIs are copies of those that CCC keeps on this computer, which are only read. Needs ccc:latest to exist.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { dockerFront } from "./docker-front.mjs";
import * as claude from "./fixtures/claude-model.mjs";
import * as codex from "./fixtures/codex-model.mjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
const pictures = process.argv[2], run = "ccc-talk-test-" + randomUUID().slice(0,8), label = "ccc.talk.test=" + run;
const realDocker = spawnSync("which",["docker"],{encoding:"utf8"}).stdout.trim();
const tryDocker = (...args) => spawnSync(realDocker,args,{encoding:"utf8",timeout:300_000,maxBuffer:64 * 1024 * 1024});
const docker = (...args) => { const r = tryDocker(...args); assert.equal(r.status,0,"docker " + args[0] + ": " + r.stderr); return r.stdout.trim(); };
const lines = (...args) => docker(...args).split("\n").filter(Boolean);
const identities = () => lines("images","--no-trunc","--format","{{.Repository}}:{{.Tag}}").filter(n => /^ccc-identity(-base)?:/.test(n));
const before = identities(), volumes = Object.fromEntries(["mise-cache","codex-packages"].map(kind => ["ccc-" + kind + "-v1-desktop-1000-1000",run + "-" + kind]));
const [tools,packages] = Object.keys(volumes), pass = text => console.log("PASS " + text), stands = {claude:await claude.model(),codex:await codex.model()};

try {
    await sandbox(async t => {
        const bin = join(t.home,"bin"), current = join(t.home,"image"), socket = join(t.home,"no-agent"), root = t.folder("shop"), build = t.folder("image-files");
        writeFileSync(join(build,"Dockerfile"),"FROM ccc:latest\nENV CCC_TALK_TEST=1\n");
        docker("build","-q","--label",label,"-t",run,build);
        writeFileSync(current,run); writeFileSync(socket,""); writeFileSync(join(root,"mise.toml"),"[tools]\n");
        for (const name of Object.values(volumes)) docker("volume","create","--label",label,name);
        docker("run","--rm","--user","0","--entrypoint","/bin/sh","--label",label,"-v",tools + ":/from:ro","-v",packages + ":/packages:ro","-v",volumes[tools] + ":/to","-v",volumes[packages] + ":/to-packages",run,"-c",
            `mkdir -p /to/installs /to/.claude-data/versions && cp -a /from/installs/node /to/installs/ && cp -a /from/shims /to/ && cp -a /packages/. /to-packages/ && cd /from/.claude-data/versions && cp -a "$(ls | sort -V | tail -1)" /to/.claude-data/versions/ && chown 1000:1000 /to /to/installs /to/.claude-data /to/.claude-data/versions /to-packages`);
        dockerFront(bin,{docker:realDocker,image:current,volumes,socket,label,log:join(t.home,"docker.log"),builds:true});
        const server = await t.serve(root,{DOCKER_HOST:"unix://" + realpathSync("/var/run/docker.sock"),CCC_RUNTIME:"docker"});
        const project = (await server.api("projectList")).projects[0].id;
        await server.api("environmentPrepare",{project,requestId:randomUUID()});
        const done = await t.until(async () => { const {operation} = await server.api("environmentOperation",{project}); return operation.state !== "running" && operation; },"environment",600_000);
        assert.equal(done.state,"done",JSON.stringify(done));
        const container = (await server.api("environmentState",{project})).container.id, inside = (...args) => docker("exec",container,...args);
        const folder = JSON.parse(docker("inspect",container))[0].Mounts.find(m => m.Destination.startsWith("/project/")).Destination;
        // The accounts of this run lead to the models that stand in.
        const profile = join(t.home,".ccc/profiles/default"), host = "host.docker.internal";
        for (const name of ["claude","codex"]) mkdirSync(join(profile,name),{recursive:true});
        const json = path => { try { return JSON.parse(readFileSync(path,"utf8")); } catch { return {}; } };
        writeFileSync(join(profile,"claude.json"),JSON.stringify({...json(join(profile,"claude.json")),...claude.settled(folder)}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({env:{...claude.environment(stands.claude.port),ANTHROPIC_BASE_URL:"http://" + host + ":" + stands.claude.port}}));
        writeFileSync(join(profile,"codex/config.toml"),codex.settings(stands.codex.port,folder).replace("127.0.0.1",host));
        // Docker Desktop shows a change of the computer late, once after more than 30 seconds, and until then CCC refuses to start in the container.
        await t.until(() => inside("cat","/home/ccc/.claude.json") === readFileSync(join(profile,"claude.json"),"utf8").trim(),"the files in the container",120_000);
        try {
            const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:900}});
            async function talk(runtime, {seen}) {
                const {id} = await server.api("sessionStart",{project,environment:"docker",runtime,client:randomUUID(),requestId:randomUUID(),cols:100,rows:30});
                const page = await t.page(context,server.url + "#p/" + project + "/" + id), log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
                const picture = async name => { if (pictures) { mkdirSync(pictures,{recursive:true}); await page.screenshot({path:join(pictures,`container-${runtime}-${name}.png`)}); } };
                const say = async text => { await field.fill(text); await field.press("Enter"); };
                try {
                    if (runtime === "claude") {
                        // In a new profile Claude asks once about running without questions. Only its terminal can show that, so the terminal comes first.
                        const stage = page.locator(".term-screen:not([hidden])");
                        await stage.getByText("Yes, I accept").waitFor({timeout:60_000});
                        await page.waitForTimeout(700);
                        const take = page.getByRole("button",{name:"여기서 입력하기"});
                        if (await take.isVisible()) { await take.click(); await page.waitForTimeout(700); }
                        await stage.click();
                        // The window takes over the input in a moment. A key before that goes nowhere.
                        await t.until(async () => {
                            if (await stage.getByText("❯ Yes, I accept").count()) return true;
                            await page.keyboard.press("ArrowDown");
                            await page.waitForTimeout(500);
                            return false;
                        },"the choice in the terminal");
                        await page.keyboard.press("Enter");
                    }
                    await field.waitFor({timeout:60_000});
                    await say("안녕");
                    await log.getByText("답: 안녕").waitFor({timeout:20_000});
                    pass(runtime + " in a container takes a message and its answer is in the conversation");
                    await page.locator(".term input[type=file]").setInputFiles([{name:"요구 사항.txt",mimeType:"text/plain",buffer:Buffer.from("비밀 단어는 펠리컨\n")}]);
                    await t.until(async () => await page.locator(".talk-files .talk-file").count() && !await page.locator(".talk-files").getByText("전달하는 중").count(),"upload");
                    await say("이 파일 봐 줘");
                    const path = await t.until(() => /- (\/tmp\/ccc-files\/.*요구 사항\.txt)/.exec(JSON.stringify(seen))?.[1],"the path");
                    assert.equal(inside("cat",path),"비밀 단어는 펠리컨");
                    if (runtime === "claude") await t.until(() => JSON.stringify(seen).includes("펠리컨"),"Claude reads it");
                    pass(runtime + " in a container gets an attached file");
                    await t.until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the turn");
                    if (runtime === "claude") {
                        // In a container it runs commands without asking, but a question to the user still needs its answer.
                        await say("명령 하나 실행해 줘");
                        await log.getByText("결과를 받았습니다. (Bash completed").waitFor({timeout:20_000});
                        inside("test","-f",folder + "/made-by-claude");
                        assert.equal(await log.getByRole("button",{name:"허락"}).count(),0);
                        await say("하나 골라 줘");
                        await log.getByRole("button",{name:/운영 서버/}).click({timeout:20_000});
                        await log.getByRole("button",{name:"답하기",exact:true}).click();
                        await log.getByText('="운영 서버"').waitFor({timeout:20_000});
                        pass("claude in a container runs a command without asking, and its question is answered in the conversation");
                    }
                    await t.until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the turn");
                    await say("오래 걸리는 일");
                    await t.until(() => JSON.stringify(seen.at(-1)).includes("오래"),"the long turn");
                    await page.getByRole("button",{name:"멈추기"}).click();
                    await t.until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"stopped",6000);
                    pass("a turn of " + runtime + " in a container can be stopped");
                    await picture("done");
                } catch (error) { await picture("failed"); console.log(runtime,JSON.stringify(seen.slice(-3)).slice(0,600)); throw error; }
            }
            const results = await Promise.allSettled([talk("claude",claude),talk("codex",codex)]);
            for (const r of results) if (r.status === "rejected") throw r.reason;
        } finally {
            // While it runs, a program of CCC watches it and keeps files in the home folder of this run.
            await server.api("environmentStop",{project,container,accepted:(await server.api("environmentReview",{project,purpose:"stop"})).sessions.map(s => s.key),requestId:randomUUID()});
            await t.until(() => docker("inspect",container,"--format","{{.State.Running}}") === "false","the end of the container",90_000);
            await t.delay(3000);
        }
    });
} finally {
    for (const stand of Object.values(stands)) stand.close();
    for (const id of lines("ps","-aq","--filter","label=" + label)) tryDocker("rm","-f",id);
    for (const name of Object.values(volumes)) tryDocker("volume","rm",name);
    const mine = tryDocker("image","inspect",run,"--format","{{.Id}}").stdout.trim();
    // Only what CCC made out of the image of this run.
    if (mine) for (const name of identities()) if (!before.includes(name)
        && (name.startsWith("ccc-identity-base:") ? docker("image","inspect",name,"--format","{{.Id}}") : tryDocker("image","inspect",name,"--format",'{{index .Config.Labels "ccc.identity.base"}}').stdout.trim()) === mine) tryDocker("rmi",name);
    tryDocker("rmi",run);
}
