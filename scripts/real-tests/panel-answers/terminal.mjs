import { strict as assert } from "node:assert";

const shell = (id,more = {}) => ({id,project:"p",source:"ccc",title:"터미널 " + id,state:"running",mode:"pty",parent:"s",refs:{runtime:"shell",environment:"local",cwdRef:"c"},...more});
const output = (data = "",more = {}) => ({data,cursor:data.length,gap:false,sizes:[],end:data.length,owner:true,lease:1,sequence:0,exited:false,state:"running",cols:80,rows:24,...more});
/** The program prints this once and nothing more. */
const once = data => "=>asked.after ? " + JSON.stringify(output("",{cursor:data.length,end:data.length})) + " : " + JSON.stringify(output(data));
/** The panel with the extra terminals of a session. */
async function begin(t, ...shells) {
    await t.state({projects:[{id:"p",name:"가게",checkouts:[{id:"c",path:"/w",state:"ready"}]}],sessions:shells});
    await t.on("sessionResize",{answer:{}});
    await t.on("sessionInput",{answer:{}});
    await t.panel("terminal",{project:"p",checkout:"c",session:"s"});
}
const field = t => t.page.locator(".term-screen:not([hidden]) .xterm-helper-textarea");
const typesIn = t => t.page.evaluate(() => !!document.activeElement.closest(".term-screen:not([hidden])"));

export const parts = {
    async "a syllable that is being composed has the colors of the terminal"(t) {
        await t.on("sessionRead",{answer:output()});
        await t.on("sessionResize",{answer:{}});
        await t.terminal("s");
        await t.page.locator(".term-screen").evaluate(e => e.parentElement.classList.add("term"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await field(t).focus();
        await (await t.page.context().newCDPSession(t.page)).send("Input.imeSetComposition",{text:"밥",selectionStart:1,selectionEnd:1});
        for (const theme of ["light","dark"]) {
            await t.page.evaluate(next => { document.documentElement.dataset.theme = next; },theme);
            const [own,wanted] = await t.page.locator(".composition-view.active").evaluate(e => {
                const probe = document.body.appendChild(document.createElement("i"));
                probe.style.cssText = "color:var(--terminal-text);background:var(--terminal)";
                const colors = [e,probe].map(x => [getComputedStyle(x).color,getComputedStyle(x).backgroundColor]);
                probe.remove();
                return colors;
            });
            assert.deepEqual(own,wanted,theme);
        }
    },
    async "a terminal that cannot be read says that its program may go on, and takes the keyboard back from the button that has done its work"(t) {
        await t.on("sessionRead",{failure:{code:"offline",kind:"outside",text:""}});
        await begin(t,shell("a"));
        await t.page.getByText(/프로그램은 아직 실행 중일 수 있습니다/).waitFor();
        await t.on("sessionRead",{held:true});
        await t.page.getByRole("button",{name:"다시 연결"}).focus();
        await t.answer((await t.open("sessionRead")).number,output("$ "));
        await t.page.getByRole("button",{name:"다시 연결"}).waitFor({state:"detached"});
        assert.ok(await typesIn(t));
    },
    async "the keyboard goes on to the terminal that takes the place of the one that ended"(t) {
        await t.on("sessionRead",{answer:output("$ ")});
        await begin(t,shell("a"),shell("b"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await field(t).focus();
        await t.state({sessions:[shell("a")]});
        await t.changed();
        await t.page.locator(".tabs button").filter({hasText:"터미널 b"}).waitFor({state:"detached"});
        assert.ok(await typesIn(t));
        // Nobody typed there, so nothing is taken from the button.
        await t.page.getByRole("button",{name:"새 터미널"}).focus();
        await t.state({sessions:[shell("c")]});
        await t.changed();
        await t.page.locator(".tabs button").filter({hasText:"터미널 c"}).waitFor();
        assert.ok(!await typesIn(t));
    },
    async "a file that a terminal cannot take has a way that every session offers, also a shell without a conversation"(t) {
        await t.on("sessionRead",{answer:output("$ ")});
        await begin(t,shell("a"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await t.page.locator(".term-screen").evaluate(e => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(["a"],"a.txt",{type:"text/plain"}));
            e.dispatchEvent(new DragEvent("drop",{dataTransfer,bubbles:true,cancelable:true}));
        });
        await t.page.getByText(/다른 파일은 파일의 경로를 입력하세요\./).waitFor();
    },
    async "what an input method writes after a text was selected with the mouse arrives whole"(t) {
        await t.on("sessionRead",{answer:once("hello world\r\n")});
        await begin(t,shell("a"));
        await t.page.locator(".term-screen:not(.fixed) .xterm-rows > div").filter({hasText:"hello"}).waitFor();
        const keys = await t.page.context().newCDPSession(t.page), line = await t.page.locator(".xterm-rows > div").filter({hasText:"hello"}).boundingBox();
        const press = () => keys.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"Process",code:"KeyR",windowsVirtualKeyCode:229});
        const typed = async () => (await t.calls("sessionInput")).map(c => c.params.data).join("");
        const select = async () => {
            await t.page.mouse.dblclick(line.x + 10,line.y + 5);
            await t.page.mouse.click(line.x + 10,line.y + 5,{button:"right"});
            assert.equal(await field(t).inputValue(),"hello");
        };
        await select();
        await press();
        await keys.send("Input.imeSetComposition",{text:"가",selectionStart:1,selectionEnd:1});
        await keys.send("Input.insertText",{text:"가"});
        await t.settle();
        assert.equal(await typed(),"가");
        await select();
        // One key and its text in one step, as the browser does it: xterm looks for the text right after the key.
        await field(t).evaluate(e => {
            e.dispatchEvent(new KeyboardEvent("keydown",{key:"Process",keyCode:229,bubbles:true,cancelable:true}));
            document.execCommand("insertText",false,"1");
        });
        await t.settle();
        assert.equal(await typed(),"가1");
    },
    async "the key for the other language in the middle of a syllable does not write the syllable twice"(t) {
        await t.on("sessionRead",{answer:once("$ ")});
        await begin(t,shell("a"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await field(t).focus();
        const keys = await t.page.context().newCDPSession(t.page);
        await keys.send("Input.imeSetComposition",{text:"한",selectionStart:1,selectionEnd:1});
        await t.settle();
        await keys.send("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"HangulMode",code:"Lang1",windowsVirtualKeyCode:21});
        await keys.send("Input.insertText",{text:"한"});
        await t.page.keyboard.type("a");
        await t.settle();
        assert.equal((await t.calls("sessionInput")).map(c => c.params.data).join(""),"한a");
    },
    async "taking the input while the server is away is told in the terminal, and no message covers its buttons"(t) {
        await t.on("sessionRead",{answer:output("$ ",{owner:false})});
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await begin(t,shell("a"));
        const claim = t.page.getByRole("button",{name:"여기서 입력하기"});
        await claim.waitFor();
        await t.on("sessionRead",{held:true});
        const {number} = await t.open("sessionRead");
        await t.on("sessionClaim",{failure:{code:"unconfirmed",kind:"unsure",text:""}});
        await claim.click();
        await t.page.getByRole("button",{name:"다시 연결"}).waitFor();
        await t.settle();
        assert.deepEqual(await t.failures(),[]);
        // It asks at once what became of it, and not only when the question that is on its way is over.
        const next = await t.open("sessionRead");
        assert.ok(next.number > number);
        await t.answer(next.number,output("$ "));
        await t.page.getByRole("button",{name:"다시 연결"}).waitFor({state:"detached"});
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
    },
    async "a finger scrolls the output, and a program that uses the whole screen"(t) {
        const first = () => t.page.locator(".xterm-rows > div").first().textContent();
        const lines = Array.from({length:200},(_,i) => "line " + (i + 1)).join("\r\n");
        await t.on("sessionRead",{answer:once(lines)});
        await begin(t,shell("a"));
        await t.page.locator(".xterm-rows > div").filter({hasText:"line 200"}).waitFor();
        const keys = await t.page.context().newCDPSession(t.page), {x,y} = await t.page.locator(".xterm-screen").boundingBox();
        const pull = async () => {
            await keys.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:x + 50,y:y + 50}]});
            for (let way = 10; way <= 210; way += 10) await keys.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x + 50,y:y + 50 + way}]});
            await keys.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
            await t.settle();
        };
        const before = Number((await first()).slice(5));
        await pull();
        const moved = before - Number((await first()).slice(5));
        assert.ok(moved >= 9 && moved <= 14,"as far as the finger: " + moved);
        assert.equal((await t.calls("sessionInput")).length,0);
        await t.on("sessionRead",{answer:{...output("\x1b[?1049hfull"),cursor:lines.length + 12,end:lines.length + 12}});
        await t.page.locator(".xterm-rows > div").filter({hasText:"full"}).first().waitFor();
        await t.on("sessionRead",{held:true});
        await pull();
        assert.match((await t.calls("sessionInput")).map(c => c.params.data).join(""),/^(?:\x1b\[A){9,14}$/);
    },
    async "the explanation of a question of Codex covers no answer, also in a small window"(t) {
        const question = ["Folder access","/w","","Trust this folder? Codex can read,","edit, and run files here, subject to","your permission settings. Folder","settings can run code automatically,","even without a model request.","","1. Trust and continue","2. Back"];
        await t.on("sessionResize",{answer:{}});
        const text = question.join("\r\n"), explained = t.page.locator(".opening"), row = part => t.page.locator(".xterm-rows > div").filter({hasText:part});
        await t.on("sessionRead",{answer:once(text)});
        await t.page.setViewportSize({width:380,height:700});
        await t.surface(shell("a",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        await t.page.getByText("Codex가 이 폴더를 믿어도 되는지 묻습니다").waitFor();
        const below = await explained.boundingBox(), last = await row("2. Back").boundingBox();
        assert.ok(below.y >= last.y + last.height,JSON.stringify([below,last]));
        await t.on("sessionRead",{held:true});
        await t.page.setViewportSize({width:380,height:300});
        await t.page.waitForFunction(from => document.querySelector(".opening").getBoundingClientRect().top < from,below.y);
        const above = await explained.boundingBox(), first = await row("1. Trust").boundingBox();
        assert.ok(above.y + above.height <= first.y,JSON.stringify([above,first]));
    },
    async "what is pasted before the terminal is connected is refused for that reason, and only until then"(t) {
        await t.on("sessionRead",{held:true});
        await begin(t,shell("a"));
        await field(t).waitFor({state:"attached"});
        await field(t).evaluate(e => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","ls");
            e.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        const note = t.page.getByText(/아직 연결하는 중이라/);
        await note.waitFor();
        await t.answer((await t.open("sessionRead")).number,output("$ "));
        await note.waitFor({state:"detached"});
        assert.equal((await t.calls("sessionInput")).length,0);
    },
    async "in a window that only watches and is too small, a finger moves first the rows of the screen and then the output"(t) {
        const lines = Array.from({length:200},(_,i) => "line " + (i + 1)).join("\r\n");
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:once(lines).replaceAll('"owner":true','"owner":false').replaceAll('"rows":24','"rows":30')});
        await t.page.setViewportSize({width:700,height:500});
        await begin(t,shell("a"));
        await t.page.locator(".xterm-rows > div").filter({hasText:"line 200"}).waitFor();
        await t.page.getByRole("button",{name:"여기서 입력하기"}).waitFor();
        const keys = await t.page.context().newCDPSession(t.page), {x,y} = await t.page.locator(".term-screen").boundingBox();
        const place = () => t.page.evaluate(() => [Math.round(document.querySelector(".term-screen").scrollTop),Number(document.querySelector(".xterm-rows > div").textContent.slice(5))]);
        const pull = async (from, to) => {
            await keys.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:x + 50,y:y + from}]});
            for (let n = 1; n <= 20; n++) await keys.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x + 50,y:y + from + (to - from) * n / 20}]});
            await keys.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
            await t.settle();
        };
        const [end,row] = await place();
        assert.equal(end,0);
        await pull(20,320);
        const [moved] = await place();
        assert.ok(moved < -100,"the rows above come into view: " + moved);
        await pull(20,320);
        const [,earlier] = await place();
        assert.ok(earlier < row,"then the earlier output: " + earlier);
        await pull(320,20);
        await pull(320,20);
        // Native scrollTop -> xterm handoff depends on compositor commit timing, so returning to the exact end needs margin beyond equal travel.
        await pull(320,20);
        assert.deepEqual(await place(),[0,row]);
    },
    async "what is typed before the first answer reaches the program in its order, also when this window first has to ask for the input"(t) {
        const typed = async () => (await t.calls("sessionInput")).map(c => c.params.data).join("");
        for (const owner of [true,false]) {
            await t.on("sessionRead",{held:true});
            await t.on("sessionClaim",{answer:{lease:2}});
            const id = owner ? "a" : "b";
            await begin(t,shell(id));
            await t.changed();
            const {number} = await t.open("sessionRead");
            await field(t).focus();
            await t.page.keyboard.type("ls");
            await t.page.keyboard.press("Enter");
            await t.settle();
            const before = await typed();
            await t.answer(number,output("$ ",{owner}));
            await t.page.locator(".term-screen:not([hidden]):not(.fixed)").waitFor();
            await t.page.keyboard.type("d");
            await t.settle();
            await t.page.waitForTimeout(300);
            assert.equal((await typed()).slice(before.length),"ls\rd",owner ? "owner" : "asks first");
            assert.equal(await t.page.locator(".note:visible").count(),0);
        }
    },
    async "what is typed before the first answer never arrives late, and the user hears that it is lost"(t) {
        await t.on("sessionRead",{held:true});
        await begin(t,shell("a"));
        const {number} = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("rm");
        await t.on("sessionRead",{held:true});
        await t.fail(number,{code:"offline",kind:"outside",text:""});
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        await t.page.keyboard.type("x");
        await t.settle();
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        assert.equal(await t.page.getByText(/아직 연결하는 중이라/).count(),0,"offline keydown must not replace undelivered note with early connecting note");
        await t.page.evaluate(() => {
            const dt = new DataTransfer();
            dt.setData("text/plain","ls");
            document.querySelector(".term-screen")?.dispatchEvent(new ClipboardEvent("paste",{clipboardData:dt,bubbles:true,cancelable:true}));
        });
        await t.settle();
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        assert.equal(await t.page.getByText(/아직 연결하는 중이라/).count(),0,"offline paste must not replace undelivered note with early connecting note");
        await t.answer((await t.open("sessionRead")).number,output("$ "));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await t.settle();
        assert.equal((await t.calls("sessionInput")).length,0);
        await t.page.keyboard.type("y");
        await t.settle();
        assert.equal((await t.calls("sessionInput")).map(c => c.params.data).join(""),"y");
    },
    async "what is typed before another window turns out to have the input is told as lost"(t) {
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await begin(t,shell("a"));
        await field(t).focus();
        await t.page.keyboard.type("ls");
        await t.answer((await t.open("sessionRead")).number,output("$ ",{owner:false}));
        await t.page.getByRole("button",{name:"여기서 입력하기"}).waitFor();
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        assert.equal((await t.calls("sessionInput")).length,0);
    },
    async "a finger moves a watched terminal that is wider than the window sideways"(t) {
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:once("x".repeat(180)).replaceAll('"owner":true','"owner":false').replaceAll('"cols":80','"cols":200')});
        await t.page.setViewportSize({width:380,height:700});
        await begin(t,shell("a"));
        await t.page.getByRole("button",{name:"여기서 입력하기"}).waitFor();
        await t.page.waitForFunction(() => { const e = document.querySelector(".term-screen.fixed"); return e.scrollWidth > e.clientWidth + 200; });
        const keys = await t.page.context().newCDPSession(t.page), {x,y} = await t.page.locator(".term-screen").boundingBox();
        await keys.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:x + 250,y:y + 100}]});
        for (let way = 10; way <= 200; way += 10) await keys.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x + 250 - way,y:y + 100 + way / 10}]});
        await keys.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
        await t.page.waitForFunction(() => document.querySelector(".term-screen").scrollLeft > 100);
    },
    async "a claim whose answer is lost says nothing of a lost connection in a terminal that has ended meanwhile"(t) {
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:output("$ ",{owner:false})});
        await begin(t,shell("a"));
        const claim = t.page.getByRole("button",{name:"여기서 입력하기"});
        await claim.waitFor();
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{held:true});
        const read = await t.open("sessionRead");
        await claim.click();
        const asked = await t.open("sessionClaim");
        await t.answer(read.number,output("",{owner:false,cursor:2,end:2,exited:true,state:"exited"}));
        await claim.waitFor({state:"detached"});
        await t.fail(asked.number,{code:"unconfirmed",kind:"unsure",text:""});
        await t.settle();
        assert.equal(await t.page.getByRole("button",{name:"다시 연결"}).count(),0);
    },
    async "a line that was begun in a terminal that is removed elsewhere does not go on in the next one"(t) {
        await t.on("sessionRead",{answer:output("$ ")});
        await begin(t,shell("a"),shell("b"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await field(t).focus();
        await t.page.keyboard.type("rm -r x");
        await t.settle();
        await t.state({sessions:[shell("a")]});
        await t.changed();
        await t.page.locator(".tabs button").filter({hasText:"터미널 b"}).waitFor({state:"detached"});
        const before = (await t.calls("sessionInput")).length;
        await t.page.keyboard.type("/*");
        await t.page.keyboard.press("Enter");
        await t.settle();
        assert.equal((await t.calls("sessionInput")).length,before);
        assert.ok(await t.page.evaluate(() => document.activeElement.matches(".stage")));
    },
    async "the explanation of a question of Codex stays below it while there is room without the empty row between them"(t) {
        await t.on("sessionResize",{answer:{}});
        await t.on("sessionRead",{answer:once(["Trust this folder?","","1. Trust and continue","2. Back"].join("\r\n"))});
        await t.page.setViewportSize({width:380,height:700});
        await t.surface(shell("a",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        const explained = t.page.locator(".opening"), last = t.page.locator(".xterm-rows > div").filter({hasText:"2. Back"});
        await t.page.getByText("Codex가 이 폴더를 믿어도 되는지 묻습니다").waitFor();
        const gap = async () => { const a = await explained.boundingBox(), b = await last.boundingBox(); return a.y - b.y - b.height; };
        const wide = await gap(), {y,height} = await explained.boundingBox(), stage = await t.page.locator(".stage").boundingBox();
        assert.ok(wide > 20);
        const spare = stage.y + stage.height - y - height;
        await t.on("sessionRead",{held:true});
        await t.page.setViewportSize({width:380,height:Math.round(700 - spare)});
        await t.page.waitForFunction(() => document.querySelector(".xterm-screen").getBoundingClientRect().top >= 0);
        await t.page.waitForFunction(from => document.querySelector(".opening").getBoundingClientRect().top < from,y - 2);
        const small = await gap();
        assert.ok(small >= 0 && small < wide,"gap " + small);
    },
    async "hiding and returning before the first answer does not report offline, and reconnecting clears an offline input note"(t) {
        await t.on("sessionRead",{held:true});
        await begin(t,shell("a"));
        const first = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("ls");
        await t.visible(false);
        await t.visible(true);
        await t.settle();
        await field(t).focus();
        await t.page.keyboard.type("pwd");
        await t.settle();
        assert.equal(await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).count(),0,"still connecting, not offline");
        // Now actually go offline, trigger offline input note, then reconnect: the offline note clears without typing.
        await t.fail(first.number,{code:"offline",kind:"outside",text:""}).catch(() => {});
        const second = await t.open("sessionRead");
        await t.answer(second.number,output("$ "));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await t.on("sessionInput",{failure:{code:"offline",kind:"outside",text:""}});
        await t.on("sessionRead",{held:true});
        await t.page.keyboard.type("x");
        const off = t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/);
        await off.waitFor();
        const third = await t.open("sessionRead");
        await t.answer(third.number,output(""));
        await off.waitFor({state:"detached",timeout:1500});
        // M3: reconnect replaces the offline note with an undelivered warning until the user types again.
        const undelivered = t.page.getByText(/마지막 입력이 전달되지 않았습니다/);
        await undelivered.waitFor({timeout:1500});
        await t.on("sessionInput",{answer:{}});
        await t.page.keyboard.type("y");
        await undelivered.waitFor({state:"detached",timeout:1500});
    },
    async "a claim that succeeds after the terminal ended does not unlock it"(t) {
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:output("$ ",{owner:false})});
        await begin(t,shell("a"));
        const claim = t.page.getByRole("button",{name:"여기서 입력하기"});
        await claim.waitFor();
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{held:true});
        const read = await t.open("sessionRead");
        await claim.click();
        const asked = await t.open("sessionClaim");
        await t.answer(read.number,output("",{owner:false,cursor:2,end:2,exited:true,state:"exited"}));
        await claim.waitFor({state:"detached"});
        await t.answer(asked.number,{lease:5});
        await t.settle();
        assert.equal(await t.page.locator(".term-screen.fixed").count(),1);
        assert.equal(await t.page.locator(".stage").getAttribute("data-owner"),"false");
    },
    async "exited session whose initial output gap has no picture marks empty so header does not claim output can still be seen (R4 L5)"(t) {
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:output("",{gap:true,exited:true,state:"exited",owner:false})});
        await t.surface({...shell("a"),state:"exited"});
        await t.settle();
        const text = await t.page.locator(".term").innerText();
        assert.ok(text.includes("이 세션의 출력은 더 이상 남아 있지 않습니다."),text);
        assert.equal(text.includes("출력은 그대로 볼 수 있습니다"),false,"header must not contradict missing output: " + text);
    },
    async "notice banner rebuild keeps focus on surviving 여기서 입력하기 button (Batch 8)"(t) {
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:output("$ ",{owner:false})});
        await begin(t,shell("a"));
        const claim = t.page.getByRole("button",{name:"여기서 입력하기"});
        await claim.waitFor();
        await claim.focus();
        await t.page.evaluate(() => {
            const screen = document.querySelector(".term-screen");
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","echo hi");
            screen.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        await t.page.getByText(/이 창에서 입력하는 세션에만 붙여넣을 수 있습니다/).waitFor();
        assert.equal(await t.page.evaluate(() => document.activeElement?.dataset?.action),"claim","focus stays on surviving claim button");
    },
    async "opening question does not stay stuck hidden on persistent blank screen (Batch 8)"(t) {
        await t.on("sessionResize",{answer:{}});
        const text = ["Trust this folder?","","1. Trust and continue","2. Back"].join("\r\n");
        await t.on("sessionRead",{held:true});
        await t.surface(shell("a",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        await t.answer((await t.open("sessionRead")).number,output(text,{cursor:text.length,end:text.length}));
        await t.page.getByText("Codex가 이 폴더를 믿어도 되는지 묻습니다").waitFor();
        // Send non-question text to trigger 1000ms confirmation, then clear screen to blank before 1000ms.
        const r2 = await t.open("sessionRead");
        const next1 = "\x1b[2J\x1b[Hready";
        await t.answer(r2.number,output(next1,{cursor:text.length + next1.length,end:text.length + next1.length}));
        await t.page.waitForTimeout(220);
        const r3 = await t.open("sessionRead");
        const clear = "\x1b[2J\x1b[H";
        await t.answer(r3.number,output(clear,{cursor:text.length + next1.length + clear.length,end:text.length + next1.length + clear.length}));
        await t.page.waitForTimeout(1350);
        assert.equal(await t.page.locator(".opening").isVisible(),false);
        assert.equal(await t.page.locator(".opening").innerText(),"");
    },
    async "touch dead-zone ignores tiny sideways jitter on writable terminal (Batch 8)"(t) {
        const lines = Array.from({length:200},(_,i) => "line " + (i + 1)).join("\r\n");
        await t.on("sessionRead",{answer:once(lines)});
        await t.page.setViewportSize({width:380,height:500});
        await begin(t,shell("a"));
        await t.page.locator(".xterm-rows > div").filter({hasText:"line 200"}).first().waitFor();
        const at = await t.page.locator(".xterm-screen").boundingBox();
        await t.page.evaluate(({points,x,y}) => {
            const target = document.querySelector(".xterm-screen");
            const send = (type,dx,dy) => target.dispatchEvent(new TouchEvent(type,{cancelable:true,bubbles:true,
                touches:type === "touchend" ? [] : [new Touch({identifier:1,target,clientX:x + dx,clientY:y + dy})]}));
            send("touchstart",points[0][0],points[0][1]);
            for (const [dx,dy] of points.slice(1)) send("touchmove",dx,dy);
            send("touchend",0,0);
        },{points:[[0,0],[3,0],[3,40],[3,120],[3,200]],x:at.x + at.width / 2,y:at.y + at.height / 2});
        await t.page.waitForFunction(() => !document.querySelector(".xterm-rows").innerText.includes("line 200"));
    },
    async "touch dead-zone yields horizontal scroll on fixed wide terminal after tiny vertical jitter (Batch 8)"(t) {
        const wide = "W".repeat(120) + "\r\n";
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:"=>asked.after ? " + JSON.stringify(output("",{owner:false,cols:120,rows:15,cursor:wide.length,end:wide.length})) + " : " + JSON.stringify(output(wide,{owner:false,cols:120,rows:15}))});
        await t.page.setViewportSize({width:380,height:500});
        await begin(t,shell("b"));
        await t.page.locator(".term-screen.fixed").waitFor();
        const fixedBox = await t.page.locator(".xterm-screen").boundingBox();
        const prevented = await t.page.evaluate(({x,y}) => {
            const target = document.querySelector(".xterm-screen");
            const send = (type,dx,dy) => {
                const ev = new TouchEvent(type,{cancelable:true,bubbles:true,
                    touches:type === "touchend" ? [] : [new Touch({identifier:1,target,clientX:x + dx,clientY:y + dy})]});
                target.dispatchEvent(ev);
                return ev.defaultPrevented;
            };
            send("touchstart",0,0);
            send("touchmove",0,2);
            const p = send("touchmove",-150,2);
            send("touchend",0,0);
            return p;
        },{x:fixedBox.x + fixedBox.width / 2,y:fixedBox.y + fixedBox.height / 2});
        assert.equal(prevented,false,"horizontal drag on wide fixed terminal yields to browser scroll");
    },
    async "inherit reports offline on sessionClaim failure and delivers early keys when blurred (Batch 8)"(t) {
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{failure:{code:"offline",kind:"outside",text:""}});
        await begin(t,shell("a"));
        const firstRead = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("ls");
        await t.answer(firstRead.number,output("$ ",{owner:false}));
        await t.page.getByRole("button",{name:"다시 연결"}).waitFor();
    },
    async "inherit delivers early keys even when document.hasFocus is false, and claim keeps undelivered until typed (Batch 8)"(t) {
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{answer:{lease:2}});
        await t.on("sessionInput",{answer:{}});
        await t.page.evaluate(() => { document.hasFocus = () => false; });
        await begin(t,shell("b"));
        const bRead = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("pwd");
        await t.answer(bRead.number,output("$ ",{owner:false}));
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionInput" && c.params.data.includes("pwd")));

        // claim() preserves undelivered note until user types next key!
        await t.close();
        await t.page.evaluate(() => { document.hasFocus = () => true; });
        await t.on("sessionRead",{held:true});
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await begin(t,shell("c"));
        const cRead = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("ls");
        await t.answer(cRead.number,output("$ ",{owner:false}));
        const undelivered = t.page.getByText(/마지막 입력이 전달되지 않았습니다/);
        await undelivered.waitFor();
        await t.on("sessionClaim",{answer:{lease:3}});
        await t.page.getByRole("button",{name:"여기서 입력하기"}).click();
        await t.settle();
        assert.equal(await undelivered.isVisible(),true,"claim must keep undelivered note visible until user types");
        await t.page.keyboard.type("a");
        await undelivered.waitFor({state:"detached"});
    },
    async "non-interactive pipe session reports read-only on early keys/paste without duplicating banner (Step 4 A#20)"(t) {
        // A#20: Pipe session with held sessionRead -> typing and pasting report read-only (never "아직 연결하는 중이라"), and answering leaves single read-only banner.
        await t.on("sessionRead",{held:true});
        await t.surface(shell("pipe1",{mode:"pipe",origin:"agent"}));
        const pipeRead = await t.open("sessionRead");
        await field(t).focus();
        await t.page.keyboard.type("a");
        await t.page.getByText("위임 작업의 출력입니다. 입력할 수 없습니다.").waitFor();
        assert.equal(await t.page.getByText(/아직 연결하는 중이라/).count(),0,"pipe session must never say still connecting on keydown");
        await t.page.evaluate(() => {
            const screen = document.querySelector(".term-screen");
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","hello");
            screen.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        await t.page.getByText("입력할 수 없는 출력 전용 세션에는 붙여넣을 수 없습니다.").waitFor();
        assert.equal(await t.page.getByText(/아직 연결하는 중이라/).count(),0,"pipe session must never say still connecting on paste");
        // Type again so pipeOnly is active right before sessionRead answers, then verify no duplicate "위임 작업의 출력입니다." banner!
        await t.page.keyboard.type("b");
        await t.answer(pipeRead.number,output("작업 출력\r\n",{owner:false}));
        await t.settle();
        assert.equal(await t.page.getByText("위임 작업의 출력입니다. 입력할 수 없습니다.").count(),1,"pipeOnly note clears on answer so standing banner is not duplicated");
    },
    async "Codex trust prompt clears .opening after clear-screen-only output (Step 4 A#21)"(t) {
        // A#21: Codex trust prompt followed ONLY by clear-screen (no subsequent text) clears .opening after grace window.
        await t.on("sessionResize",{answer:{}});
        const prompt = ["Trust this folder?","","1. Trust and continue","2. Back"].join("\r\n");
        await t.on("sessionRead",{held:true});
        await t.surface(shell("codex-clear",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        await t.answer((await t.open("sessionRead")).number,output(prompt,{cursor:prompt.length,end:prompt.length}));
        await t.page.getByText("Codex가 이 폴더를 믿어도 되는지 묻습니다").waitFor();
        const r2 = await t.open("sessionRead");
        const clearOnly = "\x1b[2J\x1b[H";
        await t.answer(r2.number,output(clearOnly,{cursor:prompt.length + clearOnly.length,end:prompt.length + clearOnly.length}));
        await t.page.waitForTimeout(1600);
        assert.equal(await t.page.locator(".opening").isVisible(),false,".opening must hide after clear-screen-only answer");
        assert.equal(await t.page.locator(".opening").innerText(),"",".opening must be cleared");
    },
    async "Codex exited session never re-shows opening overlay, and zero-output local exit reports empty without output-visible copy (Step 4 P2A-12 & P2A-13)"(t) {
        // P2A-12: Replaying Codex trust prompt with exited: true never re-shows .opening after 150ms timer.
        await t.on("sessionResize",{answer:{}});
        const prompt = ["Trust this folder?","","1. Trust and continue","2. Back"].join("\r\n");
        await t.on("sessionRead",{answer:output(prompt,{cursor:prompt.length,end:prompt.length,exited:true,state:"exited",owner:false})});
        await t.surface(shell("codex-ended",{state:"exited",refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        await t.page.waitForTimeout(300);
        assert.equal(await t.page.locator(".opening").isVisible(),false,"exited Codex session must never show .opening");
        assert.equal(await t.page.locator(".opening").innerText(),"",".opening must stay empty");
    },
    async "zero-output exited local AI session marks empty so banner does not claim output is visible (Step 4 P2A-13)"(t) {
        await t.on("sessionRead",{answer:output("",{cursor:0,end:0,gap:false,exited:true,state:"exited",owner:false})});
        await t.surface(shell("claude-empty-exit",{state:"exited",exitCode:1,refs:{runtime:"claude",environment:"local",cwdRef:"c"}}));
        await t.page.getByText(/계정 및 설정 > AI 도구/).waitFor();
        const noteText = await t.page.locator(".note").innerText();
        assert.doesNotMatch(noteText,/출력은 그대로 볼 수 있습니다|위 출력의 오류 내용/);
    },
    async "pipe paste notice clears on connect (Step 4 P3A-7)"(t) {
        await t.on("sessionRead",{held:true});
        await t.surface(shell("pipe-paste",{mode:"pipe",refs:{runtime:"claude",environment:"local",cwdRef:"c"}}));
        const readCall = await t.open("sessionRead");
        await t.page.evaluate(() => {
            const screen = document.querySelector(".term-screen");
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","paste");
            screen.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        await t.page.getByText("입력할 수 없는 출력 전용 세션에는 붙여넣을 수 없습니다.").waitFor();
        await t.answer(readCall.number,output("ok\r\n",{owner:false}));
        await t.settle();
        assert.equal(await t.page.getByText("입력할 수 없는 출력 전용 세션에는 붙여넣을 수 없습니다.").count(),0,"pipePaste clears once answered");
        // Cold-Eyes R1: pasting AFTER connect on a pipe session MUST still show pipePaste!
        await t.page.evaluate(() => {
            const screen = document.querySelector(".term-screen");
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","after-connect");
            screen.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        await t.page.getByText("입력할 수 없는 출력 전용 세션에는 붙여넣을 수 없습니다.").waitFor();
    },
    async "Codex .opening scrolls on short viewport without clipping (Step 4 P3A-9)"(t) {
        await t.on("sessionResize",{answer:{}});
        const prompt = ["Trust this folder?","","1. Trust and continue","2. Back"].join("\r\n");
        await t.on("sessionRead",{answer:once(prompt)});
        await t.page.setViewportSize({width:360,height:160});
        await t.surface(shell("codex-short",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        const opening = t.page.locator(".opening");
        await opening.waitFor();
        const metrics = await opening.evaluate(el => {
            const stage = el.closest(".stage").getBoundingClientRect();
            const r = el.getBoundingClientRect();
            return {overflowY:getComputedStyle(el).overflowY,bottom:r.bottom,stageBottom:stage.bottom};
        });
        assert.equal(metrics.overflowY,"auto",".opening must allow vertical scrolling on short panes");
        assert.ok(metrics.bottom <= metrics.stageBottom + 1,"clamped .opening must not overflow .stage bottom");
    },
    async "terminal keeps keys during pending reconnect claim, replaces stale offline note on fatal read, scrolls short .note, and omits aria-live on overlays (Step 4 P4B-2, P4B-3, P4B-6, P4B-7)"(t) {
        // P4B-2: Initial offline read (before first answer) -> reconnect with owner:false while sessionClaim is pending -> keys typed during pending claim buffer & deliver!
        await t.on("sessionRead",{failure:{code:"offline",kind:"outside",text:""}});
        await t.on("sessionClaim",{held:true});
        await begin(t,shell("a"));
        await t.page.getByRole("button",{name:"다시 연결"}).waitFor();
        await t.on("sessionRead",{held:true});
        await t.page.getByRole("button",{name:"다시 연결"}).click();
        await t.answer((await t.open("sessionRead")).number,output("$ ",{owner:false}));
        const claim = await t.open("sessionClaim");
        await field(t).focus();
        await t.page.keyboard.type("z");
        assert.equal(await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).count(),0,"keys typed during pending reconnect claim must not fail as offline");
        await t.answer(claim.number,{lease:2});
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionInput" && c.params.data.includes("z")));
        assert.equal(await t.page.getByText(/다른 창에서 입력/).count(),0,"keys typed during pending reconnect claim must not trigger non-owner note");

        // P4B-3: Fatal not-found sessionRead converts stale offline input note into undelivered warning instead of leaving offline text.
        await t.on("sessionInput",{failure:{code:"offline",kind:"outside",text:""}});
        await t.page.keyboard.type("q");
        await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).waitFor();
        const r3 = await t.open("sessionRead");
        await t.fail(r3.number,{code:"not-found",kind:"state",text:"없음"});
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        assert.equal(await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).count(),0,"fatal read must clear stale offline input note");

        // P4B-6 & P4B-7: Short viewport clamps .note with overflowY:auto and neither .note nor .opening carries aria-live.
        await t.close();
        await t.page.setViewportSize({width:360,height:130});
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{answer:output("$ ",{owner:false})});
        await t.surface(shell("short-note",{refs:{runtime:"codex",environment:"local",cwdRef:"c"}}));
        const note = t.page.locator(".term .note");
        await note.waitFor();
        const info = await t.page.evaluate(() => {
            const n = document.querySelector(".term .note"), o = document.querySelector(".term .opening"), s = document.querySelector(".term .stage");
            return {
                noteLive:n?.getAttribute("aria-live"),
                openingLive:o?.getAttribute("aria-live"),
                overflowY:n ? getComputedStyle(n).overflowY : "",
                noteHeight:n?.getBoundingClientRect().height ?? 0,
                stageHeight:s?.getBoundingClientRect().height ?? 0,
            };
        });
        assert.equal(info.noteLive,null,".note must not set aria-live");
        assert.equal(info.openingLive,null,".opening must not set aria-live");
        assert.equal(info.overflowY,"auto",".note must scroll vertically when clamped");
        assert.ok(info.noteHeight <= info.stageHeight + 1,"clamped .note must fit inside short stage");
    },
    async "terminal typing during held sessionFence shows checking copy instead of offline copy and updates to undelivered on arrived:true (Step 4 P5B-2)"(t) {
        await t.on("sessionRead",{answer:once("$ ")});
        await begin(t,shell("a"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await t.on("sessionInput",{failure:{code:"unconfirmed",kind:"unsure",text:""}});
        await t.on("sessionFence",{held:true});
        await field(t).focus();
        await t.page.keyboard.type("a");
        const fence = await t.open("sessionFence");
        // Type another key while fence is held in unconfirmed state -> must show checking copy, NEVER offline copy!
        await t.page.keyboard.type("b");
        await t.settle();
        await t.page.getByText(/마지막 입력이 전달되었는지 확인하는 중입니다/).waitFor();
        assert.equal(await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).count(),0,"unconfirmed fence must not show offline copy");
        await t.answer(fence.number,{lease:2,arrived:true});
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
    },
    async "exited session offline read shows output-read failure copy without running or output-visible contradictions, then restores on reconnect (Step 4 P6A terminal #1)"(t) {
        await t.on("sessionRead",{failure:{code:"offline",kind:"outside",text:""}});
        await t.surface({...shell("a"),state:"exited"});
        await t.page.getByText(/출력을 읽지 못했습니다\. 다시 연결되면 자동으로 확인하니 기다리세요\./).waitFor();
        const offlineText = await t.page.locator(".term").innerText();
        assert.doesNotMatch(offlineText,/아직 실행 중일 수 있습니다/,"exited offline terminal must not claim program may still be running");
        assert.doesNotMatch(offlineText,/출력은 그대로 볼 수 있습니다/,"exited offline terminal must not claim output is visible while unreadable");
        await t.on("sessionRead",{held:true});
        await t.page.getByRole("button",{name:"다시 연결"}).click();
        await t.answer((await t.open("sessionRead")).number,output("완료 출력\r\n",{exited:true,state:"exited",owner:false}));
        await t.page.getByText(/출력은 그대로 볼 수 있습니다\./).waitFor();
    },
    async "output.gap without picture preserves undelivered note and hide during inherit openTabs claims immediately on return (Step 4 P7A terminal #2 & #4)"(t) {
        // #2: Offline input note -> reconnect sessionRead with gap:true (no picture) preserves undelivered input note!
        await t.on("sessionRead",{answer:once("$ ")});
        await begin(t,shell("a"));
        await t.page.locator(".term-screen:not(.fixed)").waitFor();
        await t.on("sessionInput",{failure:{code:"offline",kind:"outside",text:""}});
        await t.on("sessionRead",{held:true});
        await field(t).focus();
        await t.page.keyboard.type("a");
        await t.page.getByText(/연결이 끊겨 입력을 보내지 않았습니다/).waitFor();
        await t.answer((await t.open("sessionRead")).number,{data:"",cursor:200,end:200,gap:true,missing:{from:0,to:200},owner:true,lease:2,sequence:0,exited:false,state:"running",cols:80,rows:24});
        await t.page.getByText(/마지막 입력이 전달되지 않았습니다/).waitFor();
        assert.equal(await t.page.locator(".term .note").getByText(/보관 한도를 넘어 빠졌습니다/).count(),0,"gap info note must not overwrite undelivered input warning");

        // #4: Hiding while inherit() awaits navigator.locks.query must not burn 4s cooldown or flip answered=true!
        await t.close();
        await t.page.evaluate(() => {
            window.__p7LockCount = 0;
            window.__p7OrigLocks = navigator.locks.query.bind(navigator.locks);
            navigator.locks.query = () => {
                window.__p7LockCount++;
                if (window.__p7LockCount === 1) return new Promise(r => { window.__p7ReleaseLock = r; });
                return Promise.resolve({held:[]});
            };
        });
        await t.on("sessionRead",{answer:once("$ ").replaceAll('"owner":true','"owner":false')});
        await t.on("sessionClaim",{answer:{lease:9}});
        await t.on("sessionInput",{answer:{}});
        await begin(t,shell("b"));
        await t.page.waitForFunction(() => window.__p7LockCount === 1);
        await t.visible(false);
        await t.page.evaluate(() => { window.__p7ReleaseLock({held:[]}); });
        await t.settle();
        assert.equal((await t.calls("sessionClaim")).length,0,"hidden terminal must not send sessionClaim");
        await t.on("sessionRead",{answer:once("").replaceAll('"owner":true','"owner":false')});
        await t.visible(true);
        await t.page.locator(".term-screen:not(.fixed)").waitFor({timeout:2000});
        assert.equal((await t.calls("sessionClaim")).length,1,"returning immediately must claim without 4s cooldown");
        await t.page.evaluate(() => { if (window.__p7OrigLocks) navigator.locks.query = window.__p7OrigLocks; });
    },
    async "watchPaste clears on ownership restore or terminal exit while fresh paste on exited terminal still shows guidance (Pass 9 terminal #2)"(t) {
        const paste = () => t.page.evaluate(() => {
            const screen = document.querySelector(".term-screen");
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain","echo hi");
            screen.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
        });
        await t.on("sessionClaim",{failure:{code:"not-owner"}});
        await t.on("sessionRead",{held:true});
        await begin(t,shell("a"));
        const r1 = await t.open("sessionRead");
        await t.answer(r1.number,output("$ ",{owner:false}));
        const watchMsg = t.page.getByText(/이 창에서 입력하는 세션에만 붙여넣을 수 있습니다/);
        await t.page.getByRole("button",{name:"여기서 입력하기"}).waitFor();
        // Drain any read that started before inherit()'s revoke settled so the next read carries the fresh input.mark():
        const rOverlap = await t.open("sessionRead");
        await t.answer(rOverlap.number,output("",{owner:false,cursor:2,end:2}));
        const r2 = await t.open("sessionRead");
        await paste();
        await watchMsg.waitFor();
        // (a) sessionRead restores owner: true -> stale watchPaste must clear immediately!
        await t.answer(r2.number,output("",{owner:true,cursor:2,end:2}));
        await watchMsg.waitFor({state:"detached"});
        // (b) lose ownership again, trigger watchPaste, then terminal exits -> stale watchPaste must clear!
        const r3 = await t.open("sessionRead");
        await t.answer(r3.number,output("",{owner:false,cursor:2,end:2}));
        await t.page.getByRole("button",{name:"여기서 입력하기"}).waitFor();
        await paste();
        await watchMsg.waitFor();
        const r4 = await t.open("sessionRead");
        await t.answer(r4.number,output("",{owner:false,cursor:2,end:2,exited:true,state:"exited"}));
        await watchMsg.waitFor({state:"detached"});
        // (c) fresh paste on already-exited terminal must STILL show watchPaste guidance!
        await paste();
        await watchMsg.waitFor();
    },
    async "Pass 10 terminal: transient unknown/lost recovers to running while exited stays final, and narrow bar wraps .next actions (Pass 10 terminal #1 & #2)"(t) {
        await t.page.setViewportSize({width:260,height:520});
        await t.on("sessionRead",{held:true});
        await begin(t,shell("a"));
        const r1 = await t.open("sessionRead");
        await t.answer(r1.number,output("$ ",{owner:true}));
        await t.page.locator(".term-screen:not(.fixed)").waitFor({timeout:2000});

        // terminal #2: narrow 260px .term .bar>.next wraps multiple actions cleanly without horizontal overflow:
        const barCheck = await t.page.locator(".term .bar").evaluate(bar => {
            const next = document.createElement("div");
            next.className = "next";
            for (const label of ["작업 메뉴","터미널 열기","다시 시작","닫기"]) {
                const b = document.createElement("button");
                b.textContent = label;
                next.append(b);
            }
            bar.append(next);
            const res = {wrap:getComputedStyle(next).flexWrap,overflow:bar.scrollWidth > bar.clientWidth + 1};
            next.remove();
            return res;
        });
        assert.equal(barCheck.wrap,"wrap",".term .bar>.next must allow flex-wrap on narrow panels");
        assert.equal(barCheck.overflow,false,".term .bar must not overflow horizontally at 260px");

        // terminal #1: transient "unknown" in session list recovers back to writable "running" when sessionRead confirms !exited!
        await t.page.setViewportSize({width:800,height:600});
        await t.state({sessions:[{...shell("a"),state:"unknown"}]});
        await t.changed();
        await t.settle();
        const r2 = await t.open("sessionRead");
        await t.answer(r2.number,output("ok\r\n",{owner:true,cursor:2,end:6,exited:false,state:"running"}));
        await t.page.locator(".term-screen:not(.fixed)").waitFor({timeout:2000});
        await t.on("sessionInput",{answer:{}});
        await field(t).focus();
        await t.page.keyboard.type("z");
        await t.page.waitForFunction(() => globalThis.t.calls.some(c => c.action === "sessionInput" && c.params.data === "z"));

        // Once drained (exited: true), store claiming "running" must NOT unlock the exited terminal!
        const r3 = await t.open("sessionRead");
        await t.answer(r3.number,output("",{owner:false,cursor:6,end:6,exited:true,state:"exited"}));
        await t.page.locator(".term-screen.fixed").waitFor({timeout:2000});
        await t.state({sessions:[{...shell("a"),state:"running"}]});
        await t.changed();
        await t.settle();
        assert.equal(await t.page.locator(".term-screen.fixed").count(),1,"drained exited terminal must remain read-only even if store reports running");
    },
};
