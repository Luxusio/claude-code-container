import { strict as assert } from "node:assert";

const at = {project:"p",checkout:"c"};
/** The disk has one text for every file. It is its own revision, and is left out for a page that knows it. */
const reads = {answer:"=>({mode:420,revision:globalThis.disk ??= 'one\\n',...(asked.known === globalThis.disk ? {} : {text:globalThis.disk})})"};
const writes = {answer:"=>({revision:globalThis.disk = asked.text})"};
const away = {code:"folder-missing",text:"The folder is away."};
const list = names => ({entries:names.map(name => ({name,kind:"file"})),truncated:false});
/** The list and the editor beside each other, as the page has them. */
async function begin(t, names = ["a.txt","b.txt","c.txt"]) {
    await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop"}]}],scope:at});
    await t.on("fileList",{answer:list(names)});
    await t.on("fileRead",reads);
    await t.on("fileWrite",writes);
    await t.panel("editor",at);
    await t.beside("files",at);
    await t.settle();
}
const row = (t, path) => t.page.locator(`.file-list [data-path="${path}"]`), status = t => t.page.locator(".editor .file-status:last-child"), text = t => t.page.locator(".cm-content");
async function open(t, path) {
    await row(t,path).click();
    await t.page.locator(".editor .file-bar strong").getByText(path).waitFor();
    await text(t).waitFor();
}
const focused = t => t.page.evaluate(() => document.activeElement.dataset.path ?? document.activeElement.className);
/** The next look at the disk, which the editor takes by itself. */
const looks = async t => { await t.visible(false); await t.visible(true); await t.settle(); };

export const parts = {
    async "the line below the text stays when an edit is taken back"(t) {
        await begin(t);
        await open(t,"a.txt");
        const before = await status(t).innerText(), height = () => t.page.locator(".editor .buffer").evaluate(e => e.offsetHeight), high = await height();
        await text(t).click();
        await t.page.keyboard.type("x");
        assert.equal(await status(t).innerText(),"저장하지 않은 변경");
        await t.page.keyboard.press("Backspace");
        assert.deepEqual([await status(t).innerText(),await height()],[before,high]);
    },
    async "a long path keeps the name of the file in sight"(t) {
        const path = "a-very-long-folder-name/".repeat(12) + "마지막.txt";
        await begin(t,[path]);
        await open(t,path);
        const name = t.page.locator(".editor .file-bar strong"), [outer,inner] = [await name.boundingBox(),await name.getByText("마지막.txt",{exact:true}).boundingBox()];
        assert.ok(inner.x + inner.width <= outer.x + outer.width + 1,"the name ends inside the line");
        assert.equal(await name.textContent(),path);
    },
    async "Ctrl+S saves the file also from the list and from beside the text"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        await row(t,"a.txt").focus();
        await t.page.keyboard.press("Control+s");
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        await text(t).click();
        await t.page.keyboard.type("y");
        await status(t).click();
        assert.equal(await t.page.evaluate(() => document.activeElement === document.body),true);
        await t.page.keyboard.press("Control+s");
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        assert.equal((await t.calls("fileWrite")).length,2);
        // Not while the editor is out of sight.
        await t.visible(false);
        await t.page.evaluate(() => document.activeElement.blur());
        const kept = await t.page.evaluate(() => { const e = new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true,cancelable:true}); document.body.dispatchEvent(e); return e.defaultPrevented; });
        assert.equal(kept,false);
    },
    async "the text has the focus when the list that had it gave way to the editor"(t) {
        await begin(t);
        await t.on("fileRead",{held:true});
        await row(t,"a.txt").click();
        await t.page.locator(".files").evaluate(e => { e.style.display = "none"; });
        await t.answer((await t.open("fileRead")).number,{mode:0o644,revision:"1",text:"one\n"});
        await text(t).waitFor();
        await t.settle();
        assert.match(await focused(t),/cm-content/);
        await t.page.locator(".files").evaluate(e => { e.style.display = ""; });
        await t.on("fileRead",reads);
        await open(t,"b.txt");
        assert.equal(await focused(t),"b.txt","in a wide window it stays in the list");
    },
    async "a folder that is away leads to where it can be connected, in the list and in the editor"(t) {
        await begin(t);
        await open(t,"a.txt");
        await t.on("fileList",{failure:away});
        await t.on("fileRead",{failure:away});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        await t.page.locator(".file-problem").getByRole("button",{name:"저장소 열기"}).click();
        await looks(t);
        await status(t).getByRole("button",{name:"저장소 열기"}).click();
        await row(t,"b.txt").click();
        await t.page.locator(".editor .file-status").first().getByRole("button",{name:"저장소 열기"}).click();
        assert.deepEqual((await t.opened()).filter(([panel]) => panel === "repositories").map(([,scope]) => scope),[at,at,at]);
    },
    async "why a save was refused goes away with the reason"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        for (const action of ["fileWrite","fileRead"]) await t.on(action,{failure:away});
        await t.page.keyboard.press("Control+s");
        await status(t).getByText("폴더를 찾을 수 없습니다").waitFor();
        await looks(t);
        await status(t).getByText("폴더를 찾을 수 없습니다").waitFor();
        await t.on("fileRead",reads);
        await looks(t);
        assert.equal(await status(t).innerText(),"저장하지 않은 변경");
        // The disk says nothing about the right to write, so that reason stays.
        await t.on("fileWrite",{failure:{code:"file-readonly",text:"This file is write-protected."}});
        await t.page.locator("[data-action=save]").click();
        await looks(t);
        await status(t).getByText("쓰기가 금지된 파일입니다").waitFor();
    },
    async "the focus stays in the list, and on no other file, when another program deletes that file"(t) {
        await begin(t);
        const without = async (...names) => { await t.on("fileList",{answer:list(names)}); await t.page.getByRole("button",{name:"파일 목록 새로고침"}).evaluate(b => { b.click(); }); await t.settle(); };
        await row(t,"b.txt").focus();
        await without("a.txt","c.txt");
        assert.equal(await focused(t),"file-list");
        await without("a.txt","c.txt");
        await row(t,"c.txt").focus();
        await t.on("fileList",{failure:{code:"file-unreadable",text:"CCC may not read this file or folder."}});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).evaluate(b => { b.click(); });
        await t.settle();
        assert.equal(await focused(t),"file-list");
    },
    async "a copy that is no longer in the project leaves the list for another one, and unsaved text says what became of it"(t) {
        const copies = [{id:"c",path:"/home/me/shop"},{id:"d",path:"/home/me/shop--two"}];
        await begin(t);
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies}]});
        await t.projects();
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop--two"}).click();
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        const gone = {failure:{code:"unknown-checkout",text:"Select a folder connected to this project.",kind:"state"}};
        await t.on("fileRead",gone);
        await t.on("fileList",{answer:list(["left.txt"])});
        await t.page.locator(".files .ui-select").focus();
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies.slice(0,1)}]});
        await t.projects();
        await row(t,"left.txt").waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement.textContent),"shop","the choice of folders is gone");
        assert.equal((await t.page.evaluate(() => globalThis.t.calls.filter(c => c.action === "fileList").at(-1).params.checkout)),"c");
        assert.equal(await t.page.locator(".files .file-bar strong").innerText(),"shop");
        await looks(t);
        await status(t).getByText("폴더 연결이 해제되었습니다").waitFor();
        await status(t).getByRole("button",{name:"저장소 열기"}).waitFor();
        assert.match(await text(t).innerText(),/x/);
    },
    async "a lost answer to a look at the disk says that the connection is gone, not that something may have been done"(t) {
        const lost = {failure:{code:"offline",kind:"outside",text:""}}, said = () => t.page.evaluate(() => document.body.innerText);
        await begin(t);
        await t.on("fileList",{answer:{entries:[{name:"docs",kind:"folder"},{name:"a.txt",kind:"file"},{name:"b.txt",kind:"file"}],truncated:false}});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        await open(t,"a.txt");
        await t.on("fileRead",lost);
        await t.on("fileList",lost);
        await looks(t);
        assert.equal(await status(t).innerText(),"UTF-8 · Ctrl+S로 저장");
        await row(t,"docs").click();
        await row(t,"b.txt").click();
        await t.page.locator(".files").getByText("서버 연결이 끊겼습니다").waitFor();
        await t.page.locator(".editor").getByRole("button",{name:"다시 시도"}).waitFor();
        assert.doesNotMatch(await said(),/처리/);
    },
    async "a new file in the list does not take the click from the one that is being pressed"(t) {
        await begin(t);
        const again = async () => { await t.page.getByRole("button",{name:"파일 목록 새로고침"}).evaluate(b => { b.click(); }); await t.settle(); };
        await row(t,"b.txt").hover();
        await t.page.mouse.down();
        await t.on("fileList",{answer:list(["a.txt","a1.txt","a2.txt","b.txt"])});
        await again();
        await t.page.mouse.up();
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        await again();
        assert.equal(await t.page.locator(".file-list [data-path]").count(),4);
    },
    async "closing a message keeps the focus on the screen"(t) {
        await begin(t);
        await t.on("fileRead",{failure:{code:"file-binary",text:"Binary files cannot be edited."}});
        const closes = async () => { await row(t,"b.txt").click(); await t.page.locator(".editor").getByRole("button",{name:"닫기",exact:true}).press("Enter"); };
        await closes();
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"editor");
        await t.on("fileRead",reads);
        await open(t,"a.txt");
        await t.on("fileRead",{failure:{code:"file-binary",text:"Binary files cannot be edited."}});
        await closes();
        assert.match(await focused(t),/file-path/);
        await row(t,"c.txt").click();
        await t.on("fileRead",{failure:{code:"file-gone",kind:"outside"}});
        await row(t,"b.txt").click();
        const retry = t.page.locator(".editor .file-status").first().getByRole("button",{name:"다시 시도"});
        await retry.focus();
        await t.on("fileRead",reads);
        await retry.press("Enter");
        await t.page.keyboard.press("Enter");
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        assert.equal(await t.dirty(),false,"a second Enter changes no file");
        await t.on("fileList",{failure:{...away,kind:"outside"}});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const again = t.page.locator(".file-problem").getByRole("button",{name:"다시 시도"});
        await again.focus();
        await t.on("fileList",{answer:list(["a.txt"])});
        await again.press("Enter");
        await t.settle();
        assert.equal(await t.page.evaluate(() => document.activeElement.className),"file-list");
    },
    async "unsaved text of a folder that left the project stays in reach when a file of another folder is opened"(t) {
        const copies = [{id:"c",path:"/home/me/shop"},{id:"d",path:"/home/me/shop--two"}], notes = t.page.locator(".editor .file-status").getByText("‘b.txt’ 파일에 저장하지 않은 변경이 있습니다");
        await begin(t);
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies}]});
        await t.projects();
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop--two"}).click();
        await open(t,"b.txt");
        await text(t).click();
        await t.page.keyboard.type("mine ");
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies.slice(0,1)}]});
        await t.projects();
        await t.settle();
        assert.equal(await notes.count(),0,"it is on the screen");
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        await row(t,"a.txt").click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await notes.waitFor();
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        assert.match(await t.page.locator(".cm-content:visible").innerText(),/mine/);
        assert.equal(await notes.count(),0);
        await row(t,"a.txt").click();
        await t.page.getByRole("button",{name:"변경 버리기"}).click();
        await notes.waitFor({state:"detached"});
        assert.equal(await t.dirty(),false);
    },
    async "a list of a folder that left the project says nothing about saving"(t) {
        await begin(t);
        await t.on("fileList",{failure:{code:"unknown-checkout",text:"Select a folder connected to this project.",kind:"state"}});
        await t.scope({project:"p",checkout:"x"});
        await t.page.locator(".editor").waitFor();
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const said = t.page.locator(".files .ui-notice");
        await said.waitFor();
        assert.doesNotMatch(await said.innerText(),/저장할 수/);
    },
    async "a deferred file list refresh or error applies after the press ends without a second refresh"(t) {
        await begin(t);
        const again = async () => { await t.page.getByRole("button",{name:"파일 목록 새로고침"}).evaluate(b => { b.click(); }); await t.settle(); };
        await row(t,"b.txt").hover();
        await t.page.mouse.down();
        await t.on("fileList",{answer:list(["a.txt","a1.txt","a2.txt","b.txt"])});
        await again();
        assert.equal(await t.page.locator(".file-list [data-path]").count(),3,"held during press");
        await t.page.mouse.up();
        await t.page.waitForFunction(() => document.querySelectorAll(".file-list [data-path]").length === 4,{timeout:500});
        // An unreadable-folder error while pressing does not replace the tree under the pointer.
        await row(t,"a.txt").hover();
        await t.page.mouse.down();
        await t.on("fileList",{failure:{code:"file-unreadable",kind:"outside",text:"읽을 수 없습니다."}});
        await again();
        assert.equal(await t.page.locator(".file-list .ui-notice").count(),0,"error waits for press end");
        await t.page.mouse.up();
        await t.page.locator(".file-list .ui-notice").waitFor({timeout:1500});
    },
    async "a lost verification read after fileWrite says it could not confirm the save, not offline"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        await t.on("fileWrite",{answer:{revision:"new"}});
        await t.on("fileRead",{failure:{code:"offline",kind:"outside",text:""}});
        await t.page.locator("[data-action=save]").click();
        await status(t).getByText("처리됐는지 확인하지 못했습니다").waitFor();
        const shown = await status(t).innerText();
        assert.doesNotMatch(shown,/연결이 끊|다시 연결되면/);
    },
    async "transient open refusals recover on reconnect or ready checkout while permanent refusals stay"(t) {
        await begin(t);
        await t.online(false);
        await t.on("fileRead",{failure:{code:"offline",kind:"outside",text:""}});
        await row(t,"b.txt").click();
        await t.page.locator(".editor .file-status").first().getByText("다시 연결되면 이어서 하세요.").waitFor();
        await t.on("fileRead",reads);
        await t.online(true);
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        // With a file already open, offline open refusal clears on reconnect without replacing open doc.
        await t.online(false);
        await t.on("fileRead",{failure:{code:"offline",kind:"outside",text:""}});
        await row(t,"a.txt").click();
        await t.page.locator(".editor .file-status").first().getByText("다시 연결되면 이어서 하세요.").waitFor();
        await t.on("fileRead",reads);
        await t.online(true);
        await t.settle();
        assert.equal(await t.page.locator(".editor .file-status").first().isHidden(),true);
        assert.equal(await t.page.locator(".editor .file-bar strong").textContent(),"b.txt");
        // Permanent file-binary refusal stays across reconnect.
        await t.on("fileRead",{failure:{code:"file-binary",kind:"state",text:"Binary"}});
        await row(t,"c.txt").click();
        await t.page.locator(".editor .file-status").first().getByText("c.txt").waitFor();
        await t.online(false);
        await t.online(true);
        await t.settle();
        assert.equal(await t.page.locator(".editor .file-status").first().isHidden(),false);
    },
    async "Ctrl+S is blocked during conflict or deleted file and stale offline save refusal clears on reconnect"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        // Offline save refusal clears on reconnect.
        await t.on("fileWrite",{failure:{code:"offline",kind:"outside",text:""}});
        await t.page.keyboard.press("Control+s");
        await status(t).getByText("서버 연결이 끊겼습니다").waitFor();
        await t.online(true);
        await t.settle();
        assert.equal(await status(t).innerText(),"저장하지 않은 변경");
        // Conflict blocks Ctrl+S while keeping override button working.
        await t.on("fileRead",{answer:{mode:420,revision:"other",text:"other\n"}});
        await looks(t);
        await status(t).getByText("다른 프로그램이 이 파일을 바꿨습니다").waitFor();
        const before = (await t.calls("fileWrite")).length;
        await text(t).click();
        await t.page.keyboard.press("Control+s");
        await t.settle();
        assert.equal((await t.calls("fileWrite")).length,before,"Ctrl+S sends no fileWrite during conflict");
        await t.on("fileWrite",writes);
        await t.on("fileRead",reads);
        await status(t).getByRole("button",{name:"내 편집으로 덮어쓰기"}).click();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
    },
    async "switching checkouts updates status action closures and non-default checkout passes scope to editor"(t) {
        const copies = [{id:"c",path:"/home/me/shop"},{id:"d",path:"/home/me/shop--two"}];
        await begin(t);
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies}]});
        await t.projects();
        await open(t,"a.txt");
        await t.on("fileRead",{failure:away});
        await looks(t);
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop--two"}).click();
        await t.on("fileRead",reads);
        await row(t,"a.txt").click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await t.page.locator(".cm-content:visible").waitFor();
        assert.deepEqual((await t.opened()).filter(([panel]) => panel === "editor").at(-1),["editor",{project:"p",checkout:"d"}]);
        await t.on("fileRead",{failure:away});
        await looks(t);
        await status(t).getByRole("button",{name:"저장소 열기"}).click();
        assert.deepEqual((await t.opened()).filter(([panel]) => panel === "repositories").at(-1),["repositories",{project:"p",checkout:"d"}]);
    },
    async "deleted project dirty file is read-only without repositories step and reconnect retries failed expanded subfolder"(t) {
        await begin(t);
        await t.on("fileList",{answer:{entries:[{name:"docs",kind:"folder"},{name:"a.txt",kind:"file"}],truncated:false}});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        await t.on("fileList",{failure:{code:"offline",kind:"outside",text:""}});
        await row(t,"docs").click();
        await t.page.locator(".file-list .children .ui-notice").waitFor();
        await t.on("fileList",{answer:"=>(asked.folder === 'docs' ? {entries:[{name:'sub.txt',kind:'file'}],truncated:false} : {entries:[{name:'docs',kind:'folder'},{name:'a.txt',kind:'file'}],truncated:false})"});
        await t.online(true);
        await row(t,"docs/sub.txt").waitFor();
        // Deleted project dirty file: read-only, no repositories button, 돌아가기 restores view.
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("draft ");
        await t.state({projects:[{id:"q",name:"다른",checkouts:[{id:"x",path:"/home/me/other"}]}],scope:{project:"q",checkout:"x"}});
        await t.scope({project:"q",checkout:"x"});
        await t.projects();
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await status(t).getByText("프로젝트가 삭제되었습니다").waitFor();
        assert.equal(await status(t).getByRole("button",{name:"저장소 열기"}).count(),0);
        await t.page.getByRole("button",{name:"돌아가기"}).click();
        await t.page.getByRole("button",{name:"내용 보기"}).waitFor();
    },
    async "narrow 380x500 viewport keeps save bar, editor buffer, and search close button non-overlapping"(t) {
        await t.page.setViewportSize({width:380,height:500});
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.press("Control+f");
        const closeBox = await t.page.locator(".cm-panel.cm-search [name=close]").boundingBox();
        assert.ok(closeBox && closeBox.width > 0);
        const others = await t.page.locator(".cm-panel.cm-search .cm-textfield, .cm-panel.cm-search .cm-button, .cm-panel.cm-search label").evaluateAll(els =>
            els.map(el => el.getBoundingClientRect()).map(({x,y,width,height}) => ({x,y,width,height})));
        for (const o of others) {
            const overlap = o.x < closeBox.x + closeBox.width - 1 && o.x + o.width > closeBox.x + 1 && o.y < closeBox.y + closeBox.height - 1 && o.y + o.height > closeBox.y + 1;
            assert.equal(overlap,false,"search control must not overlap close button");
        }
    },
    async "a failure banner above the file list waits for pointer press to end so rows stay under the click (L6)"(t) {
        await begin(t);
        const again = async () => { await t.page.getByRole("button",{name:"파일 목록 새로고침"}).evaluate(b => { b.click(); }); await t.settle(); };
        const target = row(t,"b.txt");
        const beforeBox = await target.boundingBox();
        await target.hover();
        await t.page.mouse.down();
        await t.on("fileList",{failure:{code:"folder-missing",kind:"outside",text:"폴더를 찾을 수 없습니다."}});
        await again();
        assert.equal(await t.page.locator(".file-problem .ui-notice").count(),0,"problem banner held during tree press");
        const duringBox = await target.boundingBox();
        assert.equal(Math.round(duringBox.y),Math.round(beforeBox.y),"row did not shift during press");
        await t.page.mouse.up();
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        await t.page.locator(".file-problem .ui-notice").waitFor({timeout:1500});
    },
    async "files drops out-of-order fileList answers/errors and closes copies popover cleanly when checkouts shrink to one (Step 4 D#5 & D#8)"(t) {
        // D#5: stale refresh #1 resolving or failing after newer refresh #2 must not overwrite entries, drop focus, or show error notice.
        await begin(t);
        await t.on("fileList",{held:true});
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const r1 = await t.open("fileList",0);
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const r2 = await t.open("fileList",1);
        await t.answer(r2.number,{entries:[{name:"a.txt",kind:"file"},{name:"new.txt",kind:"file"}],truncated:false});
        await row(t,"new.txt").waitFor();
        await row(t,"new.txt").focus();
        await t.answer(r1.number,{entries:[{name:"a.txt",kind:"file"}],truncated:false});
        await t.settle();
        assert.equal(await row(t,"new.txt").count(),1,"newer fileList must not be overwritten by stale response");
        assert.equal(await row(t,"new.txt").evaluate(e => e === document.activeElement),true,"focus stays on new.txt");

        // Stale refresh #1 failing after newer refresh #2 succeeded must stay silent.
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const f1 = await t.open("fileList",0);
        await t.page.getByRole("button",{name:"파일 목록 새로고침"}).click();
        const f2 = await t.open("fileList",1);
        await t.answer(f2.number,{entries:[{name:"a.txt",kind:"file"},{name:"new.txt",kind:"file"}],truncated:false});
        await t.settle();
        await t.fail(f1.number,{code:"folder-missing",kind:"outside",text:"없음"});
        await t.settle();
        assert.equal(await t.page.locator(".file-problem .ui-notice").count(),0,"stale refresh failure must not display error banner");

        // D#8: open copies popover closes silently and restores focus to .file-bar strong when checkouts drop from 2 to 1.
        await t.on("fileList",{answer:{entries:[{name:"a.txt",kind:"file"}],truncated:false}});
        const two = [{id:"c",path:"/home/me/shop"},{id:"d",path:"/home/me/shop--two"}];
        await t.state({projects:[{id:"p",name:"가게",checkouts:two}]});
        await t.projects();
        const picker = t.page.locator(".files .ui-select");
        await picker.waitFor();
        await picker.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.state({projects:[{id:"p",name:"가게",checkouts:[two[0]]}]});
        await t.projects();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"open copies popover must close when hidden");
        assert.equal(await picker.isHidden(),true);
        assert.equal(await t.page.locator(".files .file-bar strong").evaluate(e => e === document.activeElement),true,"focus moves to visible folder name");
    },
    async "stale option in open copies popover ignores removed checkout and keeps surviving checkouts selectable (Step 4 P2A-14)"(t) {
        const three = [{id:"c1",path:"/home/me/shop"},{id:"c2",path:"/home/me/shop--two"},{id:"c3",path:"/home/me/shop--three"}];
        await t.state({projects:[{id:"p",name:"가게",checkouts:three}]});
        await t.on("fileList",{answer:"=> ({entries:[{name:'from-' + asked.checkout + '.txt',kind:'file'}],truncated:false})"});
        await t.panel("files",{project:"p",checkout:"c1"});
        await t.page.getByText("from-c1.txt").waitFor();
        const picker = t.page.locator(".files .ui-select");
        await picker.click();
        const openMenu = t.page.locator(".ui-menu:popover-open");
        await openMenu.waitFor();
        // Remove c3 while popover is open (c1 and c2 remain -> picker stays visible).
        // Pass-9 files #2: stale open copies popover must close immediately and restore focus to picker.
        await t.state({projects:[{id:"p",name:"가게",checkouts:[three[0],three[1]]}]});
        await t.projects();
        await t.settle();
        assert.equal(await openMenu.count(),0,"stale open copies popover must close immediately when checkout options change");
        assert.equal(await picker.evaluate(e => e === document.activeElement),true,"focus returns to picker when stale copies popover closes");
        assert.equal((await t.calls("fileList")).some(c => c.params.checkout === "c3"),false,"removed checkout must never trigger fileList");
        await t.page.getByText("from-c1.txt").waitFor();
        assert.equal(await picker.evaluate(e => e.value),"c1","picker stays on c1");
        // Reopening picker lists only [c1, c2] and switching to c2 works immediately!
        await picker.click();
        await openMenu.waitFor();
        assert.equal(await openMenu.locator('[data-value="c3"]').count(),0,"reopened menu must omit removed checkout");
        await openMenu.locator('[data-value="c2"]').click();
        await t.page.getByText("from-c2.txt").waitFor();
    },
    async "editor retains refusal notice on changed write with unchanged disk read and protects concurrent check confirmation from late write failure (Step 4 P4A-16 & P4A-17)"(t) {
        await begin(t);
        // P4A-16: fileWrite fails with changed while follow-up fileRead reports unchanged revision (no text) -> refusal notice stays visible.
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        await t.on("fileWrite",{failure:{code:"changed",kind:"state",text:"바뀜"}});
        await t.on("fileRead",{answer:"=>({mode:420,revision:globalThis.disk})"});
        await t.page.locator("[data-action=save]").click();
        await status(t).locator(".ui-notice").waitFor();
        assert.equal(await status(t).locator(".ui-notice").count(),1,"refusal notice stays when follow-up check sees unchanged revision");

        // P4A-17: concurrent check() (via unread 다시 시도 while fileWrite is in flight) confirms save -> late fileWrite failure must not clobber confirmed state!
        await t.on("fileRead",reads);
        await t.on("fileWrite",writes);
        await open(t,"b.txt");
        await text(t).click();
        await t.page.keyboard.type("y");
        await t.on("fileRead",{failure:{code:"disk",kind:"outside",text:"디스크 오류"}});
        await looks(t);
        const retryCheck = status(t).getByRole("button",{name:"다시 시도"});
        await retryCheck.waitFor();
        await t.on("fileWrite",{held:true});
        await t.page.locator("[data-action=save]").click();
        const writing = await t.open("fileWrite");
        await t.on("fileRead",{answer:"=>({mode:420,revision:'r-confirm',text:globalThis.t.calls.filter(c => c.action === 'fileWrite').at(-1).params.text})"});
        await retryCheck.click();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        await t.fail(writing.number,{code:"offline",kind:"outside",text:"연결 끊김"});
        await t.settle();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        assert.equal(await status(t).locator(".ui-notice").count(),0,"late fileWrite failure must not overwrite confirmed save");
        assert.equal(await t.page.locator("[data-action=save]").getAttribute("aria-disabled"),"true");
    },
    async "editor reread failure includes filename and closes on edit, and covered clean doc keeps polling while viewing detached doc (Step 4 P5A-9 & P5A-10)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("edit");
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk-v2"}});
        await looks(t);
        const rereadBtn = status(t).locator("[data-action=reread]");
        await rereadBtn.waitFor();
        await t.on("fileRead",{failure:{code:"disk",kind:"outside",text:"디스크 오류"}});
        await rereadBtn.click();
        await t.page.locator(".ui-toast").getByText(/a\.txt/).waitFor();
        assert.ok((await t.named()).some(a => a.includes("a.txt")),"reread failure toast must name a.txt");
        // Typing in editor after reread failure must immediately close the reread failure toast via clearReread!
        await text(t).click();
        await t.page.keyboard.type("!");
        await t.page.locator(".ui-toast").waitFor({state:"detached"});
        assert.equal(await t.page.locator(".ui-toast").count(),0,"typing after reread failure must close stale reread toast");
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk-v2"}});
        await rereadBtn.click();
        await status(t).getByText("디스크 내용을 다시 읽었습니다.").waitFor();

        // P5A-10: Open dirty b.txt in c_old, switch back to c (clean a.txt), detach c_old, click "내용 보기" (viewing=b.txt) -> covered a.txt still polls!
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready"},{id:"c_old",path:"/home/me/old",state:"ready"}]}]});
        await t.projects();
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"old"}).click();
        await t.on("fileRead",{answer:{mode:420,revision:"b1",text:"b-orig"}});
        await row(t,"b.txt").click();
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        await t.page.locator(".document:not([hidden]) .cm-content").click();
        await t.page.keyboard.type("dirty");
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop"}).click();
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk-v2"}});
        await row(t,"a.txt").click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready"}]}]});
        await t.projects();
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();
        const cReadsBefore = (await t.calls("fileRead")).filter(c => c.params.checkout === "c").length;
        await t.on("fileRead",{failure:{code:"file-missing",kind:"state",text:"없음"}});
        await t.page.waitForFunction(n => globalThis.t.calls.filter(c => c.action === "fileRead" && c.params.checkout === "c").length > n,cReadsBefore,{timeout:7000});
        await t.agrees(true);
        await t.page.getByRole("button",{name:"변경 버리기"}).click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await status(t).getByRole("button",{name:"다시 만들기"}).waitFor();
    },
    async "concurrent 상태 확인 confirming save while pre-write check is in flight does not overwrite confirmed save with offline notice (Step 4 P6A files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("z");
        // First save fails unconfirmed so "상태 확인" button appears while d.sent holds the written text!
        await t.on("fileWrite",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.locator("[data-action=save]").click();
        const checkBtn = status(t).getByRole("button",{name:"상태 확인"});
        await checkBtn.waitFor();
        // Now user clicks Save again -> save() runs pre-write check(d, false, send) first (held!)
        await t.on("fileRead",{held:true});
        await t.page.locator("[data-action=save]").click();
        const preWriteRead = await t.open("fileRead",0);
        // While pre-write check is in flight, user clicks "상태 확인" -> confirms disk matches sent text!
        await checkBtn.click();
        const confirmRead = await t.open("fileRead",1);
        const writtenText = (await t.calls("fileWrite")).at(-1).params.text;
        await t.answer(confirmRead.number,{mode:420,revision:"r-saved",text:writtenText});
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        // Now pre-write check fails offline -> must exit cleanly without overwriting confirmed state or sending fileWrite!
        const writesBefore = (await t.calls("fileWrite")).length;
        await t.fail(preWriteRead.number,{code:"offline",kind:"outside",text:"끊김"});
        await t.settle();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        assert.equal(await status(t).locator(".ui-notice").count(),0,"stale pre-write failure must not overwrite confirmed save");
        assert.equal((await t.calls("fileWrite")).length,writesBefore,"stale pre-write must not send another fileWrite");
    },
    async "follow-up save after unconfirmed earlier save proceeds to write new edit once pre-write check confirms earlier snapshot (Step 4 P7A files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("B");
        // First save writes "B" on server but response is lost (unconfirmed), leaving d.sent = {"B..."}:
        await t.on("fileWrite",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.locator("[data-action=save]").click();
        await status(t).getByRole("button",{name:"상태 확인"}).waitFor();
        const savedB = (await t.calls("fileWrite")).at(-1).params.text;
        // User types a further edit "C" and clicks Save -> pre-write check reads "B" at rev "rB", then MUST write "C" with rev "rB"!
        await text(t).click();
        await t.page.keyboard.type("C");
        await t.on("fileRead",{answer:`=>({mode:420,revision:globalThis.__p7Wrote ? 'rC' : 'rB',text:globalThis.__p7Wrote || ${JSON.stringify(savedB)}})`});
        await t.on("fileWrite",{answer:"=>(globalThis.__p7Wrote = asked.text, {revision:'rC'})"});
        const writesBefore = (await t.calls("fileWrite")).length;
        await t.page.locator("[data-action=save]").click();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        const writes = await t.calls("fileWrite");
        assert.equal(writes.length,writesBefore + 1,"follow-up Save must send fileWrite for the new edit C");
        assert.equal(writes.at(-1).params.revision,"rB","follow-up fileWrite must build on the confirmed rB revision");
        assert.ok(writes.at(-1).params.text.includes("C"),"follow-up fileWrite must include the new edit C");

        // Cold-Eyes P7-A: concurrent confirm resolves d.sent while pre-write check rejects with non-offline error -> proceeds against new revision instead of fabricating offline!
        await text(t).click();
        await t.page.keyboard.type("D");
        await t.on("fileWrite",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 불가"}});
        await t.page.locator("[data-action=save]").click();
        await status(t).getByRole("button",{name:"상태 확인"}).waitFor();
        const savedD = (await t.calls("fileWrite")).at(-1).params.text;
        await text(t).click();
        await t.page.keyboard.type("E");
        await t.on("fileRead",{held:true});
        // Click Save first (pre-write check starts at turn T), then click 상태 확인 concurrently (same turn T):
        await t.page.locator("[data-action=save]").click();
        const preCheckRead = await t.open("fileRead",0);
        await status(t).getByRole("button",{name:"상태 확인"}).click();
        const pollRead = await t.open("fileRead",1);
        // Concurrent confirm read returns "D" at rev "rD", clearing d.sent and advancing d.turn to T+1:
        await t.answer(pollRead.number,{mode:420,revision:"rD",text:savedD});
        await t.settle();
        // Pre-write check now rejects with non-offline error -> must proceed with fileWrite on rev "rD", never fabricate offline!
        await t.on("fileWrite",{answer:{revision:"rE"}});
        await t.on("fileRead",{answer:"=>({mode:420,revision:'rE',text:globalThis.t.calls.filter(c=>c.action==='fileWrite').at(-1).params.text})"});
        const writesBeforeE = (await t.calls("fileWrite")).length;
        await t.fail(preCheckRead.number,{code:"file-missing",kind:"state",text:"없음"});
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        const writesAfterE = await t.calls("fileWrite");
        assert.equal(writesAfterE.length,writesBeforeE + 1,"concurrent confirm + pre-write non-offline rejection must still send fileWrite for E");
        assert.equal(writesAfterE.at(-1).params.revision,"rD","fileWrite for E must use confirmed revision rD");
    },
    async "late reread() settling after checkout detachment never overwrites unsaved edits or fires a spurious reread-failure toast (Step 4 P8A files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("unsaved ");
        // Trigger conflict so "디스크 내용으로 바꾸기" button appears:
        await t.on("fileWrite",{failure:{code:"changed",kind:"state",text:"바뀜"}});
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk v2"}});
        await t.page.locator("[data-action=save]").click();
        const rereadBtn = status(t).getByRole("button",{name:"디스크 내용으로 바꾸기"});
        await rereadBtn.waitFor();

        // Click "디스크 내용으로 바꾸기" while fileRead is held, then detach checkout before it resolves:
        await t.on("fileRead",{held:true});
        await rereadBtn.click();
        const pendingReread = await t.open("fileRead",0);
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"d",path:"/home/me/other"}]}],scope:{project:"p",checkout:"d"}});
        await t.scope({project:"p",checkout:"d"});
        await t.projects();
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await status(t).getByText("폴더 연결이 해제되었습니다").waitFor();

        // Late resolve must NOT replace the user's unsaved text in the detached read-only buffer!
        await t.answer(pendingReread.number,{mode:420,revision:"r2",text:"disk v2"});
        await t.settle();
        assert.ok((await text(t).innerText()).includes("unsaved"),"late reread() resolve must not overwrite detached unsaved buffer");
    },
    async "late reread() rejection after checkout detachment fires zero spurious failure toasts (Step 4 P8A files #1)"(t) {
        await begin(t,["b.txt"]);
        await open(t,"b.txt");
        await text(t).click();
        await t.page.keyboard.type("mine ");
        await t.on("fileWrite",{failure:{code:"changed",kind:"state",text:"바뀜"}});
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk b2"}});
        await t.page.locator("[data-action=save]").click();
        await status(t).getByRole("button",{name:"디스크 내용으로 바꾸기"}).waitFor();
        const failsBefore = (await t.failures()).length;
        await t.on("fileRead",{held:true});
        await status(t).getByRole("button",{name:"디스크 내용으로 바꾸기"}).click();
        const pendingFailReread = await t.open("fileRead",0);
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"d",path:"/home/me/other"}]}],scope:{project:"p",checkout:"d"}});
        await t.scope({project:"p",checkout:"d"});
        await t.projects();
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await status(t).getByText("폴더 연결이 해제되었습니다").waitFor();
        await t.fail(pendingFailReread.number,{code:"unknown-checkout",kind:"state",text:"연결 해제됨"});
        await t.settle();
        assert.equal((await t.failures()).length,failsBefore,"late reread() failure after detachment must not trigger a spurious error toast");
        assert.equal(await status(t).getByText("폴더 연결이 해제되었습니다").isVisible(),true,"detached read-only status must stay intact");
    },
    async "definite file-readonly refusal does not leave text in d.sent so reverting and adopting external matching disk text stays clean (Pass 9 files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("v2");
        await t.on("fileWrite",{failure:{code:"file-readonly",kind:"state",text:"읽기 전용입니다."}});
        await t.on("fileRead",{answer:{mode:420,revision:"one\n",text:"one\n"}});
        await t.page.locator("[data-action=save]").click();
        await status(t).locator(".ui-notice").waitFor();
        // Revert buffer back to disk text "one\n" so editor is clean:
        await text(t).click();
        await t.page.keyboard.press("Control+a");
        await t.page.keyboard.type("one");
        await t.page.keyboard.press("Enter");
        await t.page.waitForFunction(() => document.querySelector("[data-action=save]")?.getAttribute("aria-disabled") === "true");
        assert.equal(await t.dirty(),false,"reverted buffer must be clean");
        // Now external disk change writes the exact text previously refused -> clean editor MUST adopt it without staying dirty!
        const refusedText = (await t.calls("fileWrite")).at(-1).params.text;
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:refusedText}});
        await looks(t);
        await t.page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("v2"));
        await t.settle();
        assert.equal(await t.dirty(),false,"clean editor must adopt external disk write even when it matches an earlier definitely-refused snapshot");

        // Cold-Eyes P9-B #1: if fileWrite succeeds and post-write verification fileRead fails with a definite error, d.sent MUST keep the committed snapshot (!wrote guard)!
        await text(t).click();
        await t.page.keyboard.type("v3");
        await t.on("fileWrite",{answer:{mode:420,revision:"r3",text:refusedText + "v3"}});
        await t.on("fileRead",{failure:{code:"file-unreadable",kind:"state",text:"읽을 수 없습니다."}});
        await t.page.locator("[data-action=save]").click();
        await status(t).locator(".ui-notice").first().waitFor();
        const committedText = (await t.calls("fileWrite")).at(-1).params.text;
        assert.ok(committedText.includes("v3"));
        // Type additional text ("v4") so textOf(d) !== committedText (must match d.sent at check() line 595, not line 593!):
        await text(t).click();
        await t.page.keyboard.type("v4");
        // Next check sees disk has committedText (r3) -> because d.sent retained it, stored() recognizes the committed write and keeps v4 with ZERO conflict banner!
        await t.on("fileRead",{answer:{mode:420,revision:"r3",text:committedText}});
        await looks(t);
        await status(t).getByText("저장 후 추가 변경이 있습니다.").waitFor();
        assert.equal(await status(t).getByText("다른 프로그램이 이 파일을 바꿨습니다.").count(),0,"must not raise false external conflict for a snapshot whose fileWrite succeeded");
        assert.equal(await t.dirty(),true,"newer v4 typing after committed snapshot stays dirty");
    },
    async "Pass 10 files: clean external disk update via adopt() preserves focus on another checkout's left banner button (Pass 10 files #1)"(t) {
        const copies = [{id:"c",path:"/home/me/shop"},{id:"d",path:"/home/me/shop--two"},{id:"e",path:"/home/me/shop--three"}];
        await begin(t);
        await t.state({projects:[{id:"p",name:"가게",checkouts:copies}]});
        await t.projects();
        // Make b.txt dirty in checkout d, then switch to checkout c and open clean a.txt:
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop--two"}).click();
        await open(t,"b.txt");
        await text(t).click();
        await t.page.keyboard.type("dirty ");
        await t.page.locator(".files .ui-select").click();
        await t.page.getByRole("option",{name:"shop",exact:true}).click();
        await row(t,"a.txt").click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await t.page.locator(".cm-content:visible").waitFor();

        // Switch to checkout e while c/a.txt's leave() fileRead is held -> c/a.txt is now a non-current doc while d/b.txt sits in `left`!
        await t.on("fileRead",{held:true});
        await t.scope({project:"p",checkout:"e"});
        const leaveRead = await t.open("fileRead");
        assert.equal(leaveRead.params.checkout,"c");
        const openLeft = t.page.locator(".editor").getByRole("button",{name:"열기",exact:true});
        await openLeft.waitFor();
        await openLeft.evaluate(el => { el.dataset.sameLeftBtn = "1"; });
        await openLeft.focus();
        assert.equal(await openLeft.evaluate(el => el === document.activeElement),true);

        // External disk update on non-current clean c/a.txt -> adopt() replaces editor text WITHOUT transiently putting c/a.txt in `left` or stealing focus!
        await t.answer(leaveRead.number,{mode:420,revision:"ext-v2",text:"external-v2\n"});
        await t.settle();
        assert.equal(await t.page.locator('.editor button[data-same-left-btn="1"]').count(),1,"adopt() on non-current clean doc must not rebuild left banner");
        assert.equal(await t.page.evaluate(() => document.activeElement?.dataset?.sameLeftBtn),"1","adopt() must preserve focus on left banner button");
    },
    async "Pass 11 files: check() dismisses stale reread-failure toast when file transitions to lost or unverified (Pass 11 files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("edit");
        await t.on("fileRead",{answer:{mode:420,revision:"r2",text:"disk-v2"}});
        await looks(t);
        const rereadBtn = status(t).locator("[data-action=reread]");
        await rereadBtn.waitFor();
        await t.on("fileRead",{failure:{code:"disk",kind:"outside",text:"디스크 오류"}});
        await rereadBtn.click();
        await t.page.locator(".ui-toast").getByText(/a\.txt/).waitFor();
        assert.equal(await t.page.locator(".ui-toast").count(),1);

        // Now check() fails with folder-missing (lostCodes) -> clears d.outside AND must dismiss the stale reread-failure toast!
        await t.on("fileRead",{failure:{code:"folder-missing",kind:"outside",text:"폴더 없음"}});
        await looks(t);
        await t.page.locator(".ui-toast").waitFor({state:"detached"});
        assert.equal(await t.page.locator(".ui-toast").count(),0,"lostCodes check() must dismiss stale reread-failure toast");
    },
    async "Pass 12 files: clicking 내용 보기 on a detached file clears stale refusal banner from another project (Pass 12 files #1)"(t) {
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("unsaved ");
        // Detach checkout by moving to another project q with a binary file that triggers refusal banner:
        await t.state({projects:[{id:"q",name:"다른",checkouts:[{id:"x",path:"/home/me/other",state:"ready"}]}],scope:{project:"q",checkout:"x"}});
        await t.scope({project:"q",checkout:"x"});
        await t.projects();
        await t.on("fileRead",{failure:{code:"file-binary",kind:"state",text:"Binary"}});
        await row(t,"b.txt").click();
        const refusalStrip = t.page.locator(".editor > .file-status").first();
        await refusalStrip.getByText(/b\.txt/).waitFor();
        // Clicking "내용 보기" on detached a.txt MUST clear the stale refusal banner!
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        assert.equal(await refusalStrip.isHidden(),true,"opening detached file via 내용 보기 must hide stale refusal banner");
    },
    async "Pass 13 files: 내용 보기 cancels held fileRead and undoing back to saved keeps 상태 확인 while unconfirmed save is pending (Pass 13 files #1 & #2)"(t) {
        // #2: save fails unconfirmed -> user undoes back to saved text -> 상태 확인 button MUST remain visible (d.sent still non-empty)!
        await begin(t);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("x");
        await t.on("fileWrite",{failure:{code:"unconfirmed",kind:"unsure",text:"확인 필요"}});
        await t.page.getByRole("button",{name:"저장",exact:true}).click();
        const checkBtn = status(t).getByRole("button",{name:"상태 확인"});
        await checkBtn.waitFor();
        await text(t).click();
        await t.page.keyboard.press("Backspace");
        await t.settle();
        assert.equal(await checkBtn.isVisible(),true,"undoing back to saved text must keep 상태 확인 while unconfirmed save is unresolved");

        // #1: dirty detached a.txt -> switch to project q, click slow b.txt (fileRead held) -> click 내용 보기 -> late b.txt answer must NOT hijack editor!
        await text(t).click();
        await t.page.keyboard.type("dirty ");
        await t.state({projects:[{id:"q",name:"다른",checkouts:[{id:"x",path:"/home/me/other",state:"ready"}]}],scope:{project:"q",checkout:"x"}});
        await t.scope({project:"q",checkout:"x"});
        await t.projects();
        await t.on("fileRead",{held:true});
        await row(t,"b.txt").click();
        const slowB = await t.open("fileRead");
        await t.page.getByRole("button",{name:"내용 보기"}).click();
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();
        await t.answer(slowB.number,{mode:420,revision:"b1",text:"late b text"});
        await t.settle();
        assert.equal(await t.page.locator(".editor .file-bar strong").textContent(),"● a.txt","late fileRead from superseded open() must not hijack 내용 보기");
    },
    async "Pass 14 files: open() confirms before discarding unverified clean buffer on check failure, and keep() refuses to overwrite unseen r3 (Pass 14 files #7 & #8)"(t) {
        // #7: clean a.txt -> open b.txt while a.txt's check() fails with busy -> must prompt confirmation, and cancelling keeps a.txt!
        await begin(t);
        await open(t,"a.txt");
        await t.on("fileRead",{held:true});
        await t.agrees(false);
        await row(t,"b.txt").click();
        const callB = await t.open("fileRead");
        assert.equal(callB.params.path,"b.txt");
        await t.answer(callB.number,{mode:420,revision:"b1",text:"b text"});
        const callA = await t.open("fileRead");
        assert.equal(callA.params.path,"a.txt");
        await t.fail(callA.number,{code:"busy",kind:"outside",text:"잠김"});
        await t.settle();
        assert.equal(await t.page.locator(".editor .file-bar strong").textContent(),"a.txt","cancelling unverified-check confirmation must keep a.txt open");
        // Confirming switches to b.txt cleanly:
        await t.agrees(true);
        await row(t,"b.txt").click();
        const callB2 = await t.open("fileRead");
        assert.equal(callB2.params.path,"b.txt");
        await t.answer(callB2.number,{mode:420,revision:"b1",text:"b text"});
        const callA2 = await t.open("fileRead");
        assert.equal(callA2.params.path,"a.txt");
        await t.fail(callA2.number,{code:"busy",kind:"outside",text:"잠김"});
        await t.page.locator(".editor .file-bar strong").getByText("b.txt").waitFor();

        // #8: dirty a.txt -> external edit r2 opens conflict banner -> background poll advances to r3 -> clicking overwrite refuses and warns instead of clobbering r3!
        await t.on("fileRead",reads);
        await t.on("fileWrite",writes);
        await open(t,"a.txt");
        await text(t).click();
        await t.page.keyboard.type("local ");
        await t.page.evaluate(() => { globalThis.disk = "r2\n"; });
        await looks(t);
        const keepBtn = status(t).getByRole("button",{name:"내 편집으로 덮어쓰기"});
        await keepBtn.waitFor();
        await t.page.evaluate(() => { globalThis.disk = "r3\n"; });
        await looks(t);
        const writesBefore = (await t.calls("fileWrite")).length;
        await keepBtn.click();
        await status(t).getByText(/그 사이 다른 프로그램이 이 파일을 다시 바꿨습니다/).waitFor();
        assert.equal((await t.calls("fileWrite")).length,writesBefore,"first keep click must NOT silently clobber unseen r3");
        // Second click now targets r3 explicitly:
        await status(t).getByRole("button",{name:"내 편집으로 덮어쓰기"}).click();
        await status(t).getByText("저장하고 디스크 내용을 확인했습니다.").waitFor();
        const lastWrite = (await t.calls("fileWrite")).at(-1);
        assert.equal(lastWrite.params.revision,"r3\n","second keep click overwrites confirmed r3");
    },
    async "Pass 15 files: ready folder-missing does not re-fetch on tab return, collapsing ancestor drops nested error, and metadata poll keeps copies popover open (Pass 15 files #1-#3)"(t) {
        // #1: folder-missing refusal on ready checkout -> setVisible(false/true) fires 0 extra fileRead; ready -> away -> ready while hidden retries on setVisible(true)!
        await begin(t);
        await t.on("fileRead",{failure:{code:"folder-missing",kind:"state",text:"폴더 없음"}});
        await row(t,"a.txt").click();
        await t.page.locator(".editor .ui-notice").waitFor();
        const readsAfterFail = (await t.calls("fileRead")).length;
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        assert.equal((await t.calls("fileRead")).length,readsAfterFail,"setVisible(true) must not retry folder-missing while checkout stayed ready");
        await t.visible(false);
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"away"}]}]});
        await t.projects();
        await t.on("fileRead",{answer:{mode:420,revision:"r-back",text:"recovered"}});
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready"}]}]});
        await t.projects();
        await t.visible(true);
        await t.page.locator(".editor .file-bar strong").getByText("a.txt").waitFor();

        // #3: 2 checkouts, open copies dropdown -> metadata poll changing branch/state keeps popover open!
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready",branch:"main"},{id:"c2",path:"/home/me/shop2",state:"ready",branch:"main"}]}]});
        await t.projects();
        const copiesBtn = t.page.locator(".files .ui-select");
        await copiesBtn.waitFor();
        await copiesBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"away",branch:"dev"},{id:"c2",path:"/home/me/shop2",state:"ready",branch:"main"}]}]});
        await t.projects();
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),1,"unrelated checkout metadata change must not close open copies dropdown");
        await t.page.keyboard.press("Escape");

        // #2: expand a -> expand a/b -> refresh holds a/b -> collapse a -> fail a/b -> 0 notices in .file-problem!
        await t.on("fileList",{answer:"=>asked.folder===''?{entries:[{kind:'folder',name:'a'}],truncated:false}:asked.folder==='a'?{entries:[{kind:'folder',name:'b'}],truncated:false}:{entries:[{kind:'file',name:'x.txt'}],truncated:false}"});
        await t.page.getByRole("button",{name:"새로고침"}).click();
        await row(t,"a").waitFor();
        await row(t,"a").click();
        await row(t,"a/b").waitFor();
        await row(t,"a/b").click();
        await row(t,"a/b/x.txt").waitFor();
        await t.on("fileList",{held:true});
        await t.page.getByRole("button",{name:"새로고침"}).click();
        const rRoot = await t.open("fileList");
        await t.answer(rRoot.number,{entries:[{kind:"folder",name:"a"}],truncated:false});
        const rA = await t.open("fileList");
        await t.answer(rA.number,{entries:[{kind:"folder",name:"b"}],truncated:false});
        const rAB = await t.open("fileList");
        await row(t,"a").click(); // collapse ancestor a while a/b is in flight!
        await t.fail(rAB.number,{code:"folder-missing",kind:"state",text:"폴더 없음"});
        await t.settle();
        assert.equal(await t.page.locator(".file-problem .ui-notice").count(),0,"collapsing ancestor folder must suppress nested refresh error banner");
    },
    async "Pass 16 files: undo after external conflict keeps decideFirst block, held status button defers rebuild, and hiding files closes copies popover (Pass 16 files #1, #2 & #4)"(t) {
        await begin(t);
        await t.on("fileRead",reads);
        await t.on("fileWrite",writes);
        await open(t,"a.txt");
        // #1: edit a.txt -> external disk changes -> conflict opens -> undo local edit back to original -> save stays blocked by conflict (never cleared)!
        await text(t).click();
        await t.page.keyboard.type("x");
        await t.page.evaluate(() => { globalThis.disk = "changed externally\n"; });
        await looks(t);
        const keepBtn = status(t).getByRole("button",{name:"내 편집으로 덮어쓰기"});
        await keepBtn.waitFor();
        await text(t).click();
        await t.page.keyboard.press("Backspace");
        const prevBtn = status(t).getByRole("button",{name:"이전 내용으로 덮어쓰기"});
        await prevBtn.waitFor();
        assert.equal(await t.page.locator(".editor [data-action=save]").getAttribute("aria-disabled"),"true");
        assert.match(await t.page.locator(".editor [data-action=save]").getAttribute("aria-description") ?? "",/어느 내용을 남길지 먼저 고르세요/);

        // #2: hold pointerdown on conflict button inside .file-status while disk reverts to "one\n" (changes problemsOf -> now !== told!) -> rebuild deferred while held, flushes immediately on mouse.up()!
        await prevBtn.evaluate(el => { el.dataset.p16Kept = "1"; });
        const box = await prevBtn.boundingBox();
        await t.page.mouse.move(box.x + box.width / 2,box.y + box.height / 2);
        await t.page.mouse.down();
        await t.page.evaluate(() => { globalThis.disk = "one\n"; });
        await looks(t);
        await t.settle();
        assert.equal(await prevBtn.getAttribute("data-p16-kept"),"1","holding pointer on .file-status button defers DOM rebuild when status changes");
        await t.page.mouse.up();
        await prevBtn.waitFor({state:"detached"});

        // #4: mount files panel directly -> open copies select popover -> setVisible(false) closes popover and resets aria-expanded=false!
        await t.close();
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready"},{id:"c2",path:"/home/me/shop2",state:"ready"}]}],scope:at});
        await t.panel("files",at);
        const copiesBtn = t.page.locator(".files .ui-select").first();
        await copiesBtn.waitFor();
        await copiesBtn.click();
        await t.page.locator(".ui-menu:popover-open").waitFor();
        assert.equal(await copiesBtn.getAttribute("aria-expanded"),"true");
        await t.visible(false);
        await t.settle();
        assert.equal(await t.page.locator(".ui-menu:popover-open").count(),0,"setVisible(false) must close copies popover");
        assert.equal(await copiesBtn.getAttribute("aria-expanded"),"false");
    },
    async "Pass 17 files: 1->2 checkout transfer focuses copies select, clean deleted file explains recreateFirst, and top status strip uses bottom border (Pass 17 files #10-#12)"(t) {
        // #11: clean file deleted on disk shows recreateFirst aria-description on disabled save button!
        await begin(t);
        await open(t,"a.txt");
        await t.on("fileRead",{failure:{code:"file-missing",kind:"state",text:"없음"}});
        await looks(t);
        await status(t).getByRole("button",{name:"다시 만들기"}).waitFor();
        const saveBtn = t.page.locator(".editor [data-action=save]");
        assert.equal(await saveBtn.getAttribute("aria-disabled"),"true");
        assert.equal(await saveBtn.getAttribute("aria-description"),"파일이 디스크에 없습니다. 아래에서 ‘다시 만들기’를 누르세요.","clean deleted file save tooltip must guide to 다시 만들기");

        // #12: top refusal .file-status:not(:last-child) uses border-bottom (0px top, 1px bottom)!
        await t.on("fileRead",{failure:{code:"file-binary",kind:"state",text:"Binary"}});
        await row(t,"b.txt").click();
        const topStatus = t.page.locator(".editor > .file-status").first();
        await topStatus.waitFor({state:"visible"});
        const borders = await topStatus.evaluate(el => {
            const cs = getComputedStyle(el);
            return {top:cs.borderTopWidth,bottom:cs.borderBottomWidth};
        });
        assert.deepEqual(borders,{top:"0px",bottom:"1px"},"top .file-status:not(:last-child) must render bottom hairline instead of top hairline");

        // #10: 1 checkout with focus on .files .file-bar > strong -> second checkout arrives -> focus moves to copies .ui-select (not BODY)!
        const nameEl = t.page.locator(".files .file-bar > strong").first();
        await nameEl.evaluate(el => { el.tabIndex = 0; el.focus(); });
        assert.equal(await nameEl.evaluate(el => el === document.activeElement),true);
        await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/home/me/shop",state:"ready"},{id:"c2",path:"/home/me/shop2",state:"ready"}]}],scope:at});
        await t.projects();
        await t.settle();
        assert.equal(await t.page.locator(".files .ui-select").first().evaluate(el => el === document.activeElement),true,"1->2 checkout upgrade while .file-bar > strong is focused must transfer focus to copies select");
    },
};
