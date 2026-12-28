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

    let server = await t.serve(project), {open} = await t.browser(), page = await open(server.url), dialog = page.locator("dialog[open]");
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    /** Every part begins without a dialog, whatever the one before has left. */
    const part = (name, body) => t.also(name,async () => { for (let i = 0; i < 3 && await dialog.count(); i++) { await page.keyboard.press("Escape"); await delay(300); } await body(); });
    const look = async (name, ms = 0) => { await delay(ms); await t.picture(page,name); };

    await part("the network goes off during an answer",async () => {
        await t.session(page,"가게 shop","claude"); await field.waitFor();
        await say("안녕"); await log.getByText("답: 안녕").waitFor();
        t.models.claude.offline(true);
        await say("오래 걸리는 질문");
        await look("answer-off",9000);
        await look("answer-off-later",9000);
        await page.getByRole("button",{name:"터미널로 보기"}).click(); await look("answer-off-terminal",2000); console.log(await t.screen(page));
        await page.getByRole("button",{name:/대화로 보기/}).click();
        t.models.claude.offline(false);
        await log.getByText("답: 오래 걸리는 질문").waitFor({timeout:60000});
        assert.equal(await log.getByText("답: 오래 걸리는 질문").count(),1);
        await look("answer-on");
    });
    let git;
    await part("the network goes off during push",async () => {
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
        await git.says("원격이 답할 때까지 기다립니다",3000); await look("push-asks",3000);
        await git.button("Push 취소").click(); await git.says("Push를 취소했습니다. 보낸 내용은 없습니다.",5000); await look("push-asks-ended");
        web.silent = false; web.drop(); web.after = 2;
        await git.button("Push").click(); await until(() => web.silent,"the push sends"); await look("push-sends",2000);
        await git.button("Push 취소").click(); await git.says("Push를 멈췄습니다",5000); await look("push-sends-ended");
        web.silent = false; web.drop();
        t.git(project,"remote","set-url","origin",`http://localhost:${web.port}/${encodeURIComponent("원격.git")}`);
        await git.button("Push").click(); await dialog.getByText("localhost").waitFor(); web.after = 2;
        await dialog.getByRole("button",{name:"Push",exact:true}).click(); await until(() => web.silent,"the push sends"); await look("push-dialog",2000);
        await dialog.getByRole("button",{name:"Push 취소"}).click(); await dialog.getByText("Push를 멈췄습니다").waitFor({timeout:5000}); await look("push-dialog-ended");
        await dialog.getByRole("button",{name:"닫기"}).click();
        web.silent = false; web.drop();
        await git.button("Push").click(); await git.says("보냈습니다",10000);
        assert.equal(t.git(remote,"rev-parse","main"),t.git(project,"rev-parse","main"));
        web.close();
    });
    await part("the project folder gets another name while a session runs",async () => {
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
    await part("a folder that cannot be written",async () => {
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
    await part("the port is taken when the server starts again",async () => {
        const {port} = new URL(server.url);
        await server.stop(); await look("server-gone",2000);
        const taken = tcp(socket => socket.destroy()); await new Promise((done,fail) => taken.on("error",fail).listen(Number(port),"127.0.0.1",done));
        server = await t.serve(project); console.log(server.terminal.screen().replace(/[a-f0-9]{48}/g,"…"));
        assert.notEqual(new URL(server.url).port,port);
        await look("other-port",12000); console.log(await page.locator("body").innerText());
        const next = await open(server.url); await next.getByText("가게 shop").first().waitFor(); await t.picture(next,"other-port-new");
        taken.close();
    });
    await part("the server ends with Ctrl+C",() => server.stop());
},{on:small});

/** Git over HTTP. `silent`: nothing gets through any more, as if the cable were out. `after`: so many requests are answered before that. */
async function gitServer(folder) {
    const own = {silent:false,after:0,port:0}, sockets = new Set();
    const server = createServer((request,answer) => {
        if (own.silent) return;
        if (own.after && !--own.after) own.silent = true;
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
