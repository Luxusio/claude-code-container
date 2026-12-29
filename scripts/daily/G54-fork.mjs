// G54: a contribution to an open-source project from a fork, in a clone without old contents (blobless): origin is the fork, upstream the project.
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitOf } from "./git-page.mjs";
import { delay, task, until, windows } from "./kit.mjs";

const rule = `#!/bin/sh
if ! head -n 1 "$1" | grep -qE '^(feat|fix|docs|chore)(\\([a-z]+\\))?: '; then
  echo "커밋 제목은 feat:, fix:, docs:, chore: 중 하나로 시작해야 합니다." >&2
  exit 1
fi
if ! grep -q '^Signed-off-by: .* <.*>' "$1"; then
  echo "Signed-off-by 줄이 없습니다. git commit -s로 커밋하세요." >&2
  exit 1
fi
`;
const sign = "\n\nSigned-off-by: 김하루 <day@example.com>", solve = "printf 'port = 9000\\nhost = all\\ntimeout = 30\\n' > 설정.txt && git add 설정.txt";
const claude = ({text,results,use}) => !results.length && text.includes("충돌을 풀어") ? [use("Bash",{command:solve,description:"충돌 풀기"})] : undefined;

await task("G54","포크에서 오픈소스에 기여하기",async t => {
    const maker = t.folder("관리자",{git:true,files:{"설정.txt":"port = 8000\nhost = local\ntimeout = 30\n","README.md":"# 도구\n","옛글.md":"첫 글\n",".gitignore":"build/\n*.local\n",".gitattributes":".githooks/* text eol=lf\n","실행.sh":"#!/bin/sh\necho 1\n"}});
    const project = t.folder("원본.git"), fork = t.folder("포크.git"), mine = join(t.home,"도구"), git = (...args) => t.git(mine,"-c","core.quotePath=false",...args), at = name => join(mine,name);
    const put = (root, name, text) => { mkdirSync(dirname(join(root,name)),{recursive:true}); writeFileSync(join(root,name),text); }, read = name => readFileSync(at(name),"utf8").replaceAll("\r\n","\n");
    const address = path => "file://" + (windows ? "/" : "") + path.replaceAll("\\","/");
    /** The maintainers go on with the project. */
    const theirs = (name, text, message) => { put(maker,name,text); t.git(maker,"add","-A"); t.git(maker,"commit","-qm",message); t.git(maker,"push","-q",project,"main"); return t.git(maker,"rev-parse","HEAD"); };
    for (const bare of [project,fork]) { t.git(bare,"init","-q","--bare","-b","main"); for (const name of ["allowFilter","allowAnySHA1InWant"]) t.git(bare,"config","uploadpack." + name,"true"); }
    put(maker,".githooks/commit-msg",rule); chmodSync(join(maker,".githooks/commit-msg"),0o755); t.git(maker,"add","-A"); t.git(maker,"update-index","--chmod=+x",".githooks/commit-msg"); t.git(maker,"commit","-qm","chore: 규칙");
    theirs("옛글.md","둘째 글\n","docs: 옛글 고침"); theirs("옛글.md","셋째 글\n","docs: 옛글 다시"); t.git(maker,"push","-q",fork,"main");
    t.git(t.home,"clone","-q","--filter=blob:none",address(fork),"도구"); git("remote","add","upstream",address(project)); git("config","core.hooksPath",".githooks");
    t.settleClaude(mine);

    const server = await t.step("ccc agent serve shows an address",() => t.serve(mine)), {open} = await t.browser({width:1500,height:950}), page = await open(server.url);
    const view = await t.step("Git opens",() => gitOf(page,"도구")), {panel} = view, op = panel.locator(".git-op"), notice = panel.locator(".git-notice"), dialog = page.locator("dialog[open]"), message = panel.locator(".git-commit textarea");
    let shots = 0;
    const shot = async name => { await delay(300); await t.picture(page,String(++shots).padStart(2,"0") + "-" + name); };
    const press = (name, where = panel) => where.getByRole("button",{name,exact:true}).filter({visible:true}).first().click(), says = (text, where = notice) => where.getByText(text,{exact:false}).filter({visible:true}).first().waitFor({timeout:10000});
    const agree = async name => { const box = dialog.getByText("확인했습니다"); if (await box.count()) await box.click(); await press(name,dialog); await dialog.waitFor({state:"detached",timeout:10000}); };
    const commitLine = text => panel.locator(".git-graph [role=option]",{hasText:text}).first(), pick = async (line, item) => { await line.click({button:"right"}); await page.getByRole("menuitem",{name:item}).click(); };
    const clear = async () => { if (await dialog.count()) await press("닫기",dialog).catch(() => page.keyboard.press("Escape")); if (await notice.isVisible()) await press("닫기",notice).catch(() => {}); await view.rest(); };
    const part = async name => { const tab = panel.getByRole("tab",{name,exact:true}); if (await tab.isVisible()) await tab.click(); };
    const tip = (root, name) => t.git(root,"rev-parse",name), subject = () => git("log","-1","--format=%s");
    const fetchUpstream = async () => { await clear(); await press("Fetch"); await page.getByRole("menuitem",{name:"upstream",exact:true}).click(); await says("upstream의 브랜치를 새로 읽었습니다"); };

    await t.also("the rule for commit messages is read and allowed",async () => {
        await op.getByText("확인 필요").waitFor(); await press("내용 보기…"); await dialog.getByText("feat|fix",{exact:false}).waitFor(); await shot("rule"); await press("허용",dialog); await op.getByText("확인 필요").waitFor({state:"hidden"});
    });
    await t.also("an old commit whose contents this clone does not have: the page names the command that gets them",async () => {
        await commitLine("docs: 옛글 고침").click(); await panel.locator(".git-chosen [role=option]",{hasText:"옛글.md"}).click(); await says("partial clone"); await shot("old");
        const [command] = /git diff --stat [0-9a-f]+ [0-9a-f]+/.exec(await notice.innerText()), terminal = t.terminal(mine); assert.equal((await terminal.run(command)).code,0); terminal.close();
        await clear(); await panel.locator(".git-chosen [role=option]",{hasText:"옛글.md"}).click(); await panel.locator(".git-code",{hasText:"둘째 글"}).waitFor({timeout:10000}); await shot("old-read"); await clear();
    });
    await t.also("main is brought up to date with the project, and the fork too",async () => {
        const head = theirs("README.md","# 도구\n\n새 소식\n","docs: 소식"); t.git(maker,"tag","v1.0"); t.git(maker,"push","-q",project,"v1.0");
        await fetchUpstream(); await shot("fetched");
        if (!await view.row("upstream/main").count()) await panel.locator(".git-refs .git-group",{hasText:"원격 브랜치"}).click();
        await view.menu("upstream/main","main에 병합"); await says("빨리 감기 (새 커밋 없음)",dialog); await shot("sync"); await agree("병합"); await until(() => git("rev-parse","main") === head,"main is the project's",10000);
        await view.rest(); await press("Push"); await says("포크.git",dialog); await agree("Push"); await until(() => tip(fork,"main") === head,"main of the fork",10000); await shot("synced");
    });
    await t.also("a branch for the change, and a commit that the rule refuses twice",async () => {
        await clear(); await view.menu("main","여기서 새 브랜치"); await dialog.locator("input").first().fill("fix/host"); await dialog.getByText("만든 뒤 전환").click(); await agree("만들기"); await until(() => git("branch","--show-current") === "fix/host","the branch");
        put(mine,"설정.txt","port = 8000\nhost = all\ntimeout = 30\n"); await view.changes(); await view.file("설정.txt").waitFor(); await press("모두 스테이징"); await message.fill("호스트 고침"); await press("파일 1개 커밋"); await says("중 하나로 시작해야"); await shot("no-type");
        await clear(); await message.fill("fix: 호스트를 연다"); await press("파일 1개 커밋"); await says("Signed-off-by 줄이 없습니다"); await shot("no-sign"); assert.equal(await message.inputValue(),"fix: 호스트를 연다");
        await clear(); await message.fill("fix: 호스트를 연다" + sign); await press("파일 1개 커밋"); await until(() => subject() === "fix: 호스트를 연다","the commit",10000);
    });
    await t.also("the branch goes to the fork, not to the project",async () => {
        await clear(); await press("Push"); await dialog.waitFor(); await delay(1000); await shot("push"); await agree("Push"); await until(() => tip(fork,"refs/heads/fix/host") === git("rev-parse","HEAD"),"the branch at the fork",10000);
        assert.equal(t.git(project,"branch","--list","fix/host"),"");
    });
    await t.also("a needed file that .gitignore hides",async () => {
        put(mine,"build/규칙.md","필요한 파일\n"); await view.changes(); await delay(1500); assert.equal(await view.file("build/규칙.md").count(),0); await shot("ignored"); t.note("the page does not say that Git ignores a new file");
        const terminal = t.terminal(mine); assert.equal((await terminal.run("git add -f build/규칙.md")).code,0); terminal.close(); await view.file("build/규칙.md").waitFor({timeout:10000});
        await message.fill("docs: 규칙을 넣는다" + sign); await press("파일 1개 커밋"); await until(() => subject() === "docs: 규칙을 넣는다","the commit",10000); await shot("ignored-in");
    });
    await t.also("the rebase onto the project stops, Claude solves it, and the page goes on",async () => {
        theirs("설정.txt","port = 9000\nhost = local\ntimeout = 30\n","fix: 포트"); await fetchUpstream(); await view.menu("upstream/main","fix/host을(를) 이 위로 rebase"); await delay(1000); await shot("rebase"); await agree("Rebase");
        await says("충돌 1개",op); await shot("conflict");
        await t.session(page,"도구","claude"); const log = page.locator(".term").getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"); await field.waitFor(); await field.click(); await page.keyboard.insertText("충돌을 풀어 줘"); await page.keyboard.press("Enter");
        await log.getByRole("button",{name:"허락",exact:true}).click({timeout:20000}); await says("충돌 없음",op); await shot("solved"); await press("계속",op); await agree("계속"); await op.waitFor({state:"hidden",timeout:10000}); await shot("rebased");
        assert.deepEqual([read("설정.txt"),git("log","-3","--format=%s").split("\n")],["port = 9000\nhost = all\ntimeout = 30\n",["docs: 규칙을 넣는다","fix: 호스트를 연다","fix: 포트"]]);
    });
    await t.also("the rewritten branch replaces the one at the fork, only there",async () => {
        const before = tip(project,"main"); await clear(); await press("Push"); await dialog.waitFor(); await delay(700); await shot("force-ways");
        await dialog.locator(".ui-select").first().click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("내 커밋으로 바꾸기",{exact:false}).click(); await press("계속",dialog); await says("이력을 다시 씁니다",dialog); await shot("force"); await agree("Push");
        await until(() => tip(fork,"refs/heads/fix/host") === git("rev-parse","HEAD"),"the new branch at the fork",10000); assert.deepEqual([tip(project,"main"),t.git(project,"branch","--list")],[before,"* main"]);
    });
    await t.also("the two commits are joined under one message on the page",async () => {
        await clear(); await part("기록"); for (const words of ["docs: 규칙을 넣는다","fix: 호스트를 연다"]) { await pick(commitLine(words),"이 커밋 취소"); await delay(800); await shot("take-back"); if (await dialog.count()) await agree("커밋 취소"); await until(() => subject() !== words,"taken back " + words,10000); await clear(); }
        await part("변경"); await message.fill("fix: 호스트를 열고 규칙을 적는다" + sign); await press("파일 2개 커밋"); await until(() => subject() === "fix: 호스트를 열고 규칙을 적는다","the joined commit",10000); assert.equal(git("rev-list","--count","upstream/main..HEAD"),"1"); await shot("joined");
    });
    await t.also("the review asks for a change: the last commit is corrected and sent",async () => {
        put(mine,"설정.txt","port = 9000\nhost = all\ntimeout = 60\n"); await view.file("설정.txt").waitFor(); await press("모두 스테이징"); await panel.getByText("스테이징됨 1").waitFor(); await panel.getByText("마지막 커밋 고치기").first().click(); await until(async () => (await message.inputValue()).includes("Signed-off-by"),"the last message"); await view.rest(); await press("마지막 커밋 고치기");
        await delay(1000); await shot("amend"); if (await dialog.count()) await agree("커밋"); await until(() => git("show","HEAD:설정.txt").includes("60"),"the correction",10000); assert.equal(git("log","-1","--format=%B").trim(),"fix: 호스트를 열고 규칙을 적는다" + sign);
        await clear(); await press("Push"); await dialog.waitFor(); await delay(500); await dialog.locator(".ui-select").first().click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("내 커밋으로 바꾸기",{exact:false}).click(); await press("계속",dialog); await says("이력을 다시 씁니다",dialog); await agree("Push");
        await until(() => tip(fork,"refs/heads/fix/host") === git("rev-parse","HEAD"),"the corrected branch at the fork",10000);
    });
    await t.also("commits are reworded in the terminal, and the page says where that stands",async () => {
        await clear(); const terminal = t.terminal(mine,{env:{GIT_SEQUENCE_EDITOR:"sed -i.bak s/^pick/edit/"}}); await terminal.run("git rebase -i upstream/main"); await says("진행 중",op); await shot("rebase-i");
        await terminal.run("git commit --amend -s -m 'fix: 새 제목'"); await delay(1500); await shot("rebase-i-amended"); await press("계속",op); await delay(1000); await shot("rebase-i-continue"); if (await dialog.count()) await agree("계속"); await op.waitFor({state:"hidden",timeout:10000}); assert.equal(subject(),"fix: 새 제목"); terminal.close();
    });
    await t.also("file modes and line ends that nobody changed",async () => {
        await clear();
        const back = async name => { await view.file(name).click({button:"right"}); await page.getByRole("menuitem",{name:"변경 되돌리기",exact:true}).click(); };
        // Windows knows no such mode.
        if (!windows) { chmodSync(at("실행.sh"),0o755); await view.file("실행.sh").click(); await panel.getByText("모드 100644 → 100755").waitFor({timeout:10000}); await shot("mode"); await back("실행.sh"); await says("실행.sh 파일을 바뀌기 전으로 되돌렸습니다"); assert.equal(git("status","--porcelain"),""); git("stash","drop","-q"); await clear(); }
        const plain = (...args) => git("-c","core.autocrlf=false",...args), text = "가\r\n나\r\n";
        put(mine,"윈도.txt",text); plain("add","윈도.txt"); plain("commit","-qnm","chore: 윈도"); put(mine,".gitattributes",".githooks/* text eol=lf\n윈도.txt text eol=lf\n"); plain("add",".gitattributes"); plain("commit","-qnm","chore: 줄 끝"); put(mine,"윈도.txt",text);
        await view.file("윈도.txt").click(); await delay(500); await shot("line-ends"); await back("윈도.txt"); await says("줄 끝이나 필터 규칙",dialog); await shot("line-ends-back"); assert.equal(await dialog.getByText("줄 끝이나 필터 규칙",{exact:false}).count(),1,"it is said once"); await press("닫기",dialog);
        assert.deepEqual([git("stash","list"),readFileSync(at("윈도.txt"),"utf8")],["",text]); plain("reset","-q","--hard","HEAD~2"); await view.rest();
    });
    await t.also("tags of the project came along, and an own one",async () => {
        await clear(); await part("브랜치"); await panel.locator(".git-refs .git-group",{hasText:"태그"}).click(); await delay(500); await shot("tags");
        await part("기록"); await pick(commitLine("fix: 새 제목"),"여기에 태그"); await dialog.locator("input").first().fill("내-판"); await shot("tag"); await agree("만들기"); await until(() => git("tag").includes("내-판"),"the tag"); await delay(700); await shot("tagged");
        await part("브랜치"); await view.row("내-판").click({button:"right"}); await delay(300); await shot("tag-menu"); await page.keyboard.press("Escape");
    });
    await t.also("a second branch begun at the project in the terminal: it goes to the fork as well",async () => {
        const terminal = t.terminal(mine); await clear(); assert.equal((await terminal.run("git switch -c docs/more upstream/main")).code,0); put(mine,"README.md","# 도구\n\n더\n"); assert.equal((await terminal.run("git commit -qsam 'docs: 더'")).code,0);
        terminal.close(); await panel.locator(".git-branch",{hasText:"docs/more"}).waitFor(); await view.rest(); await press("Push"); await says("다른 upstream/main을(를) 따라갑니다",dialog); await says("원본.git",dialog); await shot("second");
        await dialog.locator(".ui-select").nth(1).click(); await page.locator('.ui-menu[role="listbox"]:popover-open').getByText("origin",{exact:true}).click(); await says("포크.git",dialog); await shot("second-fork"); await agree("Push");
        await until(() => tip(fork,"refs/heads/docs/more") === git("rev-parse","HEAD"),"the second branch at the fork",10000); assert.equal(t.git(project,"branch","--list"),"* main");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude});
