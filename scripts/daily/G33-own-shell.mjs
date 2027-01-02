// G33: the projects and shells that developers really have, on this computer without containers: bash, zsh and fish with rc files that are slow, print
// and fail, a Node project, a Python project, a package inside a monorepo, a folder without Git, a path full of signs, a folder that is a link.
// What the same shell does in a terminal without CCC is the measure.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { alive, delay, task, until, windows } from "./kit.mjs";

const has = program => spawnSync("sh",["-c","command -v " + program],{encoding:"utf8"}).stdout.trim();
await task("G33","쓰던 셸과 쓰던 프로젝트",async t => {
    if (windows) return t.skip("the shells","another task has those of Windows");
    if (process.platform === "linux") t.env.LANG = "C.UTF-8";
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    const read = file => existsSync(file) ? readFileSync(file,"utf8") : "", home = (name, text) => { const file = join(t.home,name); mkdirSync(join(file,".."),{recursive:true}); writeFileSync(file,text,{mode:0o755}); return file; };
    // A program that only the rc file of a shell puts on the PATH.
    home("own/mytool","#!/bin/sh\necho mytool of $1\n");
    const noise = "printf '\\033[1;32m== 안녕하세요, 개발 환경 ==\\033[0m\\n'\nfor i in 1 2 3; do echo \"loading plugin $i\"; done\nno-such-program-of-the-rc-file\n";
    home(".bashrc",noise + "export PATH=\"$HOME/own:$PATH\" FROM_RC=bash\nPS1='B> '\nfalse\n");
    home(".zshrc",noise + "sleep 3\nexport PATH=\"$HOME/own:$PATH\" FROM_RC=zsh\nPROMPT='Z> '\nfalse\n");
    home(".config/fish/config.fish","echo '== 안녕하세요 =='\nno-such-program-of-the-rc-file\nset -gx PATH $HOME/own $PATH\nset -gx FROM_RC fish\nfunction fish_prompt; echo -n 'F> '; end\n");
    // What a program sees of the place it runs in.
    const probe = home("probe.sh",`exec > "$1" 2>&1
echo "[env]"; env | sort
echo "[tty]"; stty -a; echo "[limits]"; ulimit -a; umask; nice
echo "[signals]"; grep -E "Sig(Blk|Ign|Cgt)" /proc/self/status 2>/dev/null
echo "open files: "$(ls /proc/self/fd 2>/dev/null); pwd; pwd -P
`);
    const web = t.folder("work/node app",{git:true,files:{".nvmrc":"24\n","package.json":JSON.stringify({name:"node-app",version:"1.0.0",scripts:{dev:"node dev.cjs",test:"node watch.cjs",preinstall:"node ask.cjs"}},null,2),
        "dev.cjs":"const s=require('http').createServer((q,r)=>r.end('hi')).listen(0,'127.0.0.1',()=>{require('fs').writeFileSync('port',String(s.address().port));console.log('ready on '+s.address().port)});process.on('SIGINT',()=>{console.log('bye');process.exit(0)});\n",
        "watch.cjs":"process.stdin.setRawMode(true);process.stdin.resume();let n=0;const o=process.stdout;function run(){n++;let i=0;const t=setInterval(()=>{i+=5;o.write('\\r\\x1b[2K\\x1b[33m['+'#'.repeat(i/5).padEnd(20,'.')+'] '+i+'%\\x1b[0m');if(i===100){clearInterval(t);o.write('\\r\\x1b[2K\\x1b[42;30m PASS \\x1b[0m run '+n+' colours '+o.getColorDepth()+' width '+o.columns+'\\nPress a to run again, q to quit\\n')}},20)}run();process.stdin.on('data',d=>{const c=String(d);if(c==='a')run();if(c==='q'||c==='\\x03')process.exit(c==='q'?0:130)});\n",
        "ask.cjs":"const r=require('readline').createInterface({input:process.stdin,output:process.stdout});r.question('Use TypeScript? (y/N) ',a=>{require('fs').writeFileSync('answer',a);console.log('chosen '+a);r.close()});\n"}});
    const odd = t.folder("work/가게's $HOME & 앱",{git:true,files:{"a.txt":"1\n"}});
    const mono = t.folder("work/mono",{git:true,files:{"package.json":"{\"workspaces\":[\"packages/*\"]}\n","packages/api/index.js":"1\n","packages/web/index.js":"1\n"}}), pack = join(mono,"packages/web");
    const plain = t.folder("work/plain",{files:{"note.txt":"글\n"}});
    const real = t.folder("work/real-place",{git:true,files:{"a.txt":"1\n"}}), link = join(t.home,"link"); symlinkSync(real,link);
    const python = has("python3") && spawnSync("python3",["-m","venv","--without-pip",join(t.folder("work/py"),".venv")]).status === 0 ? join(t.home,"work/py") : "";
    const folders = [web,odd,pack,plain,real,...python ? [python] : []];
    t.settleClaude(...folders); t.settleCodex(...folders);

    const user = {TEAM_TOKEN:"가 나 'x' $HOME","MY.DOT":"dot",EMPTY:"",MULTI:"a\nb",http_proxy:"http://127.0.0.1:9",HTTPS_PROXY:"http://127.0.0.1:9",NO_COLOR_TEST:"1",EDITOR:"vim",LESS:"-R",COLORTERM:"truecolor"};
    const {open} = await t.browser(); let server, page, k;
    const stage = '[data-panel="session"] .term-screen:not([hidden])';
    const enter = async text => { await k.type(text); await k.press("Enter"); };
    const lines = async () => (await t.screen(page)).split("\n");
    const prompt = (sign, timeout = 10000) => until(async () => (await lines()).findLast(l => l)?.trimEnd() === sign,"the prompt " + sign,timeout);
    const serve = async shell => {
        server = await t.serve(web,{env:{...user,SHELL:shell}});
        page = await open(server.url); k = page.keyboard;
    };
    const shell = async (project, sign) => { const before = await page.evaluate(() => location.hash); await t.session(page,project,"shell"); await until(async () => await page.evaluate(() => location.hash) !== before,"the new session is shown",10000); await prompt(sign,15000); await page.locator(stage).click(); };
    /** The same probe in a terminal without CCC. */
    const bare = async (file, sign, cwd) => {
        const terminal = t.terminal(cwd,{env:{...user,SHELL:file,PWD:cwd}}), out = join(t.home,"bare-" + basename(file));
        terminal.enter("exec " + file + " -i"); await terminal.sees(new RegExp("^" + sign.trim() + "\\s*$","m"),15000);
        terminal.enter(`sh ~/probe.sh ${out}; mytool x > ${out}-tool`); await until(() => read(out + "-tool"),"the probe in the bare shell",8000); await delay(300);
        terminal.close(); return read(out);
    };
    /** What a CCC terminal has and no other: its size, that it is held, and the way past the proxy for what stays on this computer. */
    const expected = /^(?:CCC_HELD|NO_PROXY|no_proxy|SHLVL|_|OLDPWD)=|\brows\b|^open files: /;
    /** Notes the number of a program that sleeps. fish has no $$, so sh says it. */
    const sleeper = file => `sh -c 'echo $$ > ${file}; exec sleep 600'`, closed = [];
    const close = async () => {
        const before = await page.evaluate(() => location.hash);
        await page.locator(".tools > [data-action=more]").click(); await page.locator("#more [data-action=close]").click();
        const sure = page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}); if (await sure.isVisible({timeout:1000}).catch(() => false)) await sure.click();
        await until(async () => await page.evaluate(() => location.hash) !== before,"the page leaves the closed session",5000);
    };
    t.after(() => { for (const pid of closed) if (alive(pid)) process.kill(pid); });
    let last;
    for (const [name,sign] of [["bash","B>"],["zsh","Z>"],["fish","F>"]]) {
        const file = has(name);
        if (!file) { t.skip(name,"this computer has none"); continue; }
        if (last) await t.step("the server ends, and starts from a terminal with " + name,async () => { await page.close(); await server.stop(); await serve(file); });
        else await t.step("ccc agent serve in a terminal with " + name,() => serve(file));
        last = {name,sign};
        await t.also(name + ": a session starts with all that the rc file prints, in the same surroundings as without CCC",async () => {
            await shell("node app",sign); await t.picture(page,name + "-start");
            const text = await t.screen(page), out = join(t.home,"ccc-" + name);
            assert.match(text,/== 안녕하세요/); assert.match(text,/no-such-program-of-the-rc-file/);
            await enter(`sh ~/probe.sh ${out}; mytool x > ${out}-tool`); await until(() => read(out + "-tool") === "mytool of x\n","a program that only the rc file has on the PATH",8000);
            const lines = text => text.split("\n").filter(l => !expected.test(l)), [without,within] = [lines(await bare(file,sign,web)),lines(read(out))];
            const only = (a, b) => a.filter(l => !b.includes(l)).join("\n");
            assert.equal(only(within,without),only(without,within));
            // The fourth is the folder that is listed. The terminals of this task hand on one more, so they are no measure for it.
            if (process.platform === "linux") assert.match(read(out),/^open files: 0 1 2 3$/m);
            assert.match(read(out),/^TEAM_TOKEN=가 나 'x' \$HOME$/m);
        });
        await t.also(name + ": Ctrl+C ends the dev server and frees its port",async () => {
            await enter("npm run dev"); await t.sees(page,"ready on",undefined,10000); const address = "http://127.0.0.1:" + read(join(web,"port"));
            assert.equal(await (await fetch(address)).text(),"hi"); await k.press("Control+c"); await t.sees(page,"bye",undefined,3000); await prompt(sign,5000);
            await assert.rejects(fetch(address));
        });
        await t.also(name + ": a watcher of tests draws its bar in one line, in all colours, and hears keys",async () => {
            await enter("clear"); await enter("npm test"); await t.sees(page,"run 1",undefined,10000); await k.press("a"); await t.sees(page,"run 2",undefined,5000); await t.picture(page,name + "-watch"); await k.press("q"); await prompt(sign,5000);
            const text = await t.screen(page); assert.match(text,/run 2 colours 24/); assert.doesNotMatch(text,/\[#|\d%/);
        });
        await t.also(name + ": npm install with a script that asks",async () => {
            writeFileSync(join(web,"answer"),""); await enter("npm install"); await t.sees(page,"Use TypeScript?",undefined,10000); await enter("y"); await until(() => read(join(web,"answer")) === "y","the answer",5000); await prompt(sign,15000);
        });
        if (has("vim")) await t.also(name + ": git commit opens vim",async () => {
            writeFileSync(join(web,"by-" + name),"1"); await enter("clear"); await enter("git add -A; git commit"); await t.sees(page,/Changes to be committed|커밋할 변경 사항/,undefined,8000); await k.press("i"); await k.type("커밋 " + name); await k.press("Escape"); await enter(":wq"); await prompt(sign,8000);
            assert.equal(t.git(web,"log","-1","--format=%s"),"커밋 " + name);
        });
        for (const [program,sees,away] of [["less watch.cjs","setRawMode",true],["htop","PID",true],["top","PID",false]]) if (has(program.split(" ")[0])) await t.also(name + ": " + program + " takes the whole window and gives it back",async () => {
            // The first top on a busy Mac counts for ten seconds before it draws anything, in every terminal. So it runs once without CCC before.
            if (program === "top" && process.platform === "darwin") { const from = Date.now(); spawnSync("top",["-l","1","-n","5"],{timeout:60000}); t.note("top without CCC: " + (Date.now() - from) + " ms"); }
            await enter("clear"); await enter("echo be''fore"); await t.sees(page,"before"); await enter(program);
            // Also a program that shows nothing in time ends here, or it would get the keys of the next steps.
            try {
                await t.sees(page,sees,undefined,8000);
                if (away) assert.doesNotMatch(await t.screen(page),/before/);
                await t.picture(page,name + "-" + program.split(" ")[0]);
            } finally { await k.press("q"); await prompt(sign,5000); }
            if (away) assert.match(await t.screen(page),/^before$/m);
        });
        await t.also(name + ": 100,000 lines",async () => {
            await enter("clear"); await enter("seq 100000"); await until(async () => (await lines()).includes("100000"),"the last line",10000); await prompt(sign,5000);
            const shown = (await lines()).filter(l => /^\d+$/.test(l)).map(Number); assert.ok(shown.every((n, i) => n === 100000 - shown.length + 1 + i),"no line is missing");
        });
        await t.also(name + ": closed, the job in the background ends and the one with nohup stays, as in other terminals",async () => {
            const out = join(t.home,"job-" + name); await enter(sleeper(out) + " &"); await enter("nohup " + sleeper(out + "-kept") + " > /dev/null 2>&1 &"); await until(() => read(out).trim() && read(out + "-kept").trim(),"the jobs",5000);
            const pid = Number(read(out)), kept = Number(read(out + "-kept")); closed.push(pid,kept);
            // A closed session can be brought back for half a minute.
            await close(); await until(() => !alive(pid),"the job ended",45000); assert.ok(alive(kept));
        });
    }
    const {sign} = last, talk = page.locator('[data-panel="session"] .term').getByLabel("세션에 할 말"), answer = text => page.getByRole("log",{name:"대화"}).getByText(text).locator("visible=true").first();
    const say = async (project, tool, text) => { await t.session(page,project,tool); await talk.waitFor(); await talk.click(); await k.type(text); await k.press("Enter"); };
    /** What the link leads to is the project. */
    for (const [folder,place,git,kind] of [[odd,odd,true,"a path with Korean, spaces and signs"],[pack,pack,true,"a package inside a monorepo"],[plain,plain,false,"a folder without Git"],[link,real,true,"a folder that is a link"],...python ? [[python,python,false,"a Python project"]] : []]) {
        const name = basename(place);
        await t.also(kind + ": added in a terminal, then a shell, Claude and Codex work in it",async () => {
            const terminal = t.terminal(folder,{cols:200}); terminal.enter("ccc agent serve"); await terminal.sees("This folder was added to the CCC server that already runs.",15000); terminal.close();
            await page.locator(".tree .project").filter({hasText:name}).first().waitFor();
            await shell(name,sign); await enter("clear"); await enter(`echo "$PWD" > seen; git rev-parse --is-inside-work-tree`); await t.sees(page,git ? /^true$/m : /not a git repository|저장소가 아닙니다/,undefined,5000); await t.picture(page,"p-" + kind.split(" ").at(-1));
            assert.equal(read(join(place,"seen")),place + "\n");
            for (const tool of ["claude","codex"]) { await say(name,tool,"안녕 " + tool); await answer("답: 안녕 " + tool).waitFor({timeout:10000}); }
        });
    }
    await t.also("what Claude makes has the rights that the user gives new files",async () => {
        await say(basename(odd),"claude","명령 실행해 줘"); await page.getByRole("button",{name:/^허락/}).first().click(); const made = join(odd,"made-by-claude"); await until(() => existsSync(made),"the work of Claude",10000);
        writeFileSync(join(odd,"made-by-user"),""); assert.equal(statSync(made).mode & 0o777,statSync(join(odd,"made-by-user")).mode & 0o777);
    });
    if (python) await t.also("a virtual environment and the prompt of Python",async () => {
        await shell("py",sign); await enter("source .venv/bin/activate" + (last.name === "fish" ? ".fish" : "")); await prompt("(.venv) " + sign,5000);
        await enter("python3 -q"); await t.sees(page,">>>",undefined,8000); await enter("import sys; print(sys.prefix)"); await until(async () => (await lines()).includes(join(python,".venv")),"the folder of the environment",5000); await k.press("Control+d"); await prompt("(.venv) " + sign,5000); await enter("deactivate"); await prompt(sign,5000);
    });
    await server.stop();
});
