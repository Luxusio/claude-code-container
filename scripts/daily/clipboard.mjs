// What the tasks of pasting share: the real clipboard of this computer, pictures, and a real window of CCC to paste into.
//   DAILY_APP=1  pastes into the packed app (desktop/out, or the program that DAILY_APP names) instead of a browser
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { delay, until, windows } from "./kit.mjs";

const {chromium} = createRequire(join(process.env.DAILY_TOOLS,"package.json"))("playwright-core"), mac = process.platform === "darwin";
export const where = process.env.DAILY_APP ? "app" : "browser";

/** A picture that is told from others by its size, whatever format it travels in. `noisy`: hardly gets smaller when packed. */
export function png(width, height, noisy = false) {
    const part = (type, data) => { const body = Buffer.concat([Buffer.from(type),data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size,body,sum]); };
    const head = Buffer.alloc(13), rows = Buffer.alloc((width * 3 + 1) * height);
    head.writeUInt32BE(width);
    head.writeUInt32BE(height,4);
    head.set([8,2],8);
    let seed = 7;
    for (let y = 0, at = 0; y < height; y++) for (let x = -1; x < width * 3; x++, at++) rows[at] = x < 0 ? 0 : noisy ? (seed = seed * 1103515245 + 12345 & 0x7fffffff) >> 16 : y < height / 3 ? 60 : 200;
    return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),part("IHDR",head),part("IDAT",deflateSync(rows)),part("IEND",Buffer.alloc(0))]);
}
/** Width and height of a PNG or JPEG. */
export function sizeOf({type,data}) {
    if (type === "image/png") return data.readUInt32BE(16) + "x" + data.readUInt32BE(20);
    if (type === "image/jpeg") for (let at = 2; at < data.length - 9; at += 2 + data.readUInt16BE(at + 2)) if (data[at + 1] >= 0xc0 && data[at + 1] <= 0xc3) return data.readUInt16BE(at + 7) + "x" + data.readUInt16BE(at + 5);
    return type;
}

/** Copies as the programs of this system do. `what`: text, picture, files (of the file manager) or screen (the key for a screenshot). */
export async function copy(what, ...values) {
    if (windows) {
        const script = [
            "$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
            `$values = @([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(values)).toString("base64")}')) | ConvertFrom-Json | ForEach-Object { $_ })`,
            "$data = New-Object System.Windows.Forms.DataObject",
            {text:"$data.SetText($values[0])",
                picture:"$data.SetImage([System.Drawing.Image]::FromFile($values[0]))",
                files:"$list = New-Object System.Collections.Specialized.StringCollection; $list.AddRange([string[]]$values); $data.SetFileDropList($list)",
                screen:"$area = [System.Windows.Forms.SystemInformation]::VirtualScreen; $picture = New-Object System.Drawing.Bitmap 640, 400; [System.Drawing.Graphics]::FromImage($picture).CopyFromScreen(0, 0, 0, 0, $picture.Size); $data.SetImage($picture)"}[what],
            "[System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 20, 100)",
        ].join("\n"), file = join(process.env.DAILY_OUT,"copy.ps1");
        writeFileSync(file,"\ufeff" + script);
        execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-STA","-ExecutionPolicy","Bypass","-File",file],{windowsHide:true});
    } else if (mac) {
        if (what === "text") execFileSync("pbcopy",{input:values[0],env:{...process.env,LANG:"en_US.UTF-8"}});
        else if (what === "screen") execFileSync("screencapture",["-x","-c","-R0,0,640,400"]);
        else execFileSync("osascript",["-l","JavaScript","-e",`ObjC.import("AppKit"); const values = ${JSON.stringify(values)}, board = $.NSPasteboard.generalPasteboard; board.clearContents;
            ${what === "picture" ? "board.writeObjects($([$.NSImage.alloc.initWithContentsOfFile(values[0])]))"
                // Finder gives the names as text beside the addresses.
                : `board.writeObjects($(values.map(path => { const item = $.NSPasteboardItem.alloc.init; item.setStringForType($.NSURL.fileURLWithPath(path).absoluteString,"public.file-url");
                    item.setStringForType($(path).lastPathComponent,"public.utf8-plain-text"); return item; })))`}
            // Written values are handed over a moment later, and are lost if this program has ended by then.
            $.NSThread.sleepForTimeInterval(0.5);`]);
    } else {
        // xclip stays behind and answers for the clipboard, so nobody may wait for its output.
        const [kind,data] = what === "text" ? ["UTF8_STRING",values[0]] : what === "files" ? ["text/uri-list",values.map(path => "file://" + encodeURI(path) + "\r\n").join("")] : ["image/png",png(640,400)];
        execFileSync("xclip",["-selection","clipboard","-t",kind,...what === "picture" ? ["-i",values[0]] : ["-i"]],{input:data,stdio:["pipe","ignore","ignore"]});
    }
    await delay(200);
}

/** A window of CCC that a person would see, with the clipboard of this computer. */
export async function openWindow(t, cwd) {
    if (!process.env.DAILY_APP) {
        const server = await t.serve(cwd), {open} = await t.browser({visible:true});
        return open(server.url);
    }
    const out = join(import.meta.dirname,"../../desktop/out"), folder = () => join(out,readdirSync(out).find(f => f.startsWith("CCC-" + process.platform)));
    const program = process.env.DAILY_APP !== "1" ? process.env.DAILY_APP : join(folder(),mac ? "CCC.app/Contents/MacOS/CCC" : "CCC.exe");
    const port = await new Promise(done => { const s = createServer().listen(0,"127.0.0.1",() => { const {port} = s.address(); s.close(() => done(port)); }); });
    // The app asks the shell of the user for the tools.
    if (!windows) for (const file of [".zshrc",".bashrc",".bash_profile"]) writeFileSync(join(t.home,file),`export PATH=${JSON.stringify(t.env.PATH)}\n`);
    spawn(program,["--remote-debugging-port=" + port,"--user-data-dir=" + join(t.home,"app"),...process.platform === "linux" ? ["--no-sandbox","--disable-gpu"] : []],{env:{...t.env,...mac ? {ZDOTDIR:t.home} : {}},cwd:t.home,detached:true,stdio:"ignore"}).unref();
    const browser = await until(() => chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined),"the debugger of the app",60000);
    const page = await until(() => browser.contexts()[0].pages().find(p => p.url().startsWith("http://127")),"the page in the app",60000);
    page.setDefaultTimeout(20000);
    t.pages.add(page);
    page.on("pageerror",error => t.problems.push(String(error.stack)));
    await page.locator("main>header").waitFor();
    // The app starts without a folder, so it is opened as the dialog would.
    await page.evaluate(path => fetch(location.pathname.replace(/\/$/,"") + "/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"projectOpen",path})}),cwd);
    return page;
}

/** One place to write to an AI in: `view` is "talk" or "terminal". */
export async function place(t, page, project, tool, view) {
    await t.session(page,project,tool);
    const field = page.locator(".term").getByLabel("세션에 할 말"), screen = page.locator(".term-screen:not([hidden])");
    await field.waitFor();
    if (view === "terminal") {
        await page.getByRole("button",{name:"터미널로 보기"}).click();
        await screen.waitFor();
        await delay(1500);
        // Newer versions of Claude Code offer another mode once.
        if ((await t.screen(page)).includes("Make auto mode your default")) { await screen.click(); await page.keyboard.press("Escape"); await delay(500); }
    }
    const target = view === "talk" ? field : screen, seen = t.said[tool], pictures = t.pictures[tool];
    const said = entry => (typeof entry === "string" ? entry : entry.text).replaceAll("\r\n","\n").trim();
    return {
        async type(text) {
            await target.click();
            // Codex takes many letters at once for a paste, and an Enter after them for a part of it.
            if (view === "talk") await page.keyboard.insertText(text); else await page.keyboard.type(text,{delay:40});
        },
        async paste(what) {
            await target.click();
            await page.evaluate(() => {
                const from = performance.now();
                let last = from;
                globalThis.stood = 0;
                const look = () => { const now = performance.now(); globalThis.stood = Math.max(globalThis.stood,now - last); last = now; if (now - from < 20000) setTimeout(look,10); };
                look();
            });
            // In a terminal of Linux Ctrl+V belongs to the program, which reads the clipboard itself. Text is pasted with Shift there.
            await page.keyboard.press(mac ? "Meta+V" : view === "terminal" && !windows && what === "text" ? "Control+Shift+V" : "Control+V");
        },
        /** For how long the page stood still after the paste, in ms. */
        stood: () => page.evaluate(() => Math.round(globalThis.stood)),
        async empty() { await field.click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.press("Delete"); },
        /** Waits for what a person sees before Enter. */
        ready: (text, timeout) => view === "talk" ? until(async () => (await field.inputValue()).includes(text),"the field holds the text",timeout) : until(async () => { const s = await t.screen(page); return s.includes(text) || /\[Pasted (?:text|Content)/i.test(s); },"the terminal shows the text",timeout),
        /** Pictures below the field, or in the line of the program. The state of Codex below it (" · ") repeats the first message. */
        async shown(count, timeout = 10000) {
            if (view === "talk") return until(async () => await page.locator(".talk-files .talk-file img").count() === count && !await page.locator(".talk-files").getByText("전달하는 중").count(),count + " small pictures",timeout);
            return until(async () => ((await t.screen(page)).split(/답: [^\n]*/).at(-1).replace(/^.* · .*$/gm,"").match(/\[Image[^\]]*\]/g) ?? []).length >= count,count + " pictures in the line",timeout);
        },
        /** Enter, and what the model then got. */
        async send(timeout = 15000) {
            const words = seen.length, shots = pictures.length;
            // Nobody is quicker, and a program takes an Enter that comes with a paste for a part of it.
            await delay(400);
            await page.keyboard.press("Enter");
            await until(() => seen.length > words,"the message reaches the AI",timeout);
            // Pictures of the conversation come with a second request, in which the program has read the file.
            for (let quiet = 0, last = seen.length; quiet < 15; await delay(100)) { quiet = seen.length === last ? quiet + 1 : 0; last = seen.length; }
            const texts = seen.slice(words).map(said);
            return {text:texts[0],texts,pictures:pictures.slice(shots).map(sizeOf)};
        },
        /** The last own message in the conversation, once. */
        async inTalk(text) { if (view === "talk") assert.equal(await page.getByRole("log",{name:"대화"}).locator(".talk-bubble").getByText(text).count(),1); },
    };
}
