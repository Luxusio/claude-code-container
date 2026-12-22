// Real Docker, real processes. Keychain, CLIs and OAuth are stand-ins; no real login is read.
// Run: node --import tsx scripts/real-tests/account-container.mjs [image]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const image = process.argv[2] ?? "ccc:latest";
const child = process.argv[3] === "session" ? JSON.parse(process.argv[4]) : undefined;
const {stageLogin} = await import("../../src/credentials/adapters/mac-login.ts");
const {takeLogin} = await import("../../src/credentials/adapters/login.ts");
const {rescueWork} = await import("../../src/credentials/adapters/kept-work.ts");
const {bindNativeRuntimeInvocation,captureNativeRuntimeInvocation} = await import("../../src/container-runtime.ts");
const runner = () => bindNativeRuntimeInvocation(captureNativeRuntimeInvocation("docker"));

if (child) {
    // Stands for the `ccc` process of one session.
    const staged = await stageLogin(child.request,child.container,runner(),child.host);
    console.log(staged.environment[0][1]);
    setInterval(() => {},1000);
} else {
    // The temporary HOME hides the user's Docker context.
    process.env.DOCKER_HOST ??= execFileSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],{encoding:"utf8"}).trim();
    const home = realpathSync(mkdtempSync("/tmp/ccc-a-"));
    process.env.HOME = home;
    const {standinLogins} = await import("../../src/__tests__/helpers/login-standin.ts");
    const {loginIdentity} = await import("../../src/credentials/adapters/login.ts");
    const logins = await standinLogins(home,200);
    const containers = [];
    const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
    const profile = join(home,".ccc/profiles/work/codex");
    const gemini = join(home,".gemini");
    mkdirSync(gemini);
    const start = () => {
        const name = "ccc-account-test-" + randomUUID().slice(0,8);
        containers.push(name);
        docker("run","-d","--network","none","--name",name,"-v",profile + ":/home/ccc/.codex","-v",gemini + ":/home/ccc/.gemini","--entrypoint","sleep",image,"600");
        return name;
    };
    const inside = (name,script) => docker("exec",name,"sh","-c",script);
    const session = async (container,account,sources) => {
        const process_ = spawn(process.execPath,["--import","tsx",new URL(import.meta.url).pathname,image,"session",JSON.stringify({container,host:logins.host,
            request:{tool:"codex",identity:loginIdentity(account,account),sources,shared:true,profile:"work"}})],{stdio:["ignore","pipe","inherit"]});
        return {process:process_,folder:String((await once(process_.stdout,"data"))[0]).trim()};
    };
    const eventually = async check => {
        for (let i = 0; i < 150; i++) {
            if (check()) return;
            await new Promise(done => setTimeout(done,100));
        }
        assert.fail("Not reached in 15 seconds");
    };
    try {
        logins.codex("work","B",Date.now() + 3600_000);
        logins.codex("mac","A",Date.now() + 3600_000);
        mkdirSync(profile,{recursive:true});
        writeFileSync(join(profile,"config.toml"),"model = \"shared\"\n");
        writeFileSync(join(profile,"hooks.json"),"{}");
        takeLogin("work",loginIdentity("B","B"));
        const first = start();
        assert.equal(inside(first,"grep -rl refresh- /home/ccc/.codex || true"),"");
        console.log("ok the refresh token of the profile login is not readable in its container");
        // Stands for the Codex daemon of a plain session, which works with the profile's own login.
        inside(first,"mkdir -p /home/ccc/.codex/app-server-control /home/ccc/.codex/app-server-daemon");
        docker("exec","-d","-w","/home/ccc/.codex/app-server-control",first,"/usr/bin/python3","-c","import socket,time;s=socket.socket(socket.AF_UNIX);s.bind('app-server-control.sock');s.listen();time.sleep(600)");
        await eventually(() => inside(first,"test -S /home/ccc/.codex/app-server-control/app-server-control.sock && echo yes || true") === "yes");
        const [a,b] = await Promise.all([session(first,"A",["mac"]),session(first,"B",["work"])]);
        for (const {folder} of [a,b]) assert.equal(inside(first,`ls -d ${folder}/app-server* 2>/dev/null || true`),"");
        console.log("ok no session is linked to the daemon of the profile");
        const account = folder => JSON.parse(inside(first,`cat ${folder}/auth.json`)).tokens;
        assert.deepEqual([account(a.folder).account_id,account(b.folder).account_id],["A","B"]);
        assert.deepEqual([account(a.folder).refresh_token,account(b.folder).refresh_token],["",""]);
        for (const {folder} of [a,b]) {
            assert.equal(inside(first,`stat -c '%a' ${folder} | tr '\\n' ' '`).trim(),"700");
            assert.equal(inside(first,`stat -Lc '%a' ${folder}/auth.json`),"600");
            assert.equal(inside(first,`cat ${folder}/hooks.json`),"{}");
            assert.equal(inside(first,`cat ${folder}/config.toml`),"model = \"shared\"");
        }
        console.log("ok two accounts in one profile and one container, same settings, access tokens only");
        inside(first,`echo turn > ${a.folder}/sessions/conversation.jsonl; echo x > ${a.folder}/other-auth.json`);

        a.process.kill("SIGKILL");
        await eventually(() => inside(first,"ls /dev/shm") === b.folder.split("/").at(-1).replace(".ccc-session-","ccc-login-"));
        console.log("ok killed session: its login is gone, the other session keeps its own");

        // The helper itself can be killed too. Docker then closes its input.
        // Numbers only: a full process listing can contain the environment of other programs.
        const helpers = execFileSync("pgrep",["-f","echo ready.*" + b.folder],{encoding:"utf8"}).trim().split("\n");
        assert.equal(helpers.length,1);
        process.kill(Number(helpers[0]),"SIGKILL");
        await eventually(() => inside(first,"ls /dev/shm; ls -d /home/ccc/.ccc-session-* 2>/dev/null || true") === "");
        b.process.kill("SIGKILL");
        console.log("ok killed cleanup helper: the login is removed at once");

        // Everything in the container shares 64 MB of memory. A session writes its databases and logs elsewhere.
        const busy = await session(first,"A",["mac"]);
        assert.match(inside(first,`df ${busy.folder} | tail -1`),/overlay/);
        inside(first,`head -c 80000000 /dev/zero > ${busy.folder}/logs.sqlite`);
        busy.process.kill("SIGKILL");
        await eventually(() => inside(first,"ls /dev/shm") === "");
        inside(first,"head -c 100000000 /dev/zero > /dev/shm/hostile 2>/dev/null || true");
        await assert.rejects(stageLogin({tool:"codex",identity:loginIdentity("A","A"),shared:true,profile:"work"},first,runner(),logins.host),/no space left/);
        await eventually(() => inside(first,"ls /dev/shm; ls -d /home/ccc/.ccc-session-* 2>/dev/null || true") === "hostile");
        console.log("ok session files leave shared memory alone, and a full one is named as the reason");

        inside(first,"rm /dev/shm/hostile");
        // A copy that was broken off, under the number of a process that runs again. Somebody still works on that folder.
        const id = randomUUID(), left = "/home/ccc/.ccc-session-" + id, part = "/home/ccc/.codex/.ccc-keep-" + id;
        inside(first,`mkdir ${left} ${left}/work ${part} ${part}-1; `
            + `ln -s /home/ccc/.codex/sessions ${left}/sessions; echo complete > ${left}/work/file; echo comp | tee ${part}/file > ${part}-1/file`);
        docker("exec","-d",first,"sh","-c",'( flock 9; touch /tmp/busy; while [ ! -e /tmp/done ]; do sleep 0.05; done ) 9<"$1"',"x",left);
        await eventually(() => inside(first,"ls /tmp/busy 2>/dev/null || true") !== "");
        const early = await session(first,"A",["mac"]);
        assert.equal(inside(first,`cat ${left}/work/file ${part}/file`),"complete\ncomp");
        inside(first,"touch /tmp/done");
        await eventually(() => inside(first,`flock -n ${left} echo free || true`) === "free");
        const late = await session(first,"A",["mac"]);
        // The start does not wait for the work of earlier sessions.
        await eventually(() => inside(first,`cat /home/ccc/.codex/work/file 2>/dev/null; ls /home/ccc/.codex/work 2>/dev/null; `
            + `ls -d ${left} /home/ccc/.codex/.ccc-keep-* 2>/dev/null || true`) === "complete\nfile");
        for (const {process} of [early,late]) process.kill("SIGKILL");
        await eventually(() => inside(first,"ls /dev/shm; ls -d /home/ccc/.ccc-session-* 2>/dev/null || true") === "");
        console.log("ok a copy that was broken off is replaced, but not while somebody works on that session folder");

        // The real programs of the image: a name that is taken, a folder without write permission, a file written again and again,
        // and a cleanup that is killed in the middle. Nothing of it may be lost, and nobody reads what is printed.
        const taken = await session(first,"A",["mac"]), kept = "/home/ccc/.codex/ccc-kept/" + taken.folder.split(".ccc-session-")[1];
        inside(first,`cd ${taken.folder}; mkdir -p locked/deep; echo mine > locked/deep/file; chmod -R a-w locked; echo mine > notes.md; `
            + "rm config.toml; echo mine > config.toml; mkdir -p new; head -c 200000000 /dev/zero > new/large; "
            + "cd /home/ccc/.codex; echo other > notes.md; mkdir locked");
        taken.process.kill("SIGKILL");
        await eventually(() => inside(first,"ls -d /home/ccc/.codex/.ccc-keep-* 2>/dev/null || true") !== "");
        // The container stops in the middle of the copy, as at the end of its last session.
        docker("restart","-t","0",first);
        assert.equal(inside(first,`cat ${taken.folder}/notes.md; ls ${kept} 2>/dev/null || true`).split("\n")[0],"mine");
        const next = await session(first,"A",["mac"]);
        await eventually(() => inside(first,`ls -d ${taken.folder} 2>/dev/null || true`) === "");
        assert.equal(inside(first,`cat ${kept}/notes.md ${kept}/locked/deep/file /home/ccc/.codex/ccc-kept/latest/config.toml /home/ccc/.codex/notes.md; `
            + "stat -c %s /home/ccc/.codex/new/large; cat /home/ccc/.codex/config.toml"),"mine\nmine\nmine\nother\n200000000\nmodel = \"shared\"");
        assert.equal(inside(first,"grep -rl access- /home/ccc/.codex/ccc-kept || true; "
            + "ls -d /home/ccc/.codex/.ccc-keep-* /home/ccc/.ccc-over-* 2>/dev/null || true"),"");
        next.process.kill("SIGKILL");
        await eventually(() => inside(first,"ls /dev/shm") === "");
        console.log("ok work whose name is taken is in ccc-kept, also after the container stopped in the middle of the move");

        // The container is about to be removed and still has work, also of an account of Antigravity.
        inside(first,`mkdir ${left} /home/ccc/.ccc-mac-one /home/ccc/.ccc-mac-one/conversations; ln -s /home/ccc/.codex/sessions ${left}/sessions; `
            + `echo last > ${left}/last.md; echo turn > /home/ccc/.ccc-mac-one/conversations/1; `
            // An Antigravity session with a file in its home, and more changed paths than Node reads by default.
            + `mkdir -p ${left}0/.gemini/antigravity-cli; ln -s /home/ccc/.ccc-mac-one/conversations ${left}0/.gemini/antigravity-cli/conversations; `
            + `echo report > ${left}0/report.md; mkdir /home/ccc/many; cd /home/ccc/many; seq -f 'file-with-a-long-name-as-in-a-cache-of-packages-%06g' 20000 | xargs touch`);
        docker("stop","-t","0",first);
        const said = [], {error} = console;
        console.error = line => { said.push(line); };
        try { rescueWork(runner().spawnSync,first,"docker"); } finally { console.error = error; }
        const [saved] = readdirSync(join(gemini,"ccc-kept"));
        assert.equal(readFileSync(join(gemini,"ccc-kept",saved,"account-one/home/report.md"),"utf8"),"report\n");
        assert.equal(said.length,1);
        for (const line of said) assert.ok(line.includes(`It is kept in ${gemini}/ccc-kept/`),line);
        assert.equal(readFileSync(join(profile,"last.md"),"utf8"),"last\n");
        assert.equal(docker("inspect","--format","{{.State.Running}}",first),"false");
        docker("start",first);
        assert.equal(inside(first,"cat /home/ccc/.gemini/ccc-kept/*/account-one/conversations/1; ls -d /home/ccc/.ccc-* 2>/dev/null || true"),"turn");
        docker("stop","-t","0",first);
        rescueWork(runner().spawnSync,first,"docker");
        console.log("ok a container that is about to be removed gives its work to the profile first");

        docker("rm","-f",first);
        const second = start(), again = await session(second,"A",["mac"]);
        assert.equal(inside(second,`cat ${again.folder}/sessions/conversation.jsonl; cat ${again.folder}/config.toml`),"turn\nmodel = \"shared\"");
        assert.deepEqual(readdirSync(profile).filter(name => name.includes("other")),[]);
        assert.equal(JSON.parse(readFileSync(join(profile,"auth.json"),"utf8")).tokens.refresh_token,"");
        again.process.kill("SIGTERM");
        await eventually(() => inside(second,"ls /dev/shm") === "");
        console.log("ok new container: settings and conversation files are back, the profile holds no other login");
    } finally {
        for (const name of containers) try { docker("rm","-f",name); } catch { /* already gone */ }
        logins.close();
        rmSync(home,{recursive:true,force:true});
    }
}
