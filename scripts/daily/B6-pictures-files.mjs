// B6: pictures and files given to Claude and Codex, in the conversation and in the terminal view.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { delay, task, until } from "./kit.mjs";

/** A plain picture. Its size tells the model which one it got. */
function png(width, height, color) {
    const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type),data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out,4); out.writeUInt32BE(crc32(body),body.length + 4); return out; };
    const head = Buffer.alloc(13), row = Buffer.concat([Buffer.alloc(1),...Array(width).fill(Buffer.from(color))]);
    head.writeUInt32BE(width); head.writeUInt32BE(height,4); head.set([8,2],8);
    return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n","latin1"),chunk("IHDR",head),chunk("IDAT",deflateSync(Buffer.concat(Array(height).fill(row)))),chunk("IEND",Buffer.alloc(0))]);
}
/** "300x160" of a PNG, otherwise its type. */
const sizeOf = ({type, data}) => data.subarray(1,4).toString("latin1") === "PNG" ? data.readUInt32BE(16) + "x" + data.readUInt32BE(20) : type;
const pdf = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";

await task("B6","그림과 파일 붙여넣기",async t => {
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n"}}), given = join(t.home,"내 파일");
    t.settleClaude(project);
    t.settleCodex(project);
    mkdirSync(given);
    const file = (name, content) => { writeFileSync(join(given,name),content); return join(given,name); };
    const red = file("빨간 화면.png",png(300,160,[220,40,40])), blue = file("파란 화면.png",png(280,150,[40,60,220])), green = file("초록.png",png(260,140,[40,170,80]));
    const orders = file("7월 주문 내역 (최종).csv","이름,수량\n사과,3\n"), paper = file("요구 사항.pdf",pdf), large = file("긴 영상.mp4",Buffer.alloc(31 * 1024 * 1024));
    let server = await t.step("ccc agent serve shows an address",() => t.serve(project));
    const {open} = await t.browser(), page = await open(server.url);
    const log = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), chips = page.locator(".talk-files .talk-file"), send = page.getByRole("button",{name:"보내기",exact:true});
    // A photo as a phone makes it: 12 megapixels with fine detail.
    const photo = file("IMG_2041.jpg",Buffer.from(await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement("canvas"),{width:4032,height:3024}), context = canvas.getContext("2d"), tile = context.createImageData(512,512);
        for (let i = 0; i < tile.data.length; i++) tile.data[i] = i % 4 === 3 ? 255 : 90 + Math.random() * 60 + i / 12000;
        const small = Object.assign(document.createElement("canvas"),{width:512,height:512});
        small.getContext("2d").putImageData(tile,0,0);
        context.fillStyle = context.createPattern(small,"repeat");
        context.fillRect(0,0,4032,3024);
        const bytes = new Uint8Array(await (await new Promise(done => canvas.toBlob(done,"image/jpeg",.92))).arrayBuffer());
        let text = "";
        for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i,i + 32768));
        return btoa(text);
    }),"base64"));
    console.log("photo " + (readFileSync(photo).length / 1e6).toFixed(1) + " MB");

    /** A picture lies in the clipboard, as after a screenshot. */
    const capture = path => page.evaluate(data => navigator.clipboard.write([new ClipboardItem({"image/png":new Blob([Uint8Array.from(atob(data),c => c.charCodeAt(0))],{type:"image/png"})})]),readFileSync(path).toString("base64"));
    /** Files from the file manager are let go over a place of the page. This is the browser's own drop, with what it does by itself. */
    const drop = async (target, ...files) => {
        const box = await target.boundingBox(), cdp = await page.context().newCDPSession(page), at = {x:box.x + box.width / 2,y:box.y + box.height / 2,data:{items:[],files,dragOperationsMask:1}};
        for (const type of ["dragEnter","dragOver","drop"]) await cdp.send("Input.dispatchDragEvent",{type,...at});
        await cdp.detach();
    };
    const choose = async (...files) => { const asked = page.waitForEvent("filechooser"); await page.getByRole("button",{name:"파일 첨부"}).click(); await (await asked).setFiles(files); };
    const arrived = count => until(async () => await chips.count() === count && !await page.locator(".talk-files").getByText("전달하는 중").count(),count + " files are there");
    const visible = image => image.evaluate(e => e.complete && e.naturalWidth > 0 && e.getBoundingClientRect().width >= 24);

    for (const tool of ["claude","codex"]) {
        const name = text => tool + ": " + text;
        const texts = () => t.said[tool].map(s => typeof s === "string" ? s : s.text), pictures = () => t.pictures[tool].map(sizeOf);
        /** Sends, and checks that the model was told of exactly these files, and that they are the ones of the user. */
        const gives = async (words, files) => {
            const before = texts().length;
            if (words) { await field.click(); await page.keyboard.insertText(words); }
            await page.keyboard.press("Enter");
            const text = await until(() => texts().slice(before).find(s => s.includes("Attached files:")),"the model hears of the files");
            const paths = [...text.matchAll(/^- (.*)$/gm)].map(m => m[1]);
            assert.equal(paths.length,files.length,text);
            for (const [i,path] of paths.entries()) assert.deepEqual(readFileSync(path),readFileSync(files[i]),path);
            if (words) assert.ok(text.includes(words));
            await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the answer");
            assert.equal(await chips.count(),0);
            return paths;
        };
        const sawPicture = (from, size) => until(() => pictures().slice(from).includes(size),"the model sees the picture " + size + ", it saw " + pictures().slice(from));

        await t.step(name("a new session is ready for words"),async () => { await t.session(page,"가게 shop",tool); await field.waitFor(); });
        const id = page.url().split("/").at(-1);
        await t.also(name("a screenshot is pasted with the paste key and reaches the model"),async () => {
            await capture(red);
            await field.click();
            await page.keyboard.press("ControlOrMeta+v");
            await arrived(1);
            assert.ok(await visible(chips.locator("img")));
            await t.picture(page,tool + "-pasted");
            const from = pictures().length, before = texts().length;
            await page.keyboard.insertText("이 그림 봐 줘");
            await page.keyboard.press("Enter");
            await until(() => texts().slice(before).some(s => s.includes("이 그림 봐 줘") && s.includes(".png")),"the words with the picture");
            await sawPicture(from,"300x160");
            await until(() => visible(log.locator(".talk-picture img").first()),"the picture in the conversation");
            await until(async () => !await page.getByRole("button",{name:"멈추기"}).isVisible(),"the end of the answer");
            await t.picture(page,tool + "-sent");
        });
        await t.also(name("several files are dropped, one is taken out, the others arrive"),async () => {
            await drop(field,red,blue,orders,paper);
            await arrived(4);
            await t.picture(page,tool + "-dropped");
            assert.ok(await chips.filter({hasText:"7월 주문 내역 (최종).csv"}).isVisible());
            await page.getByRole("button",{name:"빨간 화면.png 빼기"}).click();
            const from = pictures().length, paths = await gives("그림과 표를 봐 줘",[blue,orders,paper]);
            assert.match(paths[1],/7월 주문 내역 \(최종\)\.csv$/);
            await sawPicture(from,"280x150");
            assert.ok(!pictures().slice(from).includes("300x160"));
            await t.picture(page,tool + "-files");
        });
        await t.also(name("a photo of 12 megapixels is chosen with the clip"),async () => {
            await choose(photo);
            await chips.first().waitFor();
            await arrived(1);
            await until(() => visible(chips.locator("img")),"its small picture");
            await gives("사진이야",[photo]);
            await t.picture(page,tool + "-photo");
        });
        await t.also(name("only a picture, without a word"),async () => {
            await choose(green,green);
            await arrived(2);
            await page.getByRole("button",{name:"초록.png 빼기"}).first().click();
            const before = texts().length;
            await field.focus();
            await gives("",[green]);
            assert.equal(texts().slice(before).filter(s => s.includes("초록.png")).length,1);
        });
        await t.also(name("the user looks at another session while a file is on its way"),async () => {
            let go;
            const held = new Promise(done => { go = done; });
            await page.route("**/file/**",async route => { await held; await route.continue(); });
            await field.click();
            await page.keyboard.insertText("올리는 중에 쓴 말");
            await choose(blue);
            await page.locator(".talk-files").getByText("전달하는 중").waitFor();
            await page.keyboard.press("Enter");
            await delay(300);
            assert.equal(await chips.count(),1,"it is not sent without its file");
            await t.session(page,"가게 shop","shell");
            await until(async () => !await chips.count() || !await chips.first().isVisible(),"the file is not in the other session");
            go();
            await page.evaluate(hash => { location.hash = hash; },page.url().split("#")[1].replace(/[^/]+$/,id));
            await arrived(1);
            await page.unroute("**/file/**");
            assert.equal(await field.inputValue(),"올리는 중에 쓴 말");
            await field.focus();
            await gives("",[blue]);
        });
        await t.also(name("a file that is too large says so and can be taken out"),async () => {
            await choose(large);
            await page.locator(".talk-files").getByText("30 MB 이하").waitFor();
            await t.picture(page,tool + "-large");
            await page.getByRole("button",{name:"긴 영상.mp4 빼기"}).click();
            assert.equal(await chips.count(),0);
        });
        await t.also(name("a reload keeps the words and the picture that were not sent"),async () => {
            await choose(red);
            await arrived(1);
            await field.click();
            await page.keyboard.insertText("아직 안 보낸 말");
            await delay(1000);
            await page.reload();
            await arrived(1);
            await until(async () => await field.inputValue() === "아직 안 보낸 말","the words are back",10000);
            await t.picture(page,tool + "-reloaded");
            await field.focus();
            const before = texts().length;
            await gives("",[red]);
            assert.ok(texts().slice(before).some(s => s.includes("아직 안 보낸 말")));
        });
        await t.also(name("a server that starts again keeps what was not sent"),async () => {
            await choose(red);
            await arrived(1);
            await field.click();
            await page.keyboard.insertText("나중에 보낼 말");
            await server.stop();
            await delay(1500);
            await choose(blue);
            await page.locator(".talk-files").getByText("연결이 끊겨").waitFor();
            await t.picture(page,tool + "-server-away");
            server = await t.serve(project);
            await until(async () => !await page.locator("footer").getByText(/연결/).first().isVisible().catch(() => false),"connected again",15000);
            await t.picture(page,tool + "-server-back");
            assert.equal(await chips.count(),2);
            await page.getByRole("button",{name:"파란 화면.png 빼기"}).click();
            await choose(blue);
            await arrived(2);
            await gives("",[red,blue]);
        });

        // The terminal view. Codex takes an Enter that follows a text at once for a part of a paste. Nobody types that fast.
        const enter = async words => { await page.keyboard.insertText(words); await delay(500); await page.keyboard.press("Enter"); };
        await page.getByRole("button",{name:"터미널로 보기"}).click();
        const screen = page.locator('[data-panel="session"] .term-screen:not([hidden])');
        await screen.waitFor();
        await delay(1000);
        if (await page.getByRole("button",{name:"여기서 입력하기"}).isVisible()) await page.getByRole("button",{name:"여기서 입력하기"}).click();
        await t.also(name("terminal: a screenshot is pasted and reaches the model"),async () => {
            await capture(green);
            await screen.click();
            await page.keyboard.press(process.platform === "linux" ? "Control+Shift+v" : "ControlOrMeta+v");
            await t.sees(page,"[Image #",undefined,10000).catch(async error => { await t.picture(page,tool + "-terminal-paste-failed"); throw error; });
            await t.picture(page,tool + "-terminal-pasted");
            const from = pictures().length;
            await enter(" 색을 말해 줘");
            await sawPicture(from,"260x140");
        });
        await t.also(name("terminal: two pictures are dropped and reach the model"),async () => {
            const from = pictures().length;
            await drop(screen,blue,red);
            await until(async () => /\[Image #\d\]\s*\[Image #\d\]/.test(await t.screen(page)),"both pictures",10000);
            await t.picture(page,tool + "-terminal-dropped");
            await enter(" 둘을 비교해 줘");
            await sawPicture(from,"280x150");
            await sawPicture(from,"300x160");
        });
        await t.also(name("terminal: another file says where it can go"),async () => {
            await drop(screen,orders);
            await page.locator(".note").getByText("터미널에는 그림만").waitFor();
            await t.picture(page,tool + "-terminal-other");
        });
        await t.also(name("a file dropped beside the session opens nothing"),async () => {
            const address = page.url();
            await drop(page.locator(".tree"),blue);
            await delay(1000);
            assert.equal(page.url(),address);
            assert.equal(page.context().pages().length,1,"no new tab");
        });
    }
    await t.step("the server ends with Ctrl+C",() => server.stop());
});
