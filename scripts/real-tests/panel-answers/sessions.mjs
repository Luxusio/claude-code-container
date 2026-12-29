import { strict as assert } from "node:assert";

const project = {id:"p",name:"가게",archived:false,checkouts:[{id:"c",path:"/w/shop",state:"ready"},{id:"d",path:"/w/shop-2",state:"missing"}]};
const earlier = refs => ({id:"s",project:"p",source:"ccc",title:"일",state:"exited",refs:{runtime:"claude",environment:"local",cwdRef:"c",...refs}});
const talk = (id,at,more = {}) => ({id,runtime:"codex",environment:"local",profile:"default",title:"대화 " + id,at,archived:true,...more});
const folders = talks => ({folders:[{path:"/w/shop",branch:"main",talks}],unplaced:0,incomplete:false});
async function begin(t) {
    await t.state({projects:[project],options:{defaultTool:"claude",missing:[],profiles:[{id:"default",name:"기본"}]}});
    await t.on("environmentList",{answer:{effective:{environment:"local",profile:"default"}}});
    await t.on("pluginContributed",{answer:{contributions:{runtimes:[],environments:[]}}});
}
const start = t => t.page.getByRole("button",{name:"시작",exact:true});

export const parts = {
    async "the tool of an earlier session that is gone is said, and nothing starts without a tool"(t) {
        await begin(t);
        await t.newSession("p",earlier({runtime:"kit/robot"}));
        await t.page.getByText(/kit\/robot 도구를 지금 쓸 수 없습니다/).waitFor();
        assert.equal(await start(t).getAttribute("aria-disabled"),"true");
        await t.page.getByRole("radio",{name:"Codex"}).check();
        await t.settle();
        assert.notEqual(await start(t).getAttribute("aria-disabled"),"true");
    },
    async "the folder of an earlier session that is gone is not replaced by another one"(t) {
        await begin(t);
        for (const cwdRef of ["d","gone"]) {
            await t.newSession("p",earlier({cwdRef}));
            const folder = t.page.getByRole("combobox",{name:"작업 사본"});
            await folder.waitFor();
            assert.match(await folder.textContent(),cwdRef === "d" ? /shop-2 \(폴더 없음\)/ : /이전 폴더 \(연결이 해제됨\)/);
            assert.equal(await start(t).getAttribute("aria-disabled"),"true");
            await folder.click();
            await t.page.getByRole("option",{name:"/w/shop",exact:true}).click();
            await t.settle();
            assert.notEqual(await start(t).getAttribute("aria-disabled"),"true");
            await t.page.getByRole("button",{name:"취소"}).click();
            await t.settle();
        }
    },
    async "two conversations are taken out of the archive one right after the other, and a further Enter takes out no third one"(t) {
        await begin(t);
        await t.on("conversationFolders",{answer:folders([talk("a",3),talk("b",2),talk("c",1)])});
        await t.on("conversationArchive",{held:true});
        await t.panel("archive",{});
        const back = () => t.page.getByRole("button",{name:"보관 해제"});
        await back().nth(0).focus();
        await t.page.keyboard.press("Enter");
        await back().nth(1).click();
        await back().nth(0).focus();
        await t.settle();
        const asked = await t.calls("conversationArchive");
        assert.deepEqual(asked.map(c => c.params.conversation),["a","b"]);
        await t.on("conversationFolders",{answer:folders([talk("b",2),talk("c",1)])});
        await t.answer(asked[0].number,{inTool:true});
        await t.page.waitForFunction(() => document.querySelectorAll('[data-key^="a:"]').length === 2);
        assert.equal(await t.page.evaluate(() => document.activeElement.type),"search");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.equal((await t.calls("conversationArchive")).length,2);
    },
    async "a plugin that cannot start is not started again because its failure was noted"(t) {
        const plugin = more => ({plugins:[{id:"kit",state:"running",active:"1",...more}]});
        await t.on("pluginList",{answer:plugin({})});
        await t.on("pluginOpen",{failure:{code:"activation-failed",kind:"outside"}});
        await t.pluginView("kit",{project:"p"});
        await t.settle();
        const changed = async next => { await t.on("pluginList",{answer:plugin(next)}); await t.tell("plugin.changed",{data:{plugin:"kit"}}); await t.settle(); return (await t.calls("pluginOpen")).length; };
        assert.equal(await changed({problem:{code:"activation-failed",message:"x",at:1}}),1);
        assert.equal(await changed({problem:{code:"activation-failed",message:"x",at:1},active:"2"}),2,"another version is worth another try");
    },
    async "the menu key opens the menu of CCC alone"(t) {
        await t.row();
        const shown = await t.page.evaluate(async () => {
            const own = document.activeElement, all = {bubbles:true,cancelable:true};
            own.dispatchEvent(new KeyboardEvent("keydown",{...all,key:"ContextMenu"}));
            own.dispatchEvent(new KeyboardEvent("keyup",{...all,key:"ContextMenu"}));
            await new Promise(done => setTimeout(done,50));
            // As Windows does it, at the element that has the focus by then.
            const first = document.activeElement.dispatchEvent(new MouseEvent("contextmenu",all));
            await new Promise(done => setTimeout(done,200));
            return [first,document.body.dispatchEvent(new MouseEvent("contextmenu",all))];
        });
        assert.deepEqual(shown,[false,true]);
        await t.page.getByRole("menuitem",{name:"이름 바꾸기"}).waitFor();
    },
    async "a folder that was moved is connected as the same working copy"(t) {
        await begin(t);
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.on("repositoryRelink",{failure:{}});
        await t.relink("p","d");
        await t.page.getByLabel("폴더의 전체 경로").fill("/w/moved");
        await t.page.getByRole("button",{name:"moved 연결"}).click();
        await t.settle();
        assert.deepEqual((await t.calls("repositoryRelink")).map(c => c.params),[{project:"p",path:"/w/moved",checkout:"d"}]);
    },
    async "a folder that is not there is said once, and no longer after another path"(t) {
        await begin(t);
        await t.on("folderBrowse",{answer:{path:"/w",entries:[]}});
        await t.relink("p","d");
        const path = t.page.getByLabel("폴더의 전체 경로"), notices = t.page.locator("dialog .ui-notice");
        await t.settle();
        for (const action of ["folderBrowse","repositoryRelink"]) await t.on(action,{failure:{code:"folder-missing"}});
        await path.fill("/w/nowhere");
        await t.page.getByRole("button",{name:"nowhere 연결"}).click();
        await t.page.waitForTimeout(500);
        assert.deepEqual(await notices.count(),1);
        assert.match(await notices.innerText(),/이 경로에 폴더가 없습니다/);
        await t.on("folderBrowse",{answer:{path:"/w/moved",entries:[]}});
        await path.fill("/w/moved");
        await t.settle();
        assert.equal(await notices.count(),0);
        // A folder that can be read keeps the reason why it was refused.
        await t.on("repositoryRelink",{failure:{code:"folder-taken"}});
        await t.page.getByRole("button",{name:"moved 연결"}).click();
        await t.page.waitForTimeout(500);
        assert.match(await notices.innerText(),/다른 프로젝트에 연결된/);
    },
    async "a conversation that is on its way out of the archive stays busy when the list is drawn anew, and all of a project keep the focus"(t) {
        const all = Array.from({length:12},(_,i) => talk("t" + i,100 - i));
        await begin(t);
        await t.on("conversationFolders",{answer:{folders:[{path:"/w/shop",project:"p",checkout:"c",talks:all}],unplaced:0,incomplete:false}});
        await t.on("conversationArchive",{held:true});
        await t.panel("archive",{});
        await t.settle();
        const key = name => t.page.locator(`[data-key="${name}"]`);
        await key("a:t1").click();
        await key("o:p").focus();
        await t.page.keyboard.press("Enter");
        assert.equal(await t.page.evaluate(() => document.activeElement.dataset.key),"a:t10");
        assert.equal(await key("a:t1").getAttribute("aria-busy"),"true");
        assert.equal(await key("a:t2").getAttribute("aria-busy"),null);
        await t.answer((await t.open("conversationArchive")).number,{inTool:true});
        await t.settle();
        assert.equal(await t.page.locator('[aria-busy="true"]').count(),0);
    },
    async "a plugin that could not start gets no other attempt from looking at it again, or before it was known"(t) {
        const plugin = more => ({plugins:[{id:"kit",state:"running",active:"1",...more}]});
        await t.on("pluginList",{held:true});
        await t.on("pluginOpen",{failure:{code:"activation-failed",kind:"outside"}});
        await t.pluginView("kit",{project:"p"});
        await t.tell("plugin.changed",{data:{plugin:"kit"}});
        await t.settle();
        while ((await t.calls("pluginList")).some(c => c.open)) { await t.answer((await t.open("pluginList")).number,plugin({})); await t.settle(); }
        await t.on("pluginList",{answer:plugin({})});
        await t.settle();
        const tries = async () => (await t.calls("pluginOpen")).length;
        assert.equal(await tries(),1);
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        assert.equal(await tries(),1);
        await t.on("pluginList",{answer:plugin({active:"2"})});
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        assert.equal(await tries(),2,"another version is worth another try");
    },
    async "a terminal that is resized while an earlier size is on its way gets the size of the end"(t) {
        await t.on("sessionRead",{answer:{data:"",cursor:0,gap:false,sizes:[],end:0,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24}});
        await t.on("sessionResize",{held:true});
        await t.terminal("s");
        const first = await t.open("sessionResize");
        // No other answer of the terminal comes, as with a program that prints nothing.
        await t.on("sessionRead",{held:true});
        await t.page.setViewportSize({width:700,height:500});
        await t.settle();
        await t.answer(first.number,{});
        const last = await t.open("sessionResize");
        assert.ok(last.params.cols < first.params.cols,JSON.stringify([first.params,last.params]));
    },
};
