// G35: a developer on Windows without WSL: cmd, both PowerShells and Git Bash with profiles that print and fail, projects in odd places, line ends of
// Windows, and files that another program holds open. What the same shell does in a terminal without CCC is the measure.
// It writes into the registry of the user, so it runs only on a computer that is thrown away afterwards.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { alive, delay, task, until, windows } from "./kit.mjs";

let menu = "";
/** Claude changes one line of the file, the way it does it: it reads first. */
const answers = ({text, results, use}) => text.includes("가격을 고쳐") ? [use("Read",{file_path:menu})]
    : results.some(r => r.includes("김밥 3000")) && !results.some(r => /updated/.test(r)) ? [use("Edit",{file_path:menu,old_string:"김밥 3000",new_string:"김밥 3500"})] : undefined;
const byCodex = ({text, use}) => text.includes("한 줄 더") ? use("exec_command",{cmd:"Add-Content -Encoding utf8 -Path menu.txt -Value 'codex 1'",sandbox_permissions:"require_escalated",justification:"한 줄 쓰기"}) : undefined;

await task("G35","Windows만 쓰는 개발자",async t => {
    if (!windows || !process.env.GITHUB_ACTIONS) return void t.skip("all","runs only on a Windows machine of GitHub");
    const read = file => existsSync(file) ? readFileSync(file,"utf8") : "", system = join(process.env.SystemRoot,"System32");
    const powershell = join(system,"WindowsPowerShell/v1.0/powershell.exe"), bash = "C:\\Program Files\\Git\\bin\\bash.exe";
    const reg = (...args) => execFileSync(join(system,"reg.exe"),args,{stdio:"ignore",windowsHide:true});
    /** Which scripts Windows PowerShell runs for this user. Without a setting it is Restricted, which runs none. */
    const policy = value => reg("add","HKCU\\Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell","/v","ExecutionPolicy","/t","REG_SZ","/d",value,"/f");
    const home = (name, text) => { const file = join(t.home,name); mkdirSync(join(file,".."),{recursive:true}); writeFileSync(file,text); return file; };

    // Profiles that greet, call a program that is missing, and fail.
    mkdirSync(join(t.home,"Documents"),{recursive:true});
    const own = {powershell:["P>",powershell],pwsh:["W>","pwsh.exe"]};
    for (const [name,[sign,file]] of Object.entries(own)) {
        const profile = execFileSync(file,["-NoProfile","-Command","[Console]::OutputEncoding=[Text.Encoding]::UTF8; $PROFILE.CurrentUserAllHosts"],{env:t.env,encoding:"utf8",windowsHide:true}).trim();
        console.log("     profile of " + name + ": " + profile);
        mkdirSync(join(profile,".."),{recursive:true});
        writeFileSync(profile,"\uFEFFWrite-Host '== 안녕하세요 " + name + " ==' -ForegroundColor Green\r\n$env:FROM_PROFILE='" + name + "'\r\nfunction prompt { '" + sign + " ' }\r\nno-such-program-of-the-profile\r\nthrow 'the profile fails'\r\n");
    }
    home(".bash_profile",". ~/.bashrc\n"); home(".bashrc","printf '\\033[1;32m== 안녕하세요 bash ==\\033[0m\\n'\nexport FROM_PROFILE=bash\nPS1='B> '\nno-such-program-of-the-profile\nfalse\n");
    const autorun = home("cmdrc.cmd","@echo == hello cmd ==\r\n@set FROM_PROFILE=cmd\r\n@prompt C$G$S\r\n@no-such-program-of-the-profile\r\n");
    reg("add","HKCU\\Software\\Microsoft\\Command Processor","/v","AutoRun","/t","REG_SZ","/d",`"${autorun}"`,"/f"); policy("RemoteSigned");
    t.after(() => { reg("delete","HKCU\\Software\\Microsoft\\Command Processor","/v","AutoRun","/f"); });
    const shells = {
        cmd:{sign:"C>",greets:"== hello cmd ==",enter:"",set:"set SHOP=가게 1호",job:f => `start /b node sleep.cjs ${f}`},
        powershell:{sign:"P>",greets:"== 안녕하세요 powershell ==",enter:"powershell -NoLogo",set:"$env:SHOP='가게 1호'",job:f => `Start-Process -NoNewWindow node -ArgumentList sleep.cjs,${f}`},
        pwsh:{sign:"W>",greets:"== 안녕하세요 pwsh ==",enter:"pwsh -NoLogo",set:"$env:SHOP='가게 1호'",job:f => `Start-Process -NoNewWindow node -ArgumentList sleep.cjs,${f}`},
        bash:{sign:"B>",greets:"== 안녕하세요 bash ==",enter:`"${bash}" -li`,set:"export SHOP='가게 1호'",job:f => `node sleep.cjs ${f} &`},
    };

    const web = t.folder("work/node app",{git:true,files:{
        "package.json":JSON.stringify({name:"node-app",version:"1.0.0",scripts:{dev:"node dev.cjs"}}),
        "dev.cjs":"const s=require('http').createServer((q,r)=>r.end('hi')).listen(0,'127.0.0.1',()=>{require('fs').writeFileSync('port',s.address().port+' '+process.pid);console.log('ready on '+s.address().port)});\n",
        "sleep.cjs":"require('fs').writeFileSync(process.argv[2],String(process.pid));setInterval(()=>{},1000);\n",
        "lines.cjs":"let s='';for(let i=1;i<=50000;i++)s+=i+' 가나다라 '+'x'.repeat(i%100)+'\\n';process.stdout.write(s);\n",
        "cp949.cjs":"require('fs').writeSync(1,Buffer.from([0xb0,0xa1,0xb0,0xd4,0x20,0xb9,0xae,0x20,0xbf,0xad,0xb1,0xe2,13,10]));\n",
        "probe.cjs":"const o=process.stdout;require('fs').writeFileSync(process.argv[2],JSON.stringify({env:process.env,cwd:process.cwd(),tty:[process.stdin.isTTY,o.isTTY],colours:o.getColorDepth(),page:require('child_process').execSync('chcp').toString().replace(/\\D/g,'')}));\n",
        "full.cjs":"const o=process.stdout;function draw(){o.write('\\x1b[2J');for(let y=1;y<=o.rows;y++)o.write('\\x1b['+y+';1H\\x1b[3'+(y%8)+'m'+('L'+y+' ').padEnd(o.columns-1,'=')+'|')}o.write('\\x1b[?1049h\\x1b[?25l');draw();o.on('resize',draw);process.stdin.setRawMode(true);process.stdin.on('data',()=>{o.write('\\x1b[0m\\x1b[?25h\\x1b[?1049l');process.exit()});\n"}});
    const odd = t.folder("work/가게's & %USERNAME% 앱",{git:true,files:{"a.txt":"1\n"}}), real = t.folder("work/real-place",{git:true,files:{"a.txt":"1\n"}}), link = join(t.home,"link"), lent = t.folder("work/lent/드라이브 앱",{git:true,files:{"a.txt":"1\n"}});
    symlinkSync(real,link,"junction");
    t.git(web,"config","--global","core.longpaths","true");
    let deep = "work"; while (join(t.home,deep).length < 205) deep = join(deep,"깊은 폴더 deep folder"); deep = t.folder(join(deep,"끝 앱"),{git:true,files:{"a.txt":"1\n"}});
    const letter = ["W:","V:","U:"].find(d => !existsSync(d + "\\")); execFileSync(join(system,"subst.exe"),[letter,join(t.home,"work/lent")]); t.after(() => { execFileSync(join(system,"subst.exe"),[letter,"/D"]); });
    const shop = t.folder("work/줄 끝 앱"); t.git(shop,"init","-q","-b","main"); t.git(shop,"config","core.autocrlf","true"); menu = join(shop,"menu.txt");
    const lines = ["차림표","김밥 3000",...Array.from({length:20},(_,i) => "줄 " + i)], crlf = all => all.join("\r\n") + "\r\n";
    writeFileSync(menu,crlf(lines)); writeFileSync(join(shop,"held.txt"),crlf(["하나","둘"])); t.git(shop,"add","-A"); t.git(shop,"commit","-q","-m","처음");
    t.git(shop,"switch","-q","-c","sale"); writeFileSync(join(shop,"held.txt"),crlf(["하나","세일"])); t.git(shop,"commit","-qam","세일"); t.git(shop,"switch","-q","main");
    t.settleClaude(web,odd,real,lent,deep,shop); t.settleCodex(web,odd,real,lent,deep,shop);

    Object.assign(t.env,{TEAM_TOKEN:"가 나 'x' & ^ %PATH% !","MY.DOT":"dot",MULTI:"a\nb"});
    const {open} = await t.browser(); let server, page, k, count = 0;
    const stage = '[data-panel="session"] .term-screen:not([hidden])';
    /** The same hands in a terminal of CCC and in one without it. */
    const inPage = () => ({enter:async text => { await k.type(text); await k.press("Enter"); },type:text => k.type(text),interrupt:() => k.press("Control+c"),text:() => t.screen(page)});
    const outside = terminal => ({enter:async text => terminal.enter(text),type:async text => terminal.type(text),interrupt:async () => terminal.interrupt(),text:async () => terminal.screen(),terminal});
    const last = async seat => (await seat.text()).split("\n").findLast(l => l.trim())?.trim();
    const prompt = (seat, sign, timeout = 10000) => until(async () => await last(seat) === sign,"the prompt " + sign,timeout);
    const has = (seat, text, timeout = 10000) => until(async () => { const s = await seat.text(); return text instanceof RegExp ? text.test(s) : s.includes(text); },"it shows " + text,timeout);
    /** A terminal window with this shell, in which nothing of CCC ran yet. */
    const window = async ({enter,sign,set}, cwd) => {
        const terminal = t.terminal(cwd,{cols:220}), seat = outside(terminal);
        // Windows can throw away what is typed before the shell has started.
        await terminal.sees(/^PS .*> *$/m,20000); terminal.enter("Remove-Item Env:PSExecutionPolicyPreference; cmd"); await prompt(seat,"C>",20000);
        if (enter) { terminal.enter(enter); await prompt(seat,sign,30000); }
        terminal.enter(set); await delay(300);
        return seat;
    };
    const serve = async shell => {
        const seat = await window(shell,web); seat.terminal.enter("ccc agent serve");
        const [url] = await seat.terminal.sees(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/,60000);
        server = {seat,sign:shell.sign}; page = await open(url); k = page.keyboard;
    };
    const stop = async () => {
        const {pid} = t.server().identity, {seat,sign} = server; await page.close(); await seat.interrupt(); await until(() => !alive(pid),"the server ends",10000); await delay(700);
        const said = await last(seat); console.log("     after Ctrl+C: " + said); if (/\?$/.test(said)) await seat.enter("Y"); await prompt(seat,sign); seat.terminal.close();
    };
    const shell = async project => { const before = await page.evaluate(() => location.hash); await t.session(page,project,"shell"); await until(async () => await page.evaluate(() => location.hash) !== before,"the new session is shown",10000); await prompt(inPage(),"C>",15000); await page.locator(stage).click(); };
    const jobs = [];
    const look = async name => { await t.picture(page,name); };

    for (const [name,use] of Object.entries(shells)) {
        const {sign,greets,enter,job} = use, seat = inPage(); let bare;
        if (server) await t.step(name + ": the server ends with Ctrl+C",stop);
        await t.step(name + ": ccc agent serve",() => serve(use));
        await t.also(name + ": it starts with all that its profile prints, in the same surroundings as without CCC",async () => {
            await shell("node app"); if (enter) { await seat.enter(enter); await prompt(seat,sign,20000); }
            const text = await seat.text(); await look(name + "-start"); assert.ok(text.includes(greets),text); assert.match(text,/no-such-program-of-the-profile/);
            bare = await window(use,web); if (enter) { bare.terminal.enter("cmd"); await prompt(bare,"C>"); bare.terminal.enter(enter); await delay(500); await prompt(bare,sign,20000); }
            for (const [where,one] of [["in",seat],["out",bare]]) { await one.enter(`node probe.cjs ${where}-${name}.json`); await until(() => { try { return JSON.parse(read(join(web,`${where}-${name}.json`))); } catch { return false; } },"the probe",10000); }
            const [within,without] = ["in","out"].map(where => JSON.parse(read(join(web,`${where}-${name}.json`)))), all = ({env}) => Object.entries(env).map(([n,v]) => (n.toUpperCase() === "PATH" ? "PATH" : n) + "=" + v), only = (a, b) => a.filter(l => !b.includes(l));
            console.log("     only in CCC: " + JSON.stringify(only(all(within),all(without))) + "\n     only outside: " + JSON.stringify(only(all(without),all(within))));
            console.log("     rest: " + JSON.stringify([within,without].map(({env,...rest}) => rest))); assert.equal(within.env.SHOP,"가게 1호"); assert.equal(within.env.TEAM_TOKEN,t.env.TEAM_TOKEN); assert.equal(within.env.MULTI,"a\nb");
            assert.deepEqual({...within,env:0},{...without,env:0});
        });
        await t.also(name + ": Ctrl+C ends the dev server of npm as it does without CCC, and nothing stays",async () => {
            const said = [];
            for (const one of [seat,bare]) {
                writeFileSync(join(web,"port"),""); await one.enter("npm run dev"); await until(() => read(join(web,"port")),"the dev server",15000); await has(one,/ready on \d+/); await delay(300);
                const [port,pid] = read(join(web,"port")).split(" "); assert.equal(await (await fetch("http://127.0.0.1:" + port)).text(),"hi"); await one.interrupt(); await delay(1500);
                said.push(await last(one)); console.log("     after Ctrl+C: " + (await one.text()).trimEnd().split("\n").slice(-6).join(" | ")); if (/\?$/.test(said.at(-1))) { await one.enter("Y"); }
                await prompt(one,sign,5000); assert.ok(!alive(Number(pid)),"the dev server has ended"); await assert.rejects(fetch("http://127.0.0.1:" + port));
            }
            assert.equal(said[0],said[1]);
        });
        await t.also(name + ": 50,000 lines",async () => {
            const from = Date.now(); await seat.enter("node lines.cjs"); await has(seat,/^50000 가나다라/m,10000); await prompt(seat,sign,5000); t.note(name + ": 50,000 lines in " + (Date.now() - from) + " ms");
            const shown = (await seat.text()).split("\n").filter(l => /^\d+ 가나다라/.test(l)).map(l => parseInt(l)); assert.ok(shown.length > 20 && shown.every((n, i) => n === 50000 - shown.length + 1 + i),"no line is missing: " + shown);
        });
        await t.also(name + ": Korean of an old program that writes CP949",async () => {
            const seen = [];
            for (const one of [seat,bare]) {
                await one.enter("chcp.com 949"); await has(one,/949/); await one.enter("node cp949.cjs"); await delay(1200); await one.enter("echo 한글"); await has(one,/^한글$/m,5000);
                const all = (await one.text()).split("\n"); seen.push(all[all.findLastIndex(l => l.includes("cp949.cjs")) + 1].trim());
            }
            console.log("     CP949: " + seen); assert.equal(seen[0],seen[1]); if (["cmd","bash"].includes(name)) assert.equal(seen[0],"가게 문 열기");
            await look(name + "-949"); await seat.enter("chcp.com 65001"); await delay(500);
        });
        await t.also(name + ": a program with the whole window follows its size and gives it back",async () => {
            await seat.enter("node full.cjs"); await has(seat,/^L1 =/m); const rows = async () => (await seat.text()).split("\n").filter(l => /^L\d+ =+\|$/.test(l)).length, before = await rows(); await look(name + "-full");
            await page.setViewportSize({width:900,height:600}); await until(async () => { const n = await rows(); return n < before && n > 5; },"it is smaller",5000); await look(name + "-small"); await page.setViewportSize({width:1360,height:900}); await until(async () => await rows() === before,"it is as large as before",5000);
            await seat.type("q"); await prompt(seat,sign,5000); assert.doesNotMatch(await seat.text(),/^L1 =/m);
        });
        await t.also(name + ": closing the session ends what runs in it, as closing a window does",async () => {
            const file = where => `job-${where}-${name}`;
            for (const [where,one] of [["in",seat],["out",bare]]) {
                await one.enter(job(file(where))); await until(() => read(join(web,file(where))),"the job",8000); writeFileSync(join(web,"port"),""); await one.enter("npm run dev"); await until(() => read(join(web,"port")),"the dev server",15000);
                jobs.push({name,where,closed:Date.now(),pids:[Number(read(join(web,file(where)))),Number(read(join(web,"port")).split(" ")[1])]});
            }
            bare.terminal.hangUp(); const before = await page.evaluate(() => location.hash);
            await page.locator(".tools > [data-action=more]").click(); await page.locator("#more [data-action=close]").click();
            const sure = page.locator("dialog[open]").getByRole("button",{name:"닫기",exact:true}); if (await sure.isVisible({timeout:1000}).catch(() => false)) await sure.click();
            await until(async () => await page.evaluate(() => location.hash) !== before,"the page leaves the closed session",5000);
        });
    }
    // The programs of CCC and of the AI tools have to do without scripts from here on.
    policy("Restricted");
    const talk = page.locator('[data-panel="session"] .term').getByLabel("세션에 할 말"), answer = text => page.getByRole("log",{name:"대화"}).getByText(text).locator("visible=true").first();
    const say = async text => { await talk.click(); await k.type(text); await k.press("Enter"); };
    const allow = () => page.getByRole("button",{name:/^허락/}).filter({visible:true}).first().click();
    for (const [folder,place,name,kind] of [[odd,odd,"가게's & %USERNAME% 앱","a path full of signs"],[join(letter + "\\","드라이브 앱"),lent,"드라이브 앱","a drive made with subst"],[deep,deep,"끝 앱","a path of " + deep.length + " letters"],[link,real,"real-place","a junction"]]) await t.also(kind + ": added in a terminal, then a shell, Claude and Codex work in it",async () => {
        const terminal = t.terminal(folder,{cols:220}); terminal.enter("ccc agent serve"); await terminal.sees("This folder was added to the CCC server that already runs.",15000); terminal.close();
        await page.locator(".tree .project").filter({hasText:name}).first().waitFor(); const seat = inPage();
        await shell(name); await seat.enter("node -p process.cwd() > seen& git rev-parse --is-inside-work-tree"); await has(seat,/^true$/m,5000); await look("p-" + kind.split(" ").at(-1)); assert.equal(read(join(place,"seen")).trim(),place);
        for (const tool of ["claude","codex"]) { await t.session(page,name,tool); await talk.waitFor(); await say("안녕 " + tool); await answer("답: 안녕 " + tool).waitFor({timeout:15000}); }
        await t.session(page,name,"claude"); await talk.waitFor(); await say("명령 실행해 줘"); await allow(); await until(() => existsSync(join(place,"made-by-claude")),"the work of Claude",15000);
        // After the work of an agent the page looks at once.
        await page.locator('[data-tool="git"]').filter({hasText:/\d/}).first().waitFor({timeout:10000});
    });

    const git = (...args) => t.git(shop,...args), bytes = () => readFileSync(menu,"utf8");
    await t.step("a project with the line ends of Windows",async () => { const terminal = t.terminal(shop,{cols:220}); terminal.enter("ccc agent serve"); await terminal.sees("This folder was added",15000); terminal.close(); });
    await t.also("Claude and Codex change one line each, and the other lines keep their ends",async () => {
        await t.session(page,"줄 끝 앱","claude"); await talk.waitFor(); await say("가격을 고쳐 줘"); await allow(); await until(() => bytes().includes("3500"),"the work of Claude",15000);
        const wanted = lines.with(1,"김밥 3500"); assert.equal(JSON.stringify(bytes()),JSON.stringify(crlf(wanted)));
        await t.session(page,"줄 끝 앱","codex"); await talk.waitFor(); await say("한 줄 더 써 줘"); await allow(); await until(() => bytes().includes("codex 1"),"the work of Codex",20000);
        assert.equal(JSON.stringify(bytes()),JSON.stringify(crlf([...wanted,"codex 1"]))); assert.equal(git("diff","--numstat"),"2\t1\tmenu.txt");
    });
    let view;
    await t.also("the page shows and commits these lines only",async () => {
        view = await gitOf(page,"줄 끝 앱"); await view.changes(); await view.panel.getByText("김밥 3500").first().waitFor().catch(async () => { await view.file("menu.txt").click(); await view.panel.getByText("김밥 3500").first().waitFor(); }); await look("crlf");
        await view.panel.getByRole("button",{name:"모두 스테이징"}).click(); await view.commit("가격",1); await until(() => git("log","-1","--format=%s") === "가격","the commit",10000); assert.equal(git("status","--porcelain"),""); assert.ok(!git("cat-file","blob","HEAD:menu.txt").includes("\r"));
    });
    /** Another program that has the file open. `share`: what it lets others do meanwhile. */
    const holding = async (file, share, ms, use) => {
        const child = spawn(powershell,["-NoProfile","-Command",`$f=[IO.File]::Open($env:HELD,'Open','${share === "None" ? "ReadWrite" : "Read"}','${share}'); 'held ' + $f.Name + $f.Length; Start-Sleep -Milliseconds ${ms}`],{env:{...process.env,HELD:file},windowsHide:true,stdio:["ignore","pipe","inherit"]});
        await new Promise((done, failed) => { child.stdout.once("data",d => { console.log("     " + d); done(); }); child.once("exit",() => failed(new Error("it holds nothing"))); }); const ended = new Promise(done => child.once("exit",done));
        try { try { readFileSync(file); console.log("     others can read it: " + share); } catch (error) { console.log("     reading: " + error.code); } await use(); } finally { if (ms > 5000) child.kill(); await ended; }
    };
    const held = join(shop,"held.txt"), content = page.locator(".editor .document:not([hidden]) .cm-content"), status = page.locator(".editor .file-status").filter({visible:true});
    const files = async () => { if (!await page.locator(".files").isVisible()) await page.getByRole("button",{name:"파일",exact:true}).filter({visible:true}).first().click(); await page.locator(".files").waitFor(); };
    const save = async () => { await k.press("Control+s"); await delay(1200); const text = (await status.allInnerTexts()).join(" / "); console.log("     the editor says: " + text); return text; };
    for (const [share,ms] of [["None",1000],["None",60000],["Read",60000]]) await t.also(`the editor saves while another program has the file open (${share}, ${ms} ms)`,async () => {
        const line = `새 줄 ${share} ${ms}`; await files(); await page.locator('.files [data-path="held.txt"]').click(); await content.waitFor(); await content.click(); await k.press("Control+End"); await k.type(line);
        await holding(held,share,ms,async () => { const text = await save(); await look("save-" + share + ms); assert.match(text,/다른 프로그램이 이 파일을 열고 있/); });
        await content.click(); await save(); await until(() => read(held).includes(line),"it is saved once the file is free",5000); assert.match(read(held),/^하나\r\n둘\r\n/);
    });
    await t.also("a file that another program has locked is opened",async () => {
        await holding(menu,"None",60000,async () => { await files(); await page.locator('.files [data-path="menu.txt"]').click(); await delay(1500); await look("open-locked"); const text = await page.locator(".editor").innerText(); console.log("     " + text.replaceAll("\n"," | ")); assert.match(text,/다른 프로그램이 이 파일을 열고 있/); });
        await page.locator('.files [data-path="menu.txt"]').click(); await until(async () => (await content.innerText()).includes("김밥 3"),"it opens once it is free",10000);
    });
    const runs = () => { const all = execFileSync(powershell,["-NoProfile","-Command","Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToString('HH:mm:ss')) $($_.CommandLine)\" }"],{encoding:"utf8",windowsHide:true}).split(/\r?\n/).filter(l => /(?:dev|sleep)\.cjs/.test(l)); return all; };
    await t.also("nothing of the closed sessions runs any more",async () => {
        // Windows gives the numbers of ended programs to new ones, so the command lines tell.
        const left = () => runs().filter(l => jobs.some(j => j.where === "in" && j.pids.includes(parseInt(l)))); console.log("     " + JSON.stringify([jobs,runs()])); await until(() => !left().length,"the jobs ended",45000);
    });
    t.after(() => { for (const line of runs()) process.kill(parseInt(line)); });
    await t.step("the server ends",stop);
},{claude:answers,codex:byCodex});
