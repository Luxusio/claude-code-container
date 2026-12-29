// G26: the ccc command line, right and wrong: every command without a container, folders of every kind, questions that are left,
// pipes and files, exit codes and signals, two at once, and a computer without Docker. Every refusal says what to do next.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";
import { cleanUp, containers, engine, leaveNone } from "./containers.mjs";

await task("G26","명령줄",async t => {
    if (windows) return t.skip("the command line","the steps are written for a POSIX shell");
    const docker = engine !== "none", empty = {files:{"mise.toml":"[tools]\n"},git:true};
    if (docker) { t.env.CCC_RUNTIME = engine; t.after(() => leaveNone(t.home)); }
    else t.without("docker","podman");
    const app = t.folder("app",empty), window = t.terminal(app), print = text => { if (process.env.DAILY_SHOW) console.log(text); };
    /** Runs a line and checks its exit code and what it prints. Nothing may look like a crash. */
    async function says(line, code, expected, terminal = window) {
        terminal.enter("clear");
        const from = Date.now(), r = await terminal.run(line,60_000);
        print(`$ ${line}\n${r.text}\n[${r.code}] ${Date.now() - from} ms\n`);
        assert.equal(r.code,code,line + "\n" + r.text);
        assert.match(r.text,expected,line);
        assert.doesNotMatch(r.text,/^\s+at .+:\d+|node:internal|\[object|undefined/m,line);
        return r.text;
    }
    /** Types a line that asks, answers with `key`, and gives the screen after its end. */
    async function answers(line, question, key, code, cwd = app, size) {
        const terminal = t.terminal(cwd,size);
        terminal.enter(line + '; echo "code=$?"');
        await terminal.sees(question,20_000);
        terminal.type(key);
        const [,ended] = await terminal.sees(/code=(\d+)/,10_000), text = terminal.screen();
        print(text + "\n");
        assert.equal(Number(ended),code,line + "\n" + text);
        terminal.close();
        return text;
    }

    await t.also("help and version",async () => {
        const guide = readFileSync(new URL("../../README.md",import.meta.url),"utf8");
        for (const word of ["--help","-h","help","stop --help","rm -h","profile rm --help","agent serve --help","@branch --help"]) await says("ccc " + word,0,/USAGE:[^]*CONTAINER MANAGEMENT:[^]*OPTIONS:/);
        for (const word of ["--version","-v","version"]) await says("ccc " + word,0,/^\d+\.\d+\.\d+$/);
        const text = await says("ccc --help",0,/EXAMPLES/);
        // What the guide lists first is in the help as well.
        const listed = [...guide.split("## Commands")[1].split("```")[1].matchAll(/^ccc ([a-z]+)/gm)].map(m => m[1]);
        assert(listed.length > 8);
        for (const word of listed) assert.match(text,new RegExp("ccc " + word + "\\b"));
    });
    await t.also("a wrong word or a missing one: nothing happens, and the next step is named",async () => {
        for (const [line,expected] of [
            ["ccc rm feature",/does not know "feature"[^]*ccc @feature rm/],["ccc stop x",/does not know "x".*ccc --help/],["ccc clean --al",/does not know "--al".*ccc --help/],
            ["ccc shell ls",/leave out the word shell/],["ccc update nothing",/does not know "nothing"/],
            ["ccc --env",/--env needs a value after a space, for example: ccc --env KEY=VALUE/],["ccc --env=A=1 env",/ccc --env KEY=VALUE/],["ccc --runtime=docker status",/ccc --runtime docker/],
            ["ccc --default=codex",/ccc --default claude/],["ccc --runtime",/requires docker or podman/],["ccc --runtime lxc status",/'docker' or 'podman'/],["ccc --default nothing",/Available: claude/],
            ["ccc profile",/Usage: ccc profile/],["ccc profile add",/Usage: ccc profile add <name>/],["ccc profile add 'My Work'",/Use lowercase letters, digits/],["ccc profile rm nobody",/ccc profile list/],
            ["ccc docker-access maybe",/Usage/],["ccc labs run",/Usage/],["ccc devices create nothing x",/Usage[^]*Backends: .*linux-vm/],["ccc devices start",/Usage/],
            ["ccc agent open claude",/ccc agent serve first/],["CCC_PROFILE=nobody ccc",/ccc profile add nobody/],
            ["ccc @nobody status",/no workspace @nobody.*ccc @/],["ccc @nobody rm",/To see the workspaces: ccc @/],["ccc '@bad name'",/Invalid branch name/],
        ]) await says(line,1,expected);
        assert.deepEqual(readdirSync(t.home).filter(name => !name.startsWith(".")),["app"]);
        assert.equal(docker ? containers(t.home).length : 0,0);
    });
    await t.also("settings and profiles",async () => {
        await says("ccc --default codex; ccc --default; ccc --default claude",0,/set to: codex\s+Default tool: codex\s+.*set to: claude/);
        await says("ccc profile add work; ccc profile list",0,/CCC_PROFILE=work ccc[^]*default[^]*work/);
        await says("ccc profile rm work < /dev/null",1,/Nothing was removed.*ccc profile rm work --yes/);
        const question = /Proceed\? \[y\/N\]/;
        await answers("ccc profile rm work",question,"\x03",130);
        assert.match(await answers("ccc profile rm work",question,"\x04",0),/Nothing was removed/);
        assert.match(await answers("ccc profile rm work",question,"n\r",0,app,{cols:38,rows:14}),/Nothing was removed/);
        assert(existsSync(join(t.home,".ccc/profiles/work")));
        await says("ccc profile rm work --yes",0,/removed/);
    });
    await t.also("a folder that was deleted while the terminal is in it",async () => {
        const gone = t.folder("gone"), terminal = t.terminal(gone);
        await terminal.run("true");
        rmdirSync(gone);
        for (const line of ["ccc","ccc status","ccc @x","ccc agent serve"]) await says(line,1,/folder of this terminal is no longer there.*Go to a folder that exists/,terminal);
        await says("ccc --version",0,/^\d+\.\d+/,terminal);
        terminal.close();
    });
    await t.also("the home folder becomes no workspace, and a folder without a repository names the next step",async () => {
        const home = t.terminal(t.home);
        await says("ccc @x",1,/cannot be a project.*choose a folder for the project/,home);
        assert(!existsSync(t.home + "--x") && !existsSync(join(t.home,".git")));
        home.close();
        const plain = t.terminal(t.folder("그냥 폴더"));
        await says("ccc @x",1,/No Git repository was found here.*Go to the top folder of a repository/,plain);
        assert(!existsSync(join(t.home,"그냥 폴더--x")));
        plain.close();
    });
    if (!docker) {
        await t.also("without Docker every command names what is missing",async () => {
            for (const word of ["","shell","pwd","status","stop","rm","clean","doctor","runtime","labs","update"]) await says("ccc " + word,1,/No container runtime found\. Install podman or docker/);
            await says("ccc @",0,/Create one with: ccc @<branch>/);
        });
        return;
    }

    await t.also("nothing to stop or remove: which folder, and where to look",async () => {
        mkdirSync(join(app,"sub"));
        for (const word of ["stop","rm"]) await says(`(cd sub && ccc ${word})`,0,/Container not found for ".*\/app\/sub".*ccc status/);
    });
    await t.also("folders with a space, Korean, quotes and a leading dash",async () => {
        for (const [i,name] of ["가게 shop","it's \"q\" $HOME","-dash"].entries()) {
            const folder = t.folder(name,empty), terminal = t.terminal(folder);
            await says("ccc sh -c 'echo made > here'",0,/Syncing/,terminal);
            assert.equal(readFileSync(join(folder,"here"),"utf8"),"made\n");
            if (i === 2) await says("ccc @가지 pwd; ccc @; ccc @가지 rm",0,/Workspace created[^]*@가지[^]*Workspace removed/,terminal);
            assert((await says("ccc status",0,/Containers:/,terminal)).includes(folder));
            await says("ccc rm",0,/Container removed/,terminal);
            terminal.close();
        }
    });
    await t.also("pipes and files hold only what the command printed, and no colors",async () => {
        await says("echo piped | ccc cat > out.txt; cat out.txt",0,/piped$/);
        assert.equal(readFileSync(join(app,"out.txt"),"utf8"),"piped\n");
        await says("ccc echo 'a  b' '$HOME' \"it's\" '*' 한글 '' x > out.txt 2> steps.txt",0,/^$/);
        assert.equal(readFileSync(join(app,"out.txt"),"utf8"),"a  b $HOME it's * 한글  x\n");
        const steps = readFileSync(join(app,"steps.txt"),"utf8");
        assert.match(steps,/Checking container/);
        assert(!steps.includes("\x1b"),"no colors in a file");
        await says("ccc seq 300000 2>/dev/null | head -1",0,/^1$/);
        await says("ccc --env A=1=2 --env B='x y' sh -c 'echo \"$A|$B\"' 2>/dev/null",0,/^1=2\|x y$/);
        window.enter("clear");
        const before = window.raw().length;
        await window.run("TERM=dumb ccc echo hi");
        // The shell itself writes one before and one after its prompt.
        assert.doesNotMatch(JSON.stringify(window.raw().slice(before).split("\x1b[?2004l").at(-1)),/\\u001b\[(?!\?2004)/);
        await says("LANG=C ccc sh -c 'echo $LANG 한글' 2>/dev/null",0,/^C 한글$/);
        await says("LANG=ko_KR.UTF-8 ccc sh -c 'echo $LANG' 2>/dev/null",0,/^ko_KR\.UTF-8$/);
    });
    await t.also("exit codes, and a word that is no program",async () => {
        await says("ccc sh -c 'exit 7'",7,/Syncing/);
        await says("ccc stauts",127,/"stauts" is neither a command of ccc nor a program in the container.*ccc --help/);
        assert.doesNotMatch(await says("ccc sh -c nothing-there",127,/not found/),/neither a command of ccc/);
    });
    await t.also("signals and Ctrl+C end the command, and the container stops",async () => {
        const stopped = () => until(() => containers(t.home).every(c => c.state === "exited"),"the container stops",20_000);
        for (const [signal,code] of [["SIGINT",130],["SIGTERM",143],["SIGHUP",129]]) {
            const child = spawn("ccc",["sh","-c","echo ready; sleep 60"],{cwd:app,env:t.env,stdio:["ignore","pipe","ignore"]});
            const ended = new Promise(done => child.on("exit",done));
            await new Promise(done => child.stdout.once("data",done));
            child.kill(signal);
            assert.equal(await ended,code,signal);
            await stopped();
        }
        await answers("ccc sh -c 'echo rea''dy; sleep 60'",/ready$/,"\x03",130);
        await stopped();
        await answers("ccc sleep 60",/Starting container/,"\x03",130);
        await stopped();
    });
    await t.also("the question about mise.toml in a narrow window, left with Ctrl+C",async () => {
        const folder = t.folder("new",{git:true,files:{"package.json":"{}\n"}});
        await answers("ccc pwd",/Create mise/,"\x03",130,folder,{cols:36,rows:12});
        assert.deepEqual(readdirSync(folder).sort(),[".git","package.json"]);
        assert(!containers(t.home).some(c => c.name.startsWith("ccc-new")));
    });
    await t.also("ccc clean asks, and without an answer removes nothing and says how",async () => {
        const count = containers(t.home).length;
        await says("ccc clean < /dev/null",1,/Nothing was removed, because nobody answered\..*--yes/);
        await answers("ccc clean",/Proceed\? \[y\/N\]/,"\x03",130);
        assert.equal(containers(t.home).length,count);
    });
    await t.also("two at once, and an open session keeps its container",async () => {
        const other = t.terminal(app);
        await window.run("ccc rm");
        window.enter("clear");
        other.enter("clear");
        await Promise.all([[window,"A"],[other,"B"]].map(async ([terminal,letter]) => assert.match((await terminal.run(`ccc sh -c 'sleep 2; echo ${letter}'`)).text,new RegExp(letter + "$"))));
        assert.equal(containers(t.home).filter(c => c.name.startsWith("ccc-app-")).length,1);
        other.enter("clear");
        await delay(300);
        other.enter('ccc sh -c "echo rea""dy; sleep 60"; echo "code=$?"');
        await other.sees(/ready$/,20_000);
        await says("ccc stop",1,/still open[^]*ccc stop --force/);
        await says("ccc rm",1,/still open[^]*ccc rm --force/);
        await says("ccc rm --force",0,/Container removed/);
        await other.sees(/code=1\d\d/,10_000);
    });
    cleanUp(t.home);
});
