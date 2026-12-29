// A signed-in browser from the settings to the card in a conversation: added, signed in to, lent, tapped in after a yes, given back,
// and gone after the server was killed. Real server, page and Chrome, and a shop of its own. The CLI is a stand-in. Linux; starts Xvfb if there is no screen.
//   PW=<playwright-core> BIN=<chromium> node scripts/real-tests/borrow-page.mjs [screenshot folder]
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { sandbox, terminals, until } from "./messages-support.mjs";

const {chromium} = createRequire(import.meta.url)(process.env.PW ?? "playwright-core");
/** The window for signing in needs a screen. */
const screen = process.env.DISPLAY ? undefined : spawn("Xvfb",["-displayfd","3","-screen","0","1280x900x24"],{stdio:["ignore","ignore","ignore","pipe"]});
if (screen) process.env.DISPLAY = ":" + String((await once(screen.stdio[3],"data"))[0]).trim();
let orders = 0, cookies = [];
const page = who => `<!doctype html><meta charset=utf-8><title>동네 가게</title><style>body{font:16px sans-serif;margin:0;color:#222}header{padding:18px 32px;background:#1d4f91;color:#fff;display:flex;justify-content:space-between}main{padding:32px;max-width:720px}td,th{padding:12px;border-bottom:1px solid #ddd;text-align:left}button{padding:8px 14px}input{padding:8px;width:280px}form{margin-top:24px;display:flex;gap:8px}</style>
<header><b>동네 가게</b><span>${who}</span></header><main><h1>주문 내역</h1><table><tr><th>날짜<th>상품<th>금액<th></tr><tr><td>12월 27일<td>원두 1kg<td>24,000원<td><button>주문 취소</button></tr></table>
<form method=post action=/note><input name=note aria-label="배송 메모"><button>메모 저장</button></form></main>`;
const shop = createServer((req,res) => {
    cookies.push(req.headers.cookie ?? "");
    if (req.method === "POST") orders++;
    res.setHeader("Content-Type","text/html; charset=utf-8");
    if (!req.headers.cookie) res.setHeader("Set-Cookie","who=kim; HttpOnly");
    res.end(page(req.headers.cookie ? "홍길동 님" : "방금 로그인"));
});
await new Promise(done => shop.listen(0,"127.0.0.1",done));
const site = "http://127.0.0.1:" + shop.address().port;
const pass = name => console.log("PASS " + name);
await sandbox(async ({serve,home,env}) => {
    const chrome = join(home,"bin/google-chrome");
    const works = `#!/bin/sh\nexec ${process.env.BIN} ${process.getuid() === 0 ? "--no-sandbox " : ""}"$@"\n`;
    writeFileSync(chrome,works);
    chmodSync(chrome,0o755);
    env.DISPLAY = process.env.DISPLAY;
    let server = await serve();
    const current = () => server, project = (await server.api("projectList")).projects[0].id, held = () => execFileSync("ps",["-eo","args"],{encoding:"utf8"}).split("\n").filter(l => l.includes(join(home,".ccc/server/borrow")) && !l.includes("--type=")).length;
    const browser = await chromium.launch({executablePath:process.env.BIN,headless:true});
    try {
        const ui = await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:Number(process.env.SCALE ?? 1)}), errors = [];
        ui.setDefaultTimeout(8000);
        /** The picture is drawn, not only asked for, and the buttons are seen without scrolling. */
        const seenPicture = async () => {
            await ui.waitForFunction(() => document.querySelector(".borrow-shot img")?.naturalWidth > 0);
            await ui.waitForTimeout(300);
            const {y,height} = await ui.getByRole("button",{name:"허락",exact:true}).boundingBox(), strip = await ui.locator(".talk-above").boundingBox();
            assert.ok(y + height <= strip.y + strip.height,"the buttons are in sight");
        };
        ui.on("pageerror",e => errors.push(e.message));
        const shot = async name => { if (process.argv[2]) await ui.screenshot({path:join(process.argv[2],name + ".png")}); };
        const settings = async () => { await ui.locator("#settings").click(); await ui.getByText("빌려줄 기기",{exact:true}).first().click(); };
        await ui.goto(server.url);
        await settings();
        await ui.getByText("아직 브라우저가 없습니다").waitFor();
        await shot("1-empty");
        await ui.getByRole("button",{name:"브라우저 추가"}).click();
        await ui.getByLabel("테스트할 사이트 주소").fill("그냥 글");
        await ui.getByRole("button",{name:"로그인 창 열기"}).click();
        await ui.getByRole("dialog").getByText("웹사이트 주소를 쓰세요").waitFor();
        await ui.getByLabel("테스트할 사이트 주소").fill(site);
        // One that the system does not let start, such as an unpacked Chromium.
        writeFileSync(chrome,"#!/bin/sh\nexit 1\n");
        await ui.getByRole("button",{name:"로그인 창 열기"}).click();
        await ui.getByRole("dialog").getByText("브라우저가 켜지지 못했습니다").waitFor();
        await shot("2b-not-started");
        writeFileSync(chrome,works);
        await shot("2-add");
        await ui.getByRole("button",{name:"로그인 창 열기"}).click();
        await ui.getByRole("button",{name:"로그인 마침"}).waitFor();
        await until(() => cookies.length,"the window that opens the shop");
        await shot("3-signing-in");
        await ui.getByRole("button",{name:"로그인 마침"}).click();
        await ui.getByText("빌려줄 수 있음").waitFor();
        assert.equal(held(),0);
        await shot("4-ready");
        pass("a browser is added, signed in to and closed");

        const all = terminals(current,project), one = await all.open("claude"), two = await all.open("codex");
        await ui.goto(server.url + "#p/" + project + "/" + one.id);
        await ui.reload();
        const first = one.tool("device_borrow",{device:"browser",address:site + "/orders",reason:"로그인한 상태에서 주문 목록이 잘 나오는지 보려고 합니다."});
        await shot("5-terminal");
        await ui.waitForTimeout(1500);
        await shot("5b-terminal");
        assert.equal((await two.tool("device_borrow",{device:"browser",address:site,reason:"나도"})).state,"in use");
        pass("a second session gets nothing while the first waits");
        const talk = ui.getByRole("button",{name:"대화로 보기"});
        if (await talk.isVisible()) await talk.click();
        await ui.getByRole("button",{name:"이번만 빌려주기"}).waitFor();
        assert.equal((await server.api("sessionList",{project})).sessions.find(s => s.id === one.id).activity?.state,"waiting","the session waits for the user");
        await shot("6-lend");
        cookies = [];
        await ui.getByRole("button",{name:"이번만 빌려주기"}).click();
        const seen = await first;
        assert.equal(seen.state,"open",JSON.stringify(seen));
        assert.ok(seen.text.includes("홍길동 님"),"the sign-in is still there");
        assert.ok(cookies.every(c => c === "who=kim"));
        assert.ok(!JSON.stringify(seen).includes("who=kim"));
        await ui.getByText("브라우저를 AI에게 빌려준 상태입니다.").waitFor();
        // The same beside the main conversation, for which this session stands in here.
        const isMain = route => route.request().method() === "POST" && (route.request().url() + route.request().postData()).includes("threadRead");
        await ui.route("**/*",async route => { if (!isMain(route)) return route.fallback(); const answer = await route.fetch(); await route.fulfill({response:answer,json:{...await answer.json(),main:{session:one.id,tool:"claude",runs:true}}}); });
        await ui.goto(server.url + "#p/" + project);
        await ui.locator(".thread-main .borrow-lent").getByText("브라우저를 AI에게 빌려준 상태입니다.").waitFor();
        await shot("6b-main");
        await ui.unrouteAll({behavior:"wait"});
        await ui.goto(server.url + "#p/" + project + "/" + one.id);
        const ref = name => new RegExp('"' + name + '"[^\\n]*\\[ref=(\\w+)\\]').exec(seen.text)[1];
        const act = one.tool("borrowed_act",{reason:"메모가 저장되는지 확인합니다.",steps:[{do:"type",ref:ref("배송 메모"),text:"문 앞에 놓아 주세요"},{do:"tap",ref:ref("메모 저장")}]});
        await ui.locator(".borrow-shot img[src]").waitFor();
        await seenPicture();
        await shot("7-act");
        assert.equal(orders,0);
        await ui.getByRole("button",{name:"허락",exact:true}).click();
        assert.deepEqual([(await act).state,orders],["done",1]);
        const no = one.tool("borrowed_act",{reason:"주문이 취소되는지 확인합니다.",steps:[{do:"tap",ref:ref("주문 취소")}]}).catch(e => ({state:e.message}));
        const refused = await no;
        assert.equal(refused.state,"refused","the page is a new one");
        pass("it types and taps after a yes only");
        const again = await one.tool("borrowed_see",{}), cancel = new RegExp('"주문 취소"[^\\n]*\\[ref=(\\w+)\\]').exec(again.text)[1];
        const tap = one.tool("borrowed_act",{reason:"주문이 취소되는지 확인합니다.",steps:[{do:"tap",ref:cancel}]});
        await ui.getByText("‘주문 취소’ 누르기").waitFor();
        await ui.locator(".borrow-shot img[src]").waitFor();
        await seenPicture();
        await shot("8-one");
        await ui.getByRole("button",{name:"거절"}).click();
        assert.equal((await tap).state,"refused");
        await settings();
        await ui.getByRole("button",{name:"돌려받기"}).waitFor();
        await shot("9-lent");
        assert.equal(held(),1);

        await server.end("SIGKILL");
        await until(() => held() === 0,"the browser ends with a server that was killed");
        server = await serve();
        assert.equal((await one.tool("borrowed_see",{})).state,"refused");
        assert.match(await one.line("!take"),/CCC was restarted, so you do not have/);
        assert.equal((await server.api("borrowList")).browsers[0].holder,undefined);
        pass("a killed server leaves no browser behind and tells the session");
        const {browsers:[{id}]} = await server.api("borrowList");
        await server.api("borrowRemove",{browser:id});
        assert.equal(existsSync(join(home,".ccc/server/borrow/browsers",id)),false);
        assert.deepEqual(errors,[]);
        pass("a removed browser leaves nothing on the disk");
    } finally { await browser.close(); }
});
shop.closeAllConnections(); shop.close(); screen?.kill();
