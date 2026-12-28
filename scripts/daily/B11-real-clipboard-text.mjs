// B11: text of the real clipboard into the real Claude Code and Codex, in the conversation and in the terminal.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { copy, openWindow, place, png, where } from "./clipboard.mjs";
import { task } from "./kit.mjs";

await task("B11","진짜 클립보드의 글" + (where === "app" ? " (앱)" : ""),async t => {
    const project = t.folder("가게 shop",{git:true}), picture = join(project,"간판 sign.png");
    writeFileSync(picture,png(321,123));
    t.settleClaude(project);
    t.settleCodex(project);
    const long = n => Array.from({length:n},(_,i) => `${i + 1}번째 줄: 오늘 판 사과는 ${i * 7}개`).join("\n");
    const lines = text => text.split("\n").length;
    const texts = {
        "one line":"가게 문을 여는 시간을 알려 줘",
        "several lines with an indented one":"첫째 줄\n    둘째 줄은 네 칸 들어감\n\n넷째 줄",
        "line ends of Windows":"윈도우 첫 줄\r\n윈도우 둘째 줄\r\n윈도우 셋째 줄",
        "emoji and signs":"👩‍💻 커피 ☕ 값은 5€ \"따옴표\" $HOME `date` \\ 끝",
        "300 lines":long(300),
        "a very long text":long(6000),
        "the path of a picture":picture,
        "the path of a folder":project,
    };
    const page = await t.step("a window of CCC",() => openWindow(t,project));
    for (const tool of ["claude","codex"]) for (const view of ["talk","terminal"]) {
        const at = await t.also(`${tool}, ${view}: ready`,() => place(t,page,"가게 shop",tool,view));
        if (!at) continue;
        let clear = true;
        for (const [name,text] of Object.entries(texts)) await t.also(`${tool}, ${view}: ${name}`,async () => {
            if (!clear && view === "talk") await at.empty();
            clear = false;
            // A line that starts with "/" is a command for both programs, so words stand before a path.
            const words = name.startsWith("the path") ? "여기를 봐 줘 " : "", wanted = words + text.replaceAll("\r\n","\n");
            await copy("text",text);
            if (words) await at.type(words);
            const from = Date.now();
            await at.paste("text");
            // Claude Code itself takes the path of a picture for the picture, in every terminal. Codex does it when it can read the path: a space ends it, but not on Windows.
            const own = (tool === "claude" || process.platform === "win32") && view === "terminal" && text === picture;
            await (own ? at.shown(1) : at.ready(wanted.split("\n").at(-1).slice(-12)));
            const stood = await at.stood();
            if (text.length > 5000) console.log(`   ${lines(text)} lines: there after ${((Date.now() - from) / 1000).toFixed(1)} s, the page stood still for ${stood} ms`);
            assert(stood < 3000,`the page stood still for ${stood} ms`);
            if (view === "talk" && wanted.length > 32000) {
                await page.getByText(/^한 번에 32,000자까지 보낼 수 있습니다/).waitFor();
                await at.empty();
                clear = true;
                return;
            }
            const got = await at.send();
            clear = true;
            if (own) return t.note(`${tool} in a terminal attaches the picture whose path is pasted; it does so without CCC too`);
            // Claude Code marks what was pasted.
            const read = got.text.replace(/<\/?pasted_content id="\w+">\n?/g,"").trim();
            if (read !== wanted) {
                const letters = [...read], i = [...wanted].findIndex((c,i) => c !== letters[i]);
                console.log(`   wanted ${wanted.length}, got ${read.length} characters, different from ${i}: ` + JSON.stringify(read.slice(Math.max(0,i - 20),i + 200)).replace(/[^ -~가-힣]/g,c => `<${c.codePointAt(0).toString(16)}>`));
                // Claude Code 2.1.358 and Codex 0.180.0 break a character where one of their reads ends, about once in 100,000 characters.
                const parts = read.split(/\ufffd+/);
                assert(view === "terminal" && parts.length < 6 && parts.length > 1 && parts.every(part => wanted.includes(part)),"the AI got another text");
                t.note(`${tool} broke ${parts.length - 1} characters of the very long text; it does so without CCC too`);
            }
            assert.deepEqual(got.pictures,[],"the text became a picture");
            assert.equal(got.texts.length,1,"the message came more than once");
        });
        await t.picture(page,`${where}-${tool}-${view}`);
    }
});
