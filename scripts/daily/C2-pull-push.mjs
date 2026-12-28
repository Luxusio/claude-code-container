// C2: get the work of others and send the own one, with a colleague who works on the same files. The remote is a bare repository on this computer.
import { strict as assert } from "node:assert";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { task, until } from "./kit.mjs";

await task("C2","받기와 올리기",async t => {
    const mine = t.folder("가게 shop",{git:true,files:{"가격표.csv":"상품,가격\n컵,9000\n접시,12000\n","안내문.md":"# 안내\n"}}), alone = t.folder("메모",{git:true,files:{"메모.txt":"1\n"}});
    const remote = t.folder("팀 저장소.git"), own = t.folder("내 저장소.git"), git = (...args) => t.git(mine,...args);
    for (const folder of [remote,own]) t.git(folder,"init","-q","--bare","-b","main");
    git("remote","add","origin",remote);
    git("push","-q","-u","origin","main");
    t.git(t.home,"clone","-q",remote,"동료");
    const colleague = join(t.home,"동료"), put = (name, text, folder = mine) => writeFileSync(join(folder,name),text);
    const read = name => readFileSync(join(mine,name),"utf8").replaceAll("\r\n","\n"), prices = cup => `상품,가격\n컵,${cup}\n접시,12000\n`;
    const commit = (folder, name, text, message) => { put(name,text,folder); t.git(folder,"add","-A"); t.git(folder,"commit","-qm",message); };
    /** The colleague saves a file and sends it. */
    const sends = (name, text, message) => { t.git(colleague,"pull","-q"); commit(colleague,name,text,message); t.git(colleague,"push","-q"); };
    const saves = (name, text, message) => commit(mine,name,text,message);
    const there = (branch = "main") => t.git(remote,"rev-parse",branch), here = () => git("rev-parse","HEAD"), clean = () => git("status","--porcelain") === "";

    const server = await t.serve(mine), {open} = await t.browser(), page = await open(server.url);
    page.on("requestfinished",r => { const text = r.postData() ?? ""; if (text.includes("gitStatus")) console.log("LOOK " + new Date().toISOString().slice(14,23) + " " + Math.round(r.timing().responseEnd)); });
    const panel = page.locator('[data-panel="git"]'), bar = panel.locator(".git-bar"), notice = panel.locator(".git-notice"), op = panel.locator(".git-op"), sheet = page.locator("dialog[open]");
    const tool = name => bar.getByRole("button",{name,exact:true}), press = name => tool(name).click();
    const says = (text, where = notice) => where.getByText(text,{exact:false}).filter({visible:true}).first().waitFor({timeout:10000});
    const closed = () => sheet.waitFor({state:"detached"}), shot = name => t.picture(page,name);
    const agree = async name => { await sheet.getByRole("button",{name,exact:true}).click(); await closed(); };
    const counts = text => says(text,bar), row = name => panel.locator(".git-work .git-row",{hasText:name});
    /** Pull asks first, because a session works in the folder. */
    const pull = async () => { await press("Pull"); await says("세션이 보는 파일도 함께 바뀝니다",sheet); };

    await t.step("the way to Pull and Push",async () => {
        await t.session(page,"가게 shop","shell");
        await page.locator('[data-tool="git"]').click();
        await panel.getByRole("button",{name:"Git 전체 보기"}).click();
        await counts("↑0 ↓0");
        await shot("full");
    });
    await t.step("Pull without news says so",async () => { await press("Pull"); await says("이미 최신입니다."); });
    await t.step("Pull brings the commit of the colleague",async () => {
        sends("안내문.md","# 안내\n\n3일 안에 도착합니다.\n","배송 안내");
        await pull();
        await shot("pull");
        await agree("적용");
        await until(() => read("안내문.md").includes("3일") && here() === there(),"the file of the colleague",10000);
    });
    await t.step("Push sends the own commit, and pressing twice does no harm",async () => {
        saves("가격표.csv",prices(9500),"컵 가격");
        await counts("↑1");
        await tool("Push").dblclick();
        await says("팀 저장소.git",sheet);
        await agree("Push");
        await says("커밋 1개를 origin/main에 보냈습니다.");
        assert.equal(there(),here());
    });
    await t.step("a new branch with a long name is pushed for the first time",async () => {
        const name = "메뉴/여름-한정-빙수와-음료를-소개하는-아주-긴-이름";
        await press("브랜치");
        await sheet.getByLabel("이름").fill("여름 메뉴");
        await says("사용할 수 없는 브랜치 이름입니다",sheet);
        await sheet.getByLabel("이름").fill(name);
        await agree("만들기");
        saves("빙수.md","# 빙수\n","빙수");
        await press("Push");
        await says("보낼 커밋",sheet);
        assert.equal(await sheet.getByLabel("원격 브랜치",{exact:true}).inputValue(),name);
        await shot("push-new");
        await agree("Push");
        await says("에 보냈습니다.");
        assert.deepEqual([there(name),git("rev-parse","--abbrev-ref","@{u}")],[here(),"origin/" + name]);
        await shot("pushed-new");
        git("switch","-q","main");
        await bar.getByRole("button",{name:"main",exact:true}).waitFor();
    });
    await t.step("Push right after a terminal turned to a new branch, or while the dialog is open, sends nothing to main",async () => {
        const before = there(), button = await tool("Push").elementHandle();
        // The page still shows main when it is pressed.
        git("switch","-qc","행사");
        saves("행사.md","# 행사\n","행사");
        await button.click();
        await says("확인한 뒤 바뀐 내용이 있습니다: 현재 커밋, 브랜치",sheet);
        assert.equal(await sheet.getByLabel("원격 브랜치",{exact:true}).inputValue(),"행사");
        await shot("push-turned");
        git("switch","-q","main");
        await sheet.getByRole("button",{name:"Push",exact:true}).click();
        await says("행사에서 main(으)로 바뀌어 보내지 않았습니다",sheet);
        await shot("push-turned-open");
        await sheet.getByRole("button",{name:"닫기"}).click();
        await closed();
        assert.equal(there(),before);
        assert.equal(t.git(remote,"branch","--list","행사"),"");
        await bar.getByRole("button",{name:"main",exact:true}).waitFor();
    });
    await t.step("Push after the colleague was first says to Pull, and then both are there",async () => {
        sends("안내문.md","# 안내\n\n2일 안에 도착합니다.\n","배송 2일");
        saves("가격표.csv",prices(9700),"컵 가격 또");
        const before = there();
        await counts("↑1");
        await press("Push");
        await says("먼저 Pull로 받아 합친 뒤 다시 Push하세요",sheet);
        await shot("push-late");
        assert.equal(there(),before);
        await sheet.getByRole("button",{name:"닫기"}).click();
        await closed();
        await press("Fetch");
        await counts("↑1 ↓1");
        // Once the page knows of the other commit, Push itself leads to Pull.
        await press("Push");
        await says("Pull로 받아 합친 뒤 다시 Push (권장)",sheet);
        await sheet.getByRole("button",{name:"계속",exact:true}).click();
        await says("예상되는 충돌이 없습니다.",sheet);
        await agree("적용");
        await counts("↑2 ↓0");
        await press("Push");
        await says("커밋 2개를 origin/main에 보냈습니다.");
        assert.deepEqual([there(),read("가격표.csv"),read("안내문.md").includes("2일")],[here(),prices(9700),true]);
    });
    await t.step("Pull with unsaved changes touches nothing, and Stash and Pop bring both together",async () => {
        sends("안내문.md","# 안내\n\n1일 안에 도착합니다.\n","배송 1일");
        put("안내문.md","# 안내\n\n내가 쓰던 글\n");
        put("새 글.md","새 글\n");
        await pull();
        await says("먼저 커밋하거나 stash에 넣으세요: 안내문.md",sheet);
        await shot("pull-unsaved");
        await page.keyboard.press("Escape");
        await closed();
        assert.deepEqual([read("안내문.md"),read("새 글.md")],["# 안내\n\n내가 쓰던 글\n","새 글\n"]);
        await press("Stash");
        await says("Pop을 누르면 다시 꺼냅니다");
        await pull();
        await agree("적용");
        await until(() => read("안내문.md").includes("1일"),"the pulled file",10000);
        await press("Pop");
        await says("충돌이 있습니다. 파일을 하나씩 해결하세요. stash는 지우지 않았습니다.");
        await shot("pop-conflict");
        assert.deepEqual([read("새 글.md"),git("stash","list").split("\n").length],["새 글\n",1]);
        await row("안내문.md").click();
        await panel.getByRole("button",{name:"둘 다",exact:true}).click();
        await panel.getByRole("button",{name:"이 내용으로 해결"}).click();
        await notice.waitFor({state:"hidden"});
        assert.equal(read("안내문.md"),"# 안내\n\n1일 안에 도착합니다.\n내가 쓰던 글\n");
        saves("안내문.md",read("안내문.md"),"안내 합침");
        await counts("↑1 ↓0");
        await press("Push");
        await until(() => there() === here(),"pushed",10000);
    });
    await t.step("a conflict is given up, and everything is as before",async () => {
        sends("가격표.csv",prices(8000),"할인");
        saves("가격표.csv",prices(9900),"인상");
        const before = here();
        await counts("↑1");
        await pull();
        await says("충돌이 예상되는 파일: 가격표.csv",sheet);
        await agree("적용");
        await says("병합 진행 중",op);
        await says("충돌이 있습니다. 파일을 하나씩 해결하세요.");
        await shot("conflict");
        await op.getByRole("button",{name:"중단"}).click();
        await says("작업을 시작하기 전 커밋으로 돌아갑니다",sheet);
        await agree("중단");
        await op.waitFor({state:"hidden"});
        assert.deepEqual([here(),read("가격표.csv"),clean()],[before,prices(9900),true]);
    });
    await t.step("the same conflict is solved in the page and pushed",async () => {
        await pull();
        await agree("적용");
        await row("가격표.csv").click();
        await shot("conflict-open");
        await panel.getByRole("button",{name:"아래쪽 사용"}).click();
        await panel.getByRole("button",{name:"이 내용으로 해결"}).click();
        await says("충돌 없음",op);
        // Nothing says any more that there is a conflict.
        await notice.waitFor({state:"hidden",timeout:5000});
        await shot("solved");
        await op.getByRole("button",{name:"계속"}).click();
        await agree("계속");
        await counts("↑2 ↓0");
        await press("Push");
        await says("커밋 2개를 origin/main에 보냈습니다.");
        assert.deepEqual([there(),read("가격표.csv"),clean()],[here(),prices(8000),true]);
    });
    /** Every button says why, and the commit that was not sent stays. */
    const blocked = async (name, address, fetched, sent) => {
        const kept = here();
        git("remote","set-url","origin",address);
        for (const button of ["Fetch","Pull"]) { await press(button); await says(fetched); await shot(name + "-" + button); await notice.getByRole("button",{name:"닫기"}).click(); }
        await press("Push");
        await says(sent,sheet);
        await says("보낸 내용은 없습니다.",sheet);
        await shot(name + "-Push");
        await sheet.getByRole("button",{name:"닫기"}).click();
        await closed();
        assert.deepEqual([here(),clean()],[kept,true]);
    };
    await t.step("a remote that is not there",async () => {
        saves("메뉴.md","# 메뉴\n","메뉴");
        await counts("↑1");
        renameSync(remote,remote + ".away");
        await blocked("away",remote,"네트워크와 접근 권한을 확인하세요","원격에 연결하지 못했습니다");
        renameSync(remote + ".away",remote);
        await blocked("offline","http://127.0.0.1:9/shop.git","네트워크와 접근 권한을 확인하세요","원격에 연결하지 못했습니다");
    });
    await t.step("a remote that wants a password",async () => {
        const web = createServer((_,answer) => answer.writeHead(401,{"WWW-Authenticate":'Basic realm="shop"'}).end());
        await new Promise(done => web.listen(0,"127.0.0.1",done));
        const login = "터미널에서 평소 쓰는 방법으로 Git에 로그인한 뒤 다시 시도하세요";
        try { await blocked("password",`http://127.0.0.1:${web.address().port}/shop.git`,login,login); } finally { web.close(); }
    });
    await t.step("the remote is back, and the waiting commit goes out",async () => {
        git("remote","set-url","origin",remote);
        await press("Push");
        await says("커밋 1개를 origin/main에 보냈습니다.");
        assert.equal(there(),here());
    });
    await t.step("a push to a working folder on this computer changes its files",async () => {
        const shown = join(t.home,"보여 주는 폴더");
        t.git(t.home,"clone","-q",remote,shown);
        t.git(shown,"config","receive.denyCurrentBranch","updateInstead");
        git("remote","set-url","origin",shown);
        saves("메뉴.md","# 메뉴\n\n빙수\n","빙수 추가");
        await press("Push");
        await says("보여 주는 폴더",sheet);
        await agree("Push");
        await says("origin/main에 보냈습니다.");
        assert.deepEqual([readFileSync(join(shown,"메뉴.md"),"utf8").replaceAll("\r\n","\n"),t.git(shown,"status","--porcelain")],["# 메뉴\n\n빙수\n",""]);
        git("remote","set-url","origin",remote);
    });
    await t.step("a folder without a remote says how to connect one, and sees it at once",async () => {
        await page.getByLabel("프로젝트 만들기").click();
        await page.locator("dialog [data-action=add-folder]").click();
        await page.locator("dialog input[name=path]").fill(alone);
        await page.locator("dialog [data-action=use-folder]").click();
        await page.locator("dialog button[type=submit]").click();
        await page.getByPlaceholder("메모에 말하기").waitFor();
        if (!await tool("Push").isVisible()) await page.locator('[data-tool="git"]').click();
        for (const name of ["Fetch","Pull","Push"]) {
            // A person can press what is blocked, and reads why.
            await until(async () => await tool(name).getAttribute("aria-disabled") === "true",name + " is blocked",10000);
            await tool(name).click({force:true});
            await page.locator(".ui-tip:popover-open").getByText("연결된 원격 저장소가 없습니다. 터미널에서 git remote add origin",{exact:false}).waitFor();
            await shot("alone-" + name);
        }
        const terminal = t.terminal(alone);
        assert.equal((await terminal.run(`git remote add origin "${own}"`)).code,0);
        terminal.close();
        await until(async () => await tool("Push").getAttribute("aria-disabled") !== "true","Push can be pressed",10000);
        await press("Push");
        await says("보낼 커밋",sheet);
        await agree("Push");
        await says("origin/main에 보냈습니다.");
        assert.equal(t.git(own,"rev-parse","main"),t.git(alone,"rev-parse","HEAD"));
        await shot("alone-pushed");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
