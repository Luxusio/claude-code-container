import { strict as assert } from "node:assert";

const project = "p", row = (path,layer = "staged",code = "M") => ({id:layer + path,seen:"1",path,code,layer});
const status = (common,more = {}) => ({repository:common,common,branch:"main",detached:false,head:"1".repeat(40),index:"i",changes:[row("a.txt")],conflicts:0,truncated:false,refs:"r",stamp:"s" + Math.random(),...more});
const lines = {lines:["@@ -1 +1 @@","-one","+two"],binary:false,truncated:false,patch:"x",partial:false};
/** Two folders, of which `one` is shown. */
async function begin(t,states = {}) {
    await t.state({projects:[{id:project,name:"p",checkouts:[{id:"one"},{id:"two"}]}]});
    const repositories = [{checkout:"one",name:"one",path:"/one",sessions:0},{checkout:"two",name:"two",path:"/two",sessions:0}];
    /** What Git says of a folder from now on. */
    const now = async more => { Object.assign(states,more); await t.on("gitStatus",{answer:"=>(" + JSON.stringify(states) + ")[asked.checkout]"}); };
    await now({one:states.one ?? status("one"),two:states.two ?? status("two")});
    await t.on("gitRepositories",{answer:{repositories}});
    await t.on("gitReferences",{answer:{branches:[{name:"main",ref:"refs/heads/main",sha:"1".repeat(40),current:true}],remotes:[],tags:[],stashes:[],worktrees:[],remoteNames:[],truncated:false}});
    await t.on("pluginContributed",{answer:{contributions:{}}});
    await t.on("gitGraph",{answer:{rows:[],more:false}});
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
};
