// B12: pictures and files of the real clipboard into the real Claude Code and Codex, in the conversation and in the terminal.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { copy, openWindow, place, png, where } from "./clipboard.mjs";
import { task } from "./kit.mjs";

await task("B12","진짜 클립보드의 그림과 파일" + (where === "app" ? " (앱)" : ""),async t => {
    const project = t.folder("가게 shop",{git:true}), elsewhere = t.folder("내 사진 (여름)");
    const save = (name, ...size) => { const file = join(elsewhere,name); writeFileSync(file,png(...size)); return file; };
    const first = save("간판 sign.png",321,123), second = save("메뉴판's.png",222,111), large = save("큰 그림.png",1500,1000,true);
    t.settleClaude(project);
    t.settleCodex(project);
    const page = await t.step("a window of CCC",() => openWindow(t,project));
    for (const tool of ["claude","codex"]) for (const view of ["talk","terminal"]) {
        const at = await t.also(`${tool}, ${view}: ready`,() => place(t,page,"가게 shop",tool,view));
        if (!at) continue;
        const one = (name, what, values, sizes) => what === "files" && process.platform === "linux" && view === "terminal" ? t.skip(`${tool}, ${view}: ${name}`,"on Linux the program reads the clipboard itself") : t.also(`${tool}, ${view}: ${name}`,async () => {
            await copy(what,...values);
            await at.paste(what);
            await at.shown(sizes.length);
            await t.picture(page,`${where}-${tool}-${view}-${name.replaceAll(" ","-")}`);
            await at.type("이 그림 봐 줘");
            const got = await at.send();
            // A screen may have more points than its size says.
            if (what === "screen" && process.platform === "darwin") return assert.equal(got.pictures.length,1);
            assert.deepEqual([...got.pictures].sort(),[...sizes].sort(),"the AI saw other pictures");
        });
        await one("a screenshot","screen",[],["640x400"]);
        await one("a copied picture","picture",[first],["321x123"]);
        await one("a copied picture file","files",[first],["321x123"]);
        await one("two picture files","files",[first,second],["222x111","321x123"]);
        await one("a large picture","files",[large],["1500x1000"]);
        // Words and Enter while the second picture is still on its way. An Enter among other keys is a new line for Codex.
        if (view === "terminal") await t.also(`${tool}, ${view}: two pictures, words and Enter at once`,async () => {
            await page.evaluate(all => {
                const data = new DataTransfer();
                for (const [i,one] of all.entries()) data.items.add(new File([Uint8Array.from(atob(one),c => c.charCodeAt(0))],i + ".png",{type:"image/png"}));
                document.activeElement.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
            },[png(321,123),png(222,111)].map(p => p.toString("base64")));
            await at.type("이 그림 봐 줘");
            assert.deepEqual((await at.send()).pictures.sort(),["222x111","321x123"]);
        });
    }
});
