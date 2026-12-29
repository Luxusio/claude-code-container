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
};
