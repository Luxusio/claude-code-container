// G3: what goes wrong around a person: the port is taken, a folder moves or is locked, the network goes, the disk is full.
//   DAILY_SMALL_DISK  folder on a small disk of its own that the user can write, for example a tmpfs of 300 MB
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as tcp } from "node:net";
import { join } from "node:path";
import { gitPanel } from "./git-panel.mjs";
import { delay, task, until } from "./kit.mjs";

const small = process.env.DAILY_SMALL_DISK;
await task("G3","주변이 잘못될 때",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"안내.md":"# 안내\n"}}), other = t.folder("메모",{git:true,files:{"메모.txt":"1\n"}});
    const remote = join(t.home,"원격.git");
    t.git(t.home,"clone","-q","--bare",project,remote);
    t.git(remote,"config","http.receivepack","true");
    t.settleClaude(project,other);

    await t.also("the port is taken: the reason and the way on are in the terminal",async () => {
        const taken = tcp(); await new Promise(done => taken.listen(0,"127.0.0.1",done));
        const terminal = t.terminal(project), {text,code} = await terminal.run(`ccc agent serve --port ${taken.address().port}`);
        console.log(code,text); terminal.close(); taken.close();
        assert.notEqual(code,0);
    });
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const look = async (name, ms = 0) => { await delay(ms); await t.picture(page,name); };

    await t.also("the network goes off during an answer",async () => {
        await t.session(page,"가게 shop","claude"); await field.waitFor();
        await say("안녕"); await log.getByText("답: 안녕").waitFor();
        t.models.claude.offline(true);
        await say("오래 걸리는 질문");
        await look("answer-off",9000);
        await look("answer-off-later",9000);
        t.models.claude.offline(false);
        await log.getByText("답: 오래 걸리는 질문").waitFor({timeout:60000});
        assert.equal(await log.getByText("답: 오래 걸리는 질문").count(),1);
        await look("answer-on");
    });
    let git;
    await t.also("the network goes off during push",async () => {
        const web = await gitServer(t.home);
        t.git(project,"remote","add","origin",`http://127.0.0.1:${web.port}/${encodeURIComponent("원격.git")}`);
        git = await gitPanel(t,page,"가게 shop",{full:true});
        writeFileSync(join(project,"안내.md"),"# 안내\n\n9시\n"); t.git(project,"commit","-qam","시간");
        await git.button("Push").click(); await dialog.getByRole("button",{name:"Push",exact:true}).click();
        await dialog.waitFor({state:"detached"}); await look("push-first",500);
        writeFileSync(join(project,"안내.md"),"# 안내\n\n10시\n"); t.git(project,"commit","-qam","시간 또");
        web.silent = true;
        await git.panel.getByText("↑1").first().waitFor();
        await git.button("Push").click();
        await look("push-silent-2",2000); await look("push-silent-12",10000); await look("push-silent-30",18000);
        console.log(await page.locator("body").innerText());
        web.silent = false; web.drop();
        await look("push-back",3000);
        web.close();
    });
    await t.also("the project folder gets another name while a session runs",async () => {
        const away = join(t.home,"가게 새이름");
        renameSync(project,away);
        await look("moved",8000);
        console.log(await page.locator("body").innerText());
        await page.getByText("가게 shop",{exact:true}).first().click();
        await look("moved-project",3000);
        renameSync(away,project);
        await look("moved-back",6000);
        console.log(await page.locator("body").innerText());
    });
    await t.also("a folder that cannot be written",async () => {
        const locked = t.folder("잠긴 폴더",{git:true,files:{"글.md":"하나\n"}});
        writeFileSync(join(locked,"글.md"),"둘\n");
        t.lock(locked);
        try {
            await page.getByLabel("프로젝트 만들기").click();
            await page.locator("dialog [data-action=add-folder]").click();
            await page.locator("dialog input[name=path]").fill(locked);
            await page.locator("dialog [data-action=use-folder]").click();
            await page.locator("dialog button[type=submit]").click();
            await look("locked-project",3000);
            git = await gitPanel(t,page,"잠긴 폴더");
            await git.write("바꿈"); await look("locked-before",500);
            await git.panel.getByRole("button",{name:/변경 저장|커밋/}).last().click();
            await look("locked-commit",4000);
            await page.locator('[data-tool="files"]').click(); await look("locked-files",2000);
        } finally { t.unlock(locked); }
    });
    await t.also("the server ends with Ctrl+C",() => server.stop());
},{on:small});

/** Git over HTTP. `silent`: nothing gets through any more, as if the cable were out. */
async function gitServer(folder) {
    const own = {silent:false,port:0}, sockets = new Set();
    const server = createServer((request,answer) => {
        if (own.silent) return;
        const [path,query = ""] = request.url.split("?"), child = spawn("git",["http-backend"],{env:{...process.env,GIT_PROJECT_ROOT:folder,GIT_HTTP_EXPORT_ALL:"1",PATH_INFO:decodeURIComponent(path),QUERY_STRING:query,
            REQUEST_METHOD:request.method,CONTENT_TYPE:request.headers["content-type"] ?? "",HTTP_CONTENT_ENCODING:request.headers["content-encoding"] ?? "",REMOTE_USER:"x",GIT_PROTOCOL:request.headers["git-protocol"] ?? ""}});
        request.pipe(child.stdin);
        let head = Buffer.alloc(0), sent = false;
        child.stdout.on("data",data => {
            if (sent) return answer.write(data);
            head = Buffer.concat([head,data]);
            const end = head.indexOf("\r\n\r\n");
            if (end < 0) return;
            const lines = head.subarray(0,end).toString().split("\r\n").map(l => l.split(": ")), status = lines.find(([k]) => k === "Status");
            answer.writeHead(status ? parseInt(status[1]) : 200,Object.fromEntries(lines.filter(([k]) => k !== "Status")));
            sent = true; answer.write(head.subarray(end + 4));
        }).on("end",() => answer.end());
    });
    server.on("connection",socket => { sockets.add(socket); socket.on("close",() => sockets.delete(socket)).on("error",() => {}); });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return Object.assign(own,{port:server.address().port,drop() { for (const s of sockets) s.destroy(); },close() { own.drop(); server.close(); }});
}
