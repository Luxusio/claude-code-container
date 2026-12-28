// C8 (more of C4): ordinary repositories of a team, with husky and lint-staged as npm installs them, other hooks, filters like Git LFS, signatures and a submodule.
import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { delay, task, until, windows } from "./kit.mjs";

const has = (name, ...args) => spawnSync(name,args,{stdio:"ignore",windowsHide:true}).error === undefined;
/** With the network of this computer, which the new user does not have in the variables of the kit. */
const npm = (cwd, ...args) => execFileSync(windows ? "npm.cmd" : "npm",args,{cwd,encoding:"utf8",shell:windows,stdio:["ignore","pipe","pipe"]});
const ticket = `if ! grep -qE '^(SHOP-[0-9]+|Merge) ' "$1"; then
  echo "커밋 메시지는 티켓 번호로 시작해야 합니다. 예: SHOP-12 가격 수정" >&2
  exit 1
fi
`;

await task("C8","팀 저장소의 훅, 서명, LFS, 서브모듈",async t => {
    const put = (root, name, text) => { mkdirSync(dirname(join(root,name)),{recursive:true}); writeFileSync(join(root,name),text); };
    const read = (root, name) => readFileSync(join(root,name),"utf8").replaceAll("\r\n","\n"), program = (root, name, text) => { put(root,name,text); chmodSync(join(root,name),0o755); };
    t.git(t.home,"config","--global","protocol.file.allow","always");

    // A colleague has set the repository up.
    const origin = t.folder("origin.git"), colleague = t.folder("동료");
    t.git(origin,"init","-q","--bare","-b","main");
    t.git(colleague,"init","-q","-b","main");
    put(colleague,"package.json",JSON.stringify({name:"shop",private:true,scripts:{prepare:"husky"},"lint-staged":{"*.js":"prettier --write"}},undefined,2) + "\n");
    put(colleague,".gitignore","node_modules/\nswitched.log\n"); put(colleague,".gitattributes","* text=auto eol=lf\n");
    put(colleague,"src/price.js","export const price = 9000;\n"); put(colleague,"src/cart.js","export const cart = [];\n\nexport const size = () => cart.length;\n");
    npm(colleague,"install","--save-dev","husky@9","lint-staged@16","prettier@3");
    put(colleague,".husky/pre-commit","npx lint-staged\n"); put(colleague,".husky/commit-msg",ticket); put(colleague,".husky/post-checkout",'echo "$3" >> switched.log\n');
    const theirs = (message, ...files) => { t.git(colleague,"add",...files); t.git(colleague,"commit","-q","--no-verify","-m",message); t.git(colleague,"push","-q",origin,"main"); };
    theirs("SHOP-1 처음","-A");
    t.git(t.home,"clone","-q",origin,"가게 shop");
    const shop = join(t.home,"가게 shop"), git = (...args) => t.git(shop,...args), switched = () => existsSync(join(shop,"switched.log")) ? read(shop,"switched.log").trim().split("\n").filter(l => l === "1").length : 0;
    npm(shop,"ci");
    assert.match(git("config","core.hooksPath"),/^\.husky\/_$/);

    const server = await t.serve(shop), {open} = await t.browser(), page = await open(server.url);
    const panel = page.locator('[data-panel="git"]'), sheet = page.locator(".git-sheet"), dialog = page.locator("dialog[open]"), notice = panel.locator(".git-notice"), op = panel.locator(".git-op"), home = page.getByRole("button",{name:"홈",exact:true}).or(page.getByRole("link",{name:"홈",exact:true})).first();
    const button = name => panel.getByRole("button",{name,exact:true}), message = panel.locator(".git-commit textarea"), commit = panel.locator(".git-commit .main");
    const shot = name => t.picture(page,name), row = name => panel.locator(".git-work .git-row",{hasText:name});
    const stage = async name => { await row(name).first().hover(); await row(name).first().getByRole("button",{name:"스테이징",exact:true}).click(); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor(); };
    const save = async text => { await message.fill(text); await commit.click(); };
    const committed = (root, subject, timeout) => until(() => t.git(root,"log","-1","--format=%s") === subject,"the commit " + subject,timeout);
    const free = () => until(() => button("브랜치").isEnabled(),"the panel is free again");
    /** The question is there, once, and names what it is about. */
    const allow = async (picture, ...words) => {
        await op.getByText("확인 필요").waitFor();
        await button("내용 보기…").click(); await dialog.getByRole("button",{name:"허용",exact:true}).waitFor();
        const text = await dialog.innerText(); assert.equal(await dialog.evaluate(d => d.scrollTop),0,"the question begins with its title");
        await shot(picture);
        for (const word of words) assert(text.includes(word),`the question names ${word}:\n${text}`);
        await dialog.getByRole("button",{name:"허용",exact:true}).click();
        await op.getByText("확인 필요").waitFor({state:"hidden"});
    };
    /** The reason is on the screen without scrolling. */
    const inView = async (words, root = notice) => { const found = await root.locator(".ui-output").evaluate((box, words) => {
        const range = document.createRange(), text = box.querySelector("code").firstChild, at = text.data.indexOf(words), {top,bottom} = box.getBoundingClientRect();
        range.setStart(text,at); range.setEnd(text,at + words.length);
        const line = range.getBoundingClientRect();
        return line.top >= top - 1 && line.bottom <= bottom + 1 && box.contains(document.elementFromPoint(line.left + 2,line.top + line.height / 2));
    },words); assert(found,"the reason has to be scrolled to: " + words); };
    const quiet = async () => { await delay(700); assert.equal(await op.getByText("확인 필요").isVisible(),false,"asked again"); assert.equal(await dialog.count(),0,"a dialog is open"); };

    await t.step("husky is asked about once, with the text of the hooks",async () => {
        await t.session(page,"가게 shop","shell");
        await page.locator('[data-tool="git"]').click();
        await button("Git 전체 보기").click();
        put(shop,"src/price.js","export const price   =  9900\n");
        await op.getByText("확인 필요").waitFor(); await shot("ask");
        await allow("ask-text","npx lint-staged","티켓 번호");
    });
    await t.step("a commit without a ticket is refused, readable, and nothing is lost",async () => {
        await stage("price.js"); await save("가격 수정");
        await panel.getByText("커밋 메시지는 티켓 번호로 시작해야 합니다. 예: SHOP-12 가격 수정").waitFor(); await inView("티켓 번호로 시작해야"); await shot("no-ticket");
        assert.equal(await message.inputValue(),"가격 수정"); assert.equal(git("log","-1","--format=%s"),"SHOP-1 처음");
        assert.match(read(shop,"src/price.js"),/9900/); assert.equal(git("stash","list"),"");
    });
    await t.step("the commit holds what prettier made of the file",async () => {
        await save("SHOP-12 가격 수정"); await committed(shop,"SHOP-12 가격 수정"); await free(); await shot("committed");
        assert.equal(git("show","HEAD:src/price.js"),"export const price = 9900;"); assert.equal(read(shop,"src/price.js"),"export const price = 9900;\n");
        assert.equal(git("status","--porcelain"),""); await quiet();
    });
    await t.step("a mistake in the code is refused with its line",async () => {
        put(shop,"src/price.js","export const price = ;\n"); await stage("price.js"); await save("SHOP-13 실수");
        await panel.locator(".git-notice",{hasText:"SyntaxError"}).waitFor(); await inView("SyntaxError"); assert.doesNotMatch(await notice.innerText(),/\x1b/); await shot("syntax");
        assert.equal(read(shop,"src/price.js"),"export const price = ;\n"); assert.equal(git("log","-1","--format=%s"),"SHOP-12 가격 수정");
        put(shop,"src/price.js","export const price = 9900;\n"); git("add","-A"); await message.fill("");
    });
    await t.step("only the staged half of a file goes in, the other half stays",async () => {
        put(shop,"src/cart.js","export const cart = [ ];\n\nexport const size = () => cart.length;\n"); git("add","src/cart.js");
        put(shop,"src/cart.js","export const cart = [ ];\n\nexport const size = () => cart.length;\n\n\n// 나중에\n"); await panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
        put(shop,"src/memo.txt","내 메모\n");
        // Formatted, the staged half is what the last commit has. So this is a new one as well.
        put(shop,"src/new.js","export  const   a=1\n"); git("add","src/new.js"); await panel.locator(".git-group",{hasText:"스테이징됨 2"}).waitFor();
        await save("SHOP-14 새 파일"); await committed(shop,"SHOP-14 새 파일"); await free(); await shot("half");
        assert.equal(git("show","HEAD:src/new.js"),"export const a = 1;"); assert.match(read(shop,"src/cart.js"),/나중에/); assert.doesNotMatch(git("show","HEAD:src/cart.js"),/나중에/);
        assert.equal(read(shop,"src/memo.txt"),"내 메모\n"); assert.equal(git("stash","list"),"");
        await quiet();
    });
    await t.step("another branch: the hook runs once and own changes come along",async () => {
        const before = switched();
        await button("브랜치").click(); await sheet.locator("input").first().fill("SHOP-15-장바구니"); await sheet.getByRole("button",{name:"만들기",exact:true}).click(); await sheet.waitFor({state:"detached"});
        await panel.locator(".git-branch",{hasText:"SHOP-15"}).waitFor(); await free();
        assert.equal(switched(),before + 1); assert.match(read(shop,"src/cart.js"),/나중에/);
        await panel.locator(".git-branch").click(); await page.getByRole("menuitem",{name:"전환: main"}).click();
        // A session works here and there are own changes, so the page says what becomes of them first.
        await sheet.getByText("커밋하지 않은 변경 2개는 그대로 따라갑니다.").waitFor(); await sheet.getByRole("button",{name:"전환",exact:true}).click(); await sheet.waitFor({state:"detached"});
        await panel.locator(".git-branch",{hasText:/^main$/}).waitFor(); await free(); await shot("switched");
        assert.equal(switched(),before + 2); assert.match(read(shop,"src/cart.js"),/나중에/); await quiet();
    });
    await t.step("a pull brings another hook, and only that is asked about",async () => {
        t.git(colleague,"pull","-q",origin,"main");
        put(colleague,".husky/pre-commit","echo 검사를 시작합니다\nsleep 20\nnpx lint-staged\n"); theirs("SHOP-20 느린 검사","-A");
        await button("Pull").click();
        await until(async () => await sheet.isVisible() || await op.getByText("확인 필요").isVisible(),"the pull"); await shot("pull");
        // There is a commit of my own, so Git merges and starts hooks while the new one is there already. It is asked about before anything moves.
        await sheet.getByText("훅을 바꿉니다").waitFor(); await sheet.getByRole("button",{name:"내용 보기…"}).click();
        // It lies above the one of the pull.
        const question = dialog.last(); await question.getByRole("button",{name:"허용",exact:true}).waitFor(); await shot("ask-again");
        assert.match(await question.innerText(),/sleep 20/); assert.doesNotMatch(await question.innerText(),/티켓 번호/); assert.notEqual(git("rev-list","--count","HEAD..origin/main"),"0");
        await question.getByRole("button",{name:"허용",exact:true}).click();
        await sheet.getByRole("button",{name:"적용",exact:true}).click(); await sheet.waitFor({state:"detached"});
        await free(); await shot("pulled"); await quiet();
        assert.equal(git("rev-list","--count","HEAD..origin/main"),"0"); assert.match(read(shop,"src/cart.js"),/나중에/);
    });
    await t.step("a slow hook: the page says so, a second press does nothing, and a closed panel loses nothing",async () => {
        const count = () => Number(git("rev-list","--count","HEAD")), before = count();
        put(shop,"src/new.js","export  const   a=2\n"); await stage("new.js"); await message.fill("SHOP-21 느린 커밋"); await commit.dblclick();
        await delay(1000); await shot("slow-1s"); await delay(10000); await shot("slow-11s");
        assert.equal(await commit.isEnabled(),false);
        await home.click(); await panel.waitFor({state:"hidden"}); await page.goBack(); await panel.waitFor(); await delay(500); await shot("slow-back");
        await committed(shop,"SHOP-21 느린 커밋",30000); await free(); await shot("slow-done");
        assert.equal(count(),before + 1); assert.equal(git("show","HEAD:src/new.js"),"export const a = 2;"); assert.equal(await message.inputValue(),"");
    });
    await t.step("a slow refusal is told with its reason, also to who does something else by then",async () => {
        put(shop,"src/new.js","export const a = 3;\n"); await stage("new.js"); await save("번호 없음"); await delay(1000);
        await home.click(); await panel.waitFor({state:"hidden"});
        const told = page.locator(".ui-notice",{hasText:"커밋하지 못했습니다"}); await told.waitFor({timeout:40000}); await shot("slow-refused");
        await inView("티켓 번호로 시작해야",told); await page.locator(".ui-toast",{has:told}).getByRole("button").last().click(); await told.waitFor({state:"detached"});
        await page.goBack(); await panel.waitFor(); await free(); assert.equal(await message.inputValue(),"번호 없음"); assert.equal(git("log","-1","--format=%s"),"SHOP-21 느린 커밋");
    });

    // Another team: hooks in a folder of its own, large files in Git LFS, signed commits and a shared part as a submodule.
    const lfs = has("git-lfs","version"), signs = has("ssh-keygen","-?"), store = t.folder("design.git"), parts = t.folder("부품",{git:true,files:{"단추.txt":"1\n"}}), there = t.folder("디자이너");
    if (!lfs) t.skip("Git LFS","git-lfs is not installed"); if (!signs) t.skip("signatures","ssh-keygen is not installed");
    t.git(store,"init","-q","--bare","-b","main"); t.git(there,"init","-q","-b","main"); t.git(there,"config","core.hooksPath",".githooks");
    program(there,".githooks/pre-commit",'#!/bin/sh\n# The version goes up with every commit.\nn=$(cat version.txt)\necho $((n + 1)) > version.txt\ngit add version.txt\n');
    put(there,".gitattributes","*.sh eol=lf\n.githooks/* eol=lf\n"); put(there,"version.txt","1\n"); put(there,"logo.psd","a".repeat(5000));
    if (lfs) { t.git(there,"lfs","install"); t.git(there,"lfs","track","*.psd"); }
    t.git(there,"submodule","--quiet","add",parts,"parts"); t.git(there,"remote","add","origin",store); t.git(there,"add","-A"); t.git(there,"commit","-qm","처음"); t.git(there,"push","-q","origin","main");
    t.git(t.home,"clone","-q","--recurse-submodules",store,"디자인"); const design = join(t.home,"디자인"), own = (...args) => t.git(design,...args);
    own("config","core.hooksPath",".githooks");
    if (signs) {
        const key = join(t.home,".ssh/id_ed25519"); mkdirSync(dirname(key)); execFileSync("ssh-keygen",["-q","-t","ed25519","-N","","-f",key]);
        for (const [name,value] of [["gpg.format","ssh"],["user.signingkey",key + ".pub"],["commit.gpgsign","true"],["gpg.ssh.allowedSignersFile",join(t.home,"signers")]]) own("config","--global",name,value);
        writeFileSync(join(t.home,"signers"),"day@example.com " + readFileSync(key + ".pub","utf8"));
    }
    const pointer = root => t.git(root,"show","HEAD:logo.psd");
    await t.step("core.hooksPath: one question, then a signed commit with what the hook has added",async () => {
        await page.evaluate(async path => { await fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}); },design);
        await t.session(page,"디자인","shell"); if (!await panel.isVisible()) await page.locator('[data-tool="git"]').click();
        await panel.locator(".git-place",{hasText:"디자인"}).waitFor(); await allow("ask-design","git add version.txt"); await shot("design");
        put(design,"logo.psd","b".repeat(6000)); await row("logo.psd").waitFor(); await stage("logo.psd"); await save("로고"); await committed(design,"로고"); await free(); await shot("design-committed");
        assert.equal(own("show","HEAD:version.txt"),"3"); assert.equal(own("status","--porcelain"),""); assert.equal(read(design,"logo.psd"),"b".repeat(6000));
        if (lfs) assert.match(pointer(design),/^version https:\/\/git-lfs/);
        if (signs) assert.equal(own("log","-1","--format=%G?"),"G");
        await quiet();
    });
    await t.step("Push takes the large file along",async () => {
        await button("Push").click(); await sheet.getByRole("button",{name:"Push",exact:true}).click(); await sheet.waitFor({state:"detached",timeout:60000}); await shot("design-pushed");
        assert.equal(t.git(store,"rev-parse","main"),own("rev-parse","HEAD")); t.git(there,"pull","-q","origin","main"); assert.equal(read(there,"logo.psd"),"b".repeat(6000));
    });
    await t.step("Pull brings the large file of the colleague, and the submodule waits for its update",async () => {
        put(parts,"단추.txt","2\n"); t.git(parts,"commit","-qam","단추 2"); t.git(join(there,"parts"),"pull","-q","origin","main");
        put(there,"logo.psd","c".repeat(7000)); t.git(there,"add","-A"); t.git(there,"commit","-qm","새 로고와 단추"); t.git(there,"push","-q","origin","main");
        await button("Pull").click(); await until(() => own("log","-1","--format=%s") === "새 로고와 단추" || sheet.count(),"the pull");
        if (await sheet.count()) { await shot("design-pull"); await sheet.getByRole("button",{name:"적용",exact:true}).click(); await sheet.waitFor({state:"detached"}); }
        await committed(design,"새 로고와 단추"); await free(); await shot("design-pulled"); assert.equal(read(design,"logo.psd"),"c".repeat(7000)); await quiet();
        // The own next commit does not take the submodule back.
        put(design,"메모.md","1\n"); await row("메모.md").waitFor(); await stage("메모.md"); await save("메모"); await committed(design,"메모"); await free(); await shot("design-last");
        assert.equal(own("rev-parse","HEAD:parts"),t.git(parts,"rev-parse","HEAD")); if (signs) assert.equal(own("log","-1","--format=%G?"),"G");
    });
    await t.step("a push that a hook stops, and a key that is gone, are told with their reason",async () => {
        const before = t.git(store,"rev-parse","main"), hook = join(design,".githooks/pre-push"), usual = lfs ? read(design,".githooks/pre-push") : "";
        program(design,".githooks/pre-push","#!/bin/sh\necho '금요일에는 올리지 않습니다.' >&2\nexit 1\n"); await allow("ask-push","금요일에는"); await button("Push").click();
        await notice.getByText("금요일에는 올리지 않습니다.").waitFor(); await inView("금요일에는"); await notice.getByText("Push하지 못했습니다").waitFor(); await shot("push-refused"); assert.equal(t.git(store,"rev-parse","main"),before);
        if (usual) put(design,".githooks/pre-push",usual); else rmSync(hook);
        // The same text as before is allowed already.
        await op.getByText("확인 필요").waitFor({state:"hidden"}); await quiet();
        if (!signs) return;
        own("config","--global","user.signingkey",join(t.home,".ssh/none.pub")); put(design,"메모.md","2\n"); await row("메모.md").waitFor(); await stage("메모.md"); await save("서명 없이");
        await notice.getByText("메시지는 그대로 남아 있습니다").waitFor(); await inView("none.pub"); await shot("no-key"); assert.equal(own("log","-1","--format=%s"),"메모"); assert.equal(await message.inputValue(),"서명 없이");
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
