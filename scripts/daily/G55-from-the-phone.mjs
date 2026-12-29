// G55: somebody away from the desk looks at CCC from a phone: who waits, a long answer, a question, a permission, new work with a photo, stopping what goes wrong,
// the changed files and Ctrl+C in a terminal. The phone is turned, its keyboard takes half of the height, its network is slow, and it is put aside until its
// connections are dead. DAILY_WEB=webkit does the same with an iPhone. CCC listens only on this computer, so the phone gets here through a line that the task holds.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { delay, task, until, web, windows } from "./kit.mjs";
import { png, sizeOf } from "./clipboard.mjs";
import { compose } from "./hands.mjs";
const { pickFrom } = createRequire(import.meta.url)("../real-tests/pick.cjs");

const code = "// 할인은 한 번만\nexport const total = (items, 할인 = 0) => items.reduce((sum, item) => sum + item.price * item.count, 0) - 할인; // 휴대폰보다 훨씬 긴 줄입니다\n\n\tif (a < b) return \"<b>\";";
const columns = ["상품","정가","할인가","재고","공급처","까닭"], row = n => ["겨울 신발 " + n,"129,000원","99,000원",String(n),"서울특별시 성동구 창고","계절이 끝나서"];
const long = "## 할인 정리\n\n" + Array.from({length:12},(_,i) => `${i + 1}. 장바구니의 합계는 \`total(items)\`가 냅니다. 할인은 마지막에 한 번만 뺍니다.`).join("\n") + "\n\n| " + columns.join(" | ") + " |\n|" + "---|".repeat(columns.length) + "\n"
    + [1,2,3].map(n => "| " + row(n).join(" | ") + " |").join("\n") + "\n\n```js\n" + code + "\n```\n\n끝입니다.";
const slow = Array.from({length:120},(_,i) => i + 1 + "번째 줄입니다.").join("\n\n");
let menu = "";
const claude = ({text,results,use}) => {
    if (results.length) return undefined;
    if (text.includes("길게 정리")) return long;
    if (text.includes("천천히")) return [{type:"text",text:slow,slow:true}];
    if (text.includes("메뉴를 써")) return [use("Write",{file_path:menu,content:"김밥 3,000원\n라면 4,000원\n"})];
    return undefined;
};

/** The network between the phone and the server. `away`: nothing gets through, and what was open stays dead for good, as with a phone that changed from Wi-Fi to the
 *  mobile network: nobody tells the browser. `slow`: every piece needs so many ms, and so many bytes go in one ms. */
async function line(port) {
    const net = {away:false,slow:0,bytes:Infinity,open:new Set()}, dead = new Set(), own = [`GET http://127.0.0.1:${port}/`,`POST http://127.0.0.1:${port}/`];
    const server = createServer(phone => {
        const there = connect(port,"127.0.0.1"), pair = {phone,there};
        net.open.add(pair);
        if (net.away) dead.add(pair);
        for (const [from,to] of [[phone,there],[there,phone]]) {
            let free = 0, last = Promise.resolve();
            const later = work => { const at = Math.max(Date.now() + net.slow,free); last = last.then(() => delay(Math.max(0,at - Date.now()))).then(() => { if (!dead.has(pair)) work(); }); };
            from.on("data",data => {
                if (dead.has(pair)) return;
                free = Math.max(Date.now() + net.slow,free) + data.length / net.bytes;
                // Safari asks a proxy with the whole address.
                const asks = from === phone && own.find(o => data.subarray(0,o.length).toString() === o);
                later(() => to.write(asks ? Buffer.concat([Buffer.from(asks.split("http")[0] + "/"),data.subarray(asks.length)]) : data));
            });
            from.on("end",() => later(() => to.end())).on("error",() => undefined).on("close",() => { if (dead.has(pair)) return; later(() => to.destroy()); });
        }
    });
    await new Promise(done => server.listen(0,"127.0.0.1",done));
    return Object.assign(net,{port:server.address().port,
        leave() { net.away = true; for (const pair of net.open) dead.add(pair); }, back() { net.away = false; },
        close() { server.close(); for (const {phone,there} of net.open) { phone.destroy(); there.destroy(); } }});
}

/** What a finger cannot reach or hit. */
const missed = () => {
    const found = document.documentElement.scrollWidth > innerWidth ? ["the page is " + document.documentElement.scrollWidth + " px wide"] : [];
    const top = document.querySelector("dialog[open]") ?? (document.body.classList.contains("menu") ? document.querySelector("body>aside") : document.body);
    for (const e of top.querySelectorAll("button,a[href],input,textarea,summary")) {
        if (!e.checkVisibility({visibilityProperty:true,opacityProperty:true})) continue;
        const r = e.getBoundingClientRect(), name = (e.ariaLabel || e.innerText || e.dataset.tip || e.outerHTML).replace(/\s+/g," ").slice(0,60);
        if (r.width && r.bottom > 0 && r.top < innerHeight && (r.left < -1 || r.right > innerWidth + 1)) found.push(name + " is beyond the edge");
    }
    return found;
};

const iphone = web === "webkit", size = iphone ? {width:390,height:664} : {width:412,height:780}, across = iphone ? {width:750,height:340} : {width:870,height:340}, half = {width:size.width,height:Math.round(size.height / 2)};
await task("G55","휴대폰으로 들여다보기",async t => {
    t.env.DOCKER_HOST = "tcp://127.0.0.1:9";
    const name = "가게 shop", project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n","메뉴.txt":"김밥\n"}}), photo = join(t.home,"IMG_0412.png");
    t.settleClaude(project); menu = join(project,"메뉴.txt"); writeFileSync(photo,png(900,1200));
    const server = await t.serve(project), net = await line(Number(new URL(server.url).port)); t.after(() => net.close());
    const said = text => t.said.claude.filter(s => s.text === text).length;
    await t.step("at the desk three pieces of work are given",async () => {
        const desk = await (await t.browser({other:true,engine:web})).open(server.url), field = desk.locator(".term").getByLabel("세션에 할 말");
        for (const [words,seen] of [["길게 정리해 줘","끝입니다."],["명령 하나 실행해 줘","touch made-by-claude"],["하나 골라 줘","운영 서버"]]) {
            await t.session(desk,name,"claude"); await field.waitFor(); await field.click(); await desk.keyboard.insertText(words); await desk.keyboard.press("Enter");
            await desk.getByRole("log",{name:"대화"}).getByText(seen).last().waitFor();
        }
    });
    const {context,open} = await t.browser({...size,phone:true,other:true,engine:web,...iphone ? {proxy:{server:"http://127.0.0.1:" + net.port,bypass:"<-loopback>"}} : {args:[`--host-resolver-rules=MAP 127.0.0.1:${new URL(server.url).port} 127.0.0.1:${net.port}`]}});
    const page = await open(server.url), l = s => page.locator(s).locator("visible=true"), field = page.getByLabel("세션에 할 말").locator("visible=true"), log = page.getByRole("log",{name:"대화"}).locator("visible=true"), stop = page.getByRole("button",{name:"멈추기"}).locator("visible=true");
    let shots = 0;
    const shot = async what => { await delay(400); await t.picture(page,web + "-" + String(++shots).padStart(2,"0") + "-" + what); const bad = await page.evaluate(missed); assert.deepEqual(bad,[],what); };
    const turned = async (to, what) => { await page.setViewportSize(to); await shot(what); };
    const side = async () => { if (!await page.evaluate(() => document.body.classList.contains("menu"))) await page.getByRole("button",{name:"사이드바",exact:true}).tap(); }, home = async () => { await side(); await l("[data-key='v:home']").tap(); };
    const say = async text => { await field.tap(); await page.setViewportSize(half); await page.keyboard.insertText(text); await page.getByRole("button",{name:"보내기"}).locator("visible=true").tap(); await page.setViewportSize(size); };
    const hide = is => page.evaluate(v => { Object.defineProperty(document,"hidden",{configurable:true,get:() => v}); document.dispatchEvent(new Event("visibilitychange")); },is);
    const cdp = iphone ? undefined : await context.newCDPSession(page);
    /** Another app is in front. The phone stops the page a moment later, and the network that it had is gone. */
    const aside = async ms => { await hide(true); await cdp?.send("Page.setWebLifecycleState",{state:"frozen"}); net.leave(); await delay(ms); net.back(); await cdp?.send("Page.setWebLifecycleState",{state:"active"}); await hide(false); return Date.now(); };

    await t.also("the first look, and who waits",async () => { await shot("first"); await home(); await l(".home-job").first().waitFor(); await shot("home"); await turned(across,"home-across"); await page.setViewportSize(size); await side(); await shot("menu"); await page.keyboard.press("Escape"); });
    await t.also("a permission is given",async () => {
        await l(".home-job").filter({hasText:"명령"}).first().tap(); const yes = log.getByRole("button",{name:"허락",exact:true}); await yes.waitFor(); await shot("permission"); await turned(across,"permission-across"); await page.setViewportSize(size);
        await yes.tap(); await until(() => existsSync(join(project,"made-by-claude")),"the file of the command",10000);
    });
    await t.also("a question is answered with own words while the keyboard is open",async () => {
        await home(); await l(".home-job").filter({hasText:"골라"}).first().tap(); const own = log.getByPlaceholder("직접 쓰기"); await own.waitFor(); await shot("question");
        await own.tap(); await page.setViewportSize(half); await compose(page,[["ㅈ","저"],["ㄴ","녀","녁"],["ㅇ","에"]]); await shot("question-keyboard");
        await log.getByRole("button",{name:"답하기",exact:true}).tap(); await page.setViewportSize(size); await log.getByText(/결과를 받았습니다/).waitFor(); await shot("answered");
    });
    await t.also("the long answer is read, its table and code to their right end, also with the phone turned",async () => {
        await side(); await l(".tree .project").first().tap(); await l("[data-action=threads]").tap(); await shot("threads"); await l(".thread-row").filter({hasText:"길게"}).locator(".thread-main-button").tap(); await log.getByText("끝입니다.").waitFor(); await shot("long");
        for (const [what,part] of [["table",log.locator(".talk-table").last()],["code",log.locator(".talk-answer pre").last()]]) {
            await part.scrollIntoViewIfNeeded(); const at = await part.evaluate(e => { let s = e; while (s && s.scrollWidth <= s.clientWidth) s = s.parentElement; if (!s) return e.getBoundingClientRect().right <= innerWidth; s.scrollLeft = 9999; return s.scrollLeft > 0; }); assert.ok(at,"the right end of the " + what); await shot(what);
        }
        await turned(across,"long-across"); await page.setViewportSize(size); await shot("long-back");
    });
    let talk;
    await t.step("another piece of work is started, with a photo",async () => {
        await side(); await l(".tree .project").first().tap(); await shot("project"); await l("[data-action=thread-list]").tap(); await l("[data-action=new-session]").first().tap(); await l('dialog[open] label:has(input[value="claude"])').tap(); await delay(800); await page.locator("dialog[open] .further summary").tap(); await pickFrom(page.locator("dialog[open] .ui-select[name=environment]"),"local"); await shot("new");
        await page.locator("dialog[open] button[type=submit]").tap(); await page.locator("dialog[open]").waitFor({state:"detached"}); await field.waitFor(); talk = await page.evaluate(() => location.hash);
        const from = t.pictures.claude.length, chooser = page.waitForEvent("filechooser"); await page.getByRole("button",{name:"파일 첨부"}).locator("visible=true").tap(); await (await chooser).setFiles(photo); await l(".talk-file").first().waitFor(); await shot("photo");
        await until(async () => !await l(".talk-files").getByText("전달하는 중").count(),"the photo is there",10000); await say("이 사진을 봐 줘"); await until(() => t.pictures.claude.length > from,"Claude sees the photo",15000); assert.equal(sizeOf(t.pictures.claude.at(-1)),"900x1200"); await stop.waitFor({state:"hidden"}); await shot("photo-sent");
    });
    await t.also("what goes wrong is stopped",async () => { await say("천천히 말해 줘"); await until(() => said("천천히 말해 줘"),"the work",10000); await stop.waitFor(); await delay(3000); await shot("runs"); await stop.tap(); await log.getByText("멈췄습니다").waitFor({timeout:10000}); await shot("stopped"); });
    await t.also("a file is changed, and the change is looked at",async () => {
        await say("메뉴를 써 줘"); const yes = log.getByRole("button",{name:"허락",exact:true}); await yes.waitFor(); await shot("write"); await yes.tap(); await until(() => readFileSync(menu,"utf8").includes("라면"),"the change",10000);
        await l("[data-tool=git]").tap(); await shot("git"); await page.getByText(/작업 중인 변경 \d개/).locator("visible=true").tap(); await shot("git-files"); await page.getByText("메뉴.txt").locator("visible=true").first().tap(); await page.getByText("라면 4,000원").locator("visible=true").first().waitFor({timeout:10000}); await shot("git-difference"); await turned(across,"git-across"); await page.setViewportSize(size);
        await l(".dv-default-tab").filter({hasText:"대화"}).first().tap(); await field.waitFor(); await shot("talk-again");
    });
    await t.also("the phone is put aside in the middle of an answer, and comes back with a dead connection",async () => {
        await say("오래 걸리는 일"); await until(() => said("오래 걸리는 일") === 1,"the work",10000); await field.tap(); await page.keyboard.insertText("쓰다 만 말");
        const from = await aside(60000); await shot("back"); await log.getByText("답: 오래 걸리는 일",{exact:true}).waitFor({timeout:30000}); t.note("the answer was there after " + (Date.now() - from) + " ms"); await shot("back-later"); assert.equal(await field.inputValue(),"쓰다 만 말"); await field.fill("");
        await say("돌아왔어"); const sent = Date.now(); await log.getByText("답: 돌아왔어",{exact:true}).waitFor({timeout:30000}); t.note("answered after " + (Date.now() - sent) + " ms"); assert.equal(said("돌아왔어"),1);
    });
    await t.also("words are sent at once after coming back",async () => {
        await aside(30000); await say("바로 보낸 말"); const sent = Date.now(); await delay(1000); await shot("at-once"); const again = log.getByRole("button",{name:"다시 보내기",exact:true}), answer = log.getByText("답: 바로 보낸 말",{exact:true});
        // The first look for the server can go into a dead connection. Then the page says that nothing was sent, and what to press.
        await again.or(answer).first().waitFor({timeout:10000}); if (await again.isVisible()) { t.note("the words had to be sent again"); assert.equal(said("바로 보낸 말"),0); await shot("not-sent"); await again.tap(); } await answer.waitFor({timeout:10000}); t.note("answered after " + (Date.now() - sent) + " ms"); await delay(1500); await shot("at-once-later"); assert.equal(said("바로 보낸 말"),1); assert.equal(await log.getByText("바로 보낸 말",{exact:true}).count(),1);
    });
    await t.also("a terminal, and Ctrl+C in it",async () => {
        await l("[data-tool=terminal]").tap(); await page.getByRole("button",{name:"새 터미널"}).locator("visible=true").tap(); const where = '[data-panel="terminal"]', screen = page.locator(where + " .xterm-screen"); await screen.tap(); await page.setViewportSize(half); await delay(1000); await shot("terminal");
        await page.keyboard.type(windows ? "ping -t 127.0.0.1\r" : "sleep 100\r"); await delay(1000); await page.keyboard.press("Control+c"); await delay(500); await page.keyboard.type(windows ? "echo %OS%px\r" : "echo $((40+2))px\r"); await t.sees(page,windows ? "Windows_NTpx" : "42px",where,10000); await shot("terminal-stopped");
        await turned({width:across.width,height:170},"terminal-across-keyboard"); await turned(across,"terminal-across"); await page.setViewportSize(size); await shot("terminal-size");
        const from = await aside(30000); await screen.tap(); await page.keyboard.type("echo $((40+3))px\r".replace("$((40+3))",windows ? "back%OS%" : "$((40+3))")); await t.sees(page,windows ? "backWindows_NTpx" : "43px",where,40000); t.note("the terminal answered after " + (Date.now() - from) + " ms"); await shot("terminal-back");
    });
    await t.also("on a slow network the page opens, and a word is answered",async () => {
        net.slow = 400; net.bytes = 50; const from = Date.now(); const other = await context.newPage(); t.watch(other); other.goto(server.url + talk,{timeout:60000}).catch(() => undefined); await delay(3000); await t.picture(other,web + "-slow-3s"); await other.getByLabel("세션에 할 말").locator("visible=true").waitFor({timeout:60000}); t.note("slow: open after " + (Date.now() - from) + " ms"); await t.picture(other,web + "-slow-open");
        const f = other.getByLabel("세션에 할 말").locator("visible=true"); await f.tap(); await other.keyboard.insertText("느린 말"); await other.getByRole("button",{name:"보내기"}).locator("visible=true").tap(); const sent = Date.now(); await delay(500); await t.picture(other,web + "-slow-sent"); await other.getByRole("log",{name:"대화"}).locator("visible=true").getByText("답: 느린 말",{exact:true}).waitFor({timeout:40000}); t.note("slow: answered after " + (Date.now() - sent) + " ms"); await t.picture(other,web + "-slow-answer"); net.slow = 0; net.bytes = Infinity; await other.close();
    });
    await t.step("the server ends with Ctrl+C",() => server.stop());
},{claude});
