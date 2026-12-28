// Real Docker and the real programs of the image: work that sessions of an earlier CCC left in a container reaches the profile before CCC
// removes the container. The container, the folders and the logins in them are of this run only; no real login is read.
// Run: node --import tsx scripts/real-tests/account-container.mjs [image]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { trialHome } from "./trial-home.cjs";

const image = process.argv[2] ?? "ccc:latest";
const {rescueWork} = await import("../../src/credentials/adapters/kept-work.ts");
const {emptyContainer} = await import("../../src/credentials/adapters/session-folder.ts");
const {bindNativeRuntimeInvocation,captureNativeRuntimeInvocation} = await import("../../src/container-runtime.ts");
// The temporary HOME hides the user's Docker context.
process.env.DOCKER_HOST ??= execFileSync("docker",["context","inspect","--format","{{.Endpoints.docker.Host}}"],{encoding:"utf8"}).trim();
const home = realpathSync(mkdtempSync("/tmp/ccc-a-"));
Object.assign(process.env,trialHome(home));
const {spawnSync} = bindNativeRuntimeInvocation(captureNativeRuntimeInvocation("docker"));
const docker = (...args) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const profile = join(home,".ccc/profiles/work/codex"), gemini = join(home,".gemini"), project = join(home,"gone/project"), name = "ccc-account-test-" + randomUUID().slice(0,8);
const inside = script => docker("exec",name,"sh","-c",script);
const eventually = async check => {
    for (let i = 0; i < 150; i++) {
        if (check()) return;
        await new Promise(done => setTimeout(done,100));
    }
    assert.fail("Not reached in 15 seconds");
};
/** The folder of a session of the earlier CCC, with links into the profile. */
const session = id => {
    const folder = "/home/ccc/.ccc-session-" + id;
    inside(`mkdir -p /home/ccc/.codex/sessions; mkdir ${folder}; ln -s /home/ccc/.codex/sessions ${folder}/sessions; echo secret-login > ${folder}/auth.json; echo x > ${folder}/state.sqlite`);
    return folder;
};
const rescue = () => {
    const said = [], {error} = console;
    console.error = line => { said.push(line); };
    try { rescueWork(spawnSync,name,"docker"); } finally { console.error = error; }
    return said;
};
try {
    for (const path of [profile,join(gemini,"antigravity-cli"),project]) mkdirSync(path,{recursive:true});
    writeFileSync(join(gemini,"antigravity-cli/settings.json"),"shared");
    writeFileSync(join(profile,"config.toml"),"model = \"shared\"\n");
    docker("run","-d","--network","none","--name",name,"-v",profile + ":/home/ccc/.codex","-v",gemini + ":/home/ccc/.gemini","-v",project + ":/project","--entrypoint","sleep",image,"600");

    // A name that is taken, a folder without write permission, a file written again and again, much data, and an attempt that is broken off.
    const id = randomUUID(), taken = session(id), kept = "/home/ccc/.codex/ccc-kept/" + id;
    inside(`cd ${taken}; mkdir -p locked/deep; echo mine > locked/deep/file; chmod -R a-w locked; echo mine > notes.md; echo turn > sessions/conversation.jsonl; `
        + "echo mine > config.toml; mkdir -p new; head -c 200000000 /dev/zero > new/large; cd /home/ccc/.codex; echo other > notes.md; mkdir locked");
    spawn("docker",["exec",name,"/bin/sh","-c",emptyContainer,"ccc-login","broken-off"],{stdio:"ignore"});
    await eventually(() => inside("ls -d /home/ccc/.codex/.ccc-keep-* 2>/dev/null || true") !== "");
    docker("stop","-t","0",name);
    const said = rescue();
    assert.equal(docker("inspect","--format","{{.State.Running}}",name),"false");
    assert(said.some(line => line.includes(`It is kept in ${profile}/ccc-kept/`)),said.join("\n"));
    docker("start",name);
    assert.equal(inside(`cat ${kept}/notes.md ${kept}/locked/deep/file /home/ccc/.codex/ccc-kept/latest/config.toml /home/ccc/.codex/notes.md; `
        + "stat -c %s /home/ccc/.codex/new/large; cat /home/ccc/.codex/config.toml /home/ccc/.codex/sessions/conversation.jsonl"),"mine\nmine\nmine\nother\n200000000\nmodel = \"shared\"\nturn");
    assert.equal(inside("grep -rl secret-login /home/ccc || true; ls -d /home/ccc/.ccc-[so]* /home/ccc/.codex/.ccc-keep-* /home/ccc/.codex/state.sqlite 2>/dev/null || true"),"");
    console.log("ok the work of a session moves to the profile, also after the container stopped in the middle of it, and its login does not");

    // The home that all sessions of an Antigravity account shared.
    const account = "a".repeat(64), at = `/home/ccc/.ccc-mac-${account}/home`;
    inside(`mkdir -p ${at}/.gemini/antigravity-cli ${at}/../conversations; cd ${at}; ln -s ../../../conversations .gemini/antigravity-cli/conversations; echo turn > ../conversations/2; `
        + "ln -s /home/ccc/.gemini/antigravity-cli/settings.json .gemini/antigravity-cli/settings.json; echo secret-login > .gemini/antigravity-cli/antigravity-oauth-token; "
        + "echo secret-login > .gemini/oauth_creds.json; echo secret > .netrc; echo v2 > notes.md; mkdir app; echo code > app/main.go; "
        // More changed paths than Node reads by default.
        + "mkdir /home/ccc/many; cd /home/ccc/many; seq -f 'file-with-a-long-name-as-in-a-cache-of-packages-%06g' 20000 | xargs touch");
    docker("exec","-w",at + "/app",name,"/usr/bin/python3","-c","import socket;socket.socket(socket.AF_UNIX).bind('s.sock')");
    docker("stop","-t","0",name);
    // The copy fails once. The container stays, and with it the whole home.
    writeFileSync(join(gemini,"ccc-kept"),"");
    assert.throws(rescue,/It was not removed/);
    rmSync(join(gemini,"ccc-kept"));
    docker("start",name);
    assert.equal(inside(`cd ${at}; LC_ALL=C ls -A; ls -d /home/ccc/.ccc-hidden-* 2>/dev/null || true`),".gemini\n.netrc\napp\nnotes.md");
    docker("stop","-t","0",name);
    // Its project folder is gone by now. Docker makes it again for the start.
    rmSync(join(home,"gone"),{recursive:true});
    const told = rescue();
    assert.equal(existsSync(join(home,"gone")),false);
    const [saved] = readdirSync(join(gemini,"ccc-kept")), copy = join(gemini,"ccc-kept",saved,"account-" + account);
    assert.deepEqual(["home/notes.md","home/app/main.go","conversations/2"].map(file => readFileSync(join(copy,file),"utf8")),["v2\n","code\n","turn\n"]);
    assert.deepEqual(readdirSync(join(copy,"home")).sort(),[".gemini","app","notes.md"]);
    assert.equal(told.length,2);
    assert.match(told[1],/^\[ccc\] \.netrc of .* are in \/home\/ccc\/\.ccc-hidden-\w+\/home of the container/);
    assert(told[0].includes(`It is kept in ${gemini}/ccc-kept/`),told[0]);
    assert.equal(readFileSync(join(gemini,"antigravity-cli/settings.json"),"utf8"),"shared");
    const texts = folder => readdirSync(folder,{withFileTypes:true,recursive:true}).filter(e => e.isFile() && e.name !== "large").map(e => readFileSync(join(e.parentPath,e.name),"utf8"));
    assert(![gemini,profile].flatMap(texts).some(text => text.includes("secret")),"a login left the container");
    assert.deepEqual(rescue(),[]);
    console.log("ok the home of an Antigravity account is kept on this computer without its logins, or the container stays");
} finally {
    try { docker("rm","-f",name); } catch { /* never started */ }
    rmSync(home,{recursive:true,force:true});
}
