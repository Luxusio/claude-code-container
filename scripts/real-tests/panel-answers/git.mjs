import { strict as assert } from "node:assert";

const project = "p", row = (path,layer = "staged",code = "M") => ({id:layer + path,seen:"1",path,code,layer});
const status = (common,more = {}) => ({repository:common,common,branch:"main",detached:false,head:"1".repeat(40),index:"i",changes:[row("a.txt")],conflicts:0,truncated:false,refs:"r",stamp:"s" + Math.random(),...more});
const lines = {lines:["@@ -1 +1 @@","-one","+two"],binary:false,truncated:false,patch:"x",partial:false};
/** Two folders, of which `one` is shown. */
async function begin(t,states = {}) {
    await t.state({projects:[{id:project,name:"p",checkouts:[{id:"one"},{id:"two"}]}]});
    const repositories = [{checkout:"one",name:"one",path:"/one",common:"one",sessions:0},{checkout:"two",name:"two",path:"/two",common:"two",sessions:0}];
    /** What Git says of a folder from now on. */
    const now = async more => { Object.assign(states,more); await t.on("gitStatus",{answer:"=>(" + JSON.stringify(states) + ")[asked.checkout]"}); };
    await now({one:states.one ?? status("one"),two:states.two ?? status("two")});
    await t.on("gitRepositories",{answer:{repositories}});
    await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false}});
    await t.on("pluginContributed",{answer:{contributions:{}}});
    await t.on("gitGraph",{answer:{graph:"g",total:0,capped:true,from:0,rows:[]}});
    await t.on("gitPointList",{answer:{points:[]}});
    await t.on("gitDiff",{answer:lines});
    await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[row("a.txt")]}}});
    await t.page.evaluate(() => { localStorage.setItem("ccc-git-full","1"); });
    await t.panel("git",{project,checkout:"one"});
    const full = t.page.getByRole("button",{name:"Git 전체 보기",exact:true});
    if (await full.isVisible()) await full.click();
    await t.settle();
    return {repositories,now,message:t.page.getByLabel("커밋 메시지",{exact:true}),commit:t.page.locator(".git-commit-run .ui-button").first(),
        turn:async checkout => { await t.scope({project,checkout}); await t.settle(); }};
}
const done = {state:"done",head:"2".repeat(40)};

/** The view for who does not work with Git, with its list of changes. */
async function simple(t) {
    await t.page.getByRole("button",{name:"간단히",exact:true}).click();
    await t.settle();
    await t.page.locator(".git-graph [role=option]").first().click();
    await t.settle();
}

export const parts = {
    async "a commit that ends late clears the message of its own folder, and nothing of the other one"(t) {
        const {message,commit,turn} = await begin(t);
        await message.fill("첫 번째");
        await commit.click();
        const run = await t.open("gitRun");
        assert.equal(run.params.checkout,"one");
        await turn("two");
        assert.equal(await message.inputValue(),"");
        await message.fill("두 번째");
        assert.notEqual(await commit.getAttribute("aria-disabled"),"true","another folder is not held up");
        await t.answer(run.number,done);
        await t.settle();
        assert.equal(await message.inputValue(),"두 번째");
        await turn("one");
        assert.equal(await message.inputValue(),"");
    },
    async "a commit that fails late keeps the message of its folder"(t) {
        const {message,commit,turn} = await begin(t);
        await message.fill("첫 번째");
        await commit.click();
        const run = await t.open("gitRun");
        await turn("two");
        await t.fail(run.number,{text:"후크가 거부했습니다."});
        await t.settle();
        assert.equal(await message.inputValue(),"");
        assert.equal((await t.failures()).length,1,"the page tells it");
        await turn("one");
        assert.equal(await message.inputValue(),"첫 번째");
        assert.equal(await t.dirty(),true);
    },
    async "words that were typed while the commit ran are there afterwards"(t) {
        const {message,commit} = await begin(t);
        await message.fill("첫 번째");
        await commit.click();
        const run = await t.open("gitRun");
        await message.fill("다음 것");
        await t.answer(run.number,done);
        await t.settle();
        assert.equal(await message.inputValue(),"다음 것");
    },
    async "a folder that is not connected any more says so, and its message is kept"(t) {
        const {message,repositories} = await begin(t);
        await message.fill("첫 번째");
        await t.on("gitRepositories",{answer:{repositories:repositories.slice(1)}});
        await t.tell("project.changed",{project});
        await t.page.getByText("보던 폴더가 더 이상 연결되어 있지 않아 ‘two’ 저장소를 보여 줍니다.").waitFor();
        await t.settle();
        assert.equal(await message.inputValue(),"");
        assert.equal(await t.dirty(),true);
    },
    async "a folder without Git offers to begin, also after that failed, and the offer goes when it is there"(t) {
        const {now} = await begin(t);
        await t.on("gitStatus",{failure:{code:"not-a-repository",text:"Git 저장소가 아닙니다."}});
        await t.scope({project,checkout:"two"});
        const start = t.page.getByRole("button",{name:"변경 기록 시작"});
        await start.click();
        await t.fail((await t.open("gitInit")).number,{});
        await t.page.getByText("지금은 할 수 없습니다").waitFor();
        await start.click();
        await t.fail((await t.open("gitInit")).number,{code:"unconfirmed",kind:"unsure"});
        await t.page.getByRole("button",{name:"상태 확인"}).click();
        await start.click();
        const again = await t.open("gitInit");
        assert.equal(again.params.checkout,"two");
        await now({});
        await t.answer(again.number,{});
        await t.settle();
        assert.equal(await t.page.locator(".git-notice").isVisible(),false);
    },
    async "reading the same file again leaves the lines where the user was"(t) {
        const {now} = await begin(t), long = {...lines,lines:["@@ -1,400 +1,400 @@",...Array.from({length:400},(_,i) => " 줄 " + i)]};
        await t.on("gitDiff",{answer:long});
        await t.page.locator(".git-main").getByText("a.txt").first().click();
        await t.page.getByText("줄 3",{exact:true}).waitFor();
        const top = change => t.page.evaluate(to => {
            const at = [...document.querySelectorAll(".git-main *")].find(e => e.scrollHeight > e.clientHeight + 400 && /auto|scroll/.test(getComputedStyle(e).overflowY));
            if (to !== undefined) at.scrollTop = to;
            return at.scrollTop;
        },change);
        await top(1000);
        await t.settle();
        await now({one:status("one",{changes:[{...row("a.txt"),seen:"2"}]})});
        const asked = (await t.calls("gitDiff")).length;
        await t.tell("git.changed",{project});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "gitDiff").length > n,asked,{timeout:8000});
        await t.settle();
        assert.equal(await top(),1000);
    },
    async "a conflict that ends late leaves the other file that is open, and what is written for it"(t) {
        const both = ["a.txt","b.txt"].map(path => row(path,"conflict","UU")), side = text => ({exists:true,text,label:"x"});
        await begin(t,{one:status("one",{changes:both,conflicts:2})});
        await t.on("gitConflict",{answer:"=>({id:asked.id,seen:'1',base:" + JSON.stringify(side("0")) + ",ours:" + JSON.stringify(side("1")) + ",theirs:" + JSON.stringify(side("2")) + ",result:{editable:true,text:asked.id}})"});
        const result = t.page.getByLabel("해결한 결과"), show = async path => { await t.page.getByText(path,{exact:true}).first().click(); await t.settle(); };
        await show("a.txt");
        await t.page.getByRole("button",{name:"이 내용으로 해결"}).click();
        const run = await t.open("gitRun");
        await show("b.txt");
        await result.fill("b를 고침");
        await t.answer(run.number,done);
        await t.settle();
        assert.equal(await result.inputValue(),"b를 고침");
    },
    async "an edit of a conflict comes back when somebody else resolved the file, and stays until the user closes it"(t) {
        const side = text => ({exists:true,text,label:"x"}), {now} = await begin(t,{one:status("one",{changes:[row("a.txt","conflict","UU"),row("b.txt")],conflicts:1})});
        await t.on("gitConflict",{answer:{id:"conflicta.txt",path:"a.txt",seen:"1",base:side("0"),ours:side("1"),theirs:side("2"),result:{editable:true,text:"a"}}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.page.getByLabel("해결한 결과").fill("내가 고친 글");
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[row("b.txt")]}}});
        await now({one:status("one",{changes:[row("b.txt")]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText(/저장할 수 없습니다. 파일을 닫으세요/).waitFor();
        await t.page.getByText("b.txt",{exact:true}).first().click();
        const back = t.page.locator(".git-output",{hasText:"내가 고친 글"});
        await back.waitFor();
        // Neither what is said about something else nor another folder takes it away.
        await t.page.getByLabel("커밋 메시지",{exact:true}).fill("다른 일");
        await t.page.locator(".git-commit-run .ui-button").first().click();
        await t.answer((await t.open("gitRun")).number,done);
        await t.settle();
        await t.scope({project,checkout:"two"});
        await t.settle();
        assert.equal(await back.isVisible(),true);
        await t.page.locator(".git-returned",{has:back}).getByRole("button",{name:/닫기/}).click();
        assert.equal(await back.count(),0);
    },
    async "nothing is said about an edit that is being saved while the user looks at another file"(t) {
        const both = ["a.txt","b.txt"].map(path => row(path,"conflict","UU")), side = text => ({exists:true,text,label:"x"});
        const {now} = await begin(t,{one:status("one",{changes:both,conflicts:2})});
        await t.on("gitConflict",{answer:"=>({id:asked.id,path:asked.id.slice(8),seen:'1',base:" + JSON.stringify(side("0")) + ",ours:" + JSON.stringify(side("1")) + ",theirs:" + JSON.stringify(side("2")) + ",result:{editable:true,text:asked.id}})"});
        for (const leaves of [true,false]) {
            await t.page.getByText("a.txt",{exact:true}).first().click();
            await t.settle();
            await t.page.getByLabel("해결한 결과").fill("a를 고침");
            await t.page.getByRole("button",{name:"이 내용으로 해결"}).click();
            const run = await t.open("gitRun");
            if (leaves) await t.page.getByText("b.txt",{exact:true}).first().click();
            await now({one:status("one",{changes:[both[1]],conflicts:1})});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.settle();
            assert.equal(await t.page.getByText(/넣지 않았습니다|저장할 수 없습니다/).count(),0);
            await t.answer(run.number,done);
            await t.settle();
            assert.equal(await t.page.getByText(/넣지 않았습니다|저장할 수 없습니다|들어가지 않았습니다/).count(),0);
            await now({one:status("one",{changes:both,conflicts:2})});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.settle();
        }
    },
    async "staging all of a long list goes on while the panel is hidden"(t) {
        const files = Array.from({length:1200},(_,i) => row("f" + i,"unstaged")), {now} = await begin(t,{one:status("one",{changes:files.slice(0,1000),truncated:true})});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{}}});
        await t.page.getByRole("button",{name:"모두 스테이징"}).click();
        const first = await t.open("gitRun");
        assert.equal(first.params.request.files.length,1000);
        await t.visible(false);
        await now({one:status("one",{changes:files.slice(1000)})});
        await t.answer(first.number,done);
        const second = await t.open("gitRun");
        assert.equal(second.params.request.files.length,200);
        await t.answer(second.number,done);
    },
    async "a wish to merge from another panel asks at once, whether the folder is open already or not"(t) {
        const {repositories} = await begin(t);
        Object.assign(repositories[0],{branch:"job",changes:0});
        await t.on("gitRepositories",{answer:{repositories}});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{branch:"main",target:"job"}}});
        const dialog = t.page.getByRole("dialog"), ask = async () => {
            await t.scope({project,checkout:"two",merge:"job"});
            await dialog.getByText("병합: job").waitFor();
            await t.settle();
        };
        await ask();
        await t.page.keyboard.press("Escape");
        await dialog.waitFor({state:"hidden"});
        // Nobody is asked twice for one press.
        await t.tell("git.changed",{project,data:{repository:"two"}});
        await t.settle();
        assert.equal(await dialog.count(),0);
        // The copy got more work after the panel had read the folders.
        repositories[0].changes = 2;
        // Another repository has a branch of the same name.
        const stranger = {...repositories[0],checkout:"three",name:"three",common:"/other",changes:7};
        for (const repository of repositories) repository.common = "/same";
        await t.on("gitRepositories",{answer:{repositories:[stranger,...repositories]}});
        await t.scope({project,checkout:"two"});
        await ask();
        await dialog.getByText(/커밋하지 않은 변경 2개는 합쳐지지 않습니다/).waitFor();
        await dialog.getByRole("button",{name:"병합",exact:true}).click();
        const run = await t.open("gitRun");
        assert.deepEqual([run.params.checkout,run.params.request],["two",{kind:"merge",source:"refs/heads/job",mode:"ff"}]);
        await t.answer(run.number,done);
        await t.page.getByRole("button",{name:"저장소 열기"}).click();
        await t.page.getByRole("button",{name:"저장소 열기"}).waitFor({state:"detached"});
    },
    async "a part of a conflict that was chosen by mistake can be taken back, and the file as it was"(t) {
        const text = "a\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> b\nz", side = value => ({exists:true,text:value,label:"x"});
        await begin(t,{one:status("one",{changes:[row("a.txt","conflict","UU")],conflicts:1})});
        await t.on("gitConflict",{answer:{id:"conflicta.txt",seen:"1",base:side("0"),ours:side("1"),theirs:side("2"),result:{editable:true,text}}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        const result = t.page.getByLabel("해결한 결과"), reset = t.page.getByRole("button",{name:"처음 상태로"});
        await t.page.getByRole("button",{name:"아래쪽 사용"}).click();
        assert.equal(await result.inputValue(),"a\n2\nz");
        await result.focus();
        await t.page.keyboard.press("Control+z");
        assert.equal(await result.inputValue(),text);
        await t.page.getByRole("button",{name:"위쪽 사용"}).click();
        assert.equal(await result.inputValue(),"a\n1\nz");
        await reset.click();
        assert.equal(await result.inputValue(),text);
        assert.equal(await reset.isVisible(),false);
    },
    async "the last message goes with the check mark that brought it, unless somebody changed it"(t) {
        const {message} = await begin(t), box = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"});
        await t.on("gitCommitDetail",{answer:{sha:"1".repeat(40),parents:[],subject:"지난 일",body:"",files:[]}});
        await box.check();
        await t.settle();
        assert.equal(await message.inputValue(),"지난 일");
        await box.uncheck();
        assert.equal(await message.inputValue(),"");
        await box.check();
        await t.settle();
        await message.fill("지난 일과 새 일");
        await box.uncheck();
        assert.equal(await message.inputValue(),"지난 일과 새 일");
    },
    async "a commit whose answer was lost is looked for again when the first look failed"(t) {
        const {message,commit,now} = await begin(t), next = "2".repeat(40), detail = (sha,parents,subject) => ({sha,parents,subject,body:"",files:[]});
        await message.fill("새 일");
        await t.on("gitCommitDetail",{failure:{code:"offline",kind:"outside"}});
        await commit.click();
        const run = await t.open("gitRun");
        await now({one:status("one",{head:next,changes:[]})});
        await t.fail(run.number,{code:"unconfirmed",kind:"unsure"});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "gitCommitDetail"));
        await t.settle();
        assert.equal(await message.inputValue(),"새 일");
        const first = "1".repeat(40);
        await t.on("gitCommitDetail",{answer:"=>asked.commit === '" + next + "' ? " + JSON.stringify(detail(next,[first],"새 일")) + " : " + JSON.stringify(detail(first,[],"처음"))});
        // Nothing else changes in the folder.
        await t.on("gitStatus",{answer:{unchanged:true}});
        await t.tell("git.changed",{project});
        await t.page.getByText(/커밋된 것을 확인했습니다/).waitFor();
        assert.equal(await message.inputValue(),"");
    },
    async "a folder inside of another repository says so, and gets one of its own only after a question"(t) {
        await begin(t);
        await t.on("gitStatus",{failure:{code:"not-a-repository",details:{inside:"/work/repo"}}});
        await t.on("gitInit",{held:true});
        await t.scope({project,checkout:"two"});
        await t.page.getByText(/위에 있는 저장소가 이미 기록합니다: \/work\/repo/).waitFor();
        assert.equal(await t.page.getByRole("button",{name:"변경 기록 시작"}).isVisible(),false);
        const apart = t.page.getByRole("button",{name:"이 폴더만 따로 기록"});
        await t.agrees(false);
        await apart.click();
        await t.settle();
        assert.equal((await t.calls("gitInit")).length,0);
        await t.agrees(true);
        await apart.click();
        assert.equal((await t.open("gitInit")).params.inside,true);
    },
    async "taking back one file leaves the others staged, and stops when the file got a new part"(t) {
        const kept = row("b.txt"), mine = row("a.txt","unstaged"), {now} = await begin(t,{one:status("one",{changes:[kept,mine]})});
        const takeBack = async () => { await t.page.getByText("a.txt",{exact:true}).first().click({button:"right"}); await t.page.getByRole("menuitem",{name:/되돌리기/}).click(); };
        // Somebody stages it at this moment.
        await now({one:status("one",{changes:[kept,row("a.txt","staged"),mine]})});
        await takeBack();
        await t.page.getByText(/방금 파일이 또 바뀌었습니다/).waitFor();
        assert.equal((await t.calls("gitRun")).length,0);
        await now({one:status("one",{changes:[kept,mine]})});
        await t.tell("git.changed",{project});
        await t.page.waitForTimeout(400);
        await takeBack();
        const first = await t.open("gitRun");
        assert.deepEqual(first.params.request,{kind:"unstage",files:[kept.id]});
        const loose = row("b.txt","unstaged");
        await now({one:status("one",{changes:[loose,mine]})});
        await t.answer(first.number,{state:"done"});
        const stash = await t.open("gitRun");
        assert.deepEqual([stash.params.request.kind,stash.params.request.files],["stash",[mine.id]]);
        await now({one:status("one",{changes:[loose]})});
        await t.answer(stash.number,done);
        const last = await t.open("gitRun");
        assert.deepEqual(last.params.request,{kind:"stage",files:[loose.id]});
    },
    async "a branch that follows one of this computer says why there is nothing to pull"(t) {
        await begin(t,{one:status("one",{branch:"topic",upstream:"main",ahead:0,behind:1})});
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await t.scope({project,checkout:"two"});
        await t.settle();
        await t.scope({project,checkout:"one"});
        await t.settle();
        const pull = t.page.getByRole("button",{name:"Pull",exact:true});
        assert.equal(await pull.getAttribute("aria-disabled"),"true");
        await pull.click({force:true});
        assert.equal((await t.calls("gitRun")).length,0);
    },
    async "blanks are compared again where nobody can turn that on"(t) {
        await begin(t);
        const open = async () => { await t.page.getByText("a.txt",{exact:true}).first().click(); await t.settle(); }, blank = async () => (await t.calls("gitDiff")).at(-1).params.whitespace;
        await open();
        await t.page.getByRole("button",{name:"공백 무시"}).click();
        await t.settle();
        assert.equal(await blank(),false);
        await t.page.getByRole("button",{name:"간단히",exact:true}).click();
        await t.settle();
        await t.page.locator(".git-graph [role=option]").first().click();
        await t.settle();
        await open();
        assert.equal(await blank(),true);
    },
    async "a search says how many commits it leaves out, and an old one is not called lost"(t) {
        await begin(t);
        const commits = Array.from({length:25},(_,i) => ({sha:String(i).padStart(40,"a"),subject:"일 " + i,author:"나",at:1}));
        await t.on("gitSearch",{answer:{commits}});
        await t.on("gitCommitDetail",{answer:{sha:commits[0].sha,parents:[],subject:"일 0",body:"",files:[]}});
        await t.page.getByRole("searchbox",{name:"커밋 찾기"}).fill("나의 일");
        await t.page.keyboard.press("Enter");
        await t.page.getByRole("menuitem",{name:"5개 더 있음"}).waitFor();
        await t.page.getByRole("menuitem",{name:/일 0/}).click();
        await t.page.getByText(/최근 커밋 30만 개에 없습니다/).waitFor();
    },
    async "a push goes nowhere by itself once the folder is on another branch than the user saw"(t) {
        const refs = {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}, moved = {branch:"feature",head:"2".repeat(40)};
        const press = async (behind = 0) => {
            const {now} = await begin(t,{one:status("one",{upstream:"origin/main",ahead:1,behind})});
            await t.on("gitReferences",{answer:refs});
            await t.scope({project,checkout:"two"});
            await t.scope({project,checkout:"one"});
            await t.settle();
            await t.on("gitPreview",{answer:{ids:{address:"a",remote:"r",...moved},warnings:[],facts:{branch:"feature",target:"origin/main",files:[]}}});
            await t.page.getByRole("button",{name:"Push",exact:true}).click();
            return now;
        };
        const refused = async () => {
            await t.page.getByRole("dialog").getByText(/보내지 않았습니다/).waitFor();
            assert.equal((await t.calls("gitRun")).length,0);
        };
        await press();
        await refused();
        await t.page.keyboard.press("Escape");
        await t.close();
        // The question about commits on both sides is open while the agent switches.
        const now = await press(1);
        await t.page.getByRole("combobox",{name:"방법"}).click();
        await t.page.getByRole("option",{name:/내 커밋으로 바꾸기/}).click();
        await now({one:status("one",{...moved,upstream:"origin/feature",ahead:1,behind:0})});
        await t.tell("git.changed",{project});
        await t.page.waitForTimeout(400);
        await t.page.getByRole("button",{name:"계속",exact:true}).click();
        await refused();
        assert.equal(await t.page.getByRole("textbox",{name:"원격 브랜치"}).inputValue(),"main","what the user was asked about");
    },
    async "the check mark to correct the last commit goes when another commit is the last one"(t) {
        const {message,commit,now} = await begin(t), box = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"}), next = "2".repeat(40);
        await t.on("gitCommitDetail",{answer:{sha:"1".repeat(40),parents:[],subject:"지난 일",body:"",files:[]}});
        await box.check();
        await t.settle();
        // The agent has committed, and the panel has not looked since.
        await t.on("gitPreview",{answer:{ids:{index:"i",head:next,branch:"main"},warnings:[],facts:{files:[row("a.txt")]}}});
        const refused = async () => {
            const dialog = t.page.getByRole("dialog");
            await dialog.getByText(/마지막 커밋이 바뀌었습니다/).waitFor();
            assert.equal(await dialog.getByRole("button",{name:"커밋",exact:true}).getAttribute("aria-disabled"),"true");
            assert.equal((await t.calls("gitRun")).length,runs);
            await t.page.keyboard.press("Escape");
        };
        let runs = 0;
        await commit.click();
        await refused();
        // The agent commits while the dialog is open.
        const files = [row("a.txt")];
        await t.on("gitPreview",{answer:{ids:{index:"i",head:"1".repeat(40),branch:"main"},warnings:[],facts:{files}}});
        await t.page.getByRole("button",{name:"확인 후 커밋…"}).click();
        const go = t.page.getByRole("dialog").getByRole("button",{name:"커밋",exact:true});
        await t.settle();
        await go.click();
        runs = 1;
        await t.fail((await t.open("gitRun")).number,{code:"changed",details:{now:{ids:{index:"i",head:next,branch:"main"},warnings:[],facts:{files}},differs:["head"]}});
        await refused();
        await now({one:status("one",{head:next})});
        await t.tell("git.changed",{project});
        await t.page.getByText(/마지막 커밋이 바뀌어/).waitFor();
        assert.equal(await box.isChecked(),false);
        assert.equal(await message.inputValue(),"");
    },
    async "a pull goes on from the state after the fetch, also while the panel is hidden"(t) {
        const refs = {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}, tracked = {upstream:"origin/main",ahead:0,behind:0};
        const press = async () => {
            const {now} = await begin(t,{one:status("one",tracked)});
            await t.on("gitReferences",{answer:refs});
            await t.scope({project,checkout:"two"});
            await t.scope({project,checkout:"one"});
            await t.settle();
            await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{}}});
            await t.page.getByRole("button",{name:"Pull",exact:true}).click();
            return {now,fetched:await t.open("gitRun")};
        };
        const hidden = await press();
        await t.visible(false);
        await hidden.now({one:status("one",{...tracked,behind:2})});
        await t.answer(hidden.fetched.number,{state:"done"});
        const merge = await t.open("gitRun");
        assert.deepEqual([merge.params.request.kind,merge.params.request.source],["merge","refs/remotes/origin/main"]);
        await t.answer(merge.number,done);
        await t.settle();
        await t.close();
        const {now,fetched} = await press(), before = (await t.calls("gitRun")).length;
        await now({one:status("one",{branch:"feature",head:"2".repeat(40),upstream:"origin/feature",ahead:0,behind:1})});
        await t.answer(fetched.number,{state:"done"});
        await t.page.getByText(/현재 브랜치가 바뀌어 합치지 않았습니다/).waitFor();
        assert.equal((await t.calls("gitRun")).length,before);
    },
    async "a file that became a link shows its lines and the place of the link, and nothing else"(t) {
        await begin(t);
        await t.on("gitDiff",{answer:{...lines,lines:["diff --git a/a.txt b/a.txt","deleted file mode 100644","index 1..0","--- a/a.txt","+++ /dev/null","@@ -1 +0,0 @@","-내용",
            "diff --git a/a.txt b/a.txt","new file mode 120000","index 0..2","--- /dev/null","+++ b/a.txt","@@ -0,0 +1 @@","+다른/곳","\\ No newline at end of file"]}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.page.getByText("다른/곳").waitFor();
        const text = await t.page.locator(".git-code").innerText();
        assert.match(text,/내용/);
        assert.doesNotMatch(text,/dev\/null|b\/a\.txt/);
        assert.equal(text.split("줄 끝에 줄바꿈 없음").length,2,text);
    },
    async "saving without the view of all of Git never corrects the last commit"(t) {
        const {message} = await begin(t), box = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"}), text = t.page.locator(".git-commit textarea");
        await t.on("gitCommitDetail",{answer:{sha:"1".repeat(40),parents:[],subject:"지난 일",body:"",files:[]}});
        await box.check();
        await t.settle();
        assert.equal(await message.inputValue(),"지난 일");
        await simple(t);
        assert.equal(await text.inputValue(),"");
        await text.fill("새 일");
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        assert.deepEqual((await t.open("gitRun")).params.request,{kind:"commit",message:"새 일"});
        await t.page.getByRole("button",{name:"Git 전체 보기",exact:true}).click();
        assert.equal(await box.isChecked(),false);
    },
    async "saving asks first when the folder went to another branch while the files were staged"(t) {
        const {now} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})}), moved = {branch:"feature",head:"2".repeat(40)};
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("새 일");
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        assert.equal(stage.params.request.kind,"stage");
        await now({one:status("one",{...moved,index:"j"})});
        await t.on("gitPreview",{answer:{ids:{index:"j",...moved},warnings:[],facts:{branch:"feature",files:[row("a.txt")]}}});
        await t.answer(stage.number,{state:"done"});
        await t.page.getByRole("dialog").getByText(/확인한 뒤 바뀐 내용이 있습니다/).waitFor();
        assert.equal((await t.calls("gitRun")).length,1);
    },
    async "a push from a branch that follows one of another name asks where to, and offers its own name"(t) {
        for (const [ahead,behind] of [[1,0],[1,2]]) {
            const {now} = await begin(t,{one:status("one",{branch:"fix",upstream:"origin/main",ahead,behind})});
            await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
            await t.scope({project,checkout:"two"});
            await t.scope({project,checkout:"one"});
            await t.settle();
            await t.on("gitPreview",{answer:{ids:{address:"a",remote:"",head:"1".repeat(40),branch:"fix"},warnings:[],facts:{branch:"fix",target:"origin/fix"}}});
            const before = (await t.calls("gitRun")).length;
            await t.page.getByRole("button",{name:"Push",exact:true}).click();
            const dialog = t.page.getByRole("dialog");
            await dialog.getByText(/이름이 다른 origin\/main/).first().waitFor();
            assert.equal((await t.calls("gitRun")).length,before);
            assert.equal(await dialog.getByRole("textbox",{name:"원격 브랜치"}).inputValue(),"fix");
            assert.match(await t.page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.closest("label,.ui-field")?.textContent ?? ""),/보낼 곳/);
            await t.settle();
            await dialog.getByRole("button",{name:"Push",exact:true}).click();
            const run = await t.open("gitRun");
            assert.deepEqual(run.params.request,{kind:"push",remote:"origin",target:"fix",upstream:true});
            await now({one:status("one",{branch:"fix",upstream:"origin/fix",ahead:0,behind:0})});
            await t.answer(run.number,done);
            await t.page.getByText("origin/fix에 보냈습니다.",{exact:true}).waitFor();
            await t.close();
        }
    },
    async "a push of a new branch begins in the name of the branch, not in the list of remotes"(t) {
        await begin(t,{one:status("one",{branch:"fix",upstream:undefined,ahead:0,behind:0})});
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await t.scope({project,checkout:"two"});
        await t.scope({project,checkout:"one"});
        await t.settle();
        await t.on("gitPreview",{answer:{ids:{address:"a",remote:"",head:"1".repeat(40),branch:"fix"},warnings:[],facts:{branch:"fix",target:"origin/fix"}}});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const name = t.page.getByRole("dialog").getByRole("textbox",{name:"원격 브랜치"});
        await name.waitFor();
        assert.ok(await name.evaluate(field => field === document.activeElement));
    },
    async "a push goes to the followed branch of another name without a question once the user wants it for good"(t) {
        const {now} = await begin(t,{one:status("one",{branch:"fix",upstream:"origin/main",ahead:1,behind:0})});
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await t.scope({project,checkout:"two"});
        await t.scope({project,checkout:"one"});
        await t.settle();
        await t.on("gitPreview",{answer:{ids:{address:"a",remote:"",head:"1".repeat(40),branch:"fix"},warnings:[],facts:{branch:"fix",target:"origin/main"}}});
        const push = t.page.getByRole("button",{name:"Push",exact:true}), dialog = t.page.getByRole("dialog");
        await push.click();
        await dialog.getByRole("combobox",{name:"보낼 곳"}).click();
        await t.page.getByRole("option",{name:/^origin\/main/}).click();
        assert.equal(await dialog.getByRole("textbox",{name:"원격 브랜치"}).inputValue(),"main");
        await dialog.getByRole("checkbox",{name:"이 원격 브랜치를 계속 사용"}).click();
        await t.settle();
        await dialog.getByRole("button",{name:"Push",exact:true}).click();
        const first = await t.open("gitRun");
        assert.deepEqual(first.params.request,{kind:"push",remote:"origin",target:"main"});
        await t.answer(first.number,done);
        await dialog.waitFor({state:"hidden"});
        await t.settle();
        // It was for that one time only.
        await push.click();
        await dialog.getByRole("combobox",{name:"보낼 곳"}).waitFor();
        await t.page.keyboard.press("Escape");
        await dialog.waitFor({state:"hidden"});
        await now({one:status("one",{branch:"fix",upstream:"origin/main",meant:true,ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await push.click();
        const second = await t.open("gitRun");
        assert.deepEqual(second.params.request,{kind:"push",remote:"origin",target:"main"});
        assert.equal(await dialog.count(),0);
        await t.answer(second.number,done);
    },
    async "a push from a branch that CCC named itself goes to the one that it stands for"(t) {
        const {repositories,now} = await begin(t,{one:status("one",{branch:"main-2",upstream:"origin/main",ahead:1,behind:0})});
        repositories[0].standIn = {branch:"main-2",upstream:"origin/main"};
        await t.on("gitRepositories",{answer:{repositories}});
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await t.on("gitPreview",{answer:{ids:{address:"a",remote:"",head:"1".repeat(40),branch:"main-2"},warnings:[],facts:{branch:"main-2",target:"origin/main"}}});
        await t.close();
        await t.panel("git",{project,checkout:"one"});
        await t.settle();
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const run = await t.open("gitRun");
        assert.deepEqual(run.params.request,{kind:"push",remote:"origin",target:"main"});
        assert.equal(await t.page.getByRole("dialog").count(),0);
        await t.answer(run.number,done);
        await t.settle();
        // Sent to an own copy of the project, it still has the name that the user knows.
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin","fork"],truncated:false}});
        await now({one:status("one",{branch:"main-2",upstream:"origin/main",pushRemote:"fork",refs:"r2",ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dialog = t.page.getByRole("dialog");
        assert.equal(await dialog.getByRole("textbox",{name:"원격 브랜치"}).inputValue(),"main");
        assert.match(await dialog.getByRole("combobox",{name:"원격"}).textContent(),/fork/);
        assert.equal(await dialog.getByRole("combobox",{name:"보낼 곳"}).count(),0);
    },
    async "taking back one file leaves a staged file alone that Git would not list again"(t) {
        const added = row("b.log","staged","A"), mine = row("a.txt","unstaged");
        await begin(t,{one:status("one",{changes:[added,mine]})});
        await t.on("gitPreview",{answer:"=>asked.request.kind === 'unstage' ? {ids:{},warnings:[],facts:{ignored:['b.log']}} : {ids:{},warnings:[],facts:{},blocked:{code:'others-staged',message:'먼저 커밋하세요: b.log'}}"});
        await t.page.getByText("a.txt",{exact:true}).first().click({button:"right"});
        await t.page.getByRole("menuitem",{name:/되돌리기/}).click();
        await t.page.getByRole("dialog").getByText("먼저 커밋하세요: b.log").waitFor();
        assert.equal((await t.calls("gitRun")).length,0);
    },
    async "the keys act on the file that the user went to, wherever it stands by now"(t) {
        const of = (...paths) => status("one",{changes:paths.map(path => row(path,"unstaged"))}), {now} = await begin(t,{one:of("b.txt","c.txt","d.txt")});
        const list = t.page.getByRole("listbox",{name:"변경된 파일"}), current = list.locator(".git-row.current");
        const news = async (...paths) => { await now({one:of(...paths)}); await t.tell("git.changed",{project,data:{repository:"one"}}); await t.page.waitForTimeout(400); await t.settle(); };
        const staged = async key => { await t.page.keyboard.press(key); return (await t.open("gitRun")); };
        await list.focus();
        for (const key of ["Home","ArrowDown","ArrowDown"]) await t.page.keyboard.press(key);
        assert.match(await current.innerText(),/c\.txt/);
        await news("a.txt","b.txt","c.txt","d.txt");
        assert.match(await current.innerText(),/c\.txt/);
        const first = await staged("Space");
        assert.deepEqual(first.params.request.files,["unstagedc.txt"]);
        // The user goes on with the next one.
        await now({one:of("a.txt","b.txt","d.txt")});
        await t.answer(first.number,{state:"done"});
        await t.settle();
        assert.match(await current.innerText(),/d\.txt/);
        // It goes without the user. Nothing takes its place by itself.
        await news("a.txt","b.txt","e.txt");
        assert.equal(await current.count(),0);
        const before = (await t.calls("gitRun")).length;
        await t.page.keyboard.press("Space");
        await t.settle();
        assert.equal((await t.calls("gitRun")).length,before);
        await t.page.keyboard.press("ArrowUp");
        assert.match(await current.innerText(),/e\.txt/);
    },
    async "a remote branch is not worked on in a branch that follows another remote"(t) {
        await begin(t);
        const sha = "1".repeat(40), remote = {name:"upstream/main",ref:"refs/remotes/upstream/main",sha,current:false}, main = {name:"main",ref:"refs/heads/main",sha,current:false,upstream:"refs/remotes/origin/main"};
        const refs = branches => t.on("gitReferences",{answer:{branches,remotes:[remote],tags:[],stashes:[],worktrees:[],remoteNames:["origin","upstream"],truncated:false}});
        const go = async () => {
            await t.scope({project,checkout:"two"});
            await t.scope({project,checkout:"one"});
            await t.settle();
            await t.page.getByRole("searchbox",{name:"브랜치 찾기"}).fill("upstream");
            const line = t.page.locator(".git-refs .git-row",{hasText:"upstream/main"}).first();
            await line.hover();
            await line.getByRole("button",{name:"전환",exact:true}).click();
        };
        await refs([main]);
        await go();
        const dialog = t.page.getByRole("dialog");
        await dialog.getByText(/main 브랜치는 origin\/main을\(를\) 따라갑니다/).waitFor();
        await t.settle();
        await dialog.getByRole("button",{name:"만들기",exact:true}).click();
        const made = await t.open("gitRun");
        assert.deepEqual(made.params.request,{kind:"branch-create",name:"upstream-main",from:sha,follow:remote.ref,switch:true});
        await t.answer(made.number,done);
        await refs([{...main,name:"upstream-main",ref:"refs/heads/upstream-main",upstream:remote.ref},main]);
        await go();
        assert.deepEqual((await t.open("gitRun")).params.request,{kind:"switch",branch:"refs/heads/upstream-main"});
    },
    async "the message of a commit that is taken back is there although the user was about to correct it"(t) {
        const {message,commit,now} = await begin(t), next = "2".repeat(40), box = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"});
        await message.fill("새 일");
        await commit.click();
        const made = await t.open("gitRun");
        await now({one:status("one",{head:next})});
        await t.answer(made.number,{state:"done",head:next});
        await t.settle();
        await t.on("gitCommitDetail",{answer:{sha:next,parents:["1".repeat(40)],subject:"새 일",body:"",files:[]}});
        await box.check();
        await t.settle();
        assert.equal(await message.inputValue(),"새 일");
        await t.page.getByRole("button",{name:"되돌리기",exact:true}).click();
        const back = await t.open("gitRun");
        assert.equal(back.params.request.kind,"uncommit");
        await now({one:status("one")});
        await t.answer(back.number,{state:"done",head:"1".repeat(40)});
        await t.settle();
        assert.equal(await box.isChecked(),false);
        assert.equal(await message.inputValue(),"새 일");
    },
    async "a file without changed lines says why in words, and so do lines that differ only in their end"(t) {
        await begin(t);
        const file = t.page.getByText("a.txt",{exact:true}).first(), box = t.page.locator(".git-diff"), open = async (changed,more = {}) => {
            await t.on("gitDiff",{answer:{...lines,lines:changed,...more}});
            await file.click();
            await t.settle();
            return (await box.innerText()).replace(/\s+/g," ");
        };
        const head = "diff --git a/a.txt b/a.txt", said = async (changed,words,more) => {
            const text = await open(changed,more);
            assert.ok(text.includes(words),text);
            assert.doesNotMatch(text,/diff --git|similarity|mode \d/);
        };
        await said([head,"similarity index 100%","rename from b.txt","rename to a.txt"],"내용은 그대로입니다");
        await said([head,"old mode 100644","new mode 100755"],"모드 100644 → 100755 · 내용은 그대로입니다",{oldMode:"100644",newMode:"100755"});
        await said([head,"new file mode 100644","index 000..e69"],"빈 파일");
        await said([],"표시할 줄이 없습니다");
        await said(["@@ -1,2 +1,2 @@","-one\r","-two\r","+one","+two"],"줄바꿈 CRLF → LF");
        assert.doesNotMatch(await open(["@@ -1,2 +1,2 @@"," a\r","-one\r","+two\r"]),/CRLF/);
        // Side by side the missing line end is all that differs, too.
        await t.page.getByRole("button",{name:"나란히"}).click();
        assert.match(await open(["@@ -1 +1 @@","-two","\\ No newline at end of file","+two"]),/줄 끝에 줄바꿈 없음/);
    },
    async "the lines of a file do not creep up when it is read again"(t) {
        const {now} = await begin(t), long = first => ({...lines,lines:["@@ -1,400 +1,400 @@",...Array.from({length:400},(_,i) => " 줄 " + i),"+" + first]});
        await t.on("gitDiff",{answer:long("1")});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.settle();
        const code = t.page.locator(".git-code");
        for (const seen of ["2","3"]) {
            await t.on("gitDiff",{answer:long(seen)});
            await now({one:status("one",{changes:[{...row("a.txt"),seen}]})});
            const asked = (await t.calls("gitDiff")).length;
            await t.tell("git.changed",{project});
            await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "gitDiff").length > n,asked,{timeout:8000});
            await t.settle();
        }
        assert.equal(await code.evaluate(e => e.scrollTop),0);
    },
    async "a file that could not be read is read again as soon as the folder can be"(t) {
        await begin(t);
        await t.on("gitDiff",{failure:{code:"offline",kind:"outside"}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.page.getByText("읽지 못했습니다",{exact:true}).waitFor();
        // The folder cannot be read either, and that takes the place of the first message.
        const good = {answer:{unchanged:true}};
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await t.tell("git.changed",{project});
        await t.settle();
        await t.on("gitDiff",{answer:lines});
        await t.on("gitStatus",good);
        await t.tell("git.changed",{project});
        await t.page.locator(".git-code").getByText("two",{exact:true}).waitFor();
        assert.equal(await t.page.locator(".git-notice").isVisible(),false);
    },
    async "a folder without Git keeps its way on, also after something else was said and closed"(t) {
        await begin(t);
        await t.on("gitStatus",{failure:{code:"not-a-repository",text:"Git 저장소가 아닙니다."}});
        await t.scope({project,checkout:"two"});
        const start = t.page.getByRole("button",{name:"변경 기록 시작"}), close = t.page.locator(".git-notice").getByRole("button",{name:"닫기"});
        await start.waitFor();
        assert.equal(await close.count(),0,"there would be nothing left in the panel");
        await start.click();
        await t.fail((await t.open("gitInit")).number,{});
        await t.page.getByText("지금은 할 수 없습니다").waitFor();
        await close.click();
        await t.page.getByText(/아직 변경을 기록하지 않습니다/).waitFor();
    },
    async "the keys go on in a list when the pressed button goes away"(t) {
        const {now} = await begin(t), at = () => t.page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
        const press = async button => { await button.focus(); await t.page.keyboard.press("Enter"); await t.settle(); };
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.settle();
        await press(t.page.getByRole("button",{name:"파일 비교 닫기"}));
        assert.equal(await at(),"변경된 파일");
        await press(t.page.getByRole("button",{name:"간단히",exact:true}));
        assert.equal(await at(),"커밋 그래프");
        await press(t.page.getByRole("button",{name:"Git 전체 보기",exact:true}));
        assert.equal(await at(),"변경된 파일");
        // Of the next conflict it is the list of its places, where the same key solves nothing yet.
        const both = ["a.txt","b.txt"].map(path => row(path,"conflict","UU")), side = text => ({exists:true,text,label:"x"});
        const text = "<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> b\n";
        await t.on("gitConflict",{answer:"=>({id:asked.id,path:asked.id.slice(8),seen:'1',base:" + JSON.stringify(side("0")) + ",ours:" + JSON.stringify(side("1")) + ",theirs:" + JSON.stringify(side("2")) + ",result:{editable:true,text:" + JSON.stringify(text) + "}})"});
        await now({one:status("one",{changes:both,conflicts:2})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText("b.txt",{exact:true}).first().waitFor();
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.settle();
        for (const [left,next] of [[[both[1]],"남은 충돌"],[[],"변경된 파일"]]) {
            await t.page.getByRole("button",{name:"위쪽 사용"}).click();
            await press(t.page.getByRole("button",{name:"이 내용으로 해결"}));
            const run = await t.open("gitRun");
            await now({one:status("one",{changes:left,conflicts:left.length})});
            await t.answer(run.number,done);
            await t.page.waitForFunction(wanted => (document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName) === wanted,next,{timeout:8000});
        }
    },
    async "the menu key opens the menu of a changed file"(t) {
        await begin(t);
        const list = t.page.getByRole("listbox",{name:"변경된 파일"});
        await list.focus();
        await t.page.keyboard.press("End");
        await t.page.keyboard.press("Shift+F10");
        await t.page.getByRole("menuitem",{name:"변경 되돌리기"}).waitFor();
        await t.page.keyboard.press("Escape");
        assert.equal(await list.evaluate(e => e === document.activeElement),true);
    },
    async "the message of a commit that is taken back is handed back if the box is in use"(t) {
        const {message,commit,now} = await begin(t), next = "2".repeat(40);
        await message.fill("긴 설명");
        await commit.click();
        const made = await t.open("gitRun");
        await now({one:status("one",{head:next})});
        await t.answer(made.number,{state:"done",head:next});
        await t.settle();
        await message.fill("쓰던 글");
        await t.on("gitCommitDetail",{answer:{sha:next,parents:["1".repeat(40)],subject:"긴 설명",body:"",files:[]}});
        await t.page.getByRole("button",{name:"되돌리기",exact:true}).click();
        const back = await t.open("gitRun");
        await now({one:status("one")});
        await t.answer(back.number,{state:"done",head:"1".repeat(40)});
        await t.page.locator(".git-output",{hasText:"긴 설명"}).waitFor();
        assert.equal(await message.inputValue(),"쓰던 글");
        assert.equal(await t.page.getByText(/입력란에 그대로/).count(),0);
    },
    async "a low window shows the list of files beside the lines of one"(t) {
        await begin(t);
        const list = t.page.getByRole("listbox",{name:"변경된 파일"}), height = () => list.evaluate(e => e.clientHeight);
        for (const [width,tall] of [[380,500],[380,700],[1360,500]]) {
            await t.page.setViewportSize({width,height:tall});
            await t.page.getByText("a.txt",{exact:true}).first().click();
            await t.settle();
            assert.ok(await height() >= 56,`${width} x ${tall}: ${await height()}`);
            await t.page.getByRole("button",{name:"파일 비교 닫기"}).click();
        }
    },
    async "a commit can be written and made while the lines of a file are open in a low window"(t) {
        const {message,commit} = await begin(t), box = t.page.locator(".git-commit");
        const amend = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"});
        for (const [width,tall] of [[380,500],[380,700],[1360,500],[1360,630]]) {
            await t.page.setViewportSize({width,height:tall});
            await t.page.getByText("a.txt",{exact:true}).first().click();
            await t.settle();
            assert.ok(await message.isVisible() && await commit.isVisible(),`${width} x ${tall}`);
            const seen = await box.evaluate(e => ({height:e.clientHeight,cut:e.scrollWidth > e.clientWidth,below:e.getBoundingClientRect().bottom > e.closest(".git-work").getBoundingClientRect().bottom + 1}));
            assert.ok(seen.height < 60 && !seen.cut && !seen.below,`${width} x ${tall}: ${JSON.stringify(seen)}`);
            await t.page.getByRole("button",{name:"파일 비교 닫기"}).click();
        }
        // What counts is seen.
        await amend.check();
        await t.page.getByText("a.txt",{exact:true}).first().click();
        assert.ok(await amend.isVisible());
    },
    async "a range of the Shift key gets smaller again, and leaves alone what was picked before"(t) {
        await begin(t,{one:status("one",{changes:["a","b","c","d","e"].map(name => row(name,"unstaged"))})});
        const line = name => t.page.locator(".git-work .git-row",{has:t.page.getByText(name,{exact:true})});
        const picked = () => t.page.locator(".git-work .git-row[aria-selected=true] .file").allTextContents();
        await line("e").click({modifiers:["Control"]});
        await line("b").click({modifiers:["Control"]});
        await line("b").click({modifiers:["Control"]});
        for (const [key,names] of [["Shift+ArrowDown","bce"],["Shift+ArrowDown","bcde"],["Shift+ArrowDown","bcde"],["Shift+ArrowUp","bcde"],["Shift+ArrowUp","bce"],["Shift+ArrowUp","be"],["Shift+ArrowUp","abe"]]) {
            await t.page.keyboard.press(key);
            assert.equal((await picked()).join(""),names,key);
        }
        await line("d").click({modifiers:["Shift"]});
        assert.equal((await picked()).join(""),"bcde");
    },
    async "what is pressed or has the keys in the list of moves outlives a change from elsewhere"(t) {
        const {now} = await begin(t), move = n => ({sha:String(n).repeat(40),name:"HEAD@{0}",action:"commit",at:n,subject:"이동 " + n,lost:false});
        const moves = async (...list) => {
            await t.on("gitReflog",{answer:{entries:list.map(move)}});
            await now({one:status("one",{refs:"r" + list.join("")})});
            const before = (await t.calls("gitReflog")).length;
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "gitReflog").length > n,before);
            await t.settle();
        };
        await t.on("gitReflog",{answer:{entries:[move(1)]}});
        await t.page.getByRole("tab",{name:"복구",exact:true}).click();
        const look = n => t.page.locator(".git-card",{hasText:"이동 " + n}).getByRole("button",{name:"내용 보기"}), {x,y,width,height} = await look(1).boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await moves(2,1);
        await t.page.mouse.up();
        await t.open("gitCommitDetail");
        await t.page.getByRole("tab",{name:"복구",exact:true}).click();
        await look(2).waitFor();
        const back = t.page.locator(".git-card",{hasText:"이동 1"}).getByRole("button",{name:"새 브랜치로 되살리기"});
        await back.focus();
        await moves(3,2,1);
        await look(3).waitFor();
        assert.ok(await back.evaluate(e => e === document.activeElement),"the same button");
        await moves(3);
        await back.waitFor({state:"detached"});
        assert.equal(await t.page.evaluate(() => document.activeElement.ariaLabel),"복구");
    },
    async "a merge that is ended here gives the typed solution back at once, and closing that keeps the keys"(t) {
        const conflict = {id:"c1",seen:"1",path:"a.txt",kind:"양쪽에서 수정",base:{label:"원본",exists:true,text:"1\n"},ours:{label:"현재",exists:true,text:"2\n"},theirs:{label:"가져올 쪽",exists:true,text:"3\n"},
            result:{label:"파일",exists:true,text:"<<<<<<< a\n2\n=======\n3\n>>>>>>> b\n",editable:true,crlf:false}};
        await t.on("gitConflict",{answer:conflict});
        const {now} = await begin(t,{one:status("one",{conflicts:1,operation:{kind:"merge"},changes:[{...row("a.txt","conflict","UU"),id:"c1"}]})});
        await t.page.locator(".git-work .git-row",{hasText:"a.txt"}).click();
        await t.page.locator(".git-conflict textarea").fill("쓰던 해결");
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{}}});
        await t.page.getByRole("button",{name:/^중단/}).first().click();
        const agree = t.page.locator("dialog[open]").getByRole("button",{name:"중단",exact:true});
        if (await agree.isVisible({timeout:1000}).catch(() => false)) await agree.click();
        const run = await t.open("gitRun");
        assert.equal(run.params.request.kind,"abort");
        await now({one:status("one",{changes:[],stamp:"after"})});
        await t.answer(run.number,done);
        await t.page.locator(".git-returned",{hasText:"쓰던 해결"}).waitFor();
        assert.equal(await t.page.getByText(/다른 곳에서 없어져/).count(),0);
        assert.equal(await t.page.locator(".git-conflict textarea:visible").count(),0);
        await t.page.locator(".git-returned").getByRole("button",{name:"닫기"}).click();
        assert.equal(await t.page.evaluate(() => document.activeElement.getAttribute("role")),"listbox");
    },
    async "a search says why it finds nothing, and takes that back with the next one"(t) {
        await begin(t);
        const search = t.page.getByRole("searchbox",{name:"커밋 찾기"}), nothing = t.page.getByText(/맞는 커밋이 없습니다/), short = t.page.getByText(/두 글자부터/), sha = "a".repeat(40);
        const find = async (words,commits) => {
            await t.on("gitSearch",{answer:{commits}});
            await search.fill(words);
            await search.press("Enter");
            await t.settle();
        };
        await find("고",[]);
        await short.waitFor();
        await find("없는말",[]);
        await nothing.waitFor();
        assert.equal(await short.count(),0);
        await t.on("gitCommitDetail",{answer:{sha,subject:"일",author:"나",email:"n@x",at:1,committer:"나",committedAt:1,body:"",parents:[],files:[],truncated:false}});
        await find("aaaaaaa",[{sha,subject:"일",author:"나",at:1}]);
        await t.page.locator(".git-detail",{hasText:"일"}).waitFor();
        assert.equal(await nothing.count(),0);
    },
    async "in the plain view a save that is left takes back what it staged, and nothing is taken back before the first one"(t) {
        const {now} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged"),row("b.txt")]})});
        await simple(t);
        await t.page.getByRole("textbox",{name:"무엇을 바꿨는지 적어 두세요"}).fill("첫 일");
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{},blocked:{code:"no-author",message:"이름이 없습니다."}}});
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const staged = await t.open("gitRun");
        assert.equal(staged.params.request.kind,"stage");
        await now({one:status("one",{changes:[row("a.txt"),row("b.txt")]})});
        await t.answer(staged.number,done);
        const sheet = t.page.locator("dialog[open]");
        await sheet.getByLabel("이름",{exact:true}).fill("나");
        await t.on("gitAuthor",{answer:{}});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{author:"나"}}});
        await sheet.getByLabel("이메일").press("Enter");
        await sheet.getByText("작성자").waitFor();
        assert.ok(await sheet.evaluate(e => e.contains(document.activeElement) && !document.activeElement.matches("button,input")),"the keys stay in the dialog");
        await sheet.getByRole("button",{name:"닫기"}).click();
        const back = await t.open("gitRun");
        assert.deepEqual(back.params.request,{kind:"unstage",files:["stageda.txt"]});
        await now({one:status("one",{head:"",changes:[row("a.txt","untracked","?")]})});
        await t.answer(back.number,done);
        await t.settle();
        await t.page.locator(".git-work .git-row",{hasText:"a.txt"}).hover();
        await t.page.getByRole("button",{name:"이 파일의 변경 되돌리기"}).first().click();
        await t.page.getByText(/아직 저장한 적이 없어/).waitFor();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
    },
    async "the keys stay near when a remark goes away or is sent"(t) {
        await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})});
        await simple(t);
        await t.page.locator(".git-work .git-row",{hasText:"a.txt"}).click();
        const words = t.page.getByRole("textbox",{name:"의견"}), at = () => t.page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.getAttribute("role") ?? document.activeElement.tagName);
        for (const n of [0,1]) {
            await t.page.locator(".git-code .gutter.talk").nth(n).click();
            await words.fill("고쳐 주세요 " + n);
            await t.page.getByRole("button",{name:"의견 추가"}).click();
        }
        const remove = t.page.getByRole("button",{name:"의견 지우기"});
        await remove.first().press("Enter");
        await t.settle();
        assert.equal(await at(),"남긴 의견");
        await remove.first().press("Enter");
        await t.settle();
        assert.notEqual(await at(),"BODY");
        assert.equal(await t.page.locator(".git-review").isVisible(),false);
    },
    async "a button of an unfinished merge gets its click and keeps the keys while an agent changes files"(t) {
        const merging = (...names) => status("one",{operation:{kind:"merge"},changes:names.map(name => row(name))}), {now} = await begin(t,{one:merging("a.txt")});
        const change = async (...names) => {
            await now({one:merging(...names)});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.page.getByText(names.at(-1),{exact:true}).first().waitFor();
            await t.settle();
        };
        const abort = t.page.locator(".git-op").getByRole("button",{name:"중단"});
        await abort.focus();
        await change("a.txt","b.txt");
        assert.ok(await abort.evaluate(e => e === document.activeElement));
        const {x,y,width,height} = await abort.boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await change("a.txt","b.txt","c.txt");
        await t.page.mouse.up();
        await t.page.locator("dialog[open]",{hasText:"중단"}).waitFor();
    },
    async "the choice of the parent keeps the keys when the files of the other one are shown"(t) {
        await begin(t);
        const sha = "a".repeat(40), parents = ["b".repeat(40),"c".repeat(40)];
        await t.on("gitSearch",{answer:{commits:[{sha,subject:"합침",author:"나",at:1}]}});
        await t.on("gitCommitDetail",{answer:"=>({sha:asked.commit,subject:'합침',author:'나',email:'n@x',at:1,committer:'나',committedAt:1,body:'',parents:" + JSON.stringify(parents) + ",files:[{path:asked.parent ? 'zweite' : 'erste',code:'M'}],truncated:false})"});
        await t.page.getByRole("searchbox",{name:"커밋 찾기"}).fill("합침");
        await t.page.keyboard.press("Enter");
        const parent = t.page.locator(".git-detail [data-key=parent]");
        await parent.press("Enter");
        await t.page.getByRole("option",{name:/^부모 2/}).press("Enter");
        await t.page.getByText("zweite").waitFor();
        assert.ok(await parent.evaluate(e => e === document.activeElement));
    },
    async "a newer commit has a line to the present one, and only the uncommitted changes a dashed one"(t) {
        const {now} = await begin(t,{one:status("one",{changes:[]})}), [newer,present] = ["a".repeat(40),"1".repeat(40)], commit = {subject:"일",author:"나",at:1,refs:[],through:[]};
        const rows = [{...commit,sha:newer,parents:[present],lane:1,into:[],out:[0]},{...commit,sha:present,parents:[],lane:0,into:[0],out:[],refs:[{name:"main",kind:"head",current:true}]}];
        await t.on("gitGraph",{answer:{graph:"h",total:2,capped:false,from:0,work:0,rows}});
        const line = t.page.locator(".git-graph .git-row",{hasText:"일"}).first().locator("svg path[stroke-width='2']");
        for (const changes of [[],[row("a.txt")]]) {
            await now({one:status("one",{changes,refs:"r" + changes.length + "x"})});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await line.waitFor({state:"attached"});
            assert.equal(await line.getAttribute("class"),null);
        }
    },
    async "the details of the marked commit are read as soon as they can be"(t) {
        const {now} = await begin(t), commit = {author:"나",at:1,refs:[],through:[],into:[],lane:0,out:[],parents:[]};
        const rows = [["a","첫째"],["b","둘째"]].map(([letter,subject]) => ({...commit,sha:letter.repeat(40),subject}));
        await t.on("gitGraph",{answer:{graph:"h",total:2,capped:false,from:0,rows}});
        const details = {answer:"=>({sha:asked.commit,subject:asked.commit[0]==='a'?'첫째':'둘째',author:'나',email:'n@x',at:1,committer:'나',committedAt:1,body:'',parents:[],files:[],truncated:false})"};
        await t.on("gitCommitDetail",details);
        await now({one:status("one",{refs:"r2"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const line = text => t.page.locator(".git-graph [role=option]",{hasText:text}), shown = text => t.page.locator(".git-detail",{hasText:text});
        await line("첫째").click();
        await shown("첫째").waitFor();
        for (const action of ["gitCommitDetail","gitStatus"]) await t.on(action,{failure:{code:"offline",kind:"outside"}});
        await line("둘째").click();
        await t.settle();
        // The state fails as well, and its next success takes the only notice away.
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        assert.equal(await line("둘째").getAttribute("aria-selected"),"true");
        await t.on("gitCommitDetail",details);
        await now({});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await shown("둘째").waitFor({timeout:8000});
    },
    async "the graph gives the room of lines back that are gone"(t) {
        const {now} = await begin(t), one = {sha:"a".repeat(40),subject:"일",author:"나",at:1,refs:[],into:[],out:[],parents:[],lane:0}, room = () => t.page.locator(".git-graph .lanes").first().evaluate(e => e.offsetWidth);
        const widths = [];
        for (const through of [[1,2,3,4],[]]) {
            await t.on("gitGraph",{answer:{graph:"h" + through.length,total:1,capped:false,from:0,rows:[{...one,through}]}});
            await now({one:status("one",{refs:"r" + through.length + "x"})});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.page.waitForFunction(id => globalThis.t.calls.some(c => c.action === "gitGraph" && c.params.graph === id),"h" + through.length,{timeout:8000});
            await t.settle();
            widths.push(await room());
        }
        assert.ok(widths[1] < widths[0],widths.join(" "));
    },
    async "Pull fetches first, and only then says that the remote branch is gone"(t) {
        const branch = {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}, up = {upstream:"origin/main"};
        const {now} = await begin(t,{one:status("one",up)}), pull = t.page.getByRole("button",{name:"Pull",exact:true});
        await t.on("gitReferences",{answer:{branches:[branch],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        const state = async more => {
            await now({one:status("one",{...up,...more,refs:"r" + Math.random()})});
            await t.tell("git.changed",{project,data:{repository:"one"}});
            await t.settle();
        };
        await state({});
        assert.notEqual(await pull.getAttribute("aria-disabled"),"true","it may be there since the last fetch");
        await pull.click();
        const run = await t.open("gitRun");
        await now({one:status("one",up)});
        await t.answer(run.number,{state:"done"});
        await t.page.getByText(/원격에 origin\/main 브랜치가 없어/).waitFor();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
    },
    async "the first Pull into a folder without a commit goes on after it has fetched"(t) {
        const up = {upstream:"origin/main",head:"",changes:[]}, {now} = await begin(t,{one:status("one",up)}), pull = t.page.getByRole("button",{name:"Pull",exact:true});
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now({one:status("one",{...up,refs:"r2"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.on("gitPreview",{answer:{ids:{head:"",branch:"main"},warnings:[],facts:{}}});
        await pull.click();
        const fetched = await t.open("gitRun");
        assert.equal(fetched.params.request.kind,"fetch");
        await t.answer(fetched.number,{state:"done"});
        const merged = await t.open("gitRun");
        assert.deepEqual(merged.params.request,{kind:"merge",source:"refs/remotes/origin/main",mode:"ff-only"});
    },
    async "a new file of a stash is read from the commit that has it"(t) {
        const {now} = await begin(t), sha = "a".repeat(40), base = "b".repeat(40), kept = "c".repeat(40);
        await t.on("gitGraph",{answer:{graph:"h",total:1,capped:false,from:0,rows:[{sha,subject:"On main: 둘",author:"나",at:1,refs:[],through:[],into:[],out:[],parents:[base],lane:0}]}});
        await t.on("gitCommitDetail",{answer:{sha,subject:"On main: 둘",author:"나",email:"n@x",at:1,committer:"나",committedAt:1,body:"",parents:[base,"d".repeat(40),kept],files:[{path:"old.txt",code:"M"},{path:"new.txt",code:"A",kept}],truncated:false}});
        await t.on("gitCommitDiff",{answer:{...lines,truncated:true}});
        await now({one:status("one",{refs:"r2"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator(".git-graph [role=option]",{hasText:"둘"}).click();
        for (const [name,from,to] of [["old.txt",base,sha],["new.txt",undefined,kept]]) {
            await t.page.locator(".git-chosen [role=option]",{hasText:name}).click();
            await t.settle();
            const {params} = (await t.calls("gitCommitDiff")).at(-1);
            assert.deepEqual([params.from,params.to],[from,to]);
        }
        assert.match(await t.page.locator(".git-diff .note").textContent(),/일부만 표시합니다\.$/,"nothing of a commit can be staged");
    },
    async "a dialog says nothing about a remote that was not asked, keeps the keys, and ends its question when it closes"(t) {
        await begin(t);
        const branch = {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true};
        const {now} = {now:async one => { await t.on("gitStatus",{answer:one}); await t.tell("git.changed",{project,data:{repository:"one"}}); await t.settle(); }};
        await t.on("gitReferences",{answer:{branches:[branch],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now(status("one",{refs:"r2"}));
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{branch:"main",target:"origin/main"},blocked:{code:"untrusted",message:"먼저 허용하세요."},untrusted:{id:"t",commands:["훅 pre-receive"]}}});
        await t.on("gitTrust",{answer:{}});
        await t.on("gitCancel",{answer:{stopped:true}});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const sheet = t.page.locator("dialog[open]").first();
        await sheet.getByRole("button",{name:"내용 보기…"}).waitFor();
        assert.equal(await sheet.getByText("원격의 현재 커밋").count(),0);
        await t.on("gitPreview",{held:true});
        await t.page.evaluate(() => { globalThis.t.agrees = true; });
        await sheet.getByRole("button",{name:"내용 보기…"}).click();
        const asked = await t.open("gitPreview");
        assert.equal(await sheet.evaluate(e => e.contains(document.activeElement)),true);
        await sheet.getByRole("button",{name:"닫기"}).click();
        await t.page.waitForFunction(id => globalThis.t.calls.some(c => c.action === "gitCancel" && c.params.requestId === id),asked.params.requestId,{timeout:8000});
    },
    async "the keys go on in a list when a dialog or a view takes the pressed button away"(t) {
        const {now} = await begin(t,{one:status("one",{operation:{kind:"rebase",branch:"main",step:1,steps:2}})});
        const reached = name => t.page.waitForFunction(wanted => document.activeElement?.getAttribute("aria-label") === wanted,name,{timeout:8000});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{}}});
        await t.page.getByRole("button",{name:"중단",exact:true}).click();
        await t.page.locator("dialog[open]").getByRole("button",{name:"중단",exact:true}).click();
        const run = await t.open("gitRun");
        // The new state is known before the dialog closes.
        await now({one:status("one")});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.answer(run.number,done);
        await reached("변경된 파일");
        await t.on("gitReflog",{answer:{entries:[{sha:"a".repeat(40),name:"HEAD@{0}",action:"commit",at:1,subject:"일",lost:false}]}});
        await t.on("gitCommitDetail",{failure:{}});
        await t.page.getByRole("tab",{name:"복구"}).click();
        await t.page.getByRole("button",{name:"내용 보기"}).focus();
        await t.page.keyboard.press("Enter");
        await reached("커밋 그래프");
    },
    async "all signs of the bar are in one line in a narrow window"(t) {
        const {now} = await begin(t);
        await t.scope({project,checkout:"one",session:"s"});
        await t.page.setViewportSize({width:380,height:800});
        await now({one:status("one",{upstream:"origin/main",ahead:4,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText("↑4 ↓0").waitFor();
        const tops = await t.page.locator(".git-acts>.git-tool:visible").evaluateAll(all => all.map(e => Math.round(e.getBoundingClientRect().top)));
        const wide = await t.page.locator(".git-acts").evaluate(e => [e.clientWidth,...[...e.children].map(c => c.textContent + ":" + Math.round(c.getBoundingClientRect().width))].join(" "));
        assert.equal(new Set(tops).size,1,wide);
        assert.equal(await t.page.locator(".git-acts").evaluate(e => e.scrollWidth <= e.clientWidth),true,wide);
    },
    async "what is said about a commit without a branch goes when another one is chosen"(t) {
        const {now} = await begin(t), one = {sha:"b".repeat(40),subject:"일",author:"나",at:1,refs:[],through:[],into:[],out:[],parents:[],lane:0};
        await t.on("gitGraph",{answer:{graph:"h",total:1,capped:false,from:0,rows:[one]}});
        await now({one:status("one",{refs:"r2"})});
        await t.on("gitReflog",{answer:{entries:[{sha:"a".repeat(40),name:"HEAD@{0}",action:"commit",at:1,subject:"일",lost:true}]}});
        await t.on("gitCommitDetail",{answer:"=>({sha:asked.commit,subject:'일',author:'나',email:'n@x',at:1,committer:'나',committedAt:1,body:'',parents:[],files:[],truncated:false})"});
        const told = t.page.locator(".git-notice",{hasText:"어느 브랜치에도 없"});
        for (let twice = 0; twice < 2; twice++) {
            await t.page.getByRole("tab",{name:"복구"}).click();
            await t.page.getByRole("button",{name:"내용 보기"}).click();
            await told.waitFor();
            await t.page.locator(".git-graph [role=option]",{hasText:"일"}).last().click();
            await told.waitFor({state:"hidden",timeout:8000});
        }
    },
    async "a quick commit still runs on its own folder after the user switches away during preview"(t) {
        const {message,commit,turn} = await begin(t);
        await t.on("gitPreview",{held:true});
        await message.fill("떠나기 전 커밋");
        await commit.click();
        const preview = await t.open("gitPreview");
        await turn("two");
        await message.fill("다른 폴더 글");
        await t.answer(preview.number,{ids:{},warnings:[],facts:{files:[row("a.txt")]}});
        const run = await t.open("gitRun");
        assert.deepEqual([run.params.checkout,run.params.request.kind],["one","commit"]);
        await t.answer(run.number,done);
        await t.settle();
        assert.equal(await message.inputValue(),"다른 폴더 글");
        await turn("one");
        assert.equal(await message.inputValue(),"");
    },
    async "a quick action that needs confirmation after leaving does not pop a dialog, cleans up, and offers to open Git"(t) {
        // Sub-case A: full commit preview returns warnings after switching away.
        const {message,commit,turn} = await begin(t);
        await t.on("gitPreview",{held:true});
        await message.fill("경고 커밋");
        await commit.click();
        const preview = await t.open("gitPreview");
        await turn("two");
        await t.answer(preview.number,{ids:{},warnings:["주의할 점이 있습니다."],facts:{files:[row("a.txt")]}});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        assert.equal((await t.calls("gitRun")).length,0);
        const toast = t.page.locator(".ui-toast",{hasText:/확인이 필요해 완료하지 않았습니다/});
        await toast.waitFor();
        await toast.getByRole("button",{name:"Git 열기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["git",{project,checkout:"one"}]);
        await t.close();
        // Sub-case B: simple mode "변경 저장" unstages what it staged when confirmation is needed after leaving.
        const {now,turn:turn2} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("간단 저장");
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        assert.equal(stage.params.request.kind,"stage");
        await turn2("two");
        await now({one:status("one",{changes:[row("a.txt","staged")]})});
        await t.on("gitPreview",{answer:{ids:{},warnings:["주의할 점이 있습니다."],facts:{files:[row("a.txt","staged")]}}});
        await t.answer(stage.number,{state:"done"});
        const unstage = await t.open("gitRun");
        assert.deepEqual([unstage.params.checkout,unstage.params.request],["one",{kind:"unstage",files:["stageda.txt"]}]);
        await t.answer(unstage.number,{state:"done"});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        await t.page.locator(".ui-toast",{hasText:/확인이 필요해 완료하지 않았습니다/}).getByRole("button",{name:"Git 열기"}).waitFor();
    },
    async "taking back a file still restores other staged files when the user switches folder or hides the panel"(t) {
        for (const leave of ["switch","hide"]) {
            const kept = row("b.txt"), mine = row("a.txt","unstaged"), {now,turn} = await begin(t,{one:status("one",{changes:[kept,mine]})});
            await t.page.getByText("a.txt",{exact:true}).first().click({button:"right"});
            await t.page.getByRole("menuitem",{name:/되돌리기/}).click();
            const unstage = await t.open("gitRun");
            assert.deepEqual([unstage.params.checkout,unstage.params.request],["one",{kind:"unstage",files:[kept.id]}]);
            if (leave === "switch") await turn("two"); else await t.visible(false);
            const loose = row("b.txt","unstaged");
            await now({one:status("one",{changes:[loose,mine]})});
            await t.answer(unstage.number,{state:"done"});
            const stash = await t.open("gitRun");
            assert.deepEqual([stash.params.checkout,stash.params.request.kind,stash.params.request.files],["one","stash",[mine.id]]);
            await now({one:status("one",{changes:[loose]})});
            await t.answer(stash.number,done);
            const restage = await t.open("gitRun");
            assert.deepEqual([restage.params.checkout,restage.params.request],["one",{kind:"stage",files:[loose.id]}]);
            await t.answer(restage.number,{state:"done"});
            await t.settle();
            await t.close();
        }
    },
    async "a simple save whose commit answer is lost does not unstage the files"(t) {
        const {now} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("잃어버린 저장");
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        await now({one:status("one",{changes:[row("a.txt","staged")]})});
        await t.answer(stage.number,{state:"done"});
        const commitRun = await t.open("gitRun");
        assert.equal(commitRun.params.request.kind,"commit");
        await t.fail(commitRun.number,{code:"unconfirmed",kind:"unsure"});
        await t.settle();
        assert.deepEqual((await t.calls("gitRun")).map(c => c.params.request.kind),["stage","commit"]);
    },
    async "uncommitting after leaving during detail lookup still recovers the commit message and unstages in simple view"(t) {
        const next = "2".repeat(40), {now,turn} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("복구할 글");
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        await now({one:status("one",{changes:[row("a.txt","staged")]})});
        await t.answer(stage.number,{state:"done"});
        const saved = await t.open("gitRun");
        await now({one:status("one",{head:next,changes:[]})});
        await t.answer(saved.number,{state:"done",head:next});
        await t.settle();
        await t.on("gitCommitDetail",{held:true});
        await t.page.getByRole("button",{name:"마지막 저장 취소"}).click();
        const detail = await t.open("gitCommitDetail");
        await turn("two");
        await t.answer(detail.number,{sha:next,parents:["1".repeat(40)],subject:"복구할 글",body:"",files:[]});
        const uncommit = await t.open("gitRun");
        assert.deepEqual([uncommit.params.checkout,uncommit.params.request],["one",{kind:"uncommit",commit:next}]);
        await now({one:status("one",{head:"1".repeat(40),changes:[row("a.txt","staged")]})});
        await t.answer(uncommit.number,{state:"done",head:"1".repeat(40)});
        const unstage = await t.open("gitRun");
        assert.deepEqual([unstage.params.checkout,unstage.params.request],["one",{kind:"unstage",files:["stageda.txt"]}]);
        await now({one:status("one",{head:"1".repeat(40),changes:[row("a.txt","unstaged")]})});
        await t.answer(unstage.number,{state:"done"});
        await turn("one");
        assert.equal(await t.page.locator(".git-commit textarea").inputValue(),"복구할 글");
    },
    async "a pull continues to merge on its own folder after switching away during fetch, and notifies instead of opening a dialog when a choice is needed"(t) {
        const refs = {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}, tracked = {upstream:"origin/main",ahead:0,behind:0};
        // Case A: ahead 0, behind 2 -> merges on "one" after switching to "two", conflict toast offers "Git 열기".
        const {now,turn} = await begin(t,{one:status("one",tracked)});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");
        await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{}}});
        await t.page.getByRole("button",{name:"Pull",exact:true}).click();
        const fetch1 = await t.open("gitRun");
        await turn("two");
        await now({one:status("one",{...tracked,behind:2})});
        await t.answer(fetch1.number,{state:"done"});
        const merge1 = await t.open("gitRun");
        assert.deepEqual([merge1.params.checkout,merge1.params.request.kind],["one","merge"]);
        await t.answer(merge1.number,{state:"conflict"});
        const conflictToast = t.page.locator(".ui-toast",{hasText:/충돌이 있습니다/});
        await conflictToast.waitFor();
        await conflictToast.getByRole("button",{name:"Git 열기"}).click();
        assert.deepEqual((await t.opened()).at(-1),["git",{project,checkout:"one"}]);
        await t.close();
        // Case B: ahead 1, behind 2 -> choice needed, no modal over "two", toast offers "Git 열기".
        const {now:now2,turn:turn2} = await begin(t,{one:status("one",tracked)});
        await t.on("gitReferences",{answer:refs});
        await turn2("two");
        await turn2("one");
        const before = (await t.calls("gitRun")).length;
        await t.page.getByRole("button",{name:"Pull",exact:true}).click();
        const fetch2 = await t.open("gitRun");
        await turn2("two");
        await now2({one:status("one",{...tracked,ahead:1,behind:2})});
        await t.answer(fetch2.number,{state:"done"});
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        assert.equal((await t.calls("gitRun")).length,before + 1);
        await t.page.locator(".ui-toast",{hasText:/확인이 필요해 완료하지 않았습니다/}).getByRole("button",{name:"Git 열기"}).waitFor();
    },
    async "pushing a diverged branch after leaving notifies instead of opening a modal over another screen"(t) {
        const refs = {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false};
        const {now,turn} = await begin(t,{one:status("one",{upstream:"origin/main",ahead:1,behind:1})});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");
        await t.on("gitStatus",{held:true});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const check = await t.open("gitStatus");
        await turn("two");
        await t.answer(check.number,status("one",{upstream:"origin/main",ahead:1,behind:1}));
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0);
        await t.page.locator(".ui-toast",{hasText:/원격에 새 커밋이 있어 확인이 필요하므로 보내지 않았습니다/}).getByRole("button",{name:"Git 열기"}).waitFor();
        await now({});
    },
    async "cancelling fetch on another folder does not abort a quick push waiting on the first folder"(t) {
        const refs = {branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false};
        const tracked = {upstream:"origin/main",ahead:1,behind:0};
        const {turn} = await begin(t,{one:status("one",tracked),two:status("two",tracked)});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");
        await t.on("gitPreview",{held:true});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const preview = await t.open("gitPreview");
        await turn("two");
        await t.page.getByRole("button",{name:"Fetch",exact:true}).click();
        const fetch = await t.open("gitRun");
        await t.on("gitCancel",{answer:{stopped:true}});
        await t.page.getByRole("button",{name:"origin 가져오기 취소"}).click();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "gitCancel"));
        const cancels = await t.calls("gitCancel");
        assert.deepEqual(cancels.map(c => c.params.requestId),[fetch.params.requestId]);
        await t.fail(fetch.number,{code:"cancelled",message:"취소"});
        // Folder one's push preview is still alive and completes normally.
        await t.answer(preview.number,{ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{}});
        const pushRun = await t.open("gitRun");
        assert.deepEqual([pushRun.params.checkout,pushRun.params.request.kind],["one","push"]);
        await t.answer(pushRun.number,done);
        await t.settle();
    },
    async "closing an unconfirmed save sheet while polling does not unstage files, and blocked preview keeps its reason when away"(t) {
        // Case A: simple-save opens sheet -> unconfirmed -> switch away while gitStatus poll is held -> must NOT unstage.
        const {now,turn} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("확인 전 저장");
        await t.on("gitPreview",{answer:{ids:{},warnings:["경고 확인"],facts:{files:[row("a.txt","staged")]}}});
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        await now({one:status("one",{changes:[row("a.txt","staged")]})});
        await t.answer(stage.number,done);
        await t.page.locator("dialog[open]").waitFor();
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        const commitRun = await t.open("gitRun");
        await t.on("gitStatus",{held:true});
        await t.fail(commitRun.number,{code:"unconfirmed",kind:"unsure"});
        // Switch away immediately while host.after()'s gitStatus poll is still pending.
        await turn("two");
        await t.settle();
        assert.equal((await t.calls("gitRun")).some(c => c.params.request.kind === "unstage"),false);
        await t.close();
        // Case B: blocked preview when away preserves its specific Korean reason in the toast.
        const {message,commit,turn:turn2} = await begin(t);
        await t.on("gitPreview",{held:true});
        await message.fill("차단 커밋");
        await commit.click();
        const blocked = await t.open("gitPreview");
        await turn2("two");
        await t.answer(blocked.number,{ids:{},warnings:[],blocked:{code:"no-author",message:"커밋할 이름이 설정되어 있지 않습니다."},facts:{files:[row("a.txt")]}});
        await t.page.locator(".ui-toast",{hasText:/커밋할 이름이 설정되어 있지 않습니다/}).getByRole("button",{name:"Git 열기"}).waitFor();
    },
    async "disappearing .git clears stale UI and recovers when .git returns (Batch 7)"(t) {
        const {now} = await begin(t);
        await t.on("gitGraph",{answer:{graph:"g",total:1,capped:false,from:0,rows:[{sha:"1".repeat(40),parents:[],lane:0,in:[],out:[],subject:"첫 커밋",author:"나",at:1,refs:[]}]}});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.page.locator(".git-code").getByText("two",{exact:true}).waitFor();
        await t.on("gitStatus",{failure:{code:"not-a-repository",text:"Git 저장소가 아닙니다."}});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByRole("button",{name:"변경 기록 시작"}).waitFor();
        assert.equal(await t.page.locator(".git-work .git-row").count(),0);
        assert.equal(await t.page.locator(".git-refs .git-row").count(),0);
        assert.equal(await t.page.locator(".git-graph .git-row").count(),0);
        assert.equal(await t.page.locator(".git-main.nofile").count(),1);
        assert.equal(await t.page.getByRole("button",{name:"Push",exact:true}).getAttribute("aria-disabled"),"true");
        assert.match(await t.page.getByRole("combobox",{name:"저장소"}).textContent(),/Git 저장소가 아님/);
        await now({one:status("one")});
        const statusCalls = (await t.calls("gitStatus")).length;
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "gitStatus").length > n,statusCalls,{timeout:1500});
        await t.page.getByText("a.txt",{exact:true}).first().waitFor();
    },
    async "recovery find defers redraw while held and translates reflog labels, points syncs across tabs and preserves state on remove failure (Batch 7)"(t) {
        await begin(t);
        const move = {sha:"a".repeat(40),name:"HEAD@{0}",action:"checkout: moving from main to feat",at:10,subject:"이동 1",lost:false};
        await t.on("gitReflog",{answer:{entries:[move]}});
        await t.on("gitLost",{held:true});
        await t.page.getByRole("tab",{name:"복구",exact:true}).click();
        await t.page.getByText(/브랜치 이동: main → feat/).waitFor();
        await t.page.getByRole("button",{name:"찾기",exact:true}).click();
        const lostReq = await t.open("gitLost");
        const look = t.page.locator(".git-card",{hasText:"이동 1"}).getByRole("button",{name:"내용 보기"});
        const {x,y,width,height} = await look.boundingBox();
        await t.page.mouse.move(x + width / 2,y + height / 2);
        await t.page.mouse.down();
        await t.answer(lostReq.number,{entries:[{sha:"b".repeat(40),subject:"버린 작업",author:"나",at:20,stash:false}],truncated:false});
        await t.settle();
        assert.equal(await t.page.getByText("버린 작업").count(),0,"deferred while held");
        await t.page.mouse.up();
        await t.open("gitCommitDetail");
        await t.page.getByRole("tab",{name:"복구",exact:true}).click();
        await t.page.getByText("버린 작업").waitFor();

        // Points: cross-tab git.changed {points:true,session} refreshes list & remove failure does not refetch.
        await t.scope({project,checkout:"one",session:"s1"});
        await t.on("gitPointList",{answer:{points:[{id:"pt1",project,session:"s1",at:1000,note:"첫 기록",states:[]}]}});
        await t.page.getByRole("tab",{name:"대화 시점",exact:true}).click();
        await t.page.getByText("첫 기록").waitFor();
        await t.on("gitPointList",{answer:{points:[{id:"pt1",project,session:"s1",at:1000,note:"첫 기록",states:[]},{id:"pt2",project,session:"s1",at:2000,note:"다른 탭 기록",states:[]}]}});
        await t.tell("git.changed",{project,data:{points:true,session:"s1"}});
        await t.page.getByText("다른 탭 기록").waitFor();
        const beforeList = (await t.calls("gitPointList")).length;
        await t.on("gitPointRemove",{failure:{code:"git-failed",text:"삭제 실패"}});
        await t.page.getByRole("button",{name:"기록 삭제"}).first().click();
        await t.settle();
        assert.equal((await t.calls("gitPointList")).length,beforeList,"no redundant reload on failure");
    },
    async "sheet run error keeps focus off 닫기, far.stop failure re-enables Push 취소, non-editable conflict focuses title, simple sheet uses 저장할 파일, and narrow viewport has no overflow (Batch 7)"(t) {
        const {message,now} = await begin(t);
        await message.fill("테스트");
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[row("a.txt")]}}});
        await t.page.getByRole("button",{name:"확인 후 커밋…"}).click();
        const dialog = t.page.getByRole("dialog");
        await dialog.getByRole("button",{name:"커밋",exact:true}).click();
        const run = await t.open("gitRun");
        await t.fail(run.number,{code:"commit-failed",kind:"outside",original:"메시지는 그대로 남아 있습니다.",details:{output:"lint failed"}});
        await dialog.getByText("커밋하지 못했습니다").waitFor();
        const bodyText = await dialog.innerText();
        assert.equal(bodyText.split("커밋하지 못했습니다").length,2,"title not duplicated in body");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.textContent),"닫기");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.equal(await dialog.isVisible(),true,"second Enter keeps dialog open");
        await t.page.keyboard.press("Escape");
        await dialog.waitFor({state:"hidden"});

        // far.stop failure re-enables "Push 취소".
        await t.on("gitReferences",{answer:{branches:[],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now({one:status("one",{refs:"r2",branch:"fix",upstream:undefined,ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.on("gitPreview",{answer:{ids:{address:"a",remote:"",head:"1".repeat(40),branch:"fix"},warnings:[],facts:{branch:"fix",target:"origin/fix"}}});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        await dialog.getByRole("button",{name:"Push",exact:true}).click();
        const pushRun = await t.open("gitRun");
        await t.on("gitCancel",{failure:{code:"offline",kind:"outside"}});
        const cancelPush = dialog.getByRole("button",{name:"Push 취소"});
        await cancelPush.click();
        await t.settle();
        assert.notEqual(await cancelPush.getAttribute("aria-disabled"),"true");
        await t.answer(pushRun.number,done);
        await dialog.waitFor({state:"hidden"});

        // Non-editable conflict after editable conflict focuses connected "결과" title (not BODY).
        const both = ["a.txt","b.txt"].map(p => row(p,"conflict","UU")), side = text => ({exists:true,text,label:"x"});
        const markers = "<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> b\n";
        await t.on("gitConflict",{answer:"=>({id:asked.id,path:asked.id.slice(8),seen:'1',base:" + JSON.stringify(side("0")) + ",ours:" + JSON.stringify(side("1")) + ",theirs:" + JSON.stringify(side("2")) + ",result:{editable:asked.id.endsWith('a.txt'),text:" + JSON.stringify(markers) + "}})"});
        await now({one:status("one",{changes:both,conflicts:2})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText("a.txt",{exact:true}).first().click();
        await t.settle();
        await t.page.getByRole("button",{name:"위쪽 사용"}).click();
        const solve = t.page.getByRole("button",{name:"이 내용으로 해결"});
        await solve.focus();
        await t.page.keyboard.press("Enter");
        const solveRun = await t.open("gitRun");
        await now({one:status("one",{changes:[both[1]],conflicts:1})});
        await t.answer(solveRun.number,done);
        await t.page.waitForFunction(() => document.activeElement?.textContent === "결과" && document.activeElement.isConnected,{timeout:8000});

        // Narrow viewport layout: info notice wraps & toolbar stays within width.
        await t.page.setViewportSize({width:380,height:500});
        await now({one:status("one",{refs:"r3",upstream:"origin/main",ahead:12,behind:3,changes:[row("a.txt","unstaged")]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        const actsOverflow = await t.page.locator(".git-acts").evaluate(e => e.scrollWidth > e.clientWidth);
        assert.equal(actsOverflow,false);
        const barOverflow = await t.page.locator(".git-bar").evaluate(e => e.scrollWidth > e.clientWidth + 1);
        assert.equal(barOverflow,false);

        // Simple-mode sheet shows "저장할 파일" (not "커밋할 파일").
        await t.page.setViewportSize({width:1200,height:800});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("간단 저장");
        await t.on("gitPreview",{answer:{ids:{},warnings:["경고"],facts:{files:[row("a.txt","staged")]}}});
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage = await t.open("gitRun");
        await now({one:status("one",{changes:[row("a.txt","staged")]})});
        await t.answer(stage.number,done);
        await dialog.waitFor();
        const simpleText = await dialog.innerText();
        assert.match(simpleText,/저장할 파일/);
        assert.doesNotMatch(simpleText,/커밋할 파일/);
        await t.page.keyboard.press("Escape");
    },
    async "git clears stale state when last repo disconnects, cancels narrow branch jump, clears amend filled state, and hides full-mode kept jargon in simple mode (Step 4 D#1-D#4)"(t) {
        // D#3: amend auto-fill resets on folder switch and commit completion so typing the same text later stays dirty.
        const {message,commit,now} = await begin(t);
        const amend = t.page.getByRole("checkbox",{name:"마지막 커밋 고치기"});
        await t.on("gitCommitDetail",{answer:{sha:"1".repeat(40),parents:[],subject:"지난 일",body:"",files:[]}});
        await amend.check();
        await t.page.waitForFunction(() => document.querySelector(".git-commit textarea")?.value === "지난 일");
        await t.page.locator(".git-bar .ui-select").first().click();
        await t.page.getByRole("option",{name:"two"}).click();
        await t.settle();
        await message.fill("지난 일");
        assert.equal(await t.dirty(),true,"typing text equal to previous folder's amend auto-fill must be dirty");
        // Switch back to one, check amend, complete commit, then type "지난 일" again -> must be dirty!
        await t.page.locator(".git-bar .ui-select").first().click();
        await t.page.getByRole("option",{name:"one"}).click();
        await t.settle();
        await amend.check();
        await t.page.waitForFunction(() => document.querySelector(".git-commit textarea")?.value === "지난 일");
        await commit.click();
        const amendRun = await t.open("gitRun");
        await now({one:status("one",{head:"2".repeat(40)})});
        await t.answer(amendRun.number,{state:"done",head:"2".repeat(40)});
        await t.settle();
        await message.fill("지난 일");
        assert.equal(await t.dirty(),true,"typing text equal to completed amend message must be dirty");
        await message.fill("");

        // D#4: simple mode kept banner hides "git reflog" and "브랜치로 남기기…", and "Git 전체 보기에서 확인" switches to full mode.
        await simple(t);
        await now({one:status("one",{kept:{id:"k1",commit:"a".repeat(40)}})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const op = t.page.locator(".git-op");
        await op.getByText("적용하지 않은 결과").waitFor();
        const opText = await op.innerText();
        assert.doesNotMatch(opText,/git reflog|브랜치로 남기기|aaaaaaaa/);
        await op.getByRole("button",{name:"알림 지우기"}).waitFor();
        await op.getByRole("button",{name:"Git 전체 보기에서 확인"}).click();
        await op.getByRole("button",{name:"브랜치로 남기기…"}).waitFor();

        // D#2: narrow viewport branch click followed immediately by tab switch cancels delayed history.locate().
        await t.page.setViewportSize({width:500,height:800});
        await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),subject:"m",current:true},{name:"feat",ref:"refs/heads/feat",sha:"f".repeat(40),subject:"f",current:false}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now({one:status("one",{refs:"r-br",kept:undefined})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByRole("tab",{name:"브랜치"}).click();
        const featRow = t.page.locator(".git-refs [role='option']",{hasText:"feat"});
        await featRow.waitFor();
        const detailBefore = (await t.calls("gitCommitDetail")).length;
        await featRow.click();
        await t.page.getByRole("tab",{name:"변경"}).click();
        await t.page.waitForTimeout(400);
        assert.equal(await t.page.locator(".git-main").getAttribute("data-tab"),"work","tab must stay on work after leaving refs");
        assert.equal((await t.calls("gitCommitDetail")).length,detailBefore,"cancelled delayed jump must not query old branch commit");

        // D#1: disconnecting last repository clears stale state, shows "연결된 폴더가 없습니다.", and stops polling old checkout.
        await t.page.setViewportSize({width:1200,height:800});
        await t.on("gitRepositories",{answer:{repositories:[]}});
        const statusBefore = (await t.calls("gitStatus")).length;
        await t.tell("project.changed",{project});
        await t.page.getByText("연결된 폴더가 없습니다.").waitFor();
        await t.settle();
        assert.equal(await t.page.locator(".git-work .git-row").count(),0,"stale file rows must clear when last repo disconnects");
        await t.page.waitForTimeout(250);
        assert.equal((await t.calls("gitStatus")).length,statusBefore,"must not poll disconnected checkout");
    },
    async "narrow branch click followed by typing in 브랜치 찾기 cancels delayed jump to History tab (Step 4 P2C-11)"(t) {
        const {now} = await begin(t);
        await t.page.setViewportSize({width:500,height:800});
        await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),subject:"m",current:true},{name:"feat",ref:"refs/heads/feat",sha:"f".repeat(40),subject:"f",current:false}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now({one:status("one",{refs:"r-p2c11"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByRole("tab",{name:"브랜치"}).click();
        const featRow = t.page.locator(".git-refs [role='option']",{hasText:"feat"});
        await featRow.waitFor();
        const detailBefore = (await t.calls("gitCommitDetail")).length;
        await featRow.click();
        const search = t.page.getByLabel("브랜치 찾기");
        await search.click();
        await search.fill("feat");
        await t.page.waitForTimeout(400);
        assert.equal(await t.page.locator(".git-main").getAttribute("data-tab"),"refs","must stay on refs tab while searching branches");
        assert.equal((await t.calls("gitCommitDetail")).length,detailBefore,"must not jump to history commit detail");
    },
    async "takeBack refuses unstaging a staged rename when another file sits at its old path, and in-flight relocated review notes still clear (Step 4 P4A-21 & P4A-22)"(t) {
        // P4A-21: Staged rename old.txt -> new.txt alongside untracked old.txt must NOT be unstaged when taking back target.txt.
        const rename = {id:"stagednew.txt",seen:"1",path:"new.txt",from:"old.txt",code:"R",layer:"staged"};
        const untr = row("old.txt","untracked","?");
        const target = row("target.txt","unstaged","M");
        await begin(t,{one:status("one",{changes:[rename,untr,target]})});
        await t.page.getByText("target.txt",{exact:true}).first().click({button:"right"});
        await t.page.getByRole("menuitem",{name:/되돌리기/}).click();
        await t.page.getByRole("dialog").waitFor();
        assert.equal((await t.calls("gitRun")).length,0,"must not unstage staged rename when untracked file exists at r.from");
        await t.page.keyboard.press("Escape");

        // P4A-22: Relocated note cleared on send completion while edited-in-flight note stays.
        await t.close();
        const unstaged = row("a.txt","unstaged","M");
        const {now} = await begin(t,{one:status("one",{changes:[unstaged]})});
        await t.on("messageList",{answer:{session:{id:"s1",receives:true},others:[]}});
        await t.on("gitDiff",{answer:{lines:["@@ -1,2 +1,2 @@"," alpha","-old","+beta"],binary:false,truncated:false,patch:"x",partial:false}});
        await t.scope({project,checkout:"one",session:"s1"});
        await t.settle();
        await simple(t);
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        await t.page.locator(".git-code .gutter.talk").nth(1).waitFor();
        const addRemark = async (codeText, words) => {
            await t.page.locator('.git-code [role="gridcell"]',{hasText:codeText}).first().locator(".gutter.talk").click();
            const field = t.page.getByLabel("의견",{exact:true});
            await field.waitFor();
            await field.fill(words);
            await t.page.getByRole("button",{name:"의견 추가",exact:true}).click();
        };
        await addRemark("alpha","첫째 의견");
        await addRemark("beta","둘째 의견");
        const sendBtn = t.page.getByRole("button",{name:"수정 요청 보내기",exact:true});
        await sendBtn.waitFor();
        await t.on("messageSend",{held:true});
        await sendBtn.click();
        const sent = await t.open("messageSend");
        // Shift line numbers in diff (relocates "alpha" from line 1 -> line 2, cloning Note object with same id!) and edit "둘째 의견"!
        await t.on("gitDiff",{answer:{lines:["@@ -1,2 +1,3 @@","+header"," alpha","-old","+beta"],binary:false,truncated:false,patch:"x",partial:false}});
        await now({one:status("one",{changes:[{...unstaged,seen:"2"}]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator('.git-code [role="gridcell"]',{hasText:"header"}).waitFor();
        await addRemark("beta","둘째 의견 수정됨");
        await t.answer(sent.number,{});
        await t.settle();
        const remaining = await t.page.locator(".git-remarks li").allInnerTexts();
        assert.equal(remaining.length,1,"relocated sent note must be cleared while edited note remains");
        assert.match(remaining[0],/둘째 의견 수정됨/);
    },
    async "git guards stale Operation/Remotes clicks and preserves discarded conflict draft across folder switches (Step 4 P5A-11, P5A-12, P5A-13)"(t) {
        // P5A-11: Holding pointerdown on rebase "계속" while status clears operation -> pointerup click must not throw or send gitRun!
        const {now} = await begin(t,{one:status("one",{operation:{kind:"rebase",branch:"main"},conflicts:0})});
        const contBtn = t.page.locator('.git-op [data-key="continue"]');
        await contBtn.waitFor();
        const box = await contBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await now({one:status("one",{operation:undefined,conflicts:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.page.mouse.up();
        await t.settle();
        assert.equal((await t.calls("gitRun")).length,0,"stale Operation continue click must send no gitRun");

        // P5A-12: Open "Pull 방식 선택" menu while upstream exists, clear upstream via git.changed, click stale menu item -> zero gitRun!
        await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),subject:"m",current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false}});
        await now({one:status("one",{branch:"main",upstream:"origin/main",operation:undefined,refs:"r-p5a12"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.waitForFunction(() => document.querySelector('button[aria-label="Pull 방식 선택"]')?.getAttribute("aria-disabled") === null);
        await t.page.getByRole("button",{name:"Pull 방식 선택"}).click();
        const pullMenu = t.page.locator(".ui-menu:popover-open");
        await pullMenu.waitFor();
        await now({one:status("one",{branch:"main",upstream:undefined,operation:undefined})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await pullMenu.locator("button").first().click();
        await t.settle();
        assert.equal((await t.calls("gitRun")).length,0,"stale Pull menu item click after upstream cleared must send no gitRun");

        // P5A-13: Conflict draft typed, "이쪽 전체 사용" held while user switches folder -> resolution shows persistent toast with discarded text!
        await t.close();
        const conf = row("c.txt","conflict","UU");
        const {turn} = await begin(t,{one:status("one",{changes:[conf]}),two:status("two",{changes:[]})});
        await t.on("gitConflict",{answer:{id:"c.txt",seen:"1",path:"c.txt",kind:"양쪽에서 수정",base:{label:"base",exists:true,text:"0\n"},ours:{label:"ours",exists:true,text:"1\n"},theirs:{label:"theirs",exists:true,text:"2\n"},result:{label:"file",exists:true,editable:true,crlf:false,text:"<<<<<<<\n1\n=======\n2\n>>>>>>>\n"}}});
        await t.on("gitRun",{held:true});
        await t.agrees(true);
        await t.page.getByRole("option",{name:/c\.txt/}).click();
        const area = t.page.locator(".git-conflict textarea");
        await area.waitFor();
        await area.fill("내 소중한 병합 편집");
        await t.page.getByRole("button",{name:"이쪽 전체 사용"}).first().click();
        const resolveCall = await t.open("gitRun");
        await turn("two");
        await t.answer(resolveCall.number,done);
        await t.page.locator(".ui-toast").getByText(/c\.txt/).waitFor();
        await t.page.locator(".ui-toast").getByText(/내 소중한 병합 편집/).waitFor();
    },
    async "staging recovery notices survive open-panel outage polls and unconfirmed simple save dismisses on recall or manual retry (R6 M1)"(t) {
        const stagedB = row("b.txt","staged","M"), unstagedB = row("b.txt","unstaged","M");
        const unstagedA = row("a.txt","unstaged","M"), stagedA = row("a.txt","staged","M");
        const head1 = "1".repeat(40), head2 = "2".repeat(40);

        // (a) takeBack: outage right after unstage answers -> .git-returned keeps b.txt across offline poll + reconnect -> retry stages b.txt & dismisses!
        const {now} = await begin(t,{one:status("one",{head:head1,changes:[stagedB,unstagedA]})});
        await t.on("gitRun",{held:true});
        await t.page.getByText("a.txt",{exact:true}).first().click({button:"right"});
        await t.page.getByRole("menuitem",{name:/되돌리기/}).click();
        const unstage1 = await t.open("gitRun");
        assert.equal(unstage1.params.request.kind,"unstage");
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await t.answer(unstage1.number,done);
        const returned = t.page.locator(".git-returned");
        await returned.getByText(/b\.txt/).waitFor();
        // Simulate 3s poll failure then reconnect (clearing .git-notice):
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await now({one:status("one",{head:head1,changes:[unstagedB,unstagedA]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator(".git-notice").waitFor({state:"hidden"});
        assert.match(await returned.innerText(),/b\.txt/,"recovery notice must survive poll failure and reconnect");
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await returned.getByRole("button",{name:"다시 스테이징"}).click();
        await t.settle();
        assert.equal(await returned.isVisible(),true,"failed offline retry must keep recovery notice");
        await now({one:status("one",{head:head1,changes:[unstagedB,unstagedA]})});
        await t.on("gitRun",{answer:done});
        await returned.getByRole("button",{name:"다시 스테이징"}).click();
        await returned.waitFor({state:"hidden"});
        assert.equal((await t.calls("gitRun")).at(-1).params.request.kind,"stage");

        // (b) takeBack: outage right after stash answers -> .git-returned shows b.txt, survives poll + reconnect, retry stages b.txt!
        await t.close();
        const {now:now2} = await begin(t,{one:status("one",{head:head1,changes:[stagedB,unstagedA]})});
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[unstagedA]}}});
        await t.on("gitRun",{held:true});
        await t.page.getByText("a.txt",{exact:true}).first().click({button:"right"});
        await t.page.getByRole("menuitem",{name:/되돌리기/}).click();
        const unstage2 = await t.open("gitRun");
        assert.equal(unstage2.params.request.kind,"unstage");
        await now2({one:status("one",{head:head1,changes:[unstagedB,unstagedA]})});
        await t.answer(unstage2.number,done);
        const stash2 = await t.open("gitRun");
        assert.equal(stash2.params.request.kind,"stash");
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await t.answer(stash2.number,done);
        await returned.getByText(/b\.txt/).waitFor();
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await now2({one:status("one",{head:head1,changes:[unstagedB]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator(".git-notice").waitFor({state:"hidden"});
        assert.match(await returned.innerText(),/b\.txt/,"post-stash recovery notice must survive reconnect");
        await t.on("gitRun",{answer:done});
        await returned.getByRole("button",{name:"다시 스테이징"}).click();
        await returned.waitFor({state:"hidden"});
        assert.equal((await t.calls("gitRun")).at(-1).params.request.kind,"stage");

        // (c) simple-view "변경 저장": unconfirmed commit leaves persistent notice with a.txt -> survives offline poll + reconnect -> retry unstages!
        await t.close();
        const runsBeforeC = (await t.calls("gitRun")).length;
        const {now:now3} = await begin(t,{one:status("one",{head:head1,changes:[unstagedA]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("저장 확인 테스트");
        await t.on("gitPreview",{answer:{ids:{index:"i",head:head1,branch:"main"},warnings:[],facts:{files:[stagedA]}}});
        await t.on("gitRun",{held:true});
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage3 = await t.open("gitRun");
        assert.equal(stage3.params.request.kind,"stage");
        await now3({one:status("one",{head:head1,changes:[stagedA]})});
        await t.answer(stage3.number,done);
        const commit3 = await t.open("gitRun");
        assert.equal(commit3.params.request.kind,"commit");
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await t.fail(commit3.number,{code:"unconfirmed",kind:"unsure"});
        await returned.getByText(/a\.txt/).waitFor();
        assert.equal((await t.calls("gitRun")).slice(runsBeforeC).some(c => c.params.request.kind === "unstage"),false,"must not auto-unstage unconfirmed commit");
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await now3({one:status("one",{head:head1,changes:[stagedA]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator(".git-notice").waitFor({state:"hidden"});
        assert.match(await returned.innerText(),/a\.txt/);
        await t.on("gitRun",{answer:done});
        await returned.getByRole("button",{name:"스테이징 해제"}).click();
        await returned.waitFor({state:"hidden"});
        assert.equal((await t.calls("gitRun")).at(-1).params.request.kind,"unstage");

        // (d) simple-view "변경 저장": unconfirmed commit that DID land on server (head2) auto-dismisses .git-returned on recall!
        await t.close();
        const {now:now4} = await begin(t,{one:status("one",{head:head1,changes:[unstagedA]})});
        await simple(t);
        await t.page.locator(".git-commit textarea").fill("이미 반영된 저장");
        await t.on("gitPreview",{answer:{ids:{index:"i",head:head1,branch:"main"},warnings:[],facts:{files:[stagedA]}}});
        await t.on("gitCommitDetail",{answer:"=>asked.commit === '" + head2 + "' ? {sha:'" + head2 + "',parents:['" + head1 + "'],subject:'이미 반영된 저장',body:'',author:'a',at:2,files:[]} : {sha:'" + head1 + "',parents:[],subject:'처음',body:'',author:'a',at:1,files:[]}"});
        await t.on("gitRun",{held:true});
        await t.page.getByRole("button",{name:"변경 저장",exact:true}).click();
        const stage4 = await t.open("gitRun");
        await now4({one:status("one",{head:head1,changes:[stagedA]})});
        await t.answer(stage4.number,done);
        const commit4 = await t.open("gitRun");
        await t.on("gitStatus",{failure:{code:"offline",kind:"outside"}});
        await t.fail(commit4.number,{code:"unconfirmed",kind:"unsure"});
        await returned.getByText(/a\.txt/).waitFor();
        await now4({one:status("one",{head:head2,changes:[]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await returned.waitFor({state:"hidden"});
    },
    async "pushing a branch tracking a differently-named upstream on the same pushRemote opens the choice dialog instead of quick-pushing (Step 4 P6A git #1)"(t) {
        const refs = {
            branches:[{name:"feature",ref:"refs/heads/feature",sha:"1".repeat(40),current:true}],
            remotes:[
                {name:"origin/main",ref:"refs/remotes/origin/main",sha:"1".repeat(40)},
                {name:"origin/feature",ref:"refs/remotes/origin/feature",sha:"1".repeat(40)},
            ],
            tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const {now} = await begin(t,{one:status("one",{branch:"feature",upstream:"origin/main",pushRemote:"origin",ahead:1,behind:0})});
        await t.on("gitReferences",{answer:refs});
        await now({one:status("one",{refs:"r2",branch:"feature",upstream:"origin/main",pushRemote:"origin",ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"feature"},warnings:[],facts:{branch:"feature",target:"origin/feature"}}});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        assert.equal((await t.calls("gitRun")).length,0,"differently-named upstream must open choice dialog without auto-running gitRun");
        assert.match(await dlg.innerText(),/origin\/feature.*같은 이름/);
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});
    },
    async "push completion message uses confirmed preview commitCount instead of stale status.ahead (Step 4 P7A git #1)"(t) {
        const refs = {
            branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],
            remotes:[{name:"origin/main",ref:"refs/remotes/origin/main",sha:"0".repeat(40)}],
            tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const {now} = await begin(t,{one:status("one",{branch:"main",upstream:"origin/main",ahead:1,behind:0})});
        await t.on("gitReferences",{answer:refs});
        await now({one:status("one",{refs:"r2",branch:"main",upstream:"origin/main",ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        // Dialog push: preview initially shows 1 commit, server rejects with changed -> refreshed preview shows 3 commits -> completion must report 3!
        await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{branch:"main",target:"origin/main",remoteUrl:"https://example.test/r.git",commitCount:1,commits:[{sha:"1".repeat(40),subject:"c1"}]}}});
        await t.on("gitRun",{held:true});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"Push",exact:true}).click();
        const run1 = await t.open("gitRun");
        await t.fail(run1.number,{code:"changed",kind:"state",details:{now:{ids:{head:"2".repeat(40),branch:"main"},warnings:[],facts:{branch:"main",target:"origin/main",remoteUrl:"https://example.test/r.git",commitCount:3,commits:[{sha:"2".repeat(40),subject:"c3"}]}}}});
        await dlg.getByText(/보낼 커밋 3/).waitFor();
        await dlg.getByRole("button",{name:"Push",exact:true}).click();
        const run2 = await t.open("gitRun");
        await now({one:status("one",{head:"2".repeat(40),branch:"main",upstream:"origin/main",ahead:0,behind:0})});
        await t.answer(run2.number,done);
        await t.page.getByText("커밋 3개를 origin/main에 보냈습니다.").waitFor();
    },
    async "double-clicking ref badge switches branch and leaving capped repo clears 30만 search tip before next gitGraph resolves (Pass 9 git #2 & #4)"(t) {
        const refs = {
            branches:[
                {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true},
                {name:"feat",ref:"refs/heads/feat",sha:"2".repeat(40),current:false},
            ],
            remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false,
        };
        const commit = {author:"나",at:1,through:[],into:[],lane:0,out:[],parents:[]};
        const cappedRows = [
            {...commit,sha:"1".repeat(40),subject:"메인 커밋",refs:[{name:"main",kind:"head",current:true}]},
            {...commit,sha:"2".repeat(40),subject:"기능 커밋",refs:[{name:"feat",kind:"head",current:false}]},
        ];
        const {now,turn} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]}),two:status("two",{changes:[row("a.txt","unstaged")]})});
        await t.on("gitReferences",{answer:refs});
        await t.on("gitGraph",{answer:{graph:"g-cap",total:2,capped:true,from:0,rows:cappedRows}});
        await now({one:status("one",{changes:[row("a.txt","unstaged")],refs:"r-cap",stamp:"s-cap"})});
        await t.tell("git.changed",{project});
        await t.settle();

        // git #4: capped repo sets "30만" tip on commit search; switching to folder "two" clears capped tip immediately BEFORE gitGraph answers!
        const searchBox = t.page.getByRole("searchbox",{name:"커밋 찾기"});
        await t.page.waitForFunction(() => (document.querySelector('input[aria-label="커밋 찾기"]')?.dataset?.tip ?? "").includes("30만"));
        // git #2: single-clicking feat ref badge selects commit without switching; double-clicking switches branch via gitRun checkout!
        await t.on("gitCommitDetail",{answer:{sha:"2".repeat(40),subject:"기능 커밋",author:"나",email:"n@x",at:1,committer:"나",committedAt:1,body:"",parents:[],files:[],truncated:false}});
        await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"main"},warnings:[],facts:{target:"feat"}}});
        await t.on("gitRun",{answer:done});
        const featRef = t.page.locator(".git-graph .ref",{hasText:"feat"}).first();
        await featRef.waitFor();
        await featRef.click();
        await t.settle();
        assert.equal((await t.calls("gitRun")).length,0,"single click on ref badge must not switch branch");
        await featRef.dblclick();
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "gitRun" && c.params.request.kind === "switch" && c.params.request.branch === "refs/heads/feat"));

        // git #4: hold gitGraph for folder "two" so capped:false has NOT arrived yet — History.reset() must already clear the 30만 tooltip!
        await t.on("gitGraph",{held:true});
        await turn("two");
        const nextGraph = await t.open("gitGraph");
        assert.equal(await searchBox.evaluate(e => e.dataset.tip ?? ""),"","switching out of capped repo must clear 30만 tooltip immediately before gitGraph answers");
        await t.answer(nextGraph.number,{graph:"g-small",total:1,capped:false,from:0,rows:[cappedRows[0]]});
        await t.settle();
    },
    async "Pass 10 git: push sheet makes fields inert while gitRun is busy and completion uses preview.facts.target (Pass 10 git #1)"(t) {
        const refs = {
            branches:[{name:"feat",ref:"refs/heads/feat",sha:"1".repeat(40),current:true}],
            remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin","upstream"],truncated:false,
        };
        const {now} = await begin(t,{one:status("one",{branch:"feat",upstream:undefined,ahead:1,behind:0})});
        await t.on("gitReferences",{answer:refs});
        await now({one:status("one",{refs:"r2",branch:"feat",upstream:undefined,ahead:1,behind:0})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();

        await t.on("gitPreview",{answer:{ids:{head:"1".repeat(40),branch:"feat"},warnings:[],facts:{branch:"feat",target:"upstream/confirmed-target",commitCount:2}}});
        await t.on("gitRun",{held:true});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await t.settle();
        const previewsBeforeRun = (await t.calls("gitPreview")).length;
        await dlg.getByRole("button",{name:"Push",exact:true}).click();
        const runCall = await t.open("gitRun");
        assert.equal(await dlg.locator(".git-sheet-body").first().evaluate(el => el.inert),true,"sheet fields wrapper must be inert while gitRun is in flight");
        assert.equal((await t.calls("gitPreview")).length,previewsBeforeRun,"busy sheet must not fire extra gitPreview");

        await now({one:status("one",{head:"1".repeat(40),branch:"feat",upstream:"upstream/confirmed-target",ahead:0,behind:0})});
        await t.answer(runCall.number,done);
        await dlg.waitFor({state:"detached"});
        await t.page.getByText("커밋 2개를 upstream/confirmed-target에 보냈습니다.").waitFor();
    },
    async "Pass 11 git: out-of-order poll() ignores late failure after newer success and ignores late success after newer failure (Pass 11 git #1)"(t) {
        await begin(t);
        // Case A: Poll #1 (held) starts, Poll #2 starts and succeeds, then Poll #1 rejects with not-a-repository -> MUST NOT wipe valid repo!
        await t.on("gitStatus",{held:true});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const p1 = await t.open("gitStatus",0);
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const p2 = await t.open("gitStatus",1);
        await t.answer(p2.number,status("one",{stamp:"s-new",changes:[row("fresh.txt","unstaged")]}));
        await t.page.getByText("fresh.txt").waitFor();
        await t.fail(p1.number,{code:"not-a-repository",kind:"state",text:"Git 저장소가 아닙니다."});
        await t.settle();
        assert.equal(await t.page.getByText("fresh.txt").count(),1,"stale poll failure must not wipe newer valid repository state");
        assert.equal(await t.page.locator(".git-notice").isVisible(),false,"stale poll failure must not display error notice over newer state");

        // Case B: Poll #3 (held) starts, Poll #4 starts and fails (shows notice), then Poll #3 resolves late -> MUST NOT clear Poll #4's notice or revert status!
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const p3 = await t.open("gitStatus",0);
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const p4 = await t.open("gitStatus",1);
        await t.fail(p4.number,{code:"offline",kind:"outside",text:"연결 끊김"});
        await t.page.locator(".git-notice").waitFor({state:"visible"});
        await t.answer(p3.number,status("one",{stamp:"s-old",changes:[row("stale.txt","unstaged")]}));
        await t.settle();
        assert.equal(await t.page.locator(".git-notice").isVisible(),true,"stale poll success must not clear newer poll failure notice");
        assert.equal(await t.page.getByText("stale.txt").count(),0,"stale poll success must not revert to older changes");
    },
    async "Pass 12 git: hovered .git-work .more sits in flex flow beside path text without overlapping (Pass 12 git #1)"(t) {
        await begin(t,{one:status("one",{changes:[row("very/deep/nested/folder/structure/long-filename-without-breaks.ts","unstaged")]})});
        const workRow = t.page.locator(".git-work .git-row",{hasText:"long-filename-without-breaks.ts"});
        await workRow.waitFor();
        await workRow.hover();
        const rect = await workRow.evaluate(el => {
            const path = el.querySelector(".git-path").getBoundingClientRect();
            const more = el.querySelector(".more").getBoundingClientRect();
            const pos = getComputedStyle(el.querySelector(".more")).position;
            return {pathRight:path.right,moreLeft:more.left,moreWidth:more.width,pos};
        });
        assert.notEqual(rect.pos,"absolute",".git-work .more must stay in normal flex flow");
        assert.ok(rect.moreWidth > 0 && rect.pathRight <= rect.moreLeft + 0.5,"hovered .more must not overlap .git-path: " + JSON.stringify(rect));
    },
    async "Pass 13 git: diff header avoids clipping at 761-800px, mixed-layer menu acts only on clicked layer, and conflict-only simple folder hides undo (Pass 13 git #2, #3 & #6)"(t) {
        // #6: At 761px and 800px width, diff header with long filename + .git-picked + .git-view keeps close button inside header!
        const longPath = "src/components/very/deep/nested/folder/long-component-filename.tsx";
        await begin(t,{one:status("one",{changes:[row(longPath,"unstaged"),row("other.txt","staged")]})});
        await t.on("gitDiff",{answer:{...lines,partial:true}});
        await t.page.getByText("long-component-filename.tsx",{exact:true}).first().click();
        await t.page.locator(".git-code .gutter.can").first().waitFor();
        await t.page.locator(".git-code .gutter.can").first().click();
        await t.page.locator(".git-picked").waitFor({state:"visible"});
        for (const width of [761,800]) {
            await t.page.setViewportSize({width,height:700});
            await t.settle();
            const bounds = await t.page.evaluate(() => {
                const head = document.querySelector(".git-diff > .git-head");
                const close = head.querySelector('button[aria-label="파일 비교 닫기"]');
                return {headRight:head.getBoundingClientRect().right,closeRight:close.getBoundingClientRect().right,headOverflow:head.scrollWidth > head.clientWidth + 1};
            });
            assert.equal(bounds.headOverflow,false,`diff header must not overflow at ${width}px: ${JSON.stringify(bounds)}`);
            assert.ok(bounds.closeRight <= bounds.headRight + 1,`diff close button must not clip at ${width}px: ${JSON.stringify(bounds)}`);
        }
        await t.page.setViewportSize({width:1280,height:800});

        // #3: Multi-select unstaged + staged rows, right-click unstaged row -> 스테이징 sends ONLY the unstaged row id!
        const unstagedRow = t.page.locator(".git-work .git-row",{hasText:"long-component-filename.tsx"}).first();
        const stagedRow = t.page.locator(".git-work .git-row",{hasText:"other.txt"}).first();
        await unstagedRow.click({modifiers:["Control"]});
        await stagedRow.click({modifiers:["Control"]});
        assert.equal(await unstagedRow.getAttribute("aria-selected"),"true","unstaged row must be in picked multi-selection");
        assert.equal(await stagedRow.getAttribute("aria-selected"),"true","staged row must be in picked multi-selection");
        await t.on("gitRun",{answer:done});
        const runsBefore = (await t.calls("gitRun")).length;
        await unstagedRow.click({button:"right"});
        const openRowMenu = t.page.locator(".ui-menu:popover-open");
        await openRowMenu.getByRole("menuitem",{name:"파일 2개 변경 되돌리기",exact:true}).waitFor();
        await openRowMenu.getByRole("menuitem",{name:"스테이징",exact:true}).click();
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "gitRun").length > n,runsBefore);
        const stageReq = (await t.calls("gitRun")).at(-1).params.request;
        assert.deepEqual(stageReq,{kind:"stage",files:["unstaged" + longPath]},"mixed-layer stage must include only same-layer unstaged file");

        // #2: Simple-mode folder containing ONLY a conflict file omits undo button; mixed folder passes only non-conflict rows!
        await t.close();
        await begin(t,{one:status("one",{changes:[row("onlyconf/c.txt","conflict"),row("mixed/c.txt","conflict"),row("mixed/ok.txt","unstaged")]})});
        await simple(t);
        const treeBtn = t.page.getByRole("button",{name:"폴더별로 보기"});
        await treeBtn.waitFor();
        if (await treeBtn.getAttribute("aria-pressed") !== "true") await treeBtn.click();
        const confFolder = t.page.locator(".git-work .git-folder",{hasText:"onlyconf"}).first();
        await confFolder.waitFor();
        assert.equal(await confFolder.locator("button").count(),0,"conflict-only folder in simple mode must not render undo button");
        const mixedFolder = t.page.locator(".git-work .git-folder",{hasText:"mixed"}).first();
        await mixedFolder.waitFor();
        assert.equal(await mixedFolder.locator('button[aria-label="이 파일의 변경 되돌리기"]').count(),1,"mixed folder undo button must count only movable non-conflict file");

        // #1 (Cold-Eyes P13-B): diverged push during active operation notifies instead of opening modal or silently failing!
        await t.close();
        const refs = {branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false};
        const {now,turn} = await begin(t,{one:status("one",{upstream:"origin/main",ahead:1,behind:2,operation:{kind:"merge",other:"feat"}})});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        await t.settle();
        assert.equal(await t.page.locator("dialog[open]").count(),0,"diverged push during active operation must not open pull/replace modal");
        await t.page.locator(".git-notice").getByText(/진행 중이고.*Pull로 합칠 수 없습니다/).waitFor();
        // Also when operation starts AFTER modal opens and user confirms Pull -> notifies instead of silent no-op!
        await now({one:status("one",{upstream:"origin/main",ahead:1,behind:2})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await now({one:status("one",{upstream:"origin/main",ahead:1,behind:2,operation:{kind:"rebase",other:"main"}})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        const runsBeforePull = (await t.calls("gitRun")).length;
        await dlg.getByRole("button",{name:"계속",exact:true}).click();
        await dlg.waitFor({state:"detached"});
        await t.page.locator(".git-notice").getByText(/작업이 진행 중이라 Pull로 합칠 수 없습니다/).waitFor();
        assert.equal((await t.calls("gitRun")).length,runsBeforePull,"post-dialog live.operation guard must block pull gitRun");
    },
    async "Pass 14 git: detail/review close focus restoration, valid listbox/gridcell ARIA, and non-tabbable group action button (Pass 14 git #9-#13)"(t) {
        const sha = "a".repeat(40);
        const graphRows = [{sha,subject:"첫 커밋",author:"kim",at:1,parents:[],refs:[],through:[],into:[],lane:0,out:[]}];
        const commitDetail = {sha,subject:"첫 커밋",author:"kim",email:"k@x",at:1,committer:"kim",committedAt:1,body:"",parents:[],files:[{path:"a.txt",code:"M"}],truncated:false};
        const {now} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged"),row("b.txt","staged")]})});
        await t.on("gitGraph",{answer:{graph:"g1",total:1,capped:false,from:0,rows:graphRows}});
        await t.on("gitCommitDetail",{answer:commitDetail});
        await t.on("gitDiff",{answer:{...lines,partial:true}});
        await t.on("gitCommitDiff",{answer:lines});
        await t.on("gitReflog",{answer:{entries:[]}});
        await now({one:status("one",{changes:[row("a.txt","unstaged"),row("b.txt","staged")],refs:"r-p14"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();

        // #11 & #12: zero [role="option"][aria-expanded] in changes/branches, and group action button has tabIndex === -1!
        await t.page.locator(".git-work .git-group").first().waitFor();
        assert.equal(await t.page.locator('[role="option"][aria-expanded]').count(),0,"role=option must never carry invalid aria-expanded");
        const groupBtnTab = await t.page.locator(".git-work .git-group button").first().evaluate(b => b.tabIndex);
        assert.equal(groupBtnTab,-1,"group action button inside role=option must have tabIndex=-1");

        // #13: hunk action button inside diff grid is wrapped in role="gridcell" inside role="row"!
        await t.page.locator(".git-work [role='option']",{hasText:"a.txt"}).click();
        const hunkBtn = t.page.locator(".git-code .hunk button").first();
        await hunkBtn.waitFor();
        const hunkParentRole = await hunkBtn.evaluate(b => b.parentElement?.getAttribute("role"));
        assert.equal(hunkParentRole,"gridcell","hunk action button must be inside a role=gridcell");

        // #10: open review remark on commit diff -> close diff -> press Escape in remark editor -> focus stays inside panel (NOT BODY)!
        await t.page.locator(".git-graph [role='option']",{hasText:"첫 커밋"}).click();
        await t.page.locator(".git-chosen [role='option']",{hasText:"a.txt"}).click();
        const codeGrid = t.page.locator(".git-code");
        await codeGrid.waitFor();
        await codeGrid.focus();
        await t.page.keyboard.press("ArrowDown");
        await t.page.keyboard.press("Enter");
        const remarkArea = t.page.locator(".git-remark textarea");
        await remarkArea.waitFor();
        await t.page.getByRole("button",{name:"파일 비교 닫기"}).click();
        await remarkArea.focus();
        await t.page.keyboard.press("Escape");
        await remarkArea.waitFor({state:"hidden"});
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing review editor while diff is hidden must not drop focus to BODY");

        // #9: with commit detail still open, switch history mode to 복구 -> click 커밋 상세 닫기 -> focus lands on visible history pane (NOT BODY)!
        await t.page.getByRole("tab",{name:"복구"}).click();
        await t.page.getByRole("button",{name:"커밋 상세 닫기"}).click();
        const activeAfterDetail = await t.page.evaluate(() => ({tag:document.activeElement?.tagName,vis:document.activeElement?.checkVisibility?.()}));
        assert.notEqual(activeAfterDetail.tag,"BODY","closing commit detail on 복구 tab must not drop focus to BODY");
        assert.equal(activeAfterDetail.vis,true,"focus target after closing commit detail must be visible");
    },
    async "Pass 15 git: busy confirmation sheet sets closedby=none blocking Escape/backdrop, and forced-colors styles selection/remarks (Pass 15 git #1 & contrast check)"(t) {
        const refs = {branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false};
        const {turn} = await begin(t,{one:status("one",{upstream:"origin/main",ahead:1,behind:0,changes:[row("a.txt","unstaged")]})});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");
        await t.on("gitPreview",{answer:{ids:{HEAD:"1"},facts:{remote:"origin",branch:"main",commits:1,remoteUrl:"https://example.com/r.git"},warnings:[]}});
        await t.on("gitRun",{held:true});
        await t.on("gitCancel",{answer:{}});
        await t.page.getByRole("button",{name:"Push",exact:true}).click();
        const dlg = t.page.locator("dialog[open]");
        await dlg.waitFor();
        await dlg.getByRole("button",{name:"Push",exact:true}).click();
        const runCall = await t.open("gitRun");
        assert.equal(await dlg.getAttribute("closedby"),"none","busy git confirmation sheet must set closedby=none");
        // Pressing Escape or clicking backdrop must NOT close running Push dialog!
        await t.page.keyboard.press("Escape");
        await t.page.mouse.click(2,2);
        await t.settle();
        assert.equal(await dlg.count(),1,"Escape and backdrop click must not close busy git sheet");
        // Failing run clears closedby so Escape closes dialog cleanly:
        await t.fail(runCall.number,{code:"push-refused",kind:"state",text:"거부됨"});
        await t.page.waitForFunction(() => !document.querySelector("dialog[open]")?.hasAttribute("closedby"));
        await t.page.keyboard.press("Escape");
        await dlg.waitFor({state:"detached"});

        // Verify forced-colors contrast rules in contrast.css apply to selected row & diff remarks:
        await t.on("gitDiff",{answer:{...lines,partial:true}});
        await t.page.locator(".git-work [role='option']",{hasText:"a.txt"}).click();
        await t.page.locator(".git-code").waitFor();
        await t.page.emulateMedia({forcedColors:"active"});
        try {
            const fc = await t.page.evaluate(() => {
                const sel = document.querySelector(".git-work .git-row[aria-selected=true]");
                return sel ? {adjust:getComputedStyle(sel).forcedColorAdjust} : null;
            });
            assert.equal(fc?.adjust,"none","selected git-row uses forced-color-adjust:none under forced-colors");
        } finally {
            await t.page.emulateMedia({forcedColors:"none"});
        }
    },
    async "Pass 17 git: askAuthor deduplicates Enter, search menu yields to modal, multi-select copy fallback lists all paths, and recovery menu closes on scroll (Pass 17 git #1-#4)"(t) {
        const twoFiles = [row("a.txt","staged"),row("b.txt","staged")];
        const refs = {
            branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],
            remotes:[],tags:[],
            stashes:[{ref:"stash@{0}",sha:"3".repeat(40),message:"작업 보관",at:1}],
            worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const {turn} = await begin(t,{one:status("one",{changes:twoFiles})});
        await t.on("gitReferences",{answer:refs});
        await turn("two");
        await turn("one");

        // #3: multi-select 경로 복사 clipboard fallback announces BOTH a.txt and b.txt!
        await t.page.evaluate(() => {
            Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:() => Promise.reject(new Error("denied"))}});
        });
        await t.page.locator(".git-work [role='option']",{hasText:"a.txt"}).click({modifiers:["Control"]});
        await t.page.locator(".git-work [role='option']",{hasText:"b.txt"}).click({modifiers:["Control"]});
        await t.page.locator(".git-work [role='option']",{hasText:"a.txt"}).click({button:"right"});
        await t.page.getByRole("menuitem",{name:"경로 복사"}).click();
        await t.page.locator(".git-notice").waitFor();
        const noticeText = await t.page.locator(".git-notice").innerText();
        assert.match(noticeText,/a\.txt[\s\S]*b\.txt/,"multi-select clipboard fallback must show all selected paths");

        // #4: recovery stash menu closes when .git-scroll scrolls even when activeElement is outside .git-scroll!
        const entries = Array.from({length:40},(_,i) => ({sha:String(i).padStart(40,"a"),subject:"이동 " + i,action:"commit: " + i,at:i + 1,lost:false}));
        await t.on("gitReflog",{answer:{entries}});
        const recoveryTab = t.page.getByRole("tab",{name:"복구"});
        await recoveryTab.click();
        const stashMenuBtn = t.page.getByRole("button",{name:"Stash 메뉴"}).first();
        await stashMenuBtn.waitFor();
        // Keep focus on the recovery tab (outside .git-scroll) and invoke click programmatically so `back` is outside .git-scroll!
        await recoveryTab.focus();
        await stashMenuBtn.evaluate(b => b.click());
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.page.getByRole("group",{name:"복구"}).evaluate(el => { el.scrollTop = 180; el.dispatchEvent(new Event("scroll")); });
        await t.page.locator(".ui-menu:popover-open").waitFor({state:"detached"});

        // #2: async gitSearch resolving while a modal dialog is open must NOT open search menu or steal focus!
        await t.page.getByRole("tab",{name:"그래프"}).click();
        await t.on("gitSearch",{held:true});
        const searchBox = t.page.getByRole("searchbox",{name:"커밋 찾기"});
        await searchBox.fill("검색어");
        await searchBox.press("Enter");
        const searchReq = await t.open("gitSearch");
        await t.page.getByRole("button",{name:"브랜치",exact:true}).click();
        const modalDlg = t.page.locator("dialog[open]");
        await modalDlg.waitFor();
        await t.answer(searchReq.number,{commits:[{sha:"1".repeat(40),subject:"하나",author:"나",at:1},{sha:"2".repeat(40),subject:"둘",author:"나",at:2}]});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"async gitSearch must not open popover inside unrelated modal dialog");
        assert.equal(await t.page.evaluate(() => !!document.querySelector("dialog[open]")?.contains(document.activeElement)),true,"modal dialog must keep focus");
        await t.page.keyboard.press("Escape");
        await modalDlg.waitFor({state:"detached"});

        // #1: askAuthor Enter deduplicates concurrent gitAuthor calls and ignores repeat Enter!
        await t.on("gitPreview",{answer:{ids:{},warnings:[],facts:{files:[row("a.txt")]},blocked:{code:"no-author",message:"이름 없음"}}});
        await t.on("gitAuthor",{held:true});
        await t.page.getByLabel("커밋 메시지",{exact:true}).fill("첫 저장");
        await t.page.getByRole("button",{name:"확인 후 커밋…"}).click();
        const authorDlg = t.page.locator("dialog[open]");
        const nameField = authorDlg.getByLabel("이름");
        await nameField.waitFor();
        await nameField.fill("Kim");
        await authorDlg.getByLabel("이메일").fill("kim@example.com");
        await nameField.focus();
        const repeatPrevented = await nameField.evaluate(el => {
            const ev = new KeyboardEvent("keydown",{key:"Enter",repeat:true,bubbles:true,cancelable:true});
            el.dispatchEvent(ev);
            return ev.defaultPrevented;
        });
        assert.equal(repeatPrevented,true,"repeat Enter in askAuthor must prevent default form submit");
        await t.settle();
        assert.equal((await t.calls("gitAuthor")).length,0,"repeat Enter in askAuthor must not send gitAuthor");
        await nameField.press("Enter");
        await nameField.press("Enter");
        const firstAuthor = await t.open("gitAuthor");
        await t.settle();
        assert.equal((await t.calls("gitAuthor")).length,1,"concurrent Enter in askAuthor must send only one gitAuthor");
        await t.fail(firstAuthor.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        await nameField.press("Enter");
        const secondAuthor = await t.open("gitAuthor");
        await t.answer(secondAuthor.number,{});
        await t.page.keyboard.press("Escape");
    },
    async "Pass 18 git: branch switch syncs with folder.blocked without refs change, and leave() closes open repository and review popovers without dropping focus (Pass 18 git #4 & #5)"(t) {
        const refs = {
            branches:[
                {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true},
                {name:"feat",ref:"refs/heads/feat",sha:"2".repeat(40),current:false},
            ],
            remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const {now} = await begin(t,{one:status("one",{running:true,refs:"r-init"}),two:status("two",{changes:[row("a.txt")]})});
        await t.on("gitReferences",{answer:refs});
        await now({one:status("one",{running:true,refs:"r-loaded"}),two:status("two",{changes:[row("a.txt")]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const switchBtn = t.page.locator(".git-refs .git-switch").first();
        await switchBtn.waitFor({state:"attached"});
        assert.equal(await switchBtn.getAttribute("aria-disabled"),"true","branch switch button must be blocked while status.running is true");

        // Clear status.running with IDENTICAL status.refs -> Branches.syncBlocked() must re-enable switch button!
        await now({one:status("one",{running:false,refs:"r-loaded"}),two:status("two",{changes:[row("a.txt")]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.waitForFunction(() => document.querySelector(".git-refs .git-switch")?.getAttribute("aria-disabled") === null);

        // #5a: open 저장소 combobox popover -> setScope() switching checkout triggers leave() which closes popover and keeps focus off BODY!
        const repoSelect = t.page.getByRole("combobox",{name:"저장소"});
        await repoSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await repoSelect.getAttribute("aria-expanded"),"true");
        await t.scope({project,checkout:"two"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"leave() must close open repository select popover on checkout switch");
        assert.equal(await repoSelect.getAttribute("aria-expanded"),"false","leave() must reset repository select aria-expanded");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused repository popover on leave() must keep focus off BODY");

        // #5b & #5c (Cold-Eyes): open review target combobox popover -> switching to another checkout (empty OR ALSO having review notes with different receivers)
        // must close popover, keep focus off BODY, and NEVER freeze stale receivers from the earlier scope!
        await t.state({
            projects:[{id:project,name:"가게",checkouts:[]}],
            sessions:[
                {id:"s1",project,title:"세션 1",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"s2",project,title:"세션 2",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"s3",project,title:"새 세션 3",state:"running",source:"ccc",refs:{runtime:"claude"}},
                {id:"s4",project,title:"새 세션 4",state:"running",source:"ccc",refs:{runtime:"claude"}},
            ],
        });
        await t.on("messageList",{answer:{session:{id:"s1",receives:true},others:[{id:"s2",receives:true}]}});
        await t.on("gitDiff",{answer:{lines:["@@ -1,2 +1,2 @@"," alpha","-old","+beta"],binary:false,truncated:false,patch:"x",partial:false}});
        await t.scope({project,checkout:"one",session:"s1"});
        await t.settle();
        await simple(t);
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        await t.page.locator(".git-code .gutter.talk").first().click();
        await t.page.getByLabel("의견",{exact:true}).fill("리뷰 메모 1");
        await t.page.getByRole("button",{name:"의견 추가",exact:true}).click();
        const targetSelect = t.page.getByRole("combobox",{name:"요청을 받을 세션"});
        await targetSelect.waitFor();
        await targetSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        // #5b: switch to checkout "two" (no notes yet) -> popover closes & focus off BODY
        await t.scope({project,checkout:"two",session:"s1"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"leave() must close open review target popover");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused review target popover on leave() must keep focus off BODY");
        // #5c: add a review note on checkout "two" too, open target popover with s1/s2, then switch back to checkout "one" (which ALSO has a note!) with new session s3 -> target must update to 새 세션 3 (NOT freeze stale 세션 1)!
        await t.page.locator(".git-graph [role=option]").first().click();
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        await t.page.locator(".git-code .gutter.talk").first().click();
        await t.page.getByLabel("의견",{exact:true}).fill("리뷰 메모 2");
        await t.page.getByRole("button",{name:"의견 추가",exact:true}).click();
        await targetSelect.waitFor();
        await targetSelect.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("messageList",{answer:{session:{id:"s3",receives:true},others:[{id:"s4",receives:true}]}});
        await t.scope({project,checkout:"one",session:"s3"});
        await t.page.waitForFunction(() => document.querySelector('.git-review .ui-select')?.textContent?.includes("새 세션 3"));
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"leave() with notes on both checkouts must close open review target popover");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","leave() with notes on both checkouts must keep focus off BODY");
    },
    async "Pass 19 git: closing focused rowMenu restores focus off BODY on mode/scope transitions, and hidden +N ref hover skips orphaned menu (Pass 19 #3 & #4)"(t) {
        const refs = {
            branches:[
                {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true},
                {name:"feat-1",ref:"refs/heads/feat-1",sha:"1".repeat(40),current:false},
                {name:"feat-2",ref:"refs/heads/feat-2",sha:"1".repeat(40),current:false},
                {name:"feat-3",ref:"refs/heads/feat-3",sha:"1".repeat(40),current:false},
            ],
            remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const commitRow = {
            sha:"1".repeat(40),subject:"많은 브랜치 커밋",author:"나",at:1,
            refs:refs.branches.map(b => ({name:b.name,kind:"head",current:b.current})),
            through:[],into:[],out:[],parents:[],lane:0,
        };
        await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")]}),two:status("two",{changes:[row("b.txt","unstaged")]})});
        await t.on("gitReferences",{answer:refs});
        await t.on("gitGraph",{answer:{graph:"g1",total:1,capped:false,from:0,rows:[commitRow]}});

        // #3a: open rowMenu via right-click in changes list -> switch checkout via setScope (leave()) -> menu closes & focus stays off BODY!
        const fileRow = name => t.page.locator(".git-work .git-row",{hasText:name}).first();
        await fileRow("a.txt").click({button:"right"});
        await t.page.locator('.ui-menu:popover-open [role="menuitem"]').first().waitFor();
        await t.page.waitForFunction(() => !!document.activeElement?.closest(".ui-menu:popover-open"));
        await t.scope({project,checkout:"two"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"leave() must close open rowMenu");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused rowMenu on leave() must keep focus off BODY");

        // #3b: open rowMenu again -> session-only setScope switch -> menu closes & focus stays off BODY!
        await fileRow("b.txt").click({button:"right"});
        await t.page.locator('.ui-menu:popover-open [role="menuitem"]').first().waitFor();
        await t.page.waitForFunction(() => !!document.activeElement?.closest(".ui-menu:popover-open"));
        await t.scope({project,checkout:"two",session:"s-new"});
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"session-only setScope must close open rowMenu");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused rowMenu on session switch must keep focus off BODY");

        // #4: click +N ref button (.ref.rest) -> click an overflow ref while hiding button before setTimeout fires -> no orphaned submenu opens!
        await t.tell("git.changed",{project,data:{repository:"two"}});
        const morePill = t.page.locator(".git-graph .ref.rest").first();
        await morePill.waitFor();
        await morePill.click();
        const refItem = t.page.locator('.ui-menu:popover-open [role="menuitem"]').first();
        await refItem.waitFor();
        await t.page.evaluate(() => {
            const item = document.querySelector('.ui-menu:popover-open [role="menuitem"]');
            const pill = document.querySelector(".git-graph .ref.rest");
            item.click();
            pill.style.display = "none";
        });
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"hiding +N ref button before delayed submenu setTimeout must not open orphaned menu");
    },
    async "Pass 20 git: conflict switch to changes tab in narrow mode closes open rowMenu with focus off BODY and hiding clears active Drag source (Pass 20 #4 & #6)"(t) {
        const refs = {
            branches:[
                {name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true},
                {name:"feat",ref:"refs/heads/feat",sha:"2".repeat(40),current:false},
            ],
            remotes:[],tags:[],
            stashes:[{ref:"stash@{0}",sha:"3".repeat(40),message:"보관",at:1}],
            worktrees:[],remoteNames:["origin"],truncated:false,
        };
        const commitRow = {sha:"1".repeat(40),subject:"커밋 1",author:"나",at:1,refs:[{name:"main",kind:"head",current:true}],through:[],into:[],out:[],parents:[],lane:0};
        const {now} = await begin(t,{one:status("one",{changes:[row("a.txt","unstaged")],refs:"r-init"})});
        await t.on("gitReferences",{answer:refs});
        await t.on("gitGraph",{answer:{graph:"g1",total:1,capped:false,from:0,rows:[commitRow]}});
        await t.on("gitRun",{held:true});
        await now({one:status("one",{changes:[row("a.txt","unstaged")],refs:"r-p20"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();

        // #6: Start dragging feat branch onto main -> setVisible(false) clears Drag.source -> subsequent drop does NOT open branch drag menu!
        const branchNodes = t.page.locator(".git-refs .git-row[draggable='true']");
        await branchNodes.nth(1).waitFor({state:"attached"});
        await t.page.evaluate(() => {
            const rows = [...document.querySelectorAll(".git-refs .git-row[draggable='true']")];
            const dt = new DataTransfer();
            rows[1].dispatchEvent(new DragEvent("dragstart",{bubbles:true,cancelable:true,dataTransfer:dt}));
        });
        await t.visible(false);
        await t.visible(true);
        await t.page.evaluate(() => {
            const rows = [...document.querySelectorAll(".git-refs .git-row[draggable='true']")];
            const dt = new DataTransfer();
            dt.setData("application/x-ccc-branch","");
            rows[0].dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:dt}));
        });
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must clear Drag.source so stale drop opens no menu");

        // #4: Narrow viewport -> start direct stash Pop (no confirmation sheet) -> switch to 기록 tab & open rowMenu -> Pop resolves with conflict -> showTab("work") closes rowMenu and keeps focus off BODY!
        await t.page.setViewportSize({width:520,height:700});
        try {
            await t.page.getByRole("button",{name:"Pop",exact:true}).click();
            const popRun = await t.open("gitRun");

            await t.page.getByRole("tab",{name:"기록"}).click();
            await t.page.locator(".git-graph [role='option']",{hasText:"커밋 1"}).click({button:"right"});
            await t.page.locator('.ui-menu:popover-open [role="menuitem"]').first().waitFor();
            await t.page.waitForFunction(() => !!document.activeElement?.closest(".ui-menu:popover-open"));
            await t.answer(popRun.number,{state:"conflict"});
            await t.page.waitForFunction(() => document.querySelector(".git-main")?.dataset.tab === "work");
            await t.settle();
            assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"programmatic conflict tab switch must close open rowMenu");
            assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused rowMenu on showTab() must keep focus off BODY");
        } finally {
            await t.page.setViewportSize({width:1280,height:800});
        }
    },
    async "Pass 21 git: pointButton hide recovers focus, select popover closes on full toggle, and not-a-repository invalidates in-flight graph read (Pass 21 #6, #8, #9)"(t) {
        const {now} = await begin(t);
        await t.scope({project,checkout:"one",session:"s1"});
        await t.settle();

        // #8: Focus pointButton, drop session via same-folder setScope -> focus must recover off BODY!
        const pointBtn = t.page.getByRole("button",{name:"시점 기록"});
        await pointBtn.focus();
        await t.scope({project,checkout:"one"});
        await t.settle();
        assert.equal(await pointBtn.isVisible(),false);
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","hiding focused pointButton in same-folder setScope must keep focus off BODY");

        // #9: Open folders select popover with focus in popover, click 간단히 -> popover closes and focus stays off BODY!
        const folderSel = t.page.locator(".git-place .ui-select");
        await folderSel.click();
        const pop = t.page.locator(".ui-menu:popover-open");
        await pop.waitFor();
        await pop.locator("button").first().focus();
        await t.page.getByRole("button",{name:"간단히",exact:true}).click();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"switching to simple mode must close open select popover");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","closing focused select popover on turnFull must keep focus off BODY");

        // #6: Hold gitGraph read, then gitStatus returns not-a-repository -> resolving stale gitGraph must not repopulate rows!
        await t.on("gitGraph",{held:true});
        await now({one:status("one",{head:"3".repeat(40),refs:"r3",stamp:"s3"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        const staleGraph = await t.open("gitGraph");

        await t.on("gitStatus",{failure:{code:"not-a-repository",kind:"state",text:"저장소가 아닙니다."}});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText(/아직 변경을 기록하지 않습니다/).waitFor();

        await t.answer(staleGraph.number,{graph:"g3",total:1,capped:false,from:0,rows:[{sha:"4".repeat(40),short:"4444444",subject:"유령 커밋 P21",author:"a",at:1,parents:[],refs:[],column:0,lanes:[]}]});
        await t.settle();
        assert.equal(await t.page.getByText("유령 커밋 P21").count(),0,"stale gitGraph read resolved after not-a-repository must not draw rows");
    },
    async "Pass 22 git: conflict confirm retry ignores dirty edits on another conflict and simple-mode dual-layer diff skips remark relocation (Pass 22 #1, #2)"(t) {
        // Git #1: Conflict A confirm retry while viewing dirty conflict B must not giveBack B's edits as A's!
        const cA = {id:"ca",path:"a.txt",layer:"conflict",code:"UU",seen:"sa"};
        const cB = {id:"cb",path:"b.txt",layer:"conflict",code:"UU",seen:"sb"};
        await begin(t,{one:status("one",{state:"merge",conflicts:2,changes:[cA,cB]})});
        await t.on("gitConflict",{answer:"=>asked.id==='ca'?{id:'ca',path:'a.txt',seen:'sa',kind:'both-modified',ours:{label:'현재',exists:true,text:'o'},theirs:{label:'들어오는',exists:true,text:'t'},base:{label:'기준',exists:true,text:'b'},result:{label:'결과',exists:true,text:'A 초기',editable:true,crlf:false}}:{id:'cb',path:'b.txt',seen:'sb',kind:'both-modified',ours:{label:'현재',exists:true,text:'o'},theirs:{label:'들어오는',exists:true,text:'t'},base:{label:'기준',exists:true,text:'b'},result:{label:'결과',exists:true,text:'B 초기',editable:true,crlf:false}}"});
        await t.on("gitRun",{held:true});
        await t.agrees(true);
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        await t.page.getByRole("button",{name:"이쪽 전체 사용"}).first().waitFor();
        await t.page.getByRole("button",{name:"이쪽 전체 사용"}).first().click();
        const runA1 = await t.open("gitRun");
        await t.page.getByRole("option",{name:/b\.txt/}).click();
        const editB = t.page.locator(".git-conflict textarea");
        await editB.waitFor();
        await editB.fill("B 편집 보호");
        await t.fail(runA1.number,{code:"confirm",kind:"state",text:"충돌 표시"});
        const runA2 = await t.open("gitRun");
        await t.answer(runA2.number,done);
        await t.settle();
        assert.equal(await t.page.locator(".git-returned",{hasText:"B 편집 보호"}).count(),0,"conflict A confirm retry must not report conflict B edits as discarded");
        assert.equal(await editB.inputValue(),"B 편집 보호","conflict B editor must keep its edits intact");

        // Git #2: Simple mode dual-layer file must not relocate remark across staged/unstaged layers!
        await t.close();
        const stagedDual = {id:"ds",path:"dual.ts",layer:"staged",code:"M"};
        const unstagedDual = {id:"du",path:"dual.ts",layer:"unstaged",code:"M"};
        await begin(t,{one:status("one",{changes:[stagedDual,unstagedDual]})});
        await simple(t);
        await t.on("gitDiff",{answer:"=>asked.id==='ds'?{binary:false,truncated:false,patch:'',partial:false,lines:['@@ -1,0 +2,1 @@','+return x;']}:{binary:false,truncated:false,patch:'',partial:false,lines:['@@ -19,0 +20,1 @@','+return x;']}"});
        const rows = t.page.getByRole("option",{name:/dual\.ts/});
        await rows.nth(0).click();
        await t.page.locator(".git-code .gutter.talk").first().click();
        const remarkField = t.page.getByLabel("의견",{exact:true});
        await remarkField.waitFor();
        await remarkField.fill("듀얼 코멘트");
        await t.page.getByRole("button",{name:"의견 추가",exact:true}).click();
        await t.page.locator(".git-remarks").getByText(/dual\.ts 2행/).waitFor();
        await rows.nth(1).click();
        await t.settle();
        const remarksText = await t.page.locator(".git-remarks").innerText();
        assert.match(remarksText,/dual\.ts 2행/,"dual-layer simple-mode remark must remain on line 2");
        assert.doesNotMatch(remarksText,/dual\.ts 20행/,"dual-layer simple-mode remark must not jump to line 20");
    },
    async "Pass 23 git: confirm retry preserves mid-flight content edits, unrecorded closes select popover off BODY, and truncated simple diff skips remark relocation (Pass 23 #1-#3)"(t) {
        // Git #1: Editing conflict A while first content gitRun is in flight, then confirming markers -> mid-flight edits MUST be returned in .git-returned!
        const cA = {id:"ca",path:"a.txt",layer:"conflict",code:"UU",seen:"sa"};
        await begin(t,{one:status("one",{state:"merge",conflicts:1,changes:[cA]})});
        await t.on("gitConflict",{answer:{id:"ca",path:"a.txt",seen:"sa",kind:"both-modified",ours:{label:"현재",exists:true,text:"o"},theirs:{label:"들어오는",exists:true,text:"t"},base:{label:"기준",exists:true,text:"b"},result:{label:"결과",exists:true,text:"A 초기",editable:true,crlf:false}}});
        await t.on("gitRun",{held:true});
        await t.agrees(true);
        await t.page.getByRole("option",{name:/a\.txt/}).click();
        const editA = t.page.locator(".git-conflict textarea");
        await editA.waitFor();
        await editA.fill("A v1 <<<<<<<");
        await t.page.getByRole("button",{name:"이 내용으로 해결"}).click();
        const run1 = await t.open("gitRun");
        await editA.fill("A v2 추가 편집");
        await t.fail(run1.number,{code:"confirm",kind:"state",text:"충돌 표시"});
        const run2 = await t.open("gitRun");
        await t.answer(run2.number,done);
        await t.page.locator(".git-returned",{hasText:"A v2 추가 편집"}).waitFor();

        // Git #3: Simple-mode truncated diff must NOT relocate a remark from line 20 to line 2!
        await t.close();
        const big = {id:"bg",path:"big.ts",layer:"unstaged",code:"M"};
        await begin(t,{one:status("one",{changes:[big]})});
        await simple(t);
        await t.on("gitDiff",{answer:{binary:false,truncated:false,patch:"",partial:false,lines:["@@ -19,0 +20,1 @@","+return null;"]}});
        await t.page.getByRole("option",{name:/big\.ts/}).click();
        await t.page.locator(".git-code .gutter.talk").first().click();
        const remarkField = t.page.getByLabel("의견",{exact:true});
        await remarkField.waitFor();
        await remarkField.fill("큰 파일 메모");
        await t.page.getByRole("button",{name:"의견 추가",exact:true}).click();
        await t.page.locator(".git-remarks").getByText(/big\.ts 20행/).waitFor();
        await t.on("gitDiff",{answer:{binary:false,truncated:true,patch:"",partial:false,lines:["@@ -1,0 +2,1 @@","+return null;"]}});
        await t.on("gitStatus",{answer:status("one",{stamp:"s2",changes:[big]})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.settle();
        const remarksText = await t.page.locator(".git-remarks").innerText();
        assert.match(remarksText,/big\.ts 20행/,"truncated diff must keep remark at line 20");
        assert.doesNotMatch(remarksText,/big\.ts 2행/,"truncated diff must not relocate remark to earlier line 2");

        // Git #2: Open merge-commit parent select popover, then transition to not-a-repository -> popover closes and focus does not drop to BODY!
        await t.close();
        const mergeRow = {sha:"a".repeat(40),subject:"병합 커밋",author:"a",at:1,parents:["b".repeat(40),"c".repeat(40)],refs:[],lane:0,through:[],into:[],out:[]};
        await t.page.evaluate(() => { localStorage.setItem("ccc-git-level","full"); });
        const {now:now2} = await begin(t,{one:status("one",{head:mergeRow.sha,changes:[]})});
        await t.on("gitGraph",{answer:{graph:"g1",total:1,capped:false,from:0,rows:[mergeRow]}});
        await t.on("gitCommitDetail",{answer:{sha:mergeRow.sha,subject:mergeRow.subject,author:"a",email:"a@x",at:1,committer:"a",committedAt:1,body:"",parents:mergeRow.parents,files:[],truncated:false}});
        await now2({one:status("one",{head:mergeRow.sha,changes:[],refs:"r-merge"})});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.locator(".git-graph [role=option]",{hasText:"병합 커밋"}).click();
        const parentSel = t.page.locator('.git-detail [data-key="parent"]');
        await parentSel.waitFor();
        await parentSel.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.on("gitStatus",{failure:{code:"not-a-repository",kind:"state",text:"저장소가 아닙니다."}});
        await t.tell("git.changed",{project,data:{repository:"one"}});
        await t.page.getByText(/아직 변경을 기록하지 않습니다/).waitFor();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"not-a-repository transition must close open select popovers");
        assert.notEqual(await t.page.evaluate(() => document.activeElement?.tagName),"BODY","focus must not drop to BODY after not-a-repository closes select popover");
    },
};
