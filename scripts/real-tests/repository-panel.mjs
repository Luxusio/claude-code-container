// The repositories panel in the real page: real server, Git, shell and Chromium from a built checkout, in a temporary HOME.
// The remote is a local bare repository.
//   PW=<playwright-core> BIN=<chromium> [SHOT=<folder for pictures>] node scripts/real-tests/repository-panel.mjs
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { trialHome } from "./trial-home.cjs";

const {sandbox} = createRequire(import.meta.url)("./web-support.cjs");
await sandbox(async t => {
    const {home} = t, at = (...p) => join(home,...p);
    const git = (cwd,...args) => execFileSync("git",args,{cwd,env:{...trialHome(home),PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"},encoding:"utf8"}).trim();
    writeFileSync(at(".gitconfig"),"[user]\n name = T\n email = t@example.invalid\n[init]\n defaultBranch = main\n[commit]\n gpgSign = false\n");
    for (const name of ["work","origin"]) { t.folder(name);git(at(name),"init","-q");writeFileSync(at(name,"a.txt"),"one\n");git(at(name),"add",".");git(at(name),"commit","-qm","first"); }
    git(at("origin"),"branch","develop");git(home,"clone","-q","--bare",at("origin"),at("service.git"));
    writeFileSync(at("work/a.txt"),"mine\n");
    let server = await t.serve(at("work"));
    const api = (...request) => server.api(...request);
    const project = (await api("projectList")).projects[0].id;
    const original = name => at(".ccc/repositories",readdirSync(at(".ccc/repositories")).find(n => existsSync(at(".ccc/repositories",n,name))),name);
    const {browser} = await t.browser(), context = await browser.newContext({viewport:{width:1360,height:1000}});
    let page, panel;
    async function show() {
        page = await t.page(context,server.url);
        await page.locator(`.tree [data-key="p:${project}"]`).click();
        await t.tool(page,"repositories");
        panel = page.locator(".repos");
        await panel.locator("section").first().waitFor();
    }
    const back = () => page.locator('.dv-default-tab[data-tab="repositories"]').click();
    const picture = name => process.env.SHOT && page.screenshot({path:join(process.env.SHOT,name + ".png")});
    /** Answers the question of the page and returns its text. */
    async function agree() {
        const dialog = page.locator("dialog[open]"), text = await dialog.textContent();
        await dialog.locator(".ui-button:is(.main,.danger)").click();
        return text;
    }
    /** Styles of every panel are on one page. No rule of another one may reach into this one by a class name. The shared parts belong to every panel. */
    const strangers = () => page.evaluate(() => {
        const root = document.querySelector(".repos"), rules = [...document.styleSheets].flatMap(s => [...s.cssRules]).filter(r => !/^:?[\w(.-]*\.(?:ui|repos|folder)\b/.test(r.selectorText ?? ""));
        return [...root.querySelectorAll("[class]:not([class*=ui-],.glyph)")].flatMap(e => rules.filter(r => r.selectorText && [...e.classList].some(c => new RegExp("\\." + c + "(?![\\w-])").test(r.selectorText)) && e.matches(r.selectorText)).map(r => r.selectorText));
    });
    const status = text => panel.locator(".repos-status").getByText(new RegExp(text,"s")).waitFor();
    /** A mistake of the user stands at its field, which has the focus, and nowhere else. */
    async function atField(label, text) {
        const field = panel.getByLabel(label), problem = panel.locator(".ui-field").filter({has:page.getByLabel(label)}).locator(".ui-problem");
        await problem.filter({hasText:text}).waitFor();
        assert.equal(await field.evaluate(e => e === document.activeElement && e.getAttribute("aria-invalid")),"true");
        assert.equal(await panel.locator(".repos-status").textContent(),"");
    }
    const section = name => panel.locator("section").filter({has:page.locator("h3",{hasText:new RegExp("^" + name + "$")})});
    await show();
    await section("work").getByText("변경 1").waitFor();

    await panel.getByRole("button",{name:"원격 저장소 추가"}).click();
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await atField("저장소 주소",/저장소 주소를 입력하세요/);
    await panel.getByLabel("저장소 주소").fill("ext::sh -c id");
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await atField("저장소 주소",/저장소 주소를 확인하세요/);
    await panel.getByLabel("저장소 주소").fill("file://" + at("service.git"));
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await status(/service 저장소를 추가했습니다/);
    await section("service").getByText("CCC 관리").waitFor();

    await section("service").getByRole("button",{name:"작업 사본 만들기"}).click();
    await panel.getByLabel("기준 브랜치 또는 커밋").fill("develop");
    await panel.getByLabel("새 브랜치 이름").fill("feature/login");
    await panel.getByRole("button",{name:"만들기",exact:true}).click();
    await status(/feature\/login 브랜치로 만들었습니다/);
    const service = text => section("service").locator(".repos-folder").filter({hasText:text});
    let row = service("feature/login");
    await row.getByText(/기준 origin\/develop/).waitFor();
    assert.equal(git(at("work"),"worktree","list").split("\n").length,1,"the user's repository got no worktree");
    assert.equal(readFileSync(at("work/a.txt"),"utf8"),"mine\n");

    // Something outside CCC is in the way for a moment. The same button works once it is gone.
    const lock = join(git(original("service"),"rev-parse","--path-format=absolute","--git-common-dir"),"refs/heads/retry.lock");
    const fork = async (name,base = "") => {
        await section("service").getByRole("button",{name:"작업 사본 만들기"}).click();
        await panel.getByLabel("기준 브랜치 또는 커밋").fill(base);
        await panel.getByLabel("새 브랜치 이름").fill(name);
        await panel.getByRole("button",{name:"만들기",exact:true}).click();
    };
    writeFileSync(lock,"");
    await fork("retry");
    await status(/Git이 작업을 끝내지 못했습니다.*retry/);
    rmSync(lock);
    await panel.getByRole("button",{name:"만들기",exact:true}).click();
    await status(/retry 브랜치로 만들었습니다/);
    // The English message of the server holds the Korean name. The page still answers in Korean.
    const koreanLock = join(lock,"../잠금.lock"), cancel = () => panel.getByRole("button",{name:"취소"}).first().click();
    writeFileSync(koreanLock,"");
    await fork("잠금");
    await status(/원인을 해결한 뒤 다시 시도하세요.*Git의 답: .*잠금/);
    rmSync(koreanLock);
    await cancel();
    await fork("x1","없는가지");
    await atField("기준 브랜치 또는 커밋",/^기준 브랜치나 커밋을 찾을 수 없습니다/);
    await cancel();
    const shared = (await api("repositoryList",{project})).folders.find(f => f.branch === "retry").path, inWay = shared.replace(/retry$/,"로그인");
    mkdirSync(inWay);
    writeFileSync(join(inWay,"mine.txt"),"mine");
    await fork("로그인");
    await status(/만들 위치에 이미 폴더가 있습니다/);
    rmSync(inWay,{recursive:true});
    await cancel();
    // What is too long stands at the field that holds it.
    const nameField = panel.locator(".ui-field").filter({has:page.getByLabel("새 브랜치 이름")}).locator(".ui-problem");
    await fork("x2","b".repeat(300));
    await atField("기준 브랜치 또는 커밋",/255자/);
    assert.equal(await nameField.textContent(),"");
    await cancel();
    await fork("b".repeat(300),"develop");
    await atField("새 브랜치 이름",/255자/);
    await cancel();
    // The change went well, but the list cannot be read after it. Both are said, and reading again keeps the answer.
    const unreadable = {status:502,json:{code:"state-unreadable",kind:"outside",message:"Damaged."}};
    let broken = true;
    await page.route("**/api",route => broken && route.request().postDataJSON()?.action === "repositoryList" ? route.fulfill(unreadable) : route.continue());
    await fork("unlisted","develop");
    await status(/unlisted 브랜치로 만들었습니다.*CCC가 저장한 상태를 읽을 수 없습니다/);
    assert.equal(await service("unlisted").count(),0);
    broken = false;
    await panel.getByRole("button",{name:"새로고침"}).first().click();
    await service("unlisted").waitFor();
    assert.match(await panel.locator(".repos-status").textContent(),/^unlisted 브랜치로 만들었습니다[^]*고르세요\.$/);
    // One cause that stops both is said once.
    broken = true;
    await page.route("**/api",route => route.request().postDataJSON()?.action === "repositoryFork" ? route.fulfill(unreadable) : route.fallback());
    await fork("both","develop");
    await status(/저장한 상태를 읽을 수 없습니다/);
    await t.until(async () => await panel.getByRole("button",{name:"만들기",exact:true}).isEnabled(),"the end of the request");
    assert.equal(await panel.locator(".repos-status .ui-notice").count(),1);
    await page.unroute("**/api");
    await cancel();
    await panel.getByRole("button",{name:"새로고침"}).click();

    // Without the remote the last known commit is offered, not taken.
    renameSync(at("service.git"),at("away.git"));
    await fork("offline","develop");
    await status(/원격 저장소를 읽을 수 없습니다/);
    await panel.getByRole("button",{name:/마지막으로 받은 origin\/develop/}).click();
    await status(/offline 브랜치로 만들었습니다/);
    // The server has moved it. The new address is taken only if the same repository is there.
    const move = async (name, to) => {
        await section(name).getByRole("button",{name:"주소 바꾸기"}).click();
        await panel.getByLabel("새 주소").fill("file://" + at(to));
        await panel.getByRole("button",{name:"바꾸기",exact:true}).click();
    };
    git(home,"init","-q",at("strange"));
    git(at("strange"),"commit","-q","--allow-empty","-m","another first one");
    await move("service","strange");
    await atField("새 주소",/다른 저장소가 있습니다/);
    await picture("address");
    await cancel();
    await move("service","away.git");
    await status(/저장소 주소를 바꿨습니다/);
    await section("away").getByText(/away\.git/).waitFor();
    renameSync(at("away.git"),at("service.git"));
    await move("away","service.git");
    await status(/저장소 주소를 바꿨습니다/);
    await section("service").waitFor();

    // A real shell in the copy, chosen by checkout ID.
    const {folders} = await api("repositoryList",{project}), copy = folders.find(f => f.branch === "feature/login");
    const client = randomUUID(), session = await api("sessionStart",{project,checkout:copy.checkout,environment:"local",runtime:"shell",client,cols:80,rows:24,requestId:randomUUID()});
    await panel.getByRole("button",{name:"새로고침"}).click();
    await row.getByText("세션 1").waitFor();
    await row.getByRole("button",{name:"정리"}).click();
    await status(/아직 정리할 수 없습니다.*세션이나 컨테이너를 먼저 종료/);
    // The list was drawn anew several times. The keyboard is still where the user pressed.
    assert.equal(await row.getByRole("button",{name:"정리"}).evaluate(e => e === document.activeElement),true,"focus after a refusal");
    assert.deepEqual(await t.small(panel),[]);
    await picture("refused");
    await assert.rejects(api("checkoutDisconnect",{project,checkout:copy.checkout}),{code:"in-use"});
    await api("sessionStop",{project,id:session.id,client});

    // Finish the work on this computer without a merge request.
    writeFileSync(join(copy.path,"b.txt"),"two\n");
    await row.getByRole("button",{name:"정리"}).click();
    await status(/커밋하지 않은 변경/);
    await panel.locator(".repos-status").getByRole("button",{name:"변경 열기"}).waitFor();
    git(copy.path,"add",".");git(copy.path,"commit","-qm","<b>feature</b>");
    await row.getByRole("button",{name:"정리"}).click();
    await status(/다른 곳에 없는 커밋.*<b>feature<\/b>/);
    await row.getByRole("button",{name:"로컬에서 합치기"}).click();
    assert.match(await agree(),/develop 브랜치를 쓰는 폴더가 없습니다.*service--develop/);
    // The Git panel comes to the front with the new folder.
    await t.until(() => page.locator('[data-panel="git"] .ui-select').first().evaluate(s => s.textContent.endsWith("develop")),"Git shows the new folder");
    const target = (await api("repositoryList",{project})).folders.find(f => f.branch === "develop");
    // It asks right away. What happens then is for the checks of the Git panel.
    await page.getByRole("dialog").getByText("병합: feature/login").waitFor();
    await picture("git");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    await back();
    await status(/develop 폴더를 Git에 열고/);
    assert.deepEqual(await strangers(),[],"class names of other panels");
    git(target.path,"merge","-q","feature/login");
    // The merge is not in the remote yet, so the next fork from the same base asks which one is meant.
    await fork("next","develop");
    await atField("기준 브랜치 또는 커밋",/서로 다른 커밋을 가리킵니다/);
    await panel.getByRole("button",{name:/^develop .*로컬$/}).click();
    await panel.getByRole("button",{name:"만들기",exact:true}).click();
    await status(/next 브랜치로 만들었습니다/);
    assert.equal(existsSync(join((await api("repositoryList",{project})).folders.find(f => f.branch === "next").path,"b.txt")),true);
    // The server is replaced meanwhile. Records and IDs stay.
    await page.close();
    await server.end("SIGKILL");
    server = await t.serve(at("work"));
    await show();
    row = service("feature/login");
    await row.getByRole("button",{name:"정리"}).click();
    assert.match(await agree(),/feature\/login 로컬 브랜치도 지웁니다/);
    await status(/작업 사본을 정리했습니다/);
    assert.equal(existsSync(copy.path),false);

    // A folder the user connects, moves and connects again.
    mkdirSync(at("notes"));
    await panel.getByRole("button",{name:"내 폴더 연결"}).click();
    await panel.getByLabel("폴더 경로").fill(at("notes"));
    await section("내 폴더 연결").getByRole("button",{name:"연결",exact:true}).click();
    await status(/폴더를 연결했습니다/);
    renameSync(at("notes"),at("moved"));
    await panel.getByRole("button",{name:"새로고침"}).click();
    await panel.getByRole("button",{name:"새 위치 연결"}).click();
    await panel.getByLabel("새 위치",{exact:true}).fill(at("moved"));
    await section("옮긴 폴더 다시 연결").getByRole("button",{name:"연결",exact:true}).click();
    await status(/새 위치로 연결했습니다/);
    await section("Git 없는 폴더").getByText(at("moved")).waitFor();
    // A folder inside a repository says so and offers the repository.
    mkdirSync(at("mono"));git(at("mono"),"init","-q");mkdirSync(at("mono/packages"));
    await panel.getByRole("button",{name:"내 폴더 연결"}).click();
    await panel.getByLabel("폴더 경로").fill(at("mono/packages"));
    await section("내 폴더 연결").getByRole("button",{name:"연결",exact:true}).click();
    await section("저장소의 하위 폴더").getByRole("button",{name:"저장소 폴더 연결"}).click();
    await section("mono").getByText("내 저장소").waitFor();
    // The shared folder of the managed repository was deleted. Adding it again must not claim success.
    const gone = (await api("repositoryList",{project})).folders.find(f => f.branch === "main" && f.copy);
    rmSync(gone.path,{recursive:true});
    await panel.getByRole("button",{name:"원격 저장소 추가"}).click();
    await panel.getByLabel("저장소 주소").fill("file://" + at("service.git"));
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await status(/폴더를 찾을 수 없습니다.*정리한 뒤/);
    await service("폴더를 찾을 수 없음").getByRole("button",{name:"정리"}).click();
    assert.match(await agree(),/폴더는 이미 없습니다/);
    await status(/작업 사본을 정리했습니다/);
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await status(/service 저장소를 추가했습니다/);
    // An interrupted copy that can never be completed: its files are named, never overwritten, and it can go once they are moved.
    git(at("work"),"config","filter.lock.smudge","cat");
    writeFileSync(at(".gitconfig"),readFileSync(at(".gitconfig"),"utf8") + `[filter "wait"]\n clean = cat\n smudge = "touch ${at("filtering")}; while [ ! -f ${at("go")} ]; do sleep .05; done; cat"\n`);
    writeFileSync(at("work/.gitattributes"),"z.txt filter=lock\nslow.txt filter=wait\n");for (const name of ["slow.txt","z.txt"]) writeFileSync(at("work",name),name);
    git(at("work"),"add",".");git(at("work"),"commit","-qm","filters");
    await section("work").getByRole("button",{name:"작업 사본 만들기"}).click();
    await panel.getByLabel("새 브랜치 이름").fill("stuck");
    await panel.getByRole("button",{name:"만들기",exact:true}).click();
    await t.until(() => existsSync(at("filtering")),"checkout");
    writeFileSync(at("work--stuck/a.txt"),"MY EDIT");writeFileSync(at("go"),"");
    await status(/이 저장소에만 정의된 Git 필터.*남겨 둔 폴더: .*work--stuck/);
    await panel.getByRole("button",{name:"취소"}).first().click();
    const stuck = section("연결되지 않은 작업 사본").locator(".repos-folder").filter({hasText:"stuck"});
    await stuck.getByRole("button",{name:"이어서 준비"}).click();
    await status(/내용이 다른 파일이 있습니다.*파일: a\.txt/);
    await stuck.getByRole("button",{name:"정리"}).click();
    await status(/커밋하지 않은 변경이 있습니다\. 커밋하거나 버린 뒤 다시 시도하세요\.\s+파일: a\.txt/);
    await picture("interrupted");
    assert.equal(await panel.locator(".repos-status").evaluate(s => { const b = s.getBoundingClientRect(); return s.contains(document.elementFromPoint(b.x + 5,b.y + b.height / 2)); }),true,"the answer is in view at the end of a long list");
    assert.equal(readFileSync(at("work--stuck/a.txt"),"utf8"),"MY EDIT");
    rmSync(at("work--stuck/a.txt"));
    await stuck.getByRole("button",{name:"정리"}).click();
    await agree();
    await status(/작업 사본을 정리했습니다/);
    assert.equal(existsSync(at("work--stuck")),false);

    // A copy takes over the selection of a sparse checkout. A file in a submodule that was never filled is named, not deleted.
    t.folder("large");git(at("large"),"init","-q");
    for (const name of ["big","small"]) { mkdirSync(at("large",name));writeFileSync(at("large",name,"x"),name); }
    git(at("large"),"-c","protocol.file.allow=always","submodule","--quiet","add",at("origin"),"small/lib");git(at("large"),"add",".");git(at("large"),"commit","-qm","first");
    git(at("large"),"sparse-checkout","set","small");
    await panel.getByRole("button",{name:"내 폴더 연결"}).click();
    await panel.getByLabel("폴더 경로").fill(at("large"));
    await section("내 폴더 연결").getByRole("button",{name:"연결",exact:true}).click();
    await section("large").getByRole("button",{name:"작업 사본 만들기"}).click();
    await panel.getByLabel("새 브랜치 이름").fill("part");
    await panel.getByRole("button",{name:"만들기",exact:true}).click();
    await status(/part 브랜치로 만들었습니다/);
    assert.deepEqual(["big","small"].map(name => existsSync(at("large--part",name))),[false,true]);
    const part = section("large").locator(".repos-folder").filter({hasText:"large--part"});
    await part.getByText("변경 없음").waitFor();
    await part.getByText(/서브모듈 1개가 비어 있습니다/).waitFor();
    writeFileSync(at("large--part/small/lib/note.txt"),"mine");
    await panel.getByRole("button",{name:"새로고침"}).click();
    await part.getByText("변경 1").waitFor();
    await part.getByRole("button",{name:"정리"}).click();
    await status(/커밋하지 않은 변경.*서브모듈: small\/lib\/note\.txt/);
    await picture("submodule");
    assert.equal(readFileSync(at("large--part/small/lib/note.txt"),"utf8"),"mine");
    rmSync(at("large--part/small/lib/note.txt"));
    await part.getByRole("button",{name:"정리"}).click();
    await agree();
    await status(/작업 사본을 정리했습니다/);
    assert.equal(existsSync(at("large--part")),false);

    // Services outside this computer are answered here. A lost answer offers to look, never to repeat, and pressing again is the same request.
    const asked = [];
    let search = {json:{repositories:[{id:"1",name:"team/found",cloneUrl:"file://" + at("service.git")}]}};
    await page.route("**/api",async route => {
        const {action,requestId} = route.request().postDataJSON() ?? {};
        if (action === "repositoryProviders") return route.fulfill({json:{providers:[{id:"x",title:"서비스 X"}]}});
        if (action === "repositorySearch") return route.fulfill(search);
        if (action !== "repositoryAdd") return route.continue();
        asked.push(requestId);
        return asked.length === 1 ? route.fulfill({status:504,json:{code:"unconfirmed",kind:"unsure",message:"Unknown."}}) : route.continue();
    });
    await panel.getByRole("button",{name:"새로고침"}).click();
    await panel.getByRole("button",{name:"원격 저장소 추가"}).click();
    await panel.getByRole("button",{name:"찾기",exact:true}).click();
    await status(/추가할 저장소를 고르세요/);
    await panel.getByRole("button",{name:"team/found"}).click();
    await status(/처리됐는지 확인하지 못했습니다/);
    assert.equal(await panel.getByRole("button",{name:"다시 시도"}).count(),0);
    await panel.getByRole("button",{name:"상태 확인"}).click();
    await panel.locator(".repos-status .ui-notice").waitFor({state:"detached"});
    search = {status:502,json:{code:"provider-failed",kind:"outside",message:"No.",details:{service:"서비스 X"}}};
    await panel.getByRole("button",{name:"찾기",exact:true}).click();
    await status(/서비스 X에서 답을 받지 못했습니다/);
    search = {json:{repositories:[{id:"1",name:"team/again",cloneUrl:"file://" + at("service.git")}]}};
    await panel.getByRole("button",{name:"다시 시도"}).click();
    await panel.getByRole("button",{name:"team/again"}).click();
    await status(/service 저장소를 추가했습니다/);
    assert.equal(asked.length,2);
    assert.equal(asked[0],asked[1],"the same request after a lost answer");
    await page.unroute("**/api");

    // Cloning can take minutes. Meanwhile the user looks at another project, and still hears how it ended.
    const {id:elsewhere} = await api("projectOpen",{path:t.folder("elsewhere")}), cloned = Promise.withResolvers();
    await page.route("**/api",async route => {
        if (route.request().postDataJSON()?.action !== "repositoryAdd") return route.continue();
        await cloned.promise;
        await route.fulfill({json:{name:"slow"}});
    });
    await panel.getByRole("button",{name:"원격 저장소 추가"}).click();
    await panel.getByLabel("저장소 주소").fill("https://host.invalid/slow.git");
    await panel.getByRole("button",{name:"추가",exact:true}).click();
    await status(/복제하는 중입니다/);
    await page.locator(`.tree [data-key="p:${elsewhere}"]`).click();
    if (!await panel.isVisible()) await back();
    await panel.getByText(at("elsewhere")).waitFor();
    cloned.resolve();
    await page.getByText("slow 저장소를 추가했습니다.").waitFor();
    await page.unroute("**/api");
    await page.locator(`.tree [data-key="p:${project}"]`).click();
    if (!await panel.isVisible()) await back();
    await section("work").waitFor();

    const fits = () => page.evaluate(() => { const box = document.querySelector(".repos"); return box.clientWidth > 0 && box.scrollWidth <= box.clientWidth; });
    assert.equal(await fits(),true,"no sideways scrolling");
    await page.setViewportSize({width:420,height:900});
    await t.delay(300);
    if (!await panel.isVisible()) await back();
    assert.equal(await fits(),true,"no sideways scrolling in a narrow window");
    await picture("narrow");
    assert.equal(readdirSync(at(".ccc/repositories")).length,1);
    console.log("PASS repositories: connect, add, fork, retry, offline, subfolder, session, refusals, local merge, server replacement, cleanup, relink, interrupted copy, sparse copy, files in an empty submodule, search, lost answer, styles in the merged page");
});
