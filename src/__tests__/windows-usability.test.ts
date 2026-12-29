import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { realPath, typedPlace } from "../real-path.js";
import { nativeFolders } from "../project/adapters/folders.js";
import { browseFolders } from "../project/adapters/browse.js";
import { environment } from "../plugin/adapters/process.js";
import { createNativeHostCredentialRefreshPorts } from "../credentials/adapters/host-refresh.js";
import { encodeSessionClaim } from "../session/domain/session-claims.js";
import { sessionLockLiveness } from "../session-lock-liveness.js";
import { readStableProcessStart } from "@ccc/device-lab/device-lab-process-identity.js";
import { below, typedFolder } from "../../web/app/folders.js";
import { markdown } from "../../web/assistant/markdown.js";
import { inPage, standInPage } from "./helpers/page-elements.js";

const windows = process.platform === "win32";

describe("lists of an agent", () => {
    beforeEach(standInPage);
    afterEach(() => { vi.unstubAllGlobals(); });
    it("keep the numbers that the agent gave, with the points below them in lists of their own", () => {
        const [list,...others] = markdown("1. 백업\n   - 어제 것까지\n   - 압축해서\n2. 삭제\n   더 있음\n5. 재시작").map(inPage) as unknown as {children: {value?: number; textContent: string; children: {children: unknown[]}[]}[]}[];
        expect(others).toEqual([]);
        expect(list.children.map(c => c.value)).toEqual([1,2,5]);
        expect(list.children[0].children.at(-1)!.children).toHaveLength(2);
        expect(list.children[1].textContent).toBe("삭제 더 있음");
    });
    it("end where a list of the other kind begins", () => {
        expect(markdown("- a\n- b\n1. c\n\n2. d")).toHaveLength(3);
    });
});

describe("the text of an agent", () => {
    beforeEach(standInPage);
    afterEach(() => { vi.unstubAllGlobals(); });
    const all = (text: string, tag: string) => markdown(text).flatMap(e => [inPage(e),...inPage(e).all]).filter(e => e.tag === tag);
    const links = (text: string) => all(text,"a").map(e => [e.textContent,(e as unknown as {href: string}).href]);
    const texts = (text: string, tag: string) => all(text,tag).map(e => e.textContent);
    const same = (address: string) => [address,address];

    it.each([
        ["http://localhost:3000에서 확인하세요",same("http://localhost:3000")],
        ["https://example.com/a?b=1를 여세요.",same("https://example.com/a?b=1")],
        ["(https://example.com/a).",same("https://example.com/a")],
        ["https://example.com/Foo_(bar), 그리고",same("https://example.com/Foo_(bar)")],
        ["[문서](https://example.com/Foo_(bar))를 보세요",["문서","https://example.com/Foo_(bar)"]],
        ["[목록[0]](https://example.com/a)",["목록[0]","https://example.com/a"]],
        ["[한국](https://example.com/한국)은",["한국","https://example.com/한국"]],
        ["<https://example.com/한국>은",same("https://example.com/한국")],
        ["https://ko.wikipedia.org/wiki/대한민국 참고",same("https://ko.wikipedia.org/wiki/대한민국")],
        ["https://ko.wikipedia.org/wiki/수원_(도시)#역사, 그리고",same("https://ko.wikipedia.org/wiki/수원_(도시)#역사")],
        ["https://example.com/문서2탄/a-나.html를",same("https://example.com/문서2탄/a-나.html")],
        ["https://example.com/?q=서울&b=2로",same("https://example.com/?q=서울&b=2")],
        ["https://www.한글.한국/a에서",same("https://www.한글.한국/a")],
        ["https://example.com/a(참고)",same("https://example.com/a")],
    ])("ends an address where it ends: %s",(text,link) => { expect(links(text)).toEqual([link]); });

    it("names a file without the marks around it, and leaves what is no file", () => {
        const plain = (text: string) => texts(text,"p")[0];
        expect(plain("[예산안_2026.xlsx](예산안_2026.xlsx)을 고쳤습니다. [view.ts](web/view.ts:12)도요.")).toBe("예산안_2026.xlsx을 고쳤습니다. view.ts도요.");
        expect(plain("[표](C:\\일\\표.xlsx)")).toBe("표");
        for (const text of ["list[0](a.b)","[ ](x)","[누르기](javascript:alert.call)","[할 일](나중에)"]) expect(plain(text)).toBe(text);
        expect(links("[예산안](예산안.xlsx)")).toEqual([]);
    });
    it("drops the leading bang of web image syntax without eating sentence exclamation marks", () => {
        const plain = (text: string) => texts(text,"p")[0];
        expect(plain("![예시](https://example.com/a.png)")).toBe("예시");
        expect(links("![예시](https://example.com/a.png)")).toEqual([["예시","https://example.com/a.png"]]);
        expect(plain("봤어![링크](https://example.com)")).toBe("봤어!링크");
        expect(links("봤어![링크](https://example.com)")).toEqual([["링크","https://example.com"]]);
    });
    it("shows a fence within one line as code, and goes on behind it", () => {
        expect(texts("```npm test```\n\n**다음**","code")).toEqual(["npm test"]);
        expect(texts("```npm test```\n\n**다음**","strong")).toEqual(["다음"]);
        expect(texts("```js\na\n````\n끝","pre")).toEqual(["a"]);
        expect(texts("````md\n```\na\n```\n````\n끝","pre")).toEqual(["```\na\n```"]);
        expect(texts("`` a`b `` 와 `c`","code")).toEqual(["a`b","c"]);
    });
    it("keeps every cell and every row of a table", () => {
        const table = "| 값 | 뜻 |\n|---|:-:|\n| a \\| b | 둘 중 하나 |\n| - | - |";
        expect(texts(table,"td")).toEqual(["a | b","둘 중 하나","-","-"]);
        expect(texts(table,"th")).toEqual(["값","뜻"]);
    });
    it("shows bold text over two lines and around code, and leaves other stars", () => {
        expect(texts("**두 줄에\n걸친 말**은","strong")).toEqual(["두 줄에\n걸친 말"]);
        expect(texts("**`src/**/*.ts` 전부** 끝","strong")).toEqual(["src/**/*.ts 전부"]);
        for (const code of ["f(**a)\ng(**b)","2**3\n4**5","f(x,**a)\ng(x,**b)","f(**a) + g(**b)"]) expect(texts(code,"strong")).toEqual([]);
        expect(texts("f(**a)는 **굵게** 하고 **10**개, (**말**)","strong")).toEqual(["굵게","10","말"]);
        expect(texts("**/*.ts\n**/*.js","p")).toEqual(["**/*.ts\n**/*.js"]);
    });
    it("shows lists and code in a quote, a line between parts, and code below a point without the space before it", () => {
        const quote = "> 말\n> - 하나\n> ```\n> a\n> ```\n끝";
        expect([texts(quote,"li"),texts(quote,"pre"),texts(quote,"p")]).toEqual([["하나"],["a"],["말","끝"]]);
        expect([all("위\n---\n아래\n\n***","hr").length,texts("위\n---\n아래\n\n***","p")]).toEqual([2,["위","아래"]]);
        expect(texts("1. 이렇게\n   ```js\n   if (a) {\n     b();\n   }\n   ```","pre")).toEqual(["if (a) {\n  b();\n}"]);
        expect(() => markdown(">".repeat(30_000))).not.toThrow();
    });
    it("is read in a moment, whatever stands in it", () => {
        const at = performance.now();
        for (const part of ["**a ","[a","[[a](","[a](","[a](b","`a","https://","https://(","https://가","/가a","_(가","https://a.","<https://a","**`","` `` "]) markdown(part.repeat(10_000));
        expect(performance.now() - at).toBeLessThan(5000);
    });
});

it("reads the folders that people type on Windows", () => {
    const home = "C:\\Users\\kim";
    expect(typedFolder("d:",home)).toEqual({path:"D:\\"});
    expect(typedFolder("\"C:\\Users\\kim\\내 문서\"",home)).toEqual({path:"C:\\Users\\kim\\내 문서"});
    expect(typedFolder("바탕 화면",home)).toEqual({blocked:expect.stringContaining("D:\\")});
    expect(below("\\","D:\\")).toBe("D:\\");
});

it.runIf(windows)("shows the drives above a drive", async () => {
    const top = await browseFolders([],"C:\\");
    expect(top.parent).toBe("\\");
    expect(await browseFolders([],top.parent)).toMatchObject({path:"\\",entries:expect.arrayContaining([{name:"C:\\",repository:false}])});
});

it("names the search path of plugins the same everywhere", () => {
    expect(Object.keys(environment()).filter(key => key.toUpperCase() === "PATH")).toEqual(["PATH"]);
});

it.runIf(windows)("a claim for another process is taken for that process", () => {
    const start = readStableProcessStart(process.pid);
    expect(start).toMatch(/^windows:\d{4}-/);
    expect(sessionLockLiveness(encodeSessionClaim(process.pid,start))).toBe("active");
    expect(sessionLockLiveness(encodeSessionClaim(process.pid,"windows:2020-01-01T00:00:00.0000000Z"))).toBe("stale");
});

it.runIf(windows)("hands the ends of lines of this computer to Git in a container", () => {
    let copied = "";
    const ports = createNativeHostCredentialRefreshPorts(() => "docker",((args: readonly string[]) => { copied = readFileSync(args[1],"utf8"); return {status:0}; }) as never);
    const system = execFileSync("git",["config","--system","--list"],{encoding:"utf8"}).split("\n").find(l => l.startsWith("core.autocrlf="))?.split("=")[1];
    if (!system) return;
    expect(ports.hostGitConfigExists()).toBe(true);
    expect(ports.stageHostGitConfig("box").status).toBe(0);
    const directory = mkdtempSync(join(tmpdir(),"ccc-t-"));
    try {
        writeFileSync(join(directory,"config"),copied);
        expect(execFileSync("git",["config","--file",join(directory,"config"),"core.autocrlf"],{encoding:"utf8"}).trim()).toBe(system);
    } finally { rmSync(directory,{recursive:true,force:true}); }
});

it.runIf(windows)("gives a folder one spelling, however it was typed", () => {
    const folder = realPath(mkdtempSync(join(tmpdir(),"ccc-Spelled-")));
    try {
        for (const typed of [folder.toLowerCase(),folder.toUpperCase(),folder[0].toLowerCase() + folder.slice(1),folder.replaceAll("\\","/")]) {
            expect(realPath(typed),typed).toBe(folder);
            expect(typedPlace(typed),typed).toBe(folder);
            expect(nativeFolders.canonical(typed).path,typed).toBe(folder);
        }
        // Saved by an earlier version, and still the same folder.
        expect(nativeFolders.observe(folder.toLowerCase())).toEqual(nativeFolders.observe(folder));
    } finally { rmSync(folder,{recursive:true,force:true}); }
});
