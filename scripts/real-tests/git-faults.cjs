// What goes wrong around the Git panel in the real page of a built server: reads that fail once, late answers, a changed
// project, double clicks, a cancelled fetch, and what the user typed meanwhile. Local Git only.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-faults.cjs [part of a name]
const { offeredBy, pickFrom, valueOf } = require("./pick.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { join } = require("node:path");
const { sandbox } = require("./web-support.cjs");

const refused = "지금은 할 수 없습니다", patience = Number(process.env.WAIT ?? 70000);
const json = (route, body, status) => route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
const fail = route => json(route,{code:"git-failed",kind:"outside",message:"Git did not answer in time."},502);
/** Answers with a failure as long as `broken` is set. */
function breaking() {
    const fault = {broken:true,answer:route => fault.broken ? fail(route) : route.continue()};
    return fault;
}
/** Holds requests back until `go` is called. `answered`: the server has answered by then, and only the page waits. */
function holding(answered = false) {
    const gate = {waiting:0};
    const open = gate.opened = new Promise(done => { gate.go = done; });
    gate.answer = async route => {
        const response = answered ? await route.fetch() : undefined;
        gate.waiting++;
        await open;
        await (response ? route.fulfill({response}) : route.continue()).catch(() => undefined);
    };
    return gate;
}

sandbox(async t => {
    const env = {HOME:t.home,PATH:"/usr/bin:/bin",GIT_CONFIG_NOSYSTEM:"1"};
    writeFileSync(join(t.home,".gitconfig"),"[user]\n\tname = T\n\temail = t@example.org\n[init]\n\tdefaultBranch = main\n");
    const at = cwd => (...args) => execFileSync("git",args,{cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trimEnd();
    const lines = Array.from({length:40},(_,i) => "line " + i);
    function repository(name) {
        const root = t.folder(name), git = at(root), put = (file, text) => writeFileSync(join(root,file),text);
        git("init","-q");
        put("a.txt",lines.join("\n") + "\n");
        put("c.txt","x\ny\nz\n");
        git("add",".");
        git("commit","-qm","first of " + name);
        return {root,git,put};
    }
    const one = repository("one"), two = repository("two"), long = repository("long"), deep = repository("deep"), left = repository("left"), beside = repository("beside");
    const server = await t.serve(one.root);
    for (let i = 1; i <= 150; i++) long.git("commit","-q","--allow-empty","-m",`long ${i}.`);
    // More than two pages of the graph.
    deep.git("switch","-qc","work");
    const all = Array.from({length:450},(_,i) => `commit refs/heads/main\ncommitter T <t@example.org> ${1700000000 + i} +0000\ndata <<END\ndeep ${i + 1}.\nEND\n`
        + (i ? "" : "from refs/heads/main^0\n") + "\n");
    execFileSync("git",["fast-import","--quiet"],{cwd:deep.root,env,input:all.join("")});
    deep.git("switch","-q","main");
    deep.git("branch","-qD","work");
    for (const {root,git} of [left,beside]) for (const name of ["ra","rb"]) {
        git("remote","add",name,t.folder("remotes/" + root.split("/").pop() + "/" + name));
        execFileSync("git",["clone","-q","--bare",root,git("remote","get-url",name)],{env,stdio:"ignore"});
    }
    for (const {root} of [two,long,deep,left]) await server.api("projectOpen",{path:root});
    const {projects} = await server.api("projectList"), id = name => projects.find(p => p.name === name).id;
    await server.api("checkoutConnect",{project:id("left"),path:beside.root});
    const start = name => server.api("sessionStart",{project:id(name),environment:"local",runtime:"shell",client:randomUUID(),
        requestId:randomUUID(),cols:80,rows:24});
    const sessions = {one:await start("one"),again:await start("one"),two:await start("two"),long:await start("long"),deep:await start("deep")};
    const {browser} = await t.browser();

    /** The page with the Git panel of one session. `answers` stands between the page and the server, by request. */
    async function open(answers = {}, first = "s:" + sessions.one.id) {
        const context = await browser.newContext({viewport:{width:1700,height:900}}), sent = [];
        await context.route("**/api",async route => {
            const body = route.request().postDataJSON() ?? {};
            sent.push(body);
            if (answers[body.action]) await answers[body.action](route,body); else await route.continue();
        });
        const page = await t.page(context,server.url), panel = page.locator('[data-panel="git"]');
        page.setDefaultTimeout(patience);
        const choose = async key => {
            // The list on the left has the projects. Their sessions are reached inside of them.
            const own = Object.values(sessions).find(s => "s:" + s.id === key);
            if (own) return void await page.evaluate(to => { location.hash = to; },"#p/" + own.project + "/" + own.id);
            await page.locator(`.tree [data-key="${key}"]`).click();
            await page.waitForFunction(k => document.querySelector(".tree [aria-current]")?.dataset.key === k,key);
        };
        const show = session => choose("s:" + session.id);
        const tab = async name => {
            const found = panel.locator(".git-tabs").getByRole("tab",{name,exact:true});
            if (await found.isVisible()) await found.click();
        };
        await choose(first);
        // The terminal takes the focus once it is there. After the Git panel was opened, that would bring the session to the front of a narrow window.
        if (first.startsWith("s:")) await page.waitForFunction(() => document.activeElement?.closest('[data-panel="session"]'));
        await page.locator('[data-tool="git"]').click();
        await panel.locator(".git-bar").waitFor();
        return {context,page,panel,sent,choose,show,tab,sheet:page.locator(".git-sheet"),notice:panel.locator(".git-notice"),
            button:name => panel.getByRole("button",{name,exact:true}),
            row:name => panel.locator(".git-work .git-row",{hasText:name}),
            subject:name => panel.locator(".git-graph .subject",{hasText:name}),
            count:action => sent.filter(b => b.action === action).length};
    }

    /** The other folder is offered as soon as its state is known. */
    async function pickBeside(v) {
        const folder = v.panel.locator(".git-bar .ui-select").first();
        const label = await t.until(async () => (await offeredBy(folder)).find(name => name.includes("beside —")),"the other folder");
        await pickFrom(folder,{label});
    }

    /** The line of this commit is selected and can be seen. */
    async function inView(v, subject, name) {
        const list = v.panel.locator(".git-graph"), selected = list.locator('[aria-selected="true"]',{hasText:subject});
        await selected.waitFor({timeout:5000}).catch(() => assert.fail(name + ": no selected line of " + subject));
        await t.delay(200);
        const [line,box] = [await selected.boundingBox(),await list.boundingBox()];
        // The height of the list is no whole number of pixels, but its scroll position is.
        assert(line.y > box.y - 1 && line.y + line.height < box.y + box.height + 1,name + ": in view");
    }

    const steps = {
        async "conflict: selecting the same file again keeps the edit"() {
            const {git,put} = one;
            git("switch","-qc","side");
            put("c.txt","x\nSIDE\nz\n");
            git("commit","-qam","side");
            git("switch","-q","main");
            put("c.txt","x\nMAIN\nz\n");
            git("commit","-qam","main side");
            assert.throws(() => git("merge","side"));
            const answers = {}, v = await open(answers), field = v.panel.locator(".git-conflict textarea");
            const note = v.panel.locator(".git-diff .note"), read = () => t.until(async () => await note.textContent() !== "읽는 중…","read",patience);
            await v.row("c.txt").click();
            await field.fill("x\nby hand\nz\n");
            await v.row("c.txt").click();
            await t.until(() => v.count("gitConflict") >= 2,"read again");
            await read();
            assert.equal(await valueOf(field),"x\nby hand\nz\n");
            // The same while the answer is on its way and the user goes on typing.
            const gate = holding();
            answers.gitConflict = gate.answer;
            await v.panel.locator(".git-work .git-list").press("Enter");
            await t.until(() => gate.waiting,"held");
            await field.fill("x\nby hand, longer\nz\n");
            gate.go();
            await read();
            assert.equal(await valueOf(field),"x\nby hand, longer\nz\n");
            // Changed meanwhile: not put in by itself, but offered.
            put("c.txt","x\n<<<<<<< HEAD\nMAIN\n=======\nOTHER\n>>>>>>> side\nz\n");
            await v.notice.getByText("다른 곳에서 바뀌었습니다").waitFor();
            await v.row("c.txt").click();
            await v.panel.locator(".git-returned pre",{hasText:"by hand, longer"}).waitFor();
            // An edit that waits for its file does not speak for another one.
            await field.fill("again\n");
            put("a.txt","top 1\n" + lines.join("\n") + "\n");
            await v.row("a.txt").click();
            await v.panel.locator(".git-code .plus",{hasText:"top 1"}).first().waitFor();
            put("a.txt","top 2\n" + lines.join("\n") + "\n");
            await v.panel.locator(".git-code .plus",{hasText:"top 2"}).first().waitFor();
            git("merge","--abort");
            git("reset","-q","--hard");
        },
        async "a failed list of folders can be read again"() {
            const fault = breaking(), v = await open({gitRepositories:fault.answer}), again = v.notice.getByRole("button",{name:"다시 시도"});
            await again.waitFor();
            await t.delay(1000);
            const before = v.count("gitRepositories");
            await again.click();
            await t.until(() => v.count("gitRepositories") > before,"asked again");
            // A busy button does not take a second press.
            await t.until(async () => await again.getAttribute("aria-busy") !== "true","answered");
            fault.broken = false;
            await again.click();
            await v.panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
            await v.notice.waitFor({state:"hidden"});
        },
        async "failed branches are read again, and their notice stays until then"() {
            const fault = breaking(), v = await open({gitReferences:fault.answer});
            await v.notice.getByRole("button",{name:"다시 시도"}).waitFor();
            const before = v.count("gitStatus");
            await t.until(() => v.count("gitStatus") > before + 1,"later states",patience);
            assert(await v.notice.isVisible(),"another answer does not remove it");
            fault.broken = false;
            await v.tab("브랜치");
            await v.panel.locator(".git-refs .git-row",{hasText:"main"}).first().waitFor();
            await v.notice.waitFor({state:"hidden"});
            assert.notEqual(await v.button("Push").getAttribute("aria-description"),"브랜치를 아직 읽지 못했습니다.");
        },
        async "a failed history, commit and list of moves can be read again"() {
            const fault = breaking(), answers = {gitGraph:fault.answer}, v = await open(answers);
            const again = v.notice.getByRole("button",{name:"다시 시도"});
            await again.waitFor();
            fault.broken = false;
            await again.click();
            await v.tab("기록");
            await v.subject("first of one").waitFor();
            await v.notice.waitFor({state:"hidden"});
            const detail = breaking();
            answers.gitCommitDetail = detail.answer;
            await v.subject("first of one").click();
            await again.waitFor();
            detail.broken = false;
            await again.click();
            await v.panel.locator(".git-detail",{hasText:"first of one"}).waitFor();
            await v.notice.waitFor({state:"hidden"});
            const moves = breaking();
            answers.gitReflog = moves.answer;
            await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
            await again.waitFor();
            moves.broken = false;
            await again.click();
            await v.panel.locator(".git-card",{hasText:"first of one"}).first().waitFor();
        },
        async "the answer for one commit does not take the place of a comparison"() {
            const {git} = one, gate = holding(), answers = {gitCommitDetail:gate.answer};
            git("commit","-q","--allow-empty","-m","second of one");
            const v = await open(answers);
            await v.tab("기록");
            await v.subject("second of one").click();
            await t.until(() => gate.waiting,"held");
            await v.subject("first of one").click({modifiers:["ControlOrMeta"]});
            const title = v.panel.locator(".git-chosen .git-head strong",{hasText:"비교"});
            await title.waitFor();
            const answer = v.page.waitForResponse(r => r.request().postDataJSON()?.action === "gitCommitDetail");
            gate.go();
            await answer;
            await t.delay(500);
            assert(await title.isVisible());
        },
        async "what was cut off by hiding the panel is read when it is shown"() {
            const graph = holding(), refs = holding(), answers = {gitGraph:graph.answer,gitReferences:refs.answer}, v = await open(answers);
            await t.until(() => graph.waiting && refs.waiting,"both on their way");
            await t.hidden(v.page,true);
            await t.delay(300);
            delete answers.gitGraph;
            delete answers.gitReferences;
            graph.go();
            refs.go();
            await t.hidden(v.page,false);
            await v.tab("기록");
            await v.subject("first of one").waitFor({timeout:15000});
            await t.until(async () => await v.button("Push").getAttribute("aria-description") !== "브랜치를 아직 읽지 못했습니다.","branches");
        },
        async "a file, a commit and the rows of the history that were cut off are read when the panel is shown"() {
            const {git,put} = one, answers = {}, v = await open(answers);
            git("commit","-q","--allow-empty","-m","cut off");
            put("a.txt","cut off\n" + lines.join("\n") + "\n");
            /** Hides the panel while `action` is on its way. Afterwards nothing is held any more. */
            const cut = async (action, begin, only = () => true) => {
                const gate = holding();
                answers[action] = (route, body) => only(body) ? gate.answer(route) : route.continue();
                await begin();
                await t.until(() => gate.waiting,action + " on its way");
                await t.hidden(v.page,true);
                await t.delay(300);
                delete answers[action];
                gate.go();
                await t.hidden(v.page,false);
            };
            await cut("gitDiff",() => v.row("a.txt").click());
            await v.panel.locator(".git-code .plus",{hasText:"cut off"}).first().waitFor({timeout:15000});
            await v.tab("기록");
            await v.subject("cut off").waitFor();
            await cut("gitCommitDetail",() => v.subject("cut off").click());
            await v.panel.locator(".git-detail",{hasText:"cut off"}).waitFor({timeout:15000});
            await v.panel.getByRole("button",{name:"커밋 상세 닫기"}).click();
            // A page of the graph, not the request that opens it.
            await cut("gitGraph",() => v.button("현재 브랜치만").click(),body => !!body.graph);
            await v.subject("cut off").waitFor({timeout:15000});
            // What nobody waits for any more is not read again.
            const before = v.count("gitCommitDetail");
            await cut("gitCommitDetail",async () => {
                await v.subject("cut off").click();
                await t.until(() => v.count("gitCommitDetail") > before,"asked");
                await v.panel.locator(".git-graph .changes").click();
            });
            await t.delay(4000);
            assert.equal(v.count("gitCommitDetail"),before + 1);
            git("reset","-q","--hard");
        },
        async "trying again repeats the last reading, not an earlier one"() {
            const {git} = one, fault = breaking(), answers = {gitCommitDetail:fault.answer};
            for (const name of ["earlier pick","later pick"]) git("commit","-q","--allow-empty","-m",name);
            const later = git("rev-parse","HEAD"), v = await open(answers), again = v.notice.getByRole("button",{name:"다시 시도"});
            const answered = async (action, begin) => {
                const answer = v.page.waitForResponse(r => r.request().postDataJSON()?.action === action);
                await begin();
                await answer;
                await t.delay(200);
            };
            await v.tab("기록");
            await answered("gitCommitDetail",() => v.subject("earlier pick").click());
            await again.waitFor();
            await answered("gitCommitDetail",() => v.subject("later pick").click());
            fault.broken = false;
            await again.click();
            await v.panel.locator(".git-detail",{hasText:"later pick"}).waitFor({timeout:5000});
            assert.equal(v.sent.filter(b => b.action === "gitCommitDetail").at(-1).commit,later);
            await v.notice.waitFor({state:"hidden"});
            // While the later one is still on its way, nothing offers the earlier one.
            fault.broken = true;
            await answered("gitCommitDetail",() => v.subject("earlier pick").click());
            await again.waitFor();
            const gate = holding();
            answers.gitCommitDetail = gate.answer;
            await v.subject("later pick").click();
            await t.until(() => gate.waiting,"held");
            await v.notice.waitFor({state:"hidden",timeout:2000});
            gate.go();
            await v.panel.locator(".git-detail",{hasText:"later pick"}).waitFor();
            const search = breaking(), field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
            answers.gitSearch = search.answer;
            for (const words of ["earlier pick","later pick"]) {
                await field.fill(words);
                await answered("gitSearch",() => field.press("Enter"));
                await again.waitFor();
            }
            search.broken = false;
            await answered("gitSearch",() => again.click());
            assert.equal(v.sent.filter(b => b.action === "gitSearch").at(-1).words,"later pick");
        },
        async "a commit on no branch is shown although hiding the panel cut off the history"() {
            const {git} = one;
            git("switch","-qc","short-lived");
            git("commit","-q","--allow-empty","-m","lost one");
            git("switch","-q","main");
            git("branch","-qD","short-lived");
            // With and without a change of the branches while nobody looks.
            for (const moved of [false,true]) {
                const answers = {}, v = await open(answers), gate = holding();
                const card = v.panel.locator(".git-card",{hasText:"lost one"}).first(), modes = v.panel.locator(".git-modes");
                await v.tab("기록");
                await v.subject("first of one").waitFor();
                await modes.getByRole("tab",{name:"복구"}).click();
                await card.waitFor();
                answers.gitGraph = gate.answer;
                await card.getByRole("button",{name:"내용 보기"}).click();
                await t.until(() => gate.waiting,"held");
                await t.hidden(v.page,true);
                await t.delay(300);
                if (moved) git("branch","made-meanwhile");
                delete answers.gitGraph;
                gate.go();
                await t.hidden(v.page,false);
                await v.panel.locator(".git-detail",{hasText:"lost one"}).waitFor({timeout:15000});
                await v.notice.getByText("이 커밋은 어느 브랜치에도 없어").waitFor({timeout:5000});
                await v.context.close();
            }
            git("branch","-qD","made-meanwhile");
        },
        async "a commit that is being looked up gives way to what the user does next"() {
            const {git} = one;
            for (const name of ["looked up","picked instead"]) git("commit","-q","--allow-empty","-m",name);
            for (const next of ["pick","pick after hiding","comparison","changes"]) {
                const answers = {}, v = await open(answers), graph = holding(), state = holding(), wanted = holding();
                const card = v.panel.locator(".git-card",{hasText:"looked up"}).first(), detail = v.panel.locator(".git-detail");
                const compared = v.panel.locator(".git-chosen .git-head strong",{hasText:"비교"});
                await v.tab("기록");
                await v.subject("picked instead").waitFor();
                await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
                await card.waitFor();
                answers.gitGraph = graph.answer;
                answers.gitCommitDetail = wanted.answer;
                await card.getByRole("button",{name:"내용 보기"}).click();
                await t.until(() => graph.waiting && wanted.waiting,"held");
                delete answers.gitCommitDetail;
                if (next === "pick after hiding") {
                    answers.gitStatus = state.answer;
                    await t.hidden(v.page,true);
                    await t.delay(300);
                    delete answers.gitGraph;
                    await t.hidden(v.page,false);
                    await t.until(() => state.waiting,"state on its way");
                }
                if (next === "changes") {
                    await v.tab("변경");
                    await v.panel.locator(".git-commit textarea").focus();
                } else if (next === "comparison") {
                    await v.subject("picked instead").click({modifiers:["ControlOrMeta"]});
                    await compared.waitFor();
                } else {
                    await v.subject("picked instead").click();
                    await detail.getByText("picked instead").waitFor();
                }
                const before = v.count("gitCommitDetail"), read = v.page.waitForResponse(r => r.request().postDataJSON()?.action === "gitGraph");
                delete answers.gitGraph;
                delete answers.gitStatus;
                graph.go();
                wanted.go();
                state.go();
                await read;
                await t.delay(1500);
                assert.equal(v.count("gitCommitDetail"),before,next);
                if (next === "comparison") assert(await compared.isVisible(),next);
                else if (next !== "changes") {
                    assert(await detail.getByText("picked instead").isVisible(),next);
                    const line = v.panel.locator('.git-graph [aria-selected="true"]');
                    assert.match(await line.textContent(),/picked instead/,next);
                }
                await v.context.close();
            }
        },
        async "a commit on no branch keeps its details and its explanation when the branches change meanwhile"() {
            const {git} = one;
            git("switch","-qc","short-lived");
            git("commit","-q","--allow-empty","-m","on no branch");
            git("switch","-q","main");
            git("branch","-qD","short-lived");
            const begin = async held => {
                const answers = {}, v = await open(answers), gate = holding();
                await v.tab("기록");
                await v.subject("first of one").waitFor();
                await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
                answers[held] = gate.answer;
                await v.panel.locator(".git-card",{hasText:"on no branch"}).first().getByRole("button",{name:"내용 보기"}).click();
                await t.until(() => gate.waiting,"held");
                return {v,answers,gate,detail:v.panel.locator(".git-detail",{hasText:"on no branch"}),
                    explained:v.notice.getByText("이 커밋은 어느 브랜치에도 없어")};
            };
            const looked = await begin("gitGraph"), states = looked.v.count("gitStatus");
            git("branch","made-meanwhile");
            await t.until(() => looked.v.count("gitStatus") >= states + 2,"later states",patience);
            looked.gate.go();
            await looked.detail.waitFor({timeout:15000});
            await looked.explained.waitFor({timeout:5000});
            await looked.v.context.close();
            // Only the details are cut off, and they come back later than the new graph.
            const cut = await begin("gitCommitDetail"), {v,answers} = cut, late = holding();
            await cut.explained.waitFor();
            await t.hidden(v.page,true);
            await t.delay(300);
            git("branch","another-one");
            answers.gitCommitDetail = late.answer;
            cut.gate.go();
            const read = v.page.waitForResponse(r => r.request().postDataJSON()?.action === "gitGraph");
            await t.hidden(v.page,false);
            await read;
            await t.until(() => late.waiting,"asked for the details again");
            await t.delay(500);
            late.go();
            await cut.detail.waitFor({timeout:5000});
            git("branch","-qD","made-meanwhile","another-one");
        },
        async "the notice of a failed reading goes when the user leaves what it was for"() {
            const search = breaking(), last = breaking(), answers = {gitSearch:search.answer}, v = await open(answers);
            const again = v.notice.getByRole("button",{name:"다시 시도"}), field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
            const gone = () => v.notice.waitFor({state:"hidden",timeout:2000});
            const mode = name => v.panel.locator(".git-modes").getByRole("tab",{name}).click();
            const leave = {
                changes:() => v.panel.locator(".git-graph .changes").click(),
                recovery:() => mode("복구"),
            };
            for (const [name,go] of Object.entries(leave)) {
                await v.tab("기록");
                await mode("그래프");
                await v.subject("first of one").waitFor();
                await field.fill("first of");
                await field.press("Enter");
                await again.waitFor();
                await go();
                await gone().catch(() => assert.fail("search, left for " + name));
            }
            answers.gitCommitDetail = last.answer;
            const amend = v.panel.getByRole("checkbox",{name:"마지막 커밋 고치기"}), message = v.panel.locator(".git-commit textarea");
            await v.tab("변경");
            await amend.check();
            await again.waitFor();
            await message.fill("own text");
            await gone().catch(() => assert.fail("own text"));
            await message.fill("");
            await amend.uncheck();
            await amend.check();
            await again.waitFor();
            await amend.uncheck();
            await gone().catch(() => assert.fail("not amended any more"));
            // Still wanted, it is read again.
            await amend.check();
            await again.waitFor();
            last.broken = false;
            await again.click();
            await gone();
            assert.equal(await valueOf(message),one.git("log","-1","--format=%s"));
        },
        async "another parent of the shown merge ends the search for a commit, and is read"() {
            const {git} = one;
            git("commit","-q","--allow-empty","-m","target of the search");
            git("switch","-qc","joined");
            git("commit","-q","--allow-empty","-m","on the other side");
            git("switch","-q","main");
            git("merge","-q","--no-ff","-m","the merge","joined");
            const parent = git("rev-parse","HEAD^2"), answers = {}, v = await open(answers), graph = holding(), wanted = holding();
            const line = v.panel.locator('.git-graph [aria-selected="true"]'), select = v.panel.getByLabel("비교할 부모");
            await v.tab("기록");
            await v.subject("the merge").click();
            await select.waitFor();
            answers.gitGraph = graph.answer;
            answers.gitCommitDetail = (route, body) => body.parent ? route.continue() : wanted.answer(route);
            const field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
            await field.fill("target of the search");
            await field.press("Enter");
            await t.until(() => graph.waiting && wanted.waiting,"held");
            await pickFrom(select,parent);
            await t.until(async () => await valueOf(select) === parent,"the other parent",10000);
            graph.go();
            wanted.go();
            await t.delay(1500);
            assert(await v.panel.locator(".git-detail").getByText("the merge").isVisible());
            assert.equal(await valueOf(select),parent);
            await t.until(async () => /the merge/.test(await line.textContent()),"its line is selected",5000);
            git("branch","-qD","joined");
        },
        async "a history that failed while a commit was looked up is read again on request"() {
            const answers = {}, v = await open(answers), graph = breaking(), state = holding();
            await v.tab("기록");
            await v.subject("first of one").waitFor();
            await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
            const card = v.panel.locator(".git-card",{hasText:"first of one"}).first(), again = v.notice.getByRole("button",{name:"다시 시도"});
            await card.waitFor();
            // No look at the state does it instead.
            answers.gitStatus = state.answer;
            await t.until(() => state.waiting,"state held",patience);
            answers.gitGraph = graph.answer;
            await card.getByRole("button",{name:"내용 보기"}).click();
            await v.panel.locator(".git-detail",{hasText:"first of one"}).waitFor();
            await again.waitFor();
            graph.broken = false;
            const before = v.count("gitGraph");
            await again.click();
            await t.until(() => v.count("gitGraph") > before,"read again",5000);
            await v.notice.waitFor({state:"hidden"});
            state.go();
        },
        async "what the user turns to while a search runs takes its place"() {
            const {git,put} = one;
            for (const name of ["word one","word two","only match"]) git("commit","-q","--allow-empty","-m",name);
            put("d.txt","line of the file\n");
            git("add","d.txt");
            git("commit","-qm","turned to");
            const cases = ["only match","word"].flatMap(words => ["commit","moves","file"].map(next => [words,next,"gitSearch"]));
            // The search has found the commit, and its details are on their way.
            for (const [words,next,held] of [...cases,["only match","file","gitCommitDetail"]]) {
                const answers = {}, v = await open(answers), search = holding();
                await v.tab("기록");
                await v.subject("turned to").waitFor();
                const field = v.panel.getByRole("searchbox",{name:"커밋 찾기"}), detail = v.panel.locator(".git-detail");
                const added = v.panel.locator(".git-code .plus",{hasText:"line of the file"}).first(), name = [words,next,held].join(", ");
                if (next === "file") {
                    await v.subject("turned to").click();
                    await detail.getByText("turned to").waitFor();
                }
                answers[held] = search.answer;
                await field.fill(words);
                await field.press("Enter");
                await t.until(() => search.waiting,"held");
                if (next === "commit") {
                    await v.subject("turned to").click();
                    await detail.getByText("turned to").waitFor();
                } else if (next === "file") {
                    await v.panel.locator(".git-chosen .git-row",{hasText:"d.txt"}).click();
                    await added.waitFor();
                } else await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
                const before = v.count("gitCommitDetail"), read = v.page.waitForResponse(r => r.request().postDataJSON()?.action === held);
                search.go();
                await read;
                await t.delay(1000);
                assert.equal(v.count("gitCommitDetail"),before,name);
                assert.equal(await v.page.getByRole("menuitem").count(),0,name);
                if (next === "file") {
                    assert(await added.isVisible(),name);
                    // A narrow panel shows the lines in place of the details.
                    assert.equal(await detail.getByText("turned to").count(),1,name);
                    assert.match(await v.panel.locator('.git-graph [aria-selected="true"]').textContent(),/turned to/,name);
                }
                await v.context.close();
            }
        },
        async "the history says that it is being read, until it is there or failed"() {
            const gate = holding(), fault = breaking();
            for (const [held,go] of [["gitGraph",gate],["gitGraph",fault]]) {
                const v = await open({[held]:go.answer}), waiting = v.panel.getByText("커밋 기록을 읽는 중");
                await v.tab("기록");
                if (go === gate) {
                    await waiting.waitFor();
                    gate.go();
                    await v.subject("first of one").waitFor();
                } else await v.notice.getByRole("button",{name:"다시 시도"}).waitFor();
                await waiting.waitFor({state:"hidden",timeout:5000});
                await v.context.close();
            }
        },
        async "the history says that it is being read, also after the panel was hidden meanwhile"() {
            const hide = (v, hidden) => v.page.evaluate(value => {
                Object.defineProperty(document,"hidden",{configurable:true,value});
                document.dispatchEvent(new Event("visibilitychange"));
            },hidden);
            for (const held of ["gitGraph","gitStatus","gitRepositories"]) {
                const first = holding(), state = holding(), answers = {[held]:first.answer}, v = await open(answers);
                const waiting = v.panel.getByText("커밋 기록을 읽는 중");
                await v.tab("기록");
                await t.until(() => first.waiting,"held");
                await waiting.waitFor();
                await hide(v,true);
                await t.delay(300);
                delete answers[held];
                answers.gitStatus = state.answer;
                await hide(v,false);
                await t.until(() => state.waiting,"state held",patience);
                assert(await waiting.isVisible(),held);
                state.go();
                first.go();
                await v.subject("first of one").waitFor();
                await waiting.waitFor({state:"hidden",timeout:5000});
                await v.context.close();
            }
            // A state that cannot be read ends it.
            const graph = holding(), answers = {gitGraph:graph.answer}, v = await open(answers), waiting = v.panel.getByText("커밋 기록을 읽는 중");
            await v.tab("기록");
            await t.until(() => graph.waiting,"held");
            answers.gitStatus = fail;
            await hide(v,true);
            await hide(v,false);
            await v.notice.getByRole("button",{name:"다시 시도"}).waitFor();
            await waiting.waitFor({state:"hidden",timeout:5000});
            graph.go();
        },
        async "a failed look at the state does not hide that the history is being read"() {
            const gate = holding(), fault = breaking(), answers = {gitGraph:gate.answer}, v = await open(answers);
            const waiting = v.panel.getByText("커밋 기록을 읽는 중");
            await v.tab("기록");
            await t.until(() => gate.waiting,"held");
            await waiting.waitFor();
            // The state is read again when the pointer comes back to the panel.
            answers.gitStatus = fault.answer;
            await v.page.mouse.move(5,5);
            await v.panel.locator(".git-bar").hover();
            const again = v.notice.getByRole("button",{name:"다시 시도"});
            await again.waitFor();
            assert(await waiting.isVisible(),"after the failure");
            fault.broken = false;
            // The panel looks again by itself as well. If it was faster, the button is gone, and so must be the message.
            await again.click({timeout:10000}).catch(async error => { if (await v.notice.isVisible()) throw error; });
            await v.notice.waitFor({state:"hidden"});
            assert(await waiting.isVisible(),"after the next state");
            gate.go();
            await v.subject("first of one").waitFor();
            await waiting.waitFor({state:"hidden",timeout:5000});
        },
        async "the lines in view stay in their place when the branches change"() {
            const {git} = long;
            for (const next of ["left while it was read","failed and left","compared","scrolled meanwhile"]) {
                const answers = {}, v = await open(answers,"s:" + sessions.long.id), details = holding(), graph = holding();
                const list = v.panel.locator(".git-graph"), height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight);
                const scroll = top => list.evaluate((e, to) => { e.scrollTop = to; },top);
                const detail = v.panel.locator(".git-detail"), newest = git("log","-1","--format=%s"), line = v.subject("long 45.");
                // In one step, because the lines are drawn again at any time.
                const place = () => list.evaluate(e => {
                    const drawn = [...e.querySelectorAll(".subject")].find(s => s.textContent === "long 45.");
                    return drawn ? drawn.getBoundingClientRect().y : "not in view";
                });
                await v.tab("기록");
                await v.subject(newest).click();
                await detail.getByText(newest).waitFor();
                await scroll(2800);
                await line.waitFor();
                if (next === "compared") {
                    await line.click({modifiers:["ControlOrMeta"]});
                    await v.panel.locator(".git-chosen .git-head strong",{hasText:"비교"}).waitFor();
                } else if (next === "scrolled meanwhile") {
                    await scroll(0);
                    answers.gitGraph = graph.answer;
                } else {
                    answers.gitCommitDetail = next === "failed and left" ? fail : details.answer;
                    await line.click();
                    if (next === "failed and left") await v.notice.getByRole("button",{name:"다시 시도"}).waitFor();
                    else await t.until(() => details.waiting,"held");
                    await v.tab("변경");
                    await v.panel.locator(".git-commit textarea").focus();
                    await v.tab("기록");
                }
                const total = await height();
                let before = next === "scrolled meanwhile" ? undefined : await place();
                git("commit","-q","--allow-empty","-m","made meanwhile, " + next);
                if (next === "scrolled meanwhile") {
                    await t.until(() => graph.waiting,"held",patience);
                    await scroll(2800);
                    await line.waitFor();
                    before = await place();
                    graph.go();
                }
                assert.equal(typeof before,"number",next);
                await t.until(async () => await height() > total,"the new history",patience);
                await t.delay(700);
                assert.equal(await place(),before,next);
                details.go();
                await v.context.close();
            }
        },
        async "a commit that was found is gone to, also when its file is opened before the history is there"() {
            const {git,put} = long;
            put("lost.txt","lost\n");
            git("add","lost.txt");
            git("commit","-qm","on no branch");
            git("reset","-q","--hard","HEAD^");
            for (const [subject,file] of [["first of long","a.txt"],["on no branch","lost.txt"]]) {
                const answers = {}, v = await open(answers,"s:" + sessions.long.id), graph = holding();
                const selected = v.panel.locator('.git-graph [aria-selected="true"]'), away = v.notice.getByText("어느 브랜치에도 없어");
                await v.tab("기록");
                await v.subject("long 150.").waitFor();
                answers.gitGraph = graph.answer;
                if (file === "a.txt") {
                    const field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
                    await field.fill(subject);
                    await field.press("Enter");
                } else {
                    await v.panel.locator(".git-modes").getByRole("tab",{name:"복구"}).click();
                    await v.panel.locator(".git-card",{hasText:subject}).first().getByRole("button",{name:"내용 보기"}).click();
                }
                await v.panel.locator(".git-detail").getByText(subject).waitFor();
                await t.until(() => graph.waiting,"held");
                await v.panel.locator(".git-chosen .git-row",{hasText:file}).click();
                await v.panel.locator(".git-code .plus").first().waitFor();
                graph.go();
                if (file === "a.txt") {
                    await t.until(async () => await selected.count() && (await selected.textContent()).includes(subject),"its line",5000);
                    const [line,list] = [await selected.boundingBox(),await v.panel.locator(".git-graph").boundingBox()];
                    // The height of the list is no whole number of pixels, but its scroll position is.
                    assert(line.y > list.y - 1 && line.y + line.height < list.y + list.height + 1,"in view");
                } else await away.waitFor({timeout:5000});
                await v.context.close();
            }
        },
        async "the keys go on from the selected commit"() {
            const {git} = long, current = v => v.panel.locator(".git-graph").evaluate(e =>
                document.getElementById(e.getAttribute("aria-activedescendant"))?.querySelector(".subject").textContent);
            const selects = (v, subject) => t.until(async () => await v.panel.locator('.git-graph [aria-selected="true"] .subject')
                .allTextContents().then(all => all.join() === subject),subject + " is selected",5000);
            {
                // Chosen while the history was read again.
                const answers = {}, v = await open(answers,"s:" + sessions.long.id), graph = holding(), list = v.panel.locator(".git-graph");
                await v.tab("기록");
                await v.subject("long 150.").click();
                await v.panel.locator(".git-detail").getByText("long 150.").waitFor();
                await list.evaluate(e => { e.scrollTop = 2800; });
                await v.subject("long 45.").waitFor();
                const height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight), total = await height();
                answers.gitGraph = graph.answer;
                git("commit","-q","--allow-empty","-m","made before a choice");
                await t.until(() => graph.waiting,"held",patience);
                await v.subject("long 45.").click();
                await v.panel.locator(".git-detail").getByText("long 45.").waitFor();
                const {y} = await v.subject("long 45.").boundingBox();
                graph.go();
                await t.until(async () => await height() > total,"the new history",patience);
                await selects(v,"long 45.");
                assert.equal(await current(v),"long 45.");
                assert.equal((await v.subject("long 45.").boundingBox()).y,y);
                await list.press("ArrowDown");
                await selects(v,"long 44.");
                await v.context.close();
            }
            // Back to the shown commit, while another one was still being read.
            const answers = {}, v = await open(answers,"s:" + sessions.long.id), details = holding(), list = v.panel.locator(".git-graph");
            await v.tab("기록");
            await v.subject("long 150.").waitFor();
            await list.press("End");
            await v.panel.locator(".git-detail").getByText("first of long").waitFor();
            answers.gitCommitDetail = details.answer;
            await v.subject("long 5.").click();
            await t.until(() => details.waiting,"held");
            await v.panel.locator(".git-chosen .git-row",{hasText:"a.txt"}).click();
            await selects(v,"first of long");
            assert.equal(await current(v),"first of long");
            await list.press("ArrowUp");
            await selects(v,"long 1.");
            details.go();
        },
        async "a new history is drawn while the user moves on"() {
            const {git} = deep, answers = {}, v = await open(answers,"s:" + sessions.deep.id), list = v.panel.locator(".git-graph");
            await v.tab("기록");
            await v.subject("deep 450.").click();
            const height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight), total = await height(), before = v.sent.length;
            const whole = () => v.sent.slice(before).filter(b => b.action === "gitGraph" && !b.graph).length;
            answers.gitGraph = async route => {
                await t.delay(1500);
                await route.continue();
            };
            git("commit","-q","--allow-empty","-m","made while moving");
            let drawn = 0;
            for (let move = 1; move <= 20; move++) {
                await list.press("ArrowDown");
                await t.delay(600);
                if (!drawn && await height() > total) drawn = move;
            }
            assert(drawn > 0 && drawn < 15,"drawn after move " + drawn);
            assert.equal(whole(),1,"readings of the whole history");
            // The keys go on from the commit whose details are shown.
            const line = list.locator('[aria-selected="true"] .subject');
            await v.panel.locator(".git-detail").getByText((await line.textContent()).trim(),{exact:true}).waitFor();
            git("reset","-q","--hard","HEAD^");
        },
        async "a new history is drawn although the next one is there before it was read"() {
            const {git} = deep, answers = {}, v = await open(answers,"s:" + sessions.deep.id), list = v.panel.locator(".git-graph");
            await v.tab("기록");
            await v.subject("deep 450.").waitFor();
            const height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight), total = await height();
            answers.gitGraph = async route => {
                await t.delay(9000);
                await route.continue();
            };
            let made = 0;
            for (; made < 12 && await height() === total; made++) {
                git("commit","-q","--allow-empty","-m","one of many " + made);
                await t.delay(3000);
                // Coming back to the panel looks at the state again.
                await v.page.mouse.move(5,5);
                await v.panel.locator(".git-bar").hover();
            }
            assert(made < 12,"nothing was drawn");
            git("reset","-q","--hard","HEAD~" + made);
        },
        async "a found commit is in view after a look at something else while the history was read"() {
            for (const [width,away] of [[1700,"변경"],[1700,"복구"],[900,"변경"],[900,"복구"]]) {
                const answers = {}, v = await open(answers,"s:" + sessions.deep.id), graph = holding(), name = width + ", " + away;
                const modes = v.panel.locator(".git-modes"), field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
                await v.page.setViewportSize({width,height:900});
                await v.tab("기록");
                await v.subject("deep 450.").waitFor();
                answers.gitGraph = graph.answer;
                await field.fill("first of deep");
                await field.press("Enter");
                await v.panel.locator(".git-detail").getByText("first of deep").waitFor();
                await t.until(() => graph.waiting,"held");
                if (away === "변경") await v.tab("변경"); else await modes.getByRole("tab",{name:"복구"}).click();
                const read = v.page.waitForResponse(r => r.request().postDataJSON()?.action === "gitGraph");
                delete answers.gitGraph;
                graph.go();
                await read;
                await t.delay(700);
                if (away === "변경") await v.tab("기록"); else await modes.getByRole("tab",{name:"그래프"}).click();
                await inView(v,"first of deep",name);
                await v.context.close();
            }
        },
        async "the lines in view stay in their place when the history is read behind another tab"() {
            const {git} = deep, v = await open({},"s:" + sessions.deep.id), list = v.panel.locator(".git-graph"), line = v.subject("deep 345.");
            // In both cases: with a selected commit, and with none.
            for (const selected of [true,false]) {
                await v.tab("기록");
                await v.subject("deep 450.").waitFor();
                await list.evaluate(e => { e.scrollTop = 2800; });
                await line.waitFor();
                if (selected) {
                    await line.click();
                    await v.panel.locator(".git-detail").getByText("deep 345.").waitFor();
                } else {
                    const close = v.panel.getByRole("button",{name:"커밋 상세 닫기"});
                    if (await close.isVisible()) await close.click();
                }
                const {y} = await line.boundingBox(), height = () => list.locator(".git-sizer").evaluate(e => parseInt(e.style.height)), total = await height();
                await v.tab("변경");
                for (let i = 0; i < 8; i++) git("commit","-q","--allow-empty","-m","made behind the tab");
                await t.until(async () => await height() === total + 8 * 28,"the new history",patience);
                await v.tab("기록");
                await line.waitFor({timeout:5000});
                await t.delay(300);
                assert.equal((await line.boundingBox()).y,y,"selected: " + selected);
                git("reset","-q","--hard","HEAD~8");
                await t.until(async () => await height() === total,"the former history",patience);
                await list.evaluate(e => { e.scrollTop = 0; });
            }
        },
        async "the cursor goes to the selected commit also if its line is not known in the new history"() {
            const {git} = deep, answers = {}, v = await open(answers,"s:" + sessions.deep.id), details = holding();
            const list = v.panel.locator(".git-graph"), field = v.panel.getByRole("searchbox",{name:"커밋 찾기"});
            const height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight);
            await v.tab("기록");
            await v.subject("deep 450.").waitFor();
            await field.fill("first of deep");
            await field.press("Enter");
            await v.panel.locator(".git-detail").getByText("first of deep").waitFor();
            await inView(v,"first of deep","found");
            await list.evaluate(e => { e.scrollTop = 0; });
            answers.gitCommitDetail = details.answer;
            await v.subject("deep 445.").click();
            await t.until(() => details.waiting,"held");
            const total = await height();
            git("commit","-q","--allow-empty","-m","made before turning back");
            await t.until(async () => await height() > total,"the new history",patience);
            await v.subject("made before turning back").waitFor();
            await v.panel.locator(".git-chosen .git-row",{hasText:"a.txt"}).click();
            await inView(v,"first of deep","turned back");
            const current = () => list.evaluate(e => document.getElementById(e.getAttribute("aria-activedescendant"))?.querySelector(".subject").textContent);
            assert.equal(await current(),"first of deep");
            await list.press("ArrowDown");
            await t.delay(500);
            assert.equal(await current(),"first of deep");
            await list.press("ArrowUp");
            await t.until(async () => await current() === "deep 1.","one line up",5000);
            details.go();
            git("reset","-q","--hard","HEAD^");
        },
        async "a line that is still being read is selected as soon as it is there"() {
            const answers = {}, v = await open(answers,"s:" + sessions.deep.id), rows = holding(), list = v.panel.locator(".git-graph");
            await v.tab("기록");
            await v.subject("deep 450.").click();
            answers.gitGraph = rows.answer;
            await list.press("End");
            await t.until(() => rows.waiting,"held");
            rows.go();
            await v.panel.locator(".git-detail").getByText("first of deep").waitFor({timeout:5000});
            await inView(v,"first of deep","the last line");
        },
        async "a line that is still being read is selected also if a new history comes first"() {
            const {git} = deep, ways = {
                "the last line":{subject:"first of deep",above:"deep 1.",go:list => list.press("End")},
                "a line in the middle":{subject:"deep 250.",above:"deep 251.",async go(list, v) {
                    // The last line of the first page.
                    await list.evaluate(e => { e.scrollTop = 195 * 28; });
                    await v.subject("deep 251.").click();
                    await v.panel.locator(".git-detail").getByText("deep 251.",{exact:true}).waitFor();
                    await list.press("ArrowDown");
                }},
            };
            for (const [name,{subject,above,go}] of Object.entries(ways)) for (const scrolled of [false,true]) {
                const answers = {}, v = await open(answers,"s:" + sessions.deep.id), rows = holding(), list = v.panel.locator(".git-graph");
                const height = () => list.locator(".git-sizer").evaluate(e => e.offsetHeight), detail = v.panel.locator(".git-detail");
                await v.tab("기록");
                await v.subject("deep 450.").click();
                await detail.getByText("deep 450.").waitFor();
                answers.gitGraph = (route, body) => body.from ? rows.answer(route) : route.continue();
                await go(list,v);
                await t.until(() => rows.waiting,"held");
                const total = await height();
                if (scrolled) await list.evaluate(e => { e.scrollTop = 0; });
                git("commit","-q","--allow-empty","-m","meanwhile");
                await t.until(async () => await height() > total,"the new history",patience);
                rows.go();
                await detail.getByText(subject,{exact:true}).waitFor({timeout:5000}).catch(() => assert.fail(name + ": not selected"));
                if (!scrolled) await inView(v,subject,name);
                await list.press("ArrowUp");
                await detail.getByText(above,{exact:true}).waitFor({timeout:5000}).catch(() => assert.fail(name + ": one line up"));
                git("reset","-q","--hard","HEAD^");
                await v.context.close();
            }
        },
        async "another file begins at the first letter of its first line"() {
            const {root,put} = left, v = await open({},"p:" + id("left")), code = v.panel.locator(".git-code");
            const text = name => Array.from({length:100},(_,i) => name + " " + i + " " + "x".repeat(600)).join("\n") + "\n";
            for (const name of ["long-1","long-2"]) put(name,text(name));
            await v.row("long-1").click();
            await code.getByText("long-1 0 ").waitFor();
            const place = () => code.evaluate(e => [e.scrollLeft,e.scrollTop]);
            await code.evaluate(e => e.scrollTo(700,300));
            await t.until(async () => (await place())[0] === 700,"scrolled");
            await v.row("long-2").click();
            await code.getByText("long-2 0 ").waitFor();
            assert.deepEqual(await place(),[0,0]);
            for (const name of ["long-1","long-2"]) rmSync(join(root,name));
        },
        async "another way to compare ends the earlier reading of a file"() {
            const {git,put} = one, gate = holding(true), answers = {}, v = await open(answers);
            put("a.txt",lines.join("\n").replace("line 5","line  5") + "\n");
            await v.row("a.txt").waitFor();
            answers.gitDiff = (route, body) => body.whitespace ? gate.answer(route) : route.continue();
            await v.row("a.txt").click();
            await t.until(() => gate.waiting,"held");
            await v.button("공백 무시").click();
            const note = v.panel.locator(".git-diff .note",{hasText:"공백을 무시하는 동안에는"});
            await note.waitFor();
            gate.go();
            await t.delay(800);
            assert(await note.isVisible());
            assert.equal(await v.panel.locator(".git-code .plus").count(),0);
            git("reset","-q","--hard");
        },
        async "nobody hears of the failure of a commit that was left"() {
            const {git} = one, answers = {};
            git("commit","-q","--allow-empty","-m","left behind");
            const v = await open(answers);
            await v.tab("기록");
            let release, waiting = false;
            const opened = new Promise(done => { release = done; });
            answers.gitCommitDetail = async route => {
                waiting = true;
                await opened;
                await fail(route);
            };
            await v.subject("left behind").click();
            await t.until(() => waiting,"held");
            await v.panel.locator(".git-graph .changes").click();
            const answer = v.page.waitForResponse(r => r.request().postDataJSON()?.action === "gitCommitDetail");
            release();
            await answer;
            await t.delay(500);
            assert(!await v.notice.isVisible());
        },
        async "a message typed before the folder is known stays with its project"() {
            for (const held of ["gitRepositories","gitStatus"]) for (const next of ["p:" + id("two"),"s:" + sessions.two.id]) {
                const gate = holding(), answers = {[held]:(route, body) => body.project === id("one") ? gate.answer(route) : route.continue()};
                const v = await open(answers,"p:" + id("one")), field = v.panel.locator(".git-commit textarea"), name = held + " " + next.slice(0,1);
                const known = project => t.until(async () => (await offeredBy(v.panel.locator(".git-bar .ui-select").first())).some(name => name.includes(project + " —")),"the folder list has " + project);
                await t.until(() => gate.waiting,"held");
                await field.fill("message for one");
                await v.choose(next);
                await known("two");
                await v.panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
                await t.delay(300);
                assert.equal(await valueOf(field),"",name);
                await field.fill("message for two");
                delete answers[held];
                gate.go();
                await v.choose("p:" + id("one"));
                await known("one");
                await v.panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
                await t.delay(300);
                assert.equal(await valueOf(field),"message for one",name);
                await v.choose(next);
                await known("two");
                await t.until(async () => await valueOf(field) === "message for two",name + ": the draft of the other one");
                await v.context.close();
            }
        },
        async "a message typed before the first state stays"() {
            const gate = holding(), v = await open({gitStatus:gate.answer},"p:" + id("one")), field = v.panel.locator(".git-commit textarea");
            await t.until(() => gate.waiting,"held");
            await field.fill("my message");
            const asks = () => v.page.evaluate(() => {
                const event = new Event("beforeunload",{cancelable:true});
                window.dispatchEvent(event);
                return event.defaultPrevented;
            });
            assert(await asks(),"unsaved from the start");
            gate.go();
            await v.panel.locator(".git-bar .git-branch",{hasText:"main"}).waitFor();
            await t.delay(300);
            assert.equal(await valueOf(field),"my message");
            assert(await asks(),"a draft of the folder");
        },
        async "another project or session shows nothing of the former one"() {
            const {git} = one;
            for (const name of ["one","again","two"]) await server.api("gitPointAdd",{project:id(name === "two" ? "two" : "one"),
                session:sessions[name].id,requestId:randomUUID(),note:"point of " + name});
            git("commit","-q","--allow-empty","-m","only in one");
            const answers = {}, v = await open(answers), card = text => v.panel.locator(".git-card",{hasText:text});
            const mode = name => v.panel.locator(".git-modes").getByRole("tab",{name}).click();
            await v.tab("기록");
            await mode("대화 시점");
            await card("point of one").waitFor();
            await v.show(sessions.again);
            await card("point of again").waitFor();
            assert.equal(await card("point of one").count(),0);
            // The panel of another project starts at its first view.
            await v.show(sessions.two);
            await v.tab("기록");
            await card("point of two").waitFor();
            assert.equal(await card("point of again").count(),0);
            await v.show(sessions.one);
            await v.tab("기록");
            await mode("복구");
            await card("only in one").first().waitFor();
            // Also while the new folder is still being read, and if it cannot be read.
            answers.gitStatus = fail;
            await v.show(sessions.two);
            await v.notice.getByRole("button",{name:"다시 시도"}).waitFor();
            assert.equal(await card("only in one").count(),0);
            delete answers.gitStatus;
            await v.notice.getByRole("button",{name:"다시 시도"}).click();
            await v.tab("기록");
            await card("first of two").first().waitFor();
        },
        async "a double click stages lines once"() {
            const {git,put} = one, v = await open();
            put("a.txt",lines.join("\n").replace("line 5","LINE 5").replace("line 33","LINE 33") + "\n");
            await v.row("a.txt").click();
            await v.panel.getByRole("button",{name:"이 부분 스테이징"}).first().dblclick();
            await v.panel.locator(".git-group",{hasText:"스테이징됨 1"}).waitFor();
            await t.delay(1500);
            assert.equal(v.count("gitRun"),1);
            assert.equal(await v.notice.getByText(refused).count(),0);
            await v.row("a.txt").first().click();
            await v.panel.locator(".git-code .plus",{hasText:"LINE 33"}).locator(".gutter").click();
            // Chosen while the file may still be read again. What comes back is the same, so the choice stays.
            await t.delay(1000);
            await v.button("선택한 1줄 스테이징").dblclick();
            await t.until(() => git("diff","--cached").includes("+LINE 33"),"staged");
            await t.delay(1500);
            assert.equal(v.count("gitRun"),2);
            assert.equal(await v.notice.getByText(refused).count(),0);
            git("reset","-q","--hard");
        },
        async "a change goes on after the user left, and the page says how it ended"() {
            const {git,put} = one;
            const leave = {
                "another project":v => v.show(sessions.two),
                "closed":async v => {
                    await v.page.locator('.icon[aria-label="변경 닫기"]').click();
                    await v.panel.waitFor({state:"detached"});
                },
            };
            for (const [where,go] of Object.entries(leave)) for (const works of [true,false]) {
                const answers = {}, v = await open(answers), gate = holding(), name = where + ", " + (works ? "done" : "failed");
                put("a.txt","changed for " + name + "\n");
                await v.row("a.txt").waitFor();
                answers.gitRun = async route => {
                    if (works) return gate.answer(route);
                    gate.waiting++;
                    await gate.opened;
                    await fail(route);
                };
                await v.row("a.txt").hover();
                await v.row("a.txt").getByRole("button",{name:"스테이징",exact:true}).click();
                await t.until(() => gate.waiting,"held");
                await go(v);
                gate.go();
                const told = v.page.getByText("‘one’ 저장소의 스테이징 (프로젝트 one):");
                await told.waitFor({timeout:5000}).catch(() => assert.fail(name + ": nobody says it"));
                assert.equal((await told.textContent()).includes("마쳤습니다."),works,name);
                assert.equal(await told.count(),1,name);
                assert.equal(git("diff","--cached","--name-only"),works ? "a.txt" : "",name);
                assert(!await v.notice.isVisible(),name + ": the panel says nothing of it");
                assert.equal(v.count("gitRun"),1,name);
                git("reset","-q","--hard");
                await v.context.close();
            }
            // In front of the user only the panel says it.
            const answers = {gitRun:fail}, v = await open(answers);
            put("a.txt","changed again\n");
            await v.row("a.txt").hover();
            await v.row("a.txt").getByRole("button",{name:"스테이징",exact:true}).click();
            await v.notice.locator(".ui-notice").waitFor();
            assert.equal(await v.page.getByText("저장소의 스테이징").count(),0);
            git("reset","-q","--hard");
        },
        async "a partly staged file that is picked with both parts is staged as a whole"() {
            const {git,put} = beside;
            put("a.txt","staged\n"); git("add","a.txt"); put("a.txt","more\n"); put("c.txt","changed\n");
            const v = await open({},"p:" + id("left"));
            await pickBeside(v);
            await t.until(async () => await v.row("a.txt").count() === 2,"both parts");
            for (const name of ["a.txt","a.txt","c.txt"].entries()) await v.row(name[1]).nth(name[0] === 1 ? 1 : 0).click({modifiers:["ControlOrMeta"]});
            await v.panel.locator(".git-work .git-list").press("Space");
            await t.until(() => git("diff","--cached","--name-only") === "a.txt\nc.txt" && !git("diff","--name-only"),"both files staged");
            assert.equal(v.sent.filter(b => b.action === "gitRun").length,1);
            git("reset","-q","--hard");
            await v.context.close();
        },
        async "a change of several steps stays in the folder where it began"() {
            const leave = {
                "another project":v => v.show(sessions.two),
                "another folder":v => pickFrom(v.panel.locator(".git-bar .ui-select"),{index:0}),
                "closed":async v => {
                    await v.page.locator('.icon[aria-label="변경 닫기"]').click();
                    await v.panel.waitFor({state:"detached"});
                },
            };
            const {git,put} = beside, {checkouts} = (await server.api("projectList")).projects.find(p => p.name === "left");
            const at = {project:id("left"),checkout:checkouts.find(c => c.path === beside.root).id};
            const changes = {
                async fetch(v) {
                    await t.until(async () => await v.button("Fetch").getAttribute("aria-disabled") !== "true","remotes known",patience);
                    await v.button("Fetch").click();
                    await v.page.getByRole("menuitem",{name:"모든 원격"}).click();
                },
                async stage(v) {
                    await v.row("a.txt").click({modifiers:["ControlOrMeta"]});
                    await v.row("c.txt").click({modifiers:["ControlOrMeta"]});
                    await v.panel.locator(".git-work .git-list").press("Space");
                },
            };
            for (const [what,change] of Object.entries(changes)) for (const [where,go] of Object.entries(leave)) for (const works of [true,false]) {
                const name = [what,where,works ? "done" : "failed"].join(", "), gate = holding(), answers = {};
                put("a.txt","staged\n");
                git("add","a.txt");
                put("c.txt","changed\n");
                for (const remote of ["ra","rb"]) git("update-ref","-d",`refs/remotes/${remote}/main`);
                const v = await open(answers,"p:" + id("left"));
                await pickBeside(v);
                await v.row("c.txt").waitFor();
                await v.row("a.txt").waitFor();
                answers.gitRun = route => v.count("gitRun") === 1 ? gate.answer(route) : works ? route.continue() : fail(route);
                await change(v);
                await t.until(() => gate.waiting,"held");
                await go(v);
                gate.go();
                const about = "‘beside’ 저장소의 " + (what === "fetch" ? "가져오기" : "스테이징 해제, 스테이징") + " (프로젝트 left):";
                const told = v.page.getByText(about);
                await told.waitFor({timeout:8000}).catch(() => assert.fail(name + ": nobody says it"));
                const runs = v.sent.filter(b => b.action === "gitRun");
                assert.deepEqual(runs.map(({project,checkout}) => ({project,checkout})),[at,at],name);
                const words = await told.textContent();
                if (what === "stage") assert.equal(git("diff","--cached","--name-only"),works ? "c.txt" : "",name);
                else {
                    assert(words.includes(works ? "새로 읽었습니다: ra, rb" : "완료를 확인하지 못한 원격: rb"),name + ": " + words);
                    assert.equal(git("for-each-ref","--format=%(refname:short)","refs/remotes/*/main"),works ? "ra/main\nrb/main" : "ra/main",name);
                }
                git("reset","-q","--hard");
                await v.context.close();
            }
        },
        async "a cancelled fetch is no failure, also when cancelled at once"() {
            const {git} = one, sockets = [], silent = createServer(s => {
                s.on("error",() => undefined);
                sockets.push(s);
            }).listen(0,"127.0.0.1");
            await new Promise(done => silent.once("listening",done));
            git("remote","add","slow",`git://127.0.0.1:${silent.address().port}/x`);
            const answers = {}, v = await open(answers), cancel = v.button("slow 가져오기 취소");
            const over = async () => {
                await v.notice.getByText("가져오기를 취소했습니다.").waitFor({timeout:15000});
                assert.equal(await v.notice.getByText(refused).count(),0);
                assert.equal(await cancel.count(),0);
            };
            try {
                await t.until(async () => await v.button("Fetch").getAttribute("aria-disabled") !== "true","remote known",patience);
                await v.button("Fetch").click();
                await t.until(() => sockets.length,"fetch runs");
                await cancel.click();
                await over();
                await v.notice.getByRole("button",{name:"닫기"}).click();
                // The server hears of the end before it hears of the fetch.
                answers.gitRun = async route => {
                    await t.until(() => v.count("gitCancel") >= 2,"cancelled first");
                    await t.delay(300);
                    await route.continue();
                };
                await v.button("Fetch").click();
                await cancel.click();
                await over();
            } finally {
                silent.close();
                for (const s of sockets) s.destroy();
                git("remote","remove","slow");
            }
        },
        async "a dialog never runs a request with the preview of another one"() {
            const {git} = one, first = holding(true), second = holding();
            git("switch","-qc","ahead");
            git("commit","-q","--allow-empty","-m","ahead");
            git("switch","-q","main");
            const v = await open({gitPreview:(route, {request}) => (request.mode === "ff" ? first : second).answer(route)});
            await v.tab("브랜치");
            const branch = v.panel.locator(".git-refs .git-row",{hasText:"ahead"});
            await branch.hover();
            await branch.getByRole("button",{name:"메뉴"}).click();
            await v.page.getByRole("menuitem",{name:"main에 병합"}).click();
            await t.until(() => first.waiting,"first preview");
            const go = v.sheet.getByRole("button",{name:"병합",exact:true});
            await go.evaluate(button => {
                window.free = 0;
                new MutationObserver(() => { if (button.getAttribute("aria-disabled") !== "true") window.free++; }).observe(button,{attributes:true});
            });
            // The answer arrives in the short time before the new choice is asked about.
            await v.page.exposeFunction("release",() => first.go());
            await v.sheet.locator(".ui-select").evaluate(select => {
                select.value = "no-ff";
                select.dispatchEvent(new Event("change",{bubbles:true}));
                void window.release();
            });
            await t.until(() => second.waiting,"second preview");
            assert.equal(await v.page.evaluate(() => window.free),0);
            second.go();
            await t.until(async () => await go.getAttribute("aria-disabled") !== "true","can be run");
        },
    };
    let failed = 0;
    for (const [name,run] of Object.entries(steps)) {
        if (process.argv[2] && !name.includes(process.argv[2])) continue;
        try {
            await run();
            for (const context of browser.contexts()) await context.close();
            console.log("PASS " + name);
        } catch (error) {
            failed++;
            for (const context of browser.contexts()) await context.close();
            one.git("reset","-q","--hard","main");
            console.log("FAIL " + name + "\n  " + String(error.message).split("\n").slice(0,6).join("\n  "));
        }
    }
    await server.end("SIGTERM");
    if (failed) throw new Error(failed + " failed");
});
