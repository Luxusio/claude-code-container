// G38: CCC in the network of a company: a proxy that is the only way out and wants a login, one that refuses, a certificate of the company, names that
// lead nowhere, a network that goes and comes back. The page, sessions and hooks on this computer never use the proxy, and its password is shown nowhere.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gitlab, jira } from "../real-tests/integration-standins.mjs";
import { certificate, gitServer, proxy } from "./company-network.mjs";
import { task, until, windows } from "./kit.mjs";

const {pickFrom} = createRequire(import.meta.url)("../real-tests/pick.cjs");
const token = "tok-" + Math.random().toString(36).slice(2), password = "bimil" + Math.random().toString(36).slice(2), name = "가게 shop";

await task("G38","회사 네트워크",async t => {
    if (windows) return t.skip("the network of a company","the certificate is made with openssl, which Windows does not have");
    t.without("docker","podman");
    const project = t.folder(name,{git:true,files:{"읽어보기.md":"# 가게\n"}}), repositories = t.folder("서버");
    t.settleClaude(project);
    t.settleCodex(project);
    t.git(repositories,"init","-q","--bare","-b","main","shop.git");
    const tracker = await jira(token,[{key:"SHOP-1",title:"로그인 버튼이 눌리지 않음"}]), lab = await gitlab(token), git = await gitServer(repositories,t.env);
    const ca = certificate(join(t.home,"회사")), port = service => Number(new URL(service.url).port);
    const way = await proxy(ca,{"jira.corp.test":port(tracker),"gitlab.corp.test":port(lab),"git.corp.test":git.port},"hong:" + password);
    t.after(() => { way.close(); git.close(); tracker.close(); lab.close(); });
    t.git(project,"remote","add","origin","https://git.corp.test/shop.git");
    const address = login => `http://${login ? login + "@" : ""}127.0.0.1:${way.port}`, right = "hong:" + password;
    // Lists of issues are switched off for users so far, so CCC_AUTOMATION is set.
    /** What the IT department tells everybody to put into the shell. NO_PROXY does not name this computer. */
    const company = (login = right, more = {}) => ({HTTP_PROXY:address(login),HTTPS_PROXY:address(login),NO_PROXY:".intra.test",NODE_EXTRA_CA_CERTS:ca.root,GIT_SSL_CAINFO:ca.root,CCC_AUTOMATION:"1",...more});
    const {NODE_EXTRA_CA_CERTS:_node,GIT_SSL_CAINFO:_git,...uncertified} = company(), seen = [];

    if (process.platform === "darwin") {
        const probe = async (what, ...more) => { const from = Date.now(), child = spawn("git",[...more,"ls-remote","https://git.corp.test/shop.git"],{env:{...t.env,...company(),GIT_TRACE:"1",GIT_TERMINAL_PROMPT:"0"}}); let text = ""; child.stderr.on("data",d => { text += d; }); const stop = setTimeout(() => child.kill("SIGKILL"),12_000), code = await new Promise(done => child.on("exit",(c,s) => done(s ?? c))); clearTimeout(stop); console.log("PROBE " + what + ": " + code + " after " + (Date.now() - from) + " ms\n" + text.replaceAll(password,"…").slice(-1500)); };
        await probe("as Git is set up"); await probe("without a helper","-c","credential.helper=");
        // Git keeps the login of a proxy that let it through. The new home of this task has no keychain, and macOS then asks in a window that nobody sees.
        appendFileSync(join(t.home,".gitconfig"),"[credential]\n\thelper =\n");
        await probe("with the helper taken back");
    }
    /** Nothing that stays on this computer was asked of the proxy. */
    const keptLocal = () => assert.deepEqual(way.seen.filter(url => /^(http:\/\/)?(127\.|localhost|\[?::1|host\.docker)/.test(url)),[]);
    const files = folder => readdirSync(folder,{withFileTypes:true}).flatMap(entry => entry.isDirectory() ? files(join(folder,entry.name)) : entry.isFile() ? [join(folder,entry.name)] : []);
    /** No page, terminal, log or file of CCC holds the password of the proxy. */
    function keptSecret() {
        for (const [where,text] of seen) assert(!text.includes(password),"the password of the proxy is in " + where);
        for (const file of files(join(t.home,".ccc"))) if (existsSync(file) && statSync(file).size < 50_000_000) assert(!readFileSync(file).includes(password),"the password of the proxy is in " + file);
    }
    /** A server that was started from a shell with this environment, and a browser. */
    async function day(env, run) {
        way.turn("open");
        const from = Date.now(), server = await t.serve(project,{env}), {context,open} = await t.browser(), page = await open(server.url);
        await page.locator(".tree .project").filter({hasText:name}).waitFor();
        const ms = Date.now() - from;
        t.note("page after " + ms + " ms");
        const shot = async what => { await t.picture(page,what); seen.push([what,await page.evaluate(() => document.documentElement.outerHTML)]); };
        try { await run(page,shot,ms); }
        catch (error) { await t.picture(page,"stuck"); throw error; }
        finally { seen.push(["the terminal of the server",server.terminal.raw()]); await context.close(); await server.stop(); }
    }
    const say = async (page, tool, text) => {
        await t.session(page,name,tool);
        const field = page.locator(".term").getByLabel("세션에 할 말");
        await field.click();
        await page.keyboard.insertText(text);
        await page.keyboard.press("Enter");
        await page.getByRole("log",{name:"대화"}).getByText("답: " + text,{exact:true}).waitFor();
    };
    const panel = page => page.locator(".ccc-integrations section:not([hidden])"), item = (page, text) => panel(page).locator(".ig-item").filter({hasText:text}).first();
    /** The connections of issues, one of several tabs. */
    const connections = async page => { await t.settings(page,"integrations"); await page.getByRole("tab",{name:"연결",exact:true}).click(); };
    const press = (where, label) => where.getByRole("button",{name:label,exact:true}).first().click();
    async function connect(page, kind, title, url) {
        await press(panel(page),"연결 추가");
        await pickFrom(panel(page).getByLabel(/^서비스/),kind);
        for (const [label,value] of [["이름",title],["주소",url],["토큰",token]]) await panel(page).getByLabel(new RegExp("^" + label)).fill(value);
        await press(panel(page),"저장");
        await item(page,title).waitFor();
    }
    const answers = async (page, title, expected) => { await press(item(page,title),"연결 확인"); await item(page,title).getByText(expected).waitFor({timeout:10_000}); };
    const works = async (page, title) => { await press(item(page,title),"연결 확인"); await page.getByText(new RegExp(title + ": me 계정으로 연결했습니다","i")).first().waitFor({timeout:10_000}); };

    const nowhere = `http://hong:${password}@proxy.corp.test:3128`;
    await t.also("without any network ccc answers at once",async () => {
        const terminal = t.terminal(project,{env:company(right,{HTTP_PROXY:nowhere,HTTPS_PROXY:nowhere})});
        for (const line of ["ccc --version","ccc --help","ccc profile list"]) {
            const from = Date.now(), {code,text} = await terminal.run(line);
            assert.equal(code,0,text);
            assert(Date.now() - from < 5000,line + " took " + (Date.now() - from) + " ms");
        }
        seen.push(["ccc without a network",terminal.raw()]);
        terminal.close();
    });
    await t.also("without any network the page, Claude, Codex and a shell work, and Jira says what is wrong",() => day(company(right,{HTTP_PROXY:nowhere,HTTPS_PROXY:nowhere}),async (page, shot, ms) => {
        assert(ms < 10_000,"the page took " + ms + " ms");
        await say(page,"claude","안녕 클로드");
        await say(page,"codex","안녕 코덱스");
        await connections(page);
        await connect(page,"jira-server","회사 Jira","https://jira.corp.test");
        await connect(page,"gitlab","회사 GitLab","https://gitlab.corp.test");
        await answers(page,"회사 Jira",/프록시.*HTTPS_PROXY/);
        await shot("no-network");
    }));
    await t.also("through the proxy with a login: Jira and GitLab connect, and what is local stays local",() => day(company(),async (page, shot) => {
        await say(page,"claude","프록시 뒤에서");
        await say(page,"codex","코덱스도");
        await connections(page);
        await works(page,"회사 Jira");
        await works(page,"회사 GitLab");
        await shot("connected");
        assert(way.seen.includes("jira.corp.test:443"));
        way.turn("closed");
        await answers(page,"회사 Jira",/프록시.*막았습니다.*관리자/);
        await shot("refused");
        way.turn("silent");
        const from = Date.now();
        await press(item(page,"회사 Jira"),"연결 확인");
        await item(page,"회사 Jira").getByText(/응답이 늦어/).waitFor();
        t.note("a silent proxy is named after " + (Date.now() - from) + " ms");
        await shot("silent");
        way.turn("open");
        await works(page,"회사 Jira");
    }));
    const tool = (page, label) => page.locator('[data-panel="git"] .git-bar').getByRole("button",{name:label,exact:true});
    /** Fetch and Push say why they did not come through. */
    async function blocked(page, shot, what, expected) {
        const notice = page.locator('[data-panel="git"] .git-notice'), sheet = page.locator("dialog[open]");
        await tool(page,"Fetch").click();
        await notice.getByText(expected).first().waitFor({timeout:10_000});
        await shot(what + "-fetch");
        await notice.getByRole("button",{name:"닫기"}).click();
        await tool(page,"Push").click();
        await sheet.getByText(expected).first().waitFor({timeout:10_000});
        await sheet.getByText("보낸 내용은 없습니다.",{exact:false}).first().waitFor();
        await shot(what + "-push");
        await sheet.getByRole("button",{name:"닫기"}).click();
        await sheet.waitFor({state:"detached"});
    }
    const openGit = async page => {
        await t.session(page,name,"shell");
        await page.locator('[data-tool="git"]').click();
        await page.locator('[data-panel="git"]').getByRole("button",{name:"Git 전체 보기"}).click();
        await tool(page,"Push").waitFor();
    };
    await t.also("push and fetch through the proxy, and one that refuses the server",() => day(company(),async (page, shot) => {
        await openGit(page);
        const sheet = page.locator("dialog[open]");
        await tool(page,"Push").click();
        await sheet.getByRole("button",{name:"Push",exact:true}).click();
        await until(() => { try { return t.git(join(repositories,"shop.git"),"rev-parse","main") === t.git(project,"rev-parse","HEAD"); } catch { return false; } },"the commit arrives",10_000);
        await sheet.waitFor({state:"detached"});
        writeFileSync(join(project,"메뉴.md"),"# 메뉴\n");
        t.git(project,"add","-A");
        t.git(project,"commit","-qm","메뉴");
        way.turn("closed");
        await blocked(page,shot,"git-refused",/프록시.*막았습니다.*관리자/);
        way.turn("open");
        // A Git server on this computer, asked past the proxy.
        t.git(project,"remote","set-url","origin",`http://127.0.0.1:${git.port}/shop.git`);
        await tool(page,"Fetch").click();
        await page.locator('[data-panel="git"] .git-notice').getByText("최신",{exact:false}).or(page.locator('[data-panel="git"] .git-bar').getByText("↑1",{exact:false})).first().waitFor();
        assert.deepEqual(way.seen.filter(url => url.includes(String(git.port))),[]);
        t.git(project,"remote","set-url","origin","https://git.corp.test/shop.git");
    }));
    await t.also("a proxy whose login is missing says so, for Jira and for Git",() => day(company(""),async (page, shot) => {
        await connections(page);
        await answers(page,"회사 Jira",/프록시.*로그인.*HTTPS_PROXY/);
        await shot("login");
        const dialog = page.locator("dialog[open]");
        await t.settings(page,"plugins");
        await page.getByRole("button",{name:"플러그인 추가"}).click();
        await dialog.getByRole("tab",{name:"Git 저장소"}).click();
        await dialog.locator("[name=url]").fill("https://git.corp.test/shop.git");
        await dialog.getByRole("button",{name:"추가",exact:true}).click();
        await dialog.getByText(/프록시.*로그인.*HTTPS_PROXY/).waitFor({timeout:10_000});
        await shot("plugin-login");
        await dialog.getByRole("button",{name:"취소"}).click();
        await dialog.waitFor({state:"detached"});
        await openGit(page);
        await blocked(page,shot,"git-login",/프록시.*로그인.*HTTPS_PROXY/);
    }));
    await t.also("without the certificate of the company the page says which one is missing",() => day(uncertified,async (page, shot) => {
        await say(page,"claude","인증서 없이");
        await connections(page);
        await answers(page,"회사 Jira",/인증서.*NODE_EXTRA_CA_CERTS/);
        await shot("certificate");
        await openGit(page);
        await blocked(page,shot,"git-certificate",/인증서.*http\.sslCAInfo/);
    }));
    await t.also("nothing local went through the proxy",keptLocal);
    await t.also("the password of the proxy is nowhere",keptSecret);
});
