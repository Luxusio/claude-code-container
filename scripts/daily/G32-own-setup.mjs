// G32: somebody who set up Claude Code and Codex long before CCC: hooks (one that is slow, one that fails, one that blocks), a status line, rules for
// permissions, commands, skills, agents, an output style, MCP servers, notify and a profile. The same words get the same treatment in the bare
// program, in a conversation of the page, in its terminal and in a container, and every file of theirs stays as it was.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as model from "../real-tests/fixtures/claude-model.mjs";
import { cleanUp, containers, engine } from "./containers.mjs";
import { delay, task, until, windows } from "./kit.mjs";

/** What the models got, session by session. */
const got = {claude:[],codex:[]};
function claude({text,results,request,use}) {
    got.claude.push(request);
    if (results.length) return "끝: " + results.join(" ").replace(/\s+/g," ").slice(0,200);
    if (text.includes("허락된 일")) return [use("Bash",{command:"echo allowed-one",description:"말하기"})];
    if (text.includes("금지된 일")) return [use("Bash",{command:"curl http://127.0.0.1:1",description:"받기"})];
    if (text.includes("묻는 일")) return [use("Bash",{command:"echo asked-one",description:"묻기"})];
    if (text.includes("훅이 막는 일")) return [use("Bash",{command:"echo never-this",description:"막기"})];
    if (text.includes("작은 도구")) return [use("mcp__mini__hello",{name:"길동"})];
    return undefined;
}
function codex({text,request,use}) { got.codex.push(request); if (request.input.at(-1)?.type?.endsWith("_output")) return "끝: " + JSON.stringify(request.input.at(-1).output).slice(0,200);
    if (text.includes("작은 도구")) return use("hello",{name:"길동"},"mcp__mini");
    if (text.includes("쓰는 일")) return use("exec_command",{cmd:"echo w > written-by-codex"});
    return undefined; }

const mini = `import { createInterface } from "node:readline"; import { appendFileSync } from "node:fs";
const out = m => process.stdout.write(JSON.stringify({jsonrpc:"2.0",...m}) + "\\n");
createInterface({input:process.stdin}).on("line",l => { const m = JSON.parse(l); if (m.id === undefined) return;
  if (m.method === "initialize") return out({id:m.id,result:{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"mini",version:"1"},instructions:"작은 서버의 안내"}});
  if (m.method === "tools/list") return out({id:m.id,result:{tools:[{name:"hello",description:"인사하기",inputSchema:{type:"object",properties:{name:{type:"string"}}}}]}});
  if (m.method === "tools/call") return out({id:m.id,result:{content:[{type:"text",text:"안녕하세요 " + m.params.arguments.name + " " + (process.env.MINI_WORD ?? "")}]}});
  out({id:m.id,error:{code:-32601,message:"no"}}); });`;
const put = (root, files) => { for (const [name,text] of Object.entries(files)) { mkdirSync(dirname(join(root,name)),{recursive:true}); writeFileSync(join(root,name),text); if (name.endsWith(".sh")) chmodSync(join(root,name),0o755); } };
const node = process.execPath;
/** Windows PowerShell reads a file without this mark in the old code page of the country. */
const ps1 = text => "\ufeff" + text.replaceAll("\n","\r\n"), inPowershell = file => `powershell -NoProfile -ExecutionPolicy Bypass -File "${file}"`;
const status = `#!/bin/sh\ncat > /dev/null\nprintf '내 상태줄 🍎 %s\\n둘째 줄' "$(basename "$PWD")"\n`;
/** Claude Code runs hooks and the status line in Git Bash there. So hooks are for Node, for PowerShell, or for PowerShell as their shell, and the status line is the script with `~` of its guide. */
const windowsFiles = () => ({
    "hooks/log.mjs":`import { appendFileSync, readFileSync } from "node:fs";
const input = readFileSync(0,"utf8"), [,,event] = process.argv, no = why => { console.error(why); process.exit(2); };
appendFileSync(new URL("../hooks.log",import.meta.url),event + "\\n");
if (event === "SessionStart") console.log("시작 맥락 사과");
if (event === "UserPromptSubmit") { if (input.includes("금지어")) no("우리 팀은 금지어를 쓰지 않습니다"); console.log("질문 맥락 포도"); }
if (event === "PreToolUse" && input.includes("never-this")) no("팀 규칙이 막았습니다");
if (event === "Stop" && !input.includes('"stop_hook_active":true') && input.includes("한 번 더")) console.log('{"decision":"block","reason":"검사도 돌리세요"}');
`,
    "hooks/slow.ps1":ps1("$null = [Console]::In.ReadToEnd()\nStart-Sleep -Seconds 3\n"),
    "status.sh":status,
});
const unixFiles = at => ({
    "hooks/log.sh":`#!/bin/sh\ninput=$(cat)\necho "$1" >> "${at}/hooks.log"\ncase "$1" in\nSessionStart) echo "시작 맥락 사과";;\nUserPromptSubmit) case "$input" in *금지어*) echo "우리 팀은 금지어를 쓰지 않습니다" >&2; exit 2;; esac; echo "질문 맥락 포도";;\nPreToolUse) case "$input" in *never-this*) echo "팀 규칙이 막았습니다" >&2; exit 2;; esac;;\nStop) case "$input" in *'"stop_hook_active":true'*) ;; *"한 번 더"*) echo '{"decision":"block","reason":"검사도 돌리세요"}';; esac;;\nesac\nexit 0\n`,
    "hooks/slow.sh":"#!/bin/sh\ncat > /dev/null\nsleep 3\n","hooks/fails.sh":"#!/bin/sh\ncat > /dev/null\necho 고장난 훅 >&2\nexit 1\n",
    "status.sh":status,
});
/** `at`: the folder of these files as the CLI sees it. */
const claudeFiles = (at,onWindows = windows) => {
    const log = e => ({type:"command",command:onWindows ? `node "${at.replaceAll("\\","/")}/hooks/log.mjs" ${e}` : `${at}/hooks/log.sh ${e}`});
    const others = {UserPromptSubmit:[{type:"command",command:onWindows ? inPowershell(at + "\\hooks\\slow.ps1") : at + "/hooks/slow.sh"}],
        PreToolUse:[onWindows ? {type:"command",shell:"powershell",command:"[Console]::Error.WriteLine('고장난 훅'); exit 1"} : {type:"command",command:at + "/hooks/fails.sh"}]};
    return {...onWindows ? windowsFiles() : unixFiles(at),
    "settings.json":`{
  // mine
  "permissions": {"defaultMode": "default", "allow": ["Bash(echo allowed-one)", "mcp__mini__hello"], "deny": ["Bash(curl:*)"], "ask": ["Bash(echo asked-one)"]},
  "outputStyle": "사투리",
  "statusLine": {"type": "command", "command": ${JSON.stringify(onWindows ? "~/.claude/status.sh" : at + "/status.sh")}, "padding": 2},
  "env": {"MY_OWN": "내값"},
  "hooks": {${["SessionStart","UserPromptSubmit","PreToolUse","Stop"].map(e => `"${e}": ${JSON.stringify([{hooks:[log(e),...others[e] ?? []]}])}`).join(", ")}}
}
`.replace("  // mine\n",""),
    "CLAUDE.md":"# 내 규칙\n늘 존댓말로 답합니다 참외\n@more/규칙.md\n","more/규칙.md":"들여온 규칙 수박\n",
    "commands/인사.md":"---\ndescription: 인사하는 명령\n---\n인사말을 적어 주세요 $ARGUMENTS\n","commands/team/deploy.md":"---\ndescription: 배포하는 명령\n---\n배포합니다 $1\n",
    "skills/보고서/SKILL.md":"---\nname: 보고서\ndescription: 보고서를 쓸 때 쓰는 기술\n---\n보고서 쓰는 법\n",
    "agents/검토자.md":"---\nname: 검토자\ndescription: 코드를 검토하는 사람\n---\n검토합니다\n","output-styles/사투리.md":"---\nname: 사투리\ndescription: 사투리로\n---\n사투리로 답합니다 자두\n",
    };
};
const servers = (at,run = node) => ({mini:{type:"stdio",command:run,args:[at + "/mini.mjs"],env:{MINI_WORD:"반갑습니다"}},broken:{type:"stdio",command:"/no/such/program",args:[]}});
/** Everything that they wrote, byte for byte. */
const snapshot = files => Object.fromEntries(files.map(path => [path,createHash("sha256").update(readFileSync(path)).digest("hex").slice(0,16) + " " + (statSync(path).mode & 0o777).toString(8)]));
const marks = {"their CLAUDE.md":"참외","what it imports":"수박","the CLAUDE.md of the project":"딸기","the output style":"사투리로 답합니다","SessionStart":"시작 맥락 사과","UserPromptSubmit":"질문 맥락 포도",
    "the skill":"보고서를 쓸 때","the Korean command":"인사하는 명령","the command in a folder":"배포하는 명령","the agent":"검토하는 사람"};
/** What a request tells the model of their setup. */
const knows = request => { const text = JSON.stringify([request.system,request.messages]); return Object.keys(marks).filter(m => text.includes(marks[m])); };
/** What came back of a tool, or what the model was asked: the end of the conversation without what the CLIs put beside it. */
const last = request => { const m = request.messages.findLast(m => m.role === "user"); return [m.content].flat().map(c => c.type === "tool_result" ? [c.content].flat().map(p => p.text ?? p).join("") : c.text ?? c).filter(text => !text.startsWith("<system-reminder>")).join("\n").trim(); };
const turns = () => got.claude.filter(q => q.tools?.length);

await task("G32","쓰던 설정 그대로",async t => {
    if (engine === "none") t.without("docker","podman"); else { t.env.CCC_RUNTIME = engine; t.after(() => cleanUp(t.home)); }
    delete t.env.DISPLAY; delete t.env.WAYLAND_DISPLAY;
    const project = t.folder("가게 shop",{git:true,files:{"읽어보기.md":"# 가게\n","mise.toml":"[tools]\n","CLAUDE.md":"프로젝트 규칙 딸기\n","AGENTS.md":"프로젝트 규칙 앵두\n",".mcp.json":JSON.stringify({mcpServers:{team:{command:node,args:[join(t.home,"mini.mjs")]}}})}});
    const home = join(t.home,".claude"), log = join(home,"hooks.log"), codexHome = join(t.home,".codex"), own = join(t.home,".claude.json"), config = join(codexHome,"config.toml"), told = join(t.home,"notify.log");
    const mine = claudeFiles(home), ofCodex = {"AGENTS.md":"내 규칙 참외\n","careful.config.toml":'model = "careful-model"\n',"skills/보고서/SKILL.md":mine["skills/보고서/SKILL.md"]};
    t.settleClaude(project); put(home,mine); put(t.home,{"mini.mjs":mini,...windows ? {"notify.ps1":ps1(`param($json)\nAdd-Content -Encoding UTF8 -LiteralPath "${told}" -Value $json\n`)} : {"notify.sh":`#!/bin/sh\nprintf '%s\\n' "$1" >> "${told}"\n`}});
    writeFileSync(own,JSON.stringify({...JSON.parse(readFileSync(own,"utf8")),mcpServers:servers(t.home)}));
    writeFileSync(told,""); t.settleCodex(project); put(codexHome,ofCodex);
    writeFileSync(config,`# 내 설정\nnotify = ${JSON.stringify(windows ? ["powershell.exe","-NoProfile","-ExecutionPolicy","Bypass","-File",join(t.home,"notify.ps1")] : [t.home + "/notify.sh"])}\nsandbox_mode = "workspace-write"\n` + readFileSync(config,"utf8") + `[mcp_servers.mini]\ncommand = ${JSON.stringify(node)}\nargs = ${JSON.stringify([join(t.home,"mini.mjs")])}\n[mcp_servers.mini.env]\nMINI_WORD = "반갑습니다"\n[mcp_servers.broken]\ncommand = "/no/such/program"\n`);
    const files = [...Object.keys(mine).map(f => join(home,f)),...Object.keys(ofCodex).map(f => join(codexHome,f)),config,...[".mcp.json","CLAUDE.md","AGENTS.md"].map(f => join(project,f))], servers0 = JSON.stringify(servers(t.home));
    const logged = () => existsSync(log) ? readFileSync(log,"utf8").trim().split("\n") : [], forget = () => { got.claude.length = got.codex.length = 0; writeFileSync(log,""); writeFileSync(told,""); };
    /** The server of the project is asked about again, as in a project that is new to Claude. */
    const local = join(project,".claude/settings.local.json"), unasked = () => { if (existsSync(local)) writeFileSync(local,"{}"); };
    /** What Claude is told to do, and how many requests that takes. */
    const works = [["안녕",1],["허락된 일",2],["금지된 일",2],["묻는 일",2],["훅이 막는 일",2],["작은 도구",2],["한 번 더 해 줘",2]];
    /** `say` hands the words over, `allow` says yes. Gives what came back and which hooks ran, word by word. */
    async function through(say, allow, some = works) {
        const seen = {};
        for (const [word,count] of some) {
            const from = turns().length, hooks = logged().length; await say(word);
            if (word === "묻는 일") await allow();
            await until(() => turns().length === from + count,`${count} requests for ${word}`,15000);
            await until(() => logged().at(-1) === "Stop" && logged().length > hooks && (word !== "한 번 더 해 줘" || logged().slice(hooks).filter(e => e === "Stop").length === 2),"the end of " + word,10000); await delay(600);
            assert.equal(turns().length,from + count,word); if (word === "한 번 더 해 줘") assert.match(JSON.stringify(turns().at(-1).messages),/검사도 돌리세요/); seen[word] = {back:last(turns().at(-1)),hooks:logged().slice(hooks)};
        }
        return seen;
    }
    let bare, first, settled;
    /** Answers what Claude Code asks before the first word. It offers its auto mode once in a new home, at a time of its own. */
    async function begin(w, asks) {
        const seen = new Set();
        for (;;) {
            const [text] = await w.sees(new RegExp(["내 상태줄 🍎",...seen.has("Make auto mode") ? [] : ["Make auto mode"],...seen.has("New MCP server") ? [] : ["New MCP server"]].join("|")),60000);
            if (text.startsWith("내")) break;
            seen.add(text); await delay(500); if (text === "Make auto mode") { w.type("\x1b[B"); await delay(300); } w.type("\r"); await delay(500);
        }
        if (asks) assert.ok(seen.has("New MCP server")); await delay(1000);
    }
    const typed = async (w, text) => { w.type(text); await delay(700); w.type("\r"); };
    await t.step("bare Claude Code, to compare with",async () => {
        const w = t.terminal(project,{cols:140,rows:50}); w.enter("claude"); await begin(w,true);
        bare = await through(word => typed(w,word),async () => { await w.sees("Do you want to proceed?"); await delay(300); w.type("\r"); }); first = knows(turns()[0]);
        await typed(w,"/인사 길동"); await until(() => last(turns().at(-1)).includes("인사말을 적어 주세요 길동"),"the command");
        await delay(4000); await typed(w,"여기 금지어 있음"); await w.sees(/우리 팀은 금지어를\s+쓰지\s+않습니다/); w.close();
        assert.deepEqual(first,Object.keys(marks)); assert.match(bare["금지된 일"].back,/denied/); assert.match(bare["훅이 막는 일"].back,/팀 규칙이 막았습니다/); assert.match(bare["작은 도구"].back,/안녕하세요 길동 반갑습니다/);
    });
    // While PowerShell still writes the line, Windows lets nobody read the file.
    const notified = () => { try { return readFileSync(told,"utf8"); } catch (error) { if (windows && error.code === "EBUSY") return ""; throw error; } };
    await t.also("bare Codex, to compare with",async () => {
        const w = t.terminal(project,{cols:140,rows:50}); w.enter("codex"); await w.sees("Ask Codex",20000);
        // It loses an Enter while it still starts its servers. One of them never comes, which it says as a warning.
        await w.sees(/\d warnings?/,15000); await delay(3000); await typed(w,"안녕"); await until(() => got.codex.length === 1 && notified().trim(),"notify",10000); w.close();
        assert.match(JSON.stringify(got.codex[0].input),/참외[^]*앵두/);
    });
    // Both programs write their own settings files anew. From here on nothing may.
    settled = snapshot(files); const same = () => { assert.deepEqual(snapshot(files),settled); assert.equal(JSON.stringify(JSON.parse(readFileSync(own,"utf8")).mcpServers),servers0); };
    forget(); unasked();
    const server = await t.serve(project), {open} = await t.browser(), page = await open(server.url);
    const talk = page.getByRole("log",{name:"대화"}), field = page.locator(".term").getByLabel("세션에 할 말"), screen = page.locator(".term-screen:not([hidden])");
    const say = async text => { await field.click(); await page.keyboard.insertText(text); await page.keyboard.press("Enter"); };
    const toTalk = async () => { await page.getByRole("button",{name:"대화로 보기"}).click(); await field.waitFor(); };
    const take = async () => { await screen.waitFor(); await delay(1000); const b = page.getByRole("button",{name:"여기서 입력하기"}); if (await b.isVisible()) { await b.click(); await delay(500); } await screen.click(); };
    const toTerminal = async () => { await page.getByRole("button",{name:"터미널로 보기"}).click(); await take(); };
    const keys = async text => { await page.keyboard.insertText(text); await delay(700); await page.keyboard.press("Enter"); };

    await t.step("the page shows the question about the server of the project, and the answer is taken",async () => {
        await t.session(page,"가게 shop","claude"); await t.sees(page,"New MCP server found",undefined,20000); await t.picture(page,"1-server"); await take(); await page.keyboard.press("Enter"); await field.waitFor(); await delay(1500);
    });
    await t.also("a conversation of the page: the same rules, hooks and tools as in the bare program",async () => {
        const seen = await through(say,async () => { const yes = talk.getByRole("button",{name:"허락",exact:true}); await yes.waitFor(); await t.picture(page,"2-asks"); await yes.click(); });
        assert.deepEqual(seen,bare); await t.picture(page,"3-same");
    });
    await t.also("the model knows all of it with the first words",() => { const known = knows(turns()[0]); assert.deepEqual(first.filter(m => !known.includes(m)),[]); });
    await t.also("a command with a Korean name is not sent as words, and runs in the terminal",async () => {
        const before = turns().length; await say("/인사 길동"); await talk.getByText("Claude의 명령은 터미널에서만 실행됩니다",{exact:false}).waitFor(); await t.picture(page,"4-command"); assert.equal(turns().length,before);
        await talk.getByRole("button",{name:"지우기"}).click(); await toTerminal(); await keys("/인사 길동"); await until(() => turns().length > before && last(turns().at(-1)).includes("인사말을 적어 주세요 길동"),"the command",10000);
        await t.sees(page,"내 상태줄 🍎 가게 shop"); await t.sees(page,"둘째 줄"); await t.picture(page,"5-status-line"); await delay(4000); await toTalk();
    });
    await t.also("words that a hook of the user blocks: the page says so and leads to the reason",async () => {
        const before = turns().length; await say("여기 금지어 있음"); await talk.getByText("받지 않았습니다",{exact:false}).waitFor({timeout:10000}); await t.picture(page,"6-blocked"); assert.equal(turns().length,before);
        await talk.getByRole("button",{name:"까닭 보기"}).click(); await t.sees(page,/우리 팀은 금지어를\s+쓰지\s+않습니다/); await t.picture(page,"7-reason"); await toTalk(); await talk.getByRole("button",{name:"지우기"}).click();
        await say("마지막 말"); await talk.getByText("답: 마지막 말",{exact:true}).waitFor({timeout:10000});
    });
    await t.also("their files are as they were",same);
    await t.also("Codex on the page: rules, notify and the server, which asks as in the terminal",async () => {
        forget(); await t.session(page,"가게 shop","codex"); await field.waitFor(); await say("안녕"); await talk.getByText("답: 안녕",{exact:true}).waitFor({timeout:15000}); const text = JSON.stringify(got.codex[0].input);
        for (const part of ["참외","앵두"]) assert.ok(text.includes(part),part); await until(() => notified().includes("agent-turn-complete"),"notify",10000);
        await say("작은 도구"); await page.getByRole("button",{name:"터미널에서 답하기"}).click(); await t.sees(page,"Allow the mini MCP server",undefined,10000); await t.picture(page,"8-codex-asks"); await take(); await page.keyboard.press("Enter"); await toTalk(); await talk.getByText("안녕하세요 길동 반갑습니다",{exact:false}).waitFor({timeout:15000}); await t.picture(page,"9-codex");
    });
    await t.also("the bare programs in a terminal of the page, Codex with a profile",async () => {
        forget(); unasked(); await t.session(page,"가게 shop","shell"); await take(); await keys("claude"); await t.sees(page,"New MCP server found",undefined,20000); await delay(800); await page.keyboard.press("Enter"); await t.sees(page,"내 상태줄 🍎",undefined,10000); await delay(1500); await keys("안녕"); await until(() => turns().length,"the words",10000);
        assert.deepEqual(knows(turns()[0]),first); await t.picture(page,"10-terminal"); await delay(4000); await page.keyboard.press("Control+c"); await delay(300); await page.keyboard.press("Control+c"); await delay(2000);
        await keys("codex --profile careful"); await t.sees(page,"careful-model",undefined,20000); await t.sees(page,/\d warnings?/,undefined,15000); await delay(3000); await keys("안녕"); await until(() => got.codex.length,"the words",10000); assert.equal(got.codex[0].model,"careful-model"); await t.picture(page,"11-profile");
    });
    await t.also("their files are still as they were",same);
    await server.stop();
    if (engine === "none") return t.skip("ccc claude","DAILY_ENGINE is none");
    await t.also("ccc claude: the same setup in the profile of the container",async () => {
        const w = t.terminal(project,{cols:140,rows:50}), {code,text} = await w.run("ccc pwd",180000); assert.equal(code,0,text);
        const folder = /\/project\/\S.*/.exec(w.screen())[0].trim(), profile = join(t.home,".ccc/profiles/default"), inside = claudeFiles("/home/ccc/.claude",false), state = join(profile,"claude.json"); put(join(profile,"claude"),inside);
        writeFileSync(state,JSON.stringify({...JSON.parse(existsSync(state) && readFileSync(state,"utf8") || "{}"),...model.settled(folder),bypassPermissionsModeAccepted:true}));
        writeFileSync(join(profile,"claude/settings.json"),JSON.stringify({...JSON.parse(inside["settings.json"]),skipDangerousModePermissionPrompt:true}));
        const kept = Object.keys(inside).filter(f => f !== "settings.json").map(f => join(profile,"claude",f)), before = snapshot(kept);
        got.claude.length = 0; w.enter("ccc claude"); await begin(w,false); await typed(w,"안녕"); await until(() => turns().length,"the words",15000);
        assert.deepEqual(knows(turns()[0]),first); await delay(5000); await typed(w,"훅이 막는 일"); await until(() => turns().length === 3,"the hook",15000); assert.match(last(turns().at(-1)),/팀 규칙이 막았습니다/); await delay(4000); await typed(w,"금지된 일"); await until(() => turns().length === 5,"the rule",15000); assert.match(last(turns().at(-1)),/denied/);
        assert.deepEqual(snapshot(kept),before); const now = JSON.parse(readFileSync(join(profile,"claude/settings.json"),"utf8")), wanted = JSON.parse(inside["settings.json"]);
        // The container is the border there, so CCC sets this one value, as its guide says.
        assert.equal(now.permissions.defaultMode,"bypassPermissions"); for (const key of ["hooks","statusLine","env","outputStyle"]) assert.deepEqual(now[key],wanted[key]); for (const key of ["allow","deny","ask"]) assert.deepEqual(now.permissions[key],wanted.permissions[key]);
        await delay(4000); w.interrupt(); await delay(300); w.interrupt(); await until(() => containers(t.home).every(c => c.state === "exited"),"the container stops",20000);
    });
    await t.also("nothing of the container reached their own files",same);
},{claude,codex});
