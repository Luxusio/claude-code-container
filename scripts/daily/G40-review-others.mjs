// G40: a day of reviewing the work of others. Five branches of colleagues, who go on pushing and rewriting them; the user's own unfinished work must come through it all.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { delay, task, until } from "./kit.mjs";

const wish = "수요일 할인은 빼 주세요", repair = "echo 고쳤습니다 >> 할인.md";
/** Claude reads the remarks with the next words of the user, and asks before it runs its command. */
const claude = ({text,results,request,use}) => !results.length && text.includes("의견대로") && JSON.stringify(request.messages).includes(wish) ? [use("Bash",{command:repair,description:"할인 안내 고치기"})] : undefined;

await task("G40","동료의 일 살펴보기",async t => {
    const menu = Array.from({length:30},(_,i) => `차림표 ${i + 1}`).join("\n") + "\n";
    const shop = t.folder("가게",{git:true,files:{"메뉴.md":menu,"주소.md":"서울\n","할인.md":"# 할인\n"}}), remote = t.folder("팀.git"), mate = join(t.home,"동료"), copy = join(t.home,"가게--할인");
    const git = (cwd, ...args) => t.git(cwd,"-c","core.quotePath=false",...args), there = branch => git(remote,"rev-parse",branch), read = path => readFileSync(path,"utf8").replaceAll("\r\n","\n");
    git(remote,"init","-q","--bare","-b","main"); git(shop,"remote","add","origin",remote); git(shop,"push","-qu","origin","main"); git(t.home,"clone","-q",remote,"동료");
    const saves = (file, text, message, ...more) => { writeFileSync(join(mate,file),text); git(mate,"add","-A"); git(mate,"commit","-qm",message,...more); };
    for (const [branch,file] of [["할인","할인.md"],["배송","배송.md"],["메뉴/여름","빙수.md"],["주소-고침","주소.md"],["글","글.md"]]) {
        git(mate,"switch","-qc",branch,"main"); saves(file,`# ${branch}\n\n첫 줄\n`,`${branch} 1`); saves(file,`# ${branch}\n\n수요일 10%\n끝\n`,`${branch} 2`); git(mate,"push","-qu","origin",branch);
    }
    // The own work: something staged, more in the same file, and a new file.
    git(shop,"switch","-qc","내-일"); writeFileSync(join(shop,"메뉴.md"),menu + "떡볶이\n"); git(shop,"add","메뉴.md"); writeFileSync(join(shop,"메뉴.md"),menu + "떡볶이\n순대\n"); writeFileSync(join(shop,"생각.txt"),"아직\n");
    const state = () => [git(shop,"status","--porcelain"),git(shop,"diff","--cached"),read(join(shop,"메뉴.md")),read(join(shop,"생각.txt"))], mine = state();
    const kept = () => assert.deepEqual(state(),mine);
    t.settleClaude(shop,copy);

    const server = await t.step("ccc agent serve shows an address",() => t.serve(shop)), {open} = await t.browser({width:1500,height:950}), page = await open(server.url);
    const view = await t.step("Git opens",() => gitOf(page,"가게")), {panel,row,menu:pick} = view, notice = panel.locator(".git-notice"), dialog = page.locator("dialog[open]"), review = panel.locator(".git-review"), acts = panel.locator(".git-acts");
    let shots = 0;
    const shot = async name => { await delay(300); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const press = (name, where = panel) => where.getByRole("button",{name,exact:true}).filter({visible:true}).first().click();
    const says = (text, where = notice) => where.getByText(text,{exact:false}).filter({visible:true}).first().waitFor({timeout:10000});
    const agree = async name => { await press(name,dialog); await dialog.waitFor({state:"detached",timeout:10000}); };
    const commitLine = text => panel.locator(".git-graph [role=option]",{hasText:text}).first();
    const log = page.locator(".term").getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말");
    /** Beside a session there is only room for one part of Git at a time. */
    const part = async name => { const tab = panel.getByRole("tab",{name,exact:true}); if (await tab.isVisible()) await tab.click(); };
    const fetched = async () => { if (await notice.isVisible()) await press("닫기",notice); await view.rest(); await press("Fetch"); await says("origin의 브랜치를 새로 읽었습니다"); };

    await t.step("Fetch shows the five branches",async () => {
        await fetched(); await panel.locator(".git-refs .git-group",{hasText:"원격 브랜치"}).click();
        for (const name of ["할인","배송","메뉴/여름","주소-고침","글"]) await row("origin/" + name).waitFor({timeout:10000});
        await shot("fetched"); kept();
    });
    await t.also("a branch gets a new commit, another one is rewritten, and a third is gone: Fetch says so",async () => {
        git(mate,"switch","-q","글"); saves("글.md","셋째\n","글 3"); git(mate,"push","-q");
        git(mate,"switch","-q","배송"); saves("배송.md","# 배송\n\n다시 씀\n","배송 새로","--amend"); git(mate,"push","-qf");
        git(mate,"push","-q","origin","--delete","주소-고침");
        await fetched(); await commitLine("글 3").waitFor({timeout:5000}); await view.rest(); await row("origin/글").click(); await panel.locator("strong",{hasText:/^글 3$/}).waitFor({timeout:10000});
        await row("origin/배송").click(); await panel.locator("strong",{hasText:/^배송 새로$/}).waitFor({timeout:10000}); await shot("rewritten");
        t.note("the branch that is gone is " + (await row("origin/주소-고침").count() ? "still listed" : "not listed any more")); kept();
    });
    await t.step("one branch opens in a copy of its own",async () => {
        await row("origin/할인").click(); await panel.locator("strong",{hasText:/^할인 2$/}).waitFor({timeout:10000});
        await row("origin/할인").click({button:"right"}); await shot("menu"); await page.keyboard.press("Escape");
        await commitLine("할인 2").click({button:"right"}); await page.getByRole("menuitem",{name:"새 작업 사본에서 열기"}).click();
        await dialog.locator("input").first().fill("할인"); await shot("copy"); await agree("만들기"); await says("작업 사본을 만들고"); await until(() => existsSync(join(copy,"할인.md")),"the copy");
        await row("가게--할인").waitFor(); await pick("가게--할인","이 사본 보기"); await says("할인",panel.locator(".git-branch")); await shot("copy-open"); kept();
    });
    await t.also("Claude in the copy gets the remark on a line of the comparison, and repairs it there",async () => {
        await t.session(page,"가게","claude","local",copy); await field.waitFor(); await field.click(); await page.keyboard.insertText("안녕"); await page.keyboard.press("Enter"); await log.getByText("답: 안녕").waitFor();
        await shot("session"); if (!await panel.isVisible()) await page.locator('[data-tool="git"]').filter({visible:true}).click();
        await says("할인",panel.locator(".git-branch")); await part("기록"); await commitLine("처음").click(); await panel.locator("strong",{hasText:/^처음$/}).waitFor(); await commitLine("할인 2").click({modifiers:["ControlOrMeta"]});
        await panel.getByText("선택한 두 커밋을 비교합니다").waitFor(); await panel.locator(".git-chosen [role=option]",{hasText:"할인.md"}).click(); await panel.locator(".git-code .cell",{hasText:"수요일 10%"}).last().locator(".gutter").click();
        await review.getByLabel("의견",{exact:true}).fill(wish); await press("의견 추가"); await shot("remark"); await press("수정 요청 보내기"); await says("수정 요청을 보냈습니다");
        await field.click(); await page.keyboard.insertText("의견대로 고쳐 줘"); await page.keyboard.press("Enter"); await log.getByText(repair).last().waitFor(); await shot("asks"); await log.getByRole("button",{name:"허락",exact:true}).click();
        await until(() => read(join(copy,"할인.md")).includes("고쳤습니다"),"the repair",10000); await part("기록"); await view.changes(); await view.file("할인.md").waitFor({timeout:10000}); await shot("repaired"); kept(); assert.ok(!read(join(shop,"할인.md")).includes("고쳤습니다"));
    });
    await t.also("the colleague was faster: the push is refused and says how both come together, and then it arrives",async () => {
        await part("기록"); await view.changes(); await press("모두 스테이징"); await panel.getByPlaceholder("커밋 메시지").fill("할인 고침"); await press("파일 1개 커밋"); await until(() => git(copy,"log","-1","--format=%s") === "할인 고침","the commit",10000);
        git(mate,"switch","-q","할인"); saves("덧붙임.md","1\n","할인 3"); git(mate,"push","-q"); const theirs = there("할인");
        await view.rest(); await press("Push"); await says("브랜치 목록에서 origin/할인을(를) 할인에 병합한 뒤 다시 Push하세요",dialog); await shot("refused"); await press("닫기",dialog); assert.equal(there("할인"),theirs);
        // The copy follows no remote branch, so Pull cannot be the way.
        await view.rest(); await acts.getByRole("button",{name:"Pull",exact:true}).click({force:true}); await page.locator(".ui-tip:popover-open").getByText("브랜치 목록에서 원하는 원격 브랜치를 병합하세요",{exact:false}).waitFor(); await shot("pull");
        await fetched(); await part("브랜치"); await pick("origin/할인","할인에 병합"); await agree("병합"); await until(() => existsSync(join(copy,"덧붙임.md")),"the work of the colleague",10000);
        await view.rest(); await press("Push"); await says("보낼 커밋",dialog); await shot("push"); await agree("Push"); await until(() => there("할인") === git(copy,"rev-parse","HEAD"),"the push",10000); git(remote,"merge-base","--is-ancestor",theirs,"할인"); await shot("pushed"); kept();
    });
    await t.also("the colleague rewrites the branch under a new commit of the user: a half-written remark stays, and only the commit of the user goes on top",async () => {
        await part("기록"); await commitLine("할인 3").click(); await panel.locator(".git-chosen [role=option]",{hasText:"덧붙임.md"}).click(); await panel.locator(".git-code .cell",{hasText:"1"}).last().locator(".gutter").click(); await review.getByLabel("의견",{exact:true}).fill("쓰다 만 의견");
        writeFileSync(join(copy,"내 것.md"),"1\n"); git(copy,"add","-A"); git(copy,"commit","-qm","내 고침");
        git(mate,"switch","-q","할인"); git(mate,"pull","-q"); const taken = there("할인"); git(mate,"reset","-q","--hard","HEAD~1"); saves("덧붙임.md","새로\n","할인 끝"); git(mate,"push","-qf"); const theirs = there("할인");
        await fetched(); await says("↑",acts); await shot("remark-kept"); assert.equal(await review.getByLabel("의견",{exact:true}).inputValue(),"쓰다 만 의견");
        await view.rest(); await press("Push"); await says("Pull로 받아 합친 뒤 다시 Push (권장)",dialog); await shot("both-sides"); await press("계속",dialog); await says("방식",dialog); await dialog.locator(".ui-select").first().click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("rebase",{exact:false}).click();
        await says("원격에서 없앤 커밋",dialog); await shot("rebase-mine"); if (await dialog.getByText("확인했습니다").count()) await dialog.getByText("확인했습니다").click(); await agree("적용"); await until(() => git(copy,"rev-parse","HEAD~1") === theirs,"the own commit on theirs",10000);
        await view.rest(); await press("Push"); await until(() => there("할인") === git(copy,"rev-parse","HEAD"),"the push",10000); assert.throws(() => git(remote,"merge-base","--is-ancestor",taken,"할인")); assert.deepEqual([read(join(copy,"덧붙임.md")),existsSync(join(copy,"내 것.md"))],["새로\n",true]); await shot("on-top"); await press("취소",review); kept();
    });
    await t.also("a second branch opens in the own folder, and the unfinished work comes along and back",async () => {
        await part("브랜치"); await pick("가게","이 사본 보기"); await says("내-일",panel.locator(".git-branch")); await part("브랜치"); await pick("origin/배송","로컬 브랜치로 만들어 전환"); await delay(1000); await shot("switch"); if (await dialog.count()) await agree("만들기");
        await until(() => git(shop,"branch","--show-current") === "배송","the branch",10000); kept(); assert.equal(git(shop,"rev-parse","--abbrev-ref","@{u}"),"origin/배송");
        await says("배송",panel.locator(".git-branch")); await shot("switched");
    });
    await t.also("the colleague rewrites that branch once more: Pull does not bring back what was taken out",async () => {
        git(mate,"switch","-q","배송"); saves("배송.md","# 배송\n\n또 다시 씀\n","배송 끝","--amend"); git(mate,"push","-qf");
        const old = git(shop,"rev-parse","HEAD"); await view.rest(); await press("Pull"); await says("스테이징한 변경을 먼저 커밋하거나 해제하세요",dialog); await shot("pull-staged"); await press("닫기",dialog); kept();
        await view.rest(); await press("Stash"); await shot("stash"); await agree("Stash"); await until(() => git(shop,"stash","list"),"the stash",10000); await view.rest(); await press("Pull"); await says("바뀌는 파일",dialog); await shot("pull-rewritten");
        await dialog.locator(".ui-select").first().click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("rebase",{exact:false}).click(); await says("원격에서 없앤 커밋 1개는 이 브랜치에서도 빠집니다",dialog); await shot("pull-rebase");
        if (await dialog.getByText("확인했습니다").count()) await dialog.getByText("확인했습니다").click();
        await agree("적용"); await until(() => git(shop,"rev-parse","HEAD") === there("배송"),"the branch of the colleague",10000); assert.ok(read(join(shop,"배송.md")).includes("또 다시")); assert.throws(() => git(shop,"merge-base","--is-ancestor",old,"HEAD"));
    });
    await t.also("back to the own work with nothing lost",async () => {
        await part("브랜치"); await view.goTo("내-일"); await until(() => git(shop,"branch","--show-current") === "내-일","the own branch",10000); await says("내-일",panel.locator(".git-branch"));
        await view.rest(); await press("Pop"); await until(() => existsSync(join(shop,"생각.txt")),"the own work",10000); await until(() => { try { kept(); return true; } catch { return false; } },"all of it",3000).catch(kept); await shot("back");
        assert.equal(git(shop,"log","-1","--format=%s"),"처음"); assert.equal(git(shop,"stash","list"),"");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude});
