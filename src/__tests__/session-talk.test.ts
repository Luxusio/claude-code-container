import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { saidFile } from "../agent/adapters/said-file.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { createAsks } from "../agent/application/asks.js";
import { createSaid, type SavedSaid } from "../agent/application/said.js";
import { transcript } from "../talk/adapters/transcript.js";
import { claudeLine } from "../talk/domain/claude.js";
import { codexLine } from "../talk/domain/codex.js";
import { finder, isUnanswered, talk, withStops } from "../talk/domain/entry.js";
import { matching, mention } from "../talk/domain/find.js";
import { filesIn, plainName, spoken, withFiles } from "../talk/domain/files.js";
import { madeBy } from "../../web/threads/model.js";
import { arrivedIn, beganOtherwise, cutOff, deliveredIn, doingNow, isDefinitelyFailed, parts, pending, summary, verbOf } from "../../web/talk/model.js";

const at = "2026-12-24T01:00:00.000Z", folders: string[] = [];
afterEach(() => { for (const f of folders.splice(0)) rmSync(f,{recursive:true,force:true}); });
const claude = (type: string, content: unknown, more = {}) => claudeLine({type,uuid:"u1",timestamp:at,message:{content},...more});

describe("a line of a conversation file", () => {
    it("tells no number of a thread as what the agent does now", () => {
        const step = (about: string) => doingNow({id:"s",at:1,kind:"step",tool:"mcp__ccc_agent__thread_message",about,state:"running"});
        expect(step(randomUUID())).toBe("스레드에 맡기기"); expect(step("영수증")).toBe("스레드에 맡기기 · 영수증");
    });
    it("of Claude is a message, an answer or a step", () => {
        expect(claude("user","고쳐 줘")).toMatchObject([{kind:"user",text:"고쳐 줘"}]);
        expect(claude("assistant",[{type:"thinking",thinking:"x"},{type:"text",text:"네"},{type:"tool_use",id:"t1",name:"Read",input:{file_path:"a.ts"}}]))
            .toMatchObject([{kind:"answer",text:"네"},{kind:"step",id:"t1",tool:"Read",about:"a.ts",state:"running"}]);
        expect(claude("user",[{type:"tool_result",tool_use_id:"t1",is_error:true}])).toEqual([{ends:"t1",failed:true}]);
        expect(claude("user",[{type:"text",text:"봐 줘"},{type:"image"}])).toMatchObject([{kind:"user",text:"봐 줘",files:1}]);
        expect(claude("user",[{type:"text",text:"[Request interrupted by user for tool use]"}])).toMatchObject([{kind:"note",what:"stopped"}]);
    });
    it("of Claude that only fills a turn without an answer is none, but a failure is", () => {
        const own = (more = {}) => claudeLine({type:"assistant",uuid:"u1",timestamp:at,message:{model:"<synthetic>",content:[{type:"text",text:"No response requested."}]},...more});
        expect(own()).toEqual([]); expect(own({isApiErrorMessage:true})).toMatchObject([{kind:"answer"}]);
    });
    it("shows where work was cut off that began before the session was opened again", () => {
        const user = {id:"a",at:1,kind:"user",text:"해 줘"} as const, step = {id:"b",at:2,kind:"step",tool:"Read",about:"",state:"running"} as const, answer = {id:"c",at:3,kind:"answer",text:"네"} as const, stopped = {id:"d",at:3,kind:"note",what:"stopped"} as const;
        expect(cutOff([user,step],5)).toEqual({next:undefined}); expect(cutOff([user,step,{...answer,at:6}],5)).toEqual({next:"c"});
        for (const all of [[],[user,answer],[user,step,stopped]]) expect(cutOff(all,5)).toBeUndefined();
    });
    it("of Claude that the user did not write is no message", () => {
        for (const more of [{isMeta:true},{isSidechain:true},{isCompactSummary:true}]) expect(claude("user","x",more)).toEqual([]);
        expect(claude("user","<local-command-caveat>x</local-command-caveat>")).toEqual([]);
        const filled = (model: string, text: string) => claudeLine({type:"assistant",uuid:"a",timestamp:at,message:{role:"assistant",model,content:[{type:"text",text}]}});
        expect(filled("<synthetic>","No response requested.")).toEqual([]);
        expect([filled("<synthetic>","API Error: 500"),filled("claude-opus-5","No response requested.")]).toMatchObject([[{kind:"answer"}],[{kind:"answer"}]]);
        expect(claudeLine({type:"user"})).toEqual([{unknown:true}]);
        // What Claude adds itself: the end of a turn that broke off says nothing, a failure does.
        const own = (text: string) => claudeLine({type:"assistant",uuid:"u1",timestamp:at,message:{model:"<synthetic>",content:[{type:"text",text}]}});
        expect(own("No response requested.")).toEqual([]);
        expect(own("API Error: 500")).toMatchObject([{kind:"answer",text:"API Error: 500"}]);
        expect(claude("assistant",[{type:"text",text:"No response requested."}])).toMatchObject([{kind:"answer"}]);
        expect(claude("assistant",[{type:"hologram"},{type:"text",text:"네"}])).toMatchObject([{unknown:true},{kind:"answer"}]);
        for (const odd of [null,1,"x",{},{type:"new-kind",uuid:"a",timestamp:at}]) expect(claudeLine(odd)).toEqual([]);
    });
    it("of Claude that a plugin said has only the words of the plugin", () => {
        expect(claudeLine({type:"user",uuid:"p",timestamp:at,message:{content:"The ccc-link plugin sent a message:\nGo on.\n\nThis is how Claude Code surfaces it."},pluginPrompt:{name:"ccc-link",text:"Go on."}})).toMatchObject([{kind:"user",text:"Go on."}]);
    });
    it("of Claude that arrived while it worked is a message too", () => {
        const queued = (prompt: unknown, more: object) => claudeLine({type:"attachment",uuid:"q",timestamp:at,attachment:{type:"queued_command",prompt,...more}});
        expect(queued("이것도 봐 줘",{commandMode:"prompt",origin:{kind:"human"}})).toMatchObject([{kind:"user",id:"q",text:"이것도 봐 줘"}]);
        expect(queued([{type:"text",text:"그림"},{type:"image"}],{origin:{kind:"human"}})).toMatchObject([{kind:"user",text:"그림",files:1}]);
        expect(queued("<task-notification><summary>x</summary></task-notification>",{commandMode:"task-notification",origin:{kind:"task-notification"}})).toMatchObject([{kind:"wrapped",proof:"given"}]);
        expect(claudeLine({type:"attachment",uuid:"q",timestamp:at,attachment:{type:"environment"}})).toEqual([]);
    });
    it("of Codex has the same meanings", () => {
        const line = (payload: object, type = "response_item") => codexLine({timestamp:at,type,payload},7);
        expect(line({type:"message",role:"user",content:[{type:"input_text",text:"<environment_context>x"}]})).toEqual([]);
        expect(line({type:"message",role:"user",content:[{type:"input_text",text:"고쳐 줘"},{type:"input_image"}]})).toMatchObject([{kind:"user",id:"line:7",text:"고쳐 줘",files:1}]);
        expect(line({type:"message",role:"assistant",content:[{type:"output_text",text:"네"}]})).toMatchObject([{kind:"answer",text:"네"}]);
        expect(line({type:"message",role:"developer",content:[{type:"input_text",text:"x"}]})).toEqual([]);
        expect(line({type:"function_call",call_id:"c",name:"shell",arguments:'{"command":["bash","-lc","npm test"]}'})).toMatchObject([{kind:"step",id:"c",about:"npm test"}]);
        expect(line({type:"custom_tool_call",call_id:"d",name:"apply_patch",input:"*** Begin Patch\n*** Update File: a.ts\n"})).toMatchObject([{about:"a.ts"}]);
        expect(line({type:"function_call_output",call_id:"c",output:"ok"})).toEqual([{ends:"c",failed:false}]);
    });
    it("of a script of Codex says what the script did, and not that there was one", () => {
        const all = talk(), take = (payload: object, type = "response_item") => { for (const told of codexLine({timestamp:at,type,payload},7)) all.take(told); };
        const did = (item: object) => { take({type:"item_completed",item:{status:"completed",...item}},"event_msg"); }, script = (id: string) => { take({type:"custom_tool_call",call_id:id,name:"exec",input:"text(await tools.x())"}); };
        const over = (id: string, how: string) => { take({type:"custom_tool_call_output",call_id:id,output:[{type:"input_text",text:"Script " + how + "\nWall time 1 seconds"}]}); };
        script("a");
        expect(all.read().entries).toMatchObject([{tool:"exec",about:"",state:"running"}]);
        did({type:"McpToolCall",id:"exec-1",server:"ccc_agent",tool:"thread_start",arguments:{title:"할인율 적용",task:"x"}});
        did({type:"CommandExecution",id:"exec-2",command:["pwsh.exe","-Command","git status"],status:"failed"});
        did({type:"FileChange",id:"exec-3",changes:{"C:\\shop\\cart.js":{type:"update"}}});
        // Outside of a script Codex writes the same a second time.
        did({type:"McpToolCall",id:"call_9",server:"ccc_agent",tool:"thread_list"});
        over("a","completed");
        script("b"); over("b","failed");
        expect(all.read().entries.map(e => e.kind === "step" && [e.tool,e.about,e.state])).toEqual([["mcp__ccc_agent__thread_start","할인율 적용","done"],["exec_command","git status","failed"],["apply_patch","cart.js","done"],["exec","","failed"]]);
    });
});

it("names a tool of a server that Codex used, and keeps the indentation of pasted code", () => {
    const codex = (payload: object) => codexLine({timestamp:at,type:"response_item",payload},7), code = "    if (a) {\n        b();\n    }";
    expect(codex({type:"function_call",call_id:"c",name:"file_show",namespace:"mcp__ccc_agent",arguments:"{}"})).toMatchObject([{tool:"mcp__ccc_agent__file_show"}]);
    expect(codex({type:"message",role:"user",content:[{type:"input_text",text:"\n" + code + "\n"}]})).toMatchObject([{text:code}]);
    expect(claude("user","\n" + code + "\n")).toMatchObject([{text:code}]);
});
it("knows that a command of Codex failed or was not allowed, although its output does not say so", () => {
    const steps = talk(), take = (type: string, payload: object) => { for (const told of codexLine({timestamp:at,type,payload},7)) steps.take(told); };
    for (const [id,status] of [["c1","failed"],["c2","declined"],["c3","completed"]]) {
        take("response_item",{type:"function_call",call_id:id,name:"exec_command",arguments:'{"cmd":"x"}'});
        take("event_msg",{type:"item_completed",item:{type:"CommandExecution",id,status}});
        take("response_item",{type:"function_call_output",call_id:id,output:"Process exited"});
    }
    expect(steps.read().entries.map(e => e.kind === "step" && e.state)).toEqual(["failed","refused","done"]);
});

it("keeps the words of the user through a long piece of work, and says where steps are left out", () => {
    const all = talk(3), step = (id: string) => { all.take({id,at:2,kind:"step",tool:"Bash",about:"",state:"running"}); }, ids = () => all.read().entries.map(e => e.id);
    all.take({id:"asked",at:1,kind:"user",text:"해 줘"});
    for (const id of ["1","2","3"]) step(id);
    expect(all.read()).toMatchObject({entries:[{id:"asked"},{id:"1"},{id:"2"},{id:"3"}],more:false});
    step("4"); step("5");
    all.take({ends:"4",failed:false});
    expect(all.read()).toMatchObject({entries:[{id:"asked"},{kind:"note",what:"left"},{id:"3"},{id:"4",state:"done"},{id:"5"}],more:false});
    // Without the words before them older steps say nothing.
    for (const id of ["a","b","c"]) all.take({id,at:3,kind:"answer",text:id});
    expect(ids()).toEqual(["3","4","5","a","b","c"]);
    all.take({id:"d",at:4,kind:"user",text:"d"});
    expect(all.read()).toMatchObject({entries:[{id:"b"},{id:"c"},{id:"d"}],more:true});
});

describe("a conversation file", () => {
    it("is followed while it grows, also within a line and within a letter", async () => {
        const folder = mkdtempSync(join(tmpdir(),"talk-")), path = join(folder,"a.jsonl"); folders.push(folder);
        const line = (id: string, text: string) => JSON.stringify({type:"user",uuid:id,timestamp:at,message:{content:text}}) + "\n";
        writeFileSync(path,line("a","하나"));
        const file = transcript([path],claudeLine), first = await file.read();
        expect(first.entries).toHaveLength(1);
        expect((await file.read()).version).toBe(first.version);
        const bytes = Buffer.from(line("b","둘")), cut = bytes.indexOf(Buffer.from("둘")) + 1;
        appendFileSync(path,bytes.subarray(0,cut));
        expect((await file.read()).entries).toHaveLength(1);
        appendFileSync(path,bytes.subarray(cut));
        expect((await file.read()).entries.at(-1)).toMatchObject({text:"둘"});
        writeFileSync(path,line("c","새"));
        expect((await file.read()).entries).toMatchObject([{id:"c"}]);
    });
});

describe("what the user says to a session", () => {
    const made = () => { let now = 1_000_000; const wake = vi.fn(); return {said:createSaid(() => now,wake),wake,later:(ms: number) => { now += ms; }}; };
    it("is refused unless its CLI listens", () => {
        const {said,later} = made();
        expect(() => said.say("s","1","a")).toThrow();
        said.asked("s",false);
        said.say("s","1","a");
        later(60_000);
        expect(said.read("s").listens).toBe(false);
        expect(() => said.say("s","2","b")).toThrow();
    });
    it("is handed over once, in order, when the CLI is idle", () => {
        const {said,wake} = made();
        said.asked("s",true);
        said.say("s","1","a"); said.say("s","1","a"); said.say("s","2","b");
        expect(wake).toHaveBeenCalledTimes(2);
        expect(() => said.say("s","1","other")).toThrow();
        expect(said.asked("s",true)).toBeUndefined();
        expect(said.asked("s",false)).toEqual({op:"prompt",ids:["1"],text:"a",asUser:true});
        said.entered("s",["1"]);
        expect(said.read("s")).toMatchObject({busy:true,entered:["1"],said:[{id:"1",reach:"entered"},{id:"2",reach:"waiting"}]});
        said.settle("s",text => text === "a");
        expect(said.read("s").said).toHaveLength(1);
        expect(said.asked("s",true)).toBeUndefined();
        expect(said.unsay("s","2")).toBe(true);
        expect(said.asked("s",false)).toBeUndefined();
    });
    it("is never handed over again by itself if nobody knows whether it arrived", () => {
        const {said} = made();
        said.asked("s",false);
        said.say("s","1","a");
        said.asked("s",false);
        expect(said.asked("s",false)).toBeUndefined();
        expect(said.read("s").said).toMatchObject([{id:"1",reach:"unsure"}]);
    });
    it("tells what was taken back, and keeps when the user stopped, also for the session that goes on", () => {
        const {said} = made();
        said.asked("s",true);
        said.say("s","1","a");
        said.unsay("s","1");
        said.stopped("s","talk",5000); said.stopped("s");
        said.end("s");
        said.carry("s","t");
        expect(said.read("t")).toMatchObject({said:[],taken:["1"],stops:[{at:995_000,conversation:"talk"},{at:1_000_000}]});
    });
    it("shows a stop once, whether its CLI wrote it down or not", () => {
        const user = {kind:"user",id:"u",at:10,text:"a"} as const, later = {kind:"user",id:"v",at:30,text:"b"} as const, own = {kind:"note",id:"n",at:21,what:"stopped"} as const;
        expect(withStops([user,later],[{at:20}])).toMatchObject([user,{kind:"note",what:"stopped",at:20},later]);
        expect(isUnanswered(withStops([user],[{at:20}]))).toBe(false);
        expect(withStops([user,own,later],[{at:20}])).toEqual([user,own,later]);
        expect(withStops([user],[{at:5}])).toEqual([user]);
        // The session shows another conversation than the one in which the user stopped.
        expect(withStops([user],[{at:20,conversation:"a"}],"b")).toEqual([user]);
        expect(withStops([user],[{at:20,conversation:"a"}],"a")).toHaveLength(2);
    });
    it("finds a message before which CCC put a word", () => {
        expect(finder([{kind:"user",id:"u",at:10,text:"Message: /home/a 봐"}])("/home/a 봐",5)).toBe(true);
    });
    it("tells what the user did not allow from what failed", () => {
        const at = "2026-01-01T00:00:00Z", result = {type:"tool_result",tool_use_id:"t",is_error:true};
        expect(claudeLine({type:"user",uuid:"a",timestamp:at,permissionDecision:{decision:"reject"},message:{content:[result]}})).toMatchObject([{ends:"t",refused:true}]);
        expect(claudeLine({type:"user",uuid:"a",timestamp:at,message:{content:[result]}})[0]).not.toHaveProperty("refused");
        // Claude Code says it in this way when the person presses No. What it stopped while it ran had been allowed.
        expect(claudeLine({type:"user",uuid:"a",timestamp:at,toolDenialKind:"user-rejected",toolDenialBeforeRun:true,toolDenialByPerson:true,message:{content:[result]}})).toMatchObject([{ends:"t",refused:true}]);
        expect(claudeLine({type:"user",uuid:"a",timestamp:at,toolDenialKind:"user-rejected",toolCallEnded:"stopped_during_run",toolDenialByPerson:true,message:{content:[result]}})[0]).not.toHaveProperty("refused");
        const known = talk();
        known.take({kind:"step",id:"t",at:1,tool:"Bash",about:"",state:"running"});
        known.take({ends:"t",failed:true,refused:true});
        expect(known.read().entries).toMatchObject([{state:"refused"}]);
    });
    it("can stop only a turn that runs", () => {
        const {said} = made();
        said.asked("s",false); said.stop("s");
        expect(said.asked("s",false)).toBeUndefined();
        said.asked("s",true); said.stop("s");
        expect(said.asked("s",true)).toEqual({op:"stop"});
        expect(said.asked("s",true)).toBeUndefined();
    });
});

describe("attached files", () => {
    it("stand below the words and are found there again", () => {
        const said = withFiles("봐 줘",["/a/b/결제 화면.png","/a/c.pdf"]);
        expect(filesIn(said)).toEqual({text:"봐 줘",paths:["/a/b/결제 화면.png","/a/c.pdf"]});
        expect(filesIn(withFiles("",["/a"]))).toEqual({text:"",paths:["/a"]});
        for (const [text,kept] of [["\n \r\n    if (a) {\n\t\tb();\n    }\n \n","    if (a) {\n\t\tb();\n    }"],["  말","  말"],[" \n\t\n",""]]) expect(spoken(text)).toBe(kept);
        expect(filesIn("Attached files:\nnothing")).toEqual({text:"Attached files:\nnothing",paths:[]});
    });
    it("get a name that stays in its folder", () => {
        expect(plainName("../../etc/passwd")).not.toMatch(/^\.|\//);
        expect(plainName("a\nb$(x).png")).toBe("a_b$(x).png");
        expect(plainName("...")).toBe("file");
        expect(plainName(plainName("가".repeat(300) + ".png"))).toBe(plainName("가".repeat(300) + ".png"));
    });
});

it("shows steps in a row as one line, and what was sent until the conversation has it", () => {
    const step = (id: string, tool: string) => ({id,at:1,kind:"step" as const,tool,about:"",state:"done" as const});
    const all = parts([step("1","Read"),step("2","Read"),step("3","Bash"),{id:"4",at:2,kind:"answer",text:"x"},step("5","Edit")]);
    expect(all.map(p => p.kind)).toEqual(["steps","answer","steps"]);
    expect(all[0].kind === "steps" && summary(all[0].steps)).toBe("파일 읽기 2 · 명령 실행");
    // Claude has a tool of its own for the shell of Windows.
    expect(summary([step("1","Bash"),step("2","PowerShell")] as never)).toBe("명령 실행 2");
    const own = [{id:"a",text:"a",at:1,sent:true},{id:"b",text:"b",at:2,sent:true},{id:"c",text:"c",at:3,sent:false}];
    expect(pending(own,{entries:[],entered:["a"],said:[{id:"d",text:"d",at:4,reach:"waiting"}]}).map(o => o.id + o.state)).toEqual(["bunsure","csending","dwaiting"]);
});

it("does not show a message twice when the conversation has it before its CLI says so", () => {
    const own = [{id:"a",text:"같은 말",at:5000,sent:true},{id:"b",text:"같은 말",at:6000,sent:true}], said = own.map(o => ({id:o.id,text:o.text,at:o.at,reach:"handed" as const}));
    expect(pending(own,{entered:[],said,entries:[{id:"0",kind:"user",at:1000,text:"같은 말",files:0},{id:"1",kind:"user",at:5500,text:"같은 말",files:0}]}).map(o => o.id)).toEqual(["b"]);
});
it("still shows a message that its CLI refused, although an equal one is there", () => {
    const entries = [{id:"0",kind:"user" as const,at:6000,text:"계속",files:0}];
    expect(pending([{id:"a",text:"계속",at:5500,sent:true}],{entered:[],said:[{id:"a",text:"계속",at:5500,reach:"refused"}],entries}).map(o => o.state)).toEqual(["refused"]);
});
it("knows that the message arrived with which a session was opened, also after its beginning left the page", () => {
    const own = {id:"a",text:"시작해 줘",at:5000,sent:true,opens:true as const}, step = {id:"9",kind:"step" as const,at:9000,tool:"Read",about:"",state:"done" as const};
    expect(pending([own],{entered:[],said:[],entries:[step]})).toEqual([]);
    expect(pending([own],{entered:[],said:[],entries:[{...step,at:4000}]}).map(o => o.state)).toEqual(["unsure"]);
    // The user said something else there first. The page shows only the end of a long conversation, so it notes that while it sees the beginning.
    const other = {id:"1",kind:"user" as const,at:6000,text:"다른 말",files:0}, now = {entered:[],said:[],entries:[other,step]};
    expect(pending([own],now).map(o => o.state)).toEqual(["unsure"]); expect(beganOtherwise(own,now)).toBe(true);
    expect(beganOtherwise(own,{entries:[{...other,text:own.text},{...other,id:"2"}]})).toBe(false); expect(beganOtherwise(own,{entries:[step]})).toBe(false);
    // An earlier conversation that goes on is long, but nothing since then is missing if older entries are there.
    const long = {entered:[],said:[],entries:[{...other,id:"0",at:1000},other,step],more:true};
    expect(pending([own],long).map(o => o.state)).toEqual(["unsure"]); expect(beganOtherwise(own,long)).toBe(true);
    expect(beganOtherwise(own,{entries:[other],more:true})).toBe(false); expect(pending([own],{...now,more:true})).toEqual([]);
    expect(pending([own],{entered:[],said:[{...own,reach:"waiting"}],entries:[step]}).map(o => o.state)).toEqual(["waiting"]);
});
it("has words for every tool that CCC gives a session", () => {
    const root = join(import.meta.dirname,".."), files = readdirSync(root,{recursive:true,encoding:"utf8"}).filter(f => /[/\\]presentation[/\\].*\.ts$|adapters[/\\]rpc\.ts$/.test(f));
    const names = files.flatMap(f => [...readFileSync(join(root,f),"utf8").matchAll(/registerTool\("(\w+)"/g)].map(m => m[1]));
    expect(names).toContain("task_show");
    expect(names.filter(name => verbOf("mcp__ccc_agent__" + name).includes(name))).toEqual([]);
});
it("names a tool of CCC only if it is one", () => {
    expect(["mcp__ccc_agent__thread_start","mcp__other__thread_start","mcp__notes__file_show","Read"].map(verbOf)).toEqual(["스레드에 맡기기","other · thread_start","notes · file_show","파일 읽기"]);
    const step = (tool: string) => ({id:tool,kind:"step" as const,at:1,tool,about:"일",state:"done" as const});
    expect(madeBy([step("mcp__other__thread_start"),step("mcp__ccc_agent__thread_start")],[])).toHaveLength(1);
    expect(madeBy([{...step("mcp__ccc_agent__thread_start"),state:"refused"}],[])).toEqual([]);
});
it("reads the waiting messages that an earlier version stored", () => {
    const home = temporaryHome(), id = randomUUID(), folder = join(home,".ccc/server/said"), said = [{id:"1",text:"일",at:1,reach:"waiting"}], report = vi.fn();
    vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home);
    try {
        saidFile(id,report).keep({}); writeFileSync(join(folder,id + ".json"),JSON.stringify({version:1,sessions:{s:{said,done:[]}}}),{mode:0o600});
        expect(saidFile(id,report).read()).toEqual({s:{said,done:[]}}); expect(report).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); }
});
it("puts aside what a later version stored before it writes, and never the text of a file that it can read", () => {
    const home = temporaryHome(), id = randomUUID(), folder = join(home,".ccc/server/said"), file = join(folder,id + ".json"), report = vi.fn(), later = JSON.stringify({version:99,sessions:{s:{words:"일"}}});
    vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home);
    try {
        saidFile(id,report).keep({}); writeFileSync(file,later,{mode:0o600});
        const store = saidFile(id,report);
        expect(store.read()).toEqual({}); expect(report).toHaveBeenCalledTimes(1);
        expect(readFileSync(file,"utf8")).toBe(later);
        store.keep({}); store.keep({});
        const aside = readdirSync(folder).filter(name => name !== id + ".json");
        expect(aside).toEqual([expect.stringMatching(/\.\d+\.unreadable$/)]);
        expect(readFileSync(join(folder,aside[0]),"utf8")).toBe(later);
    } finally { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); }
});
it("shows the second of two equal messages while it waits", () => {
    const own = [{id:"a",text:"계속",at:5000,sent:true},{id:"b",text:"계속",at:5100,sent:true}], entries = [{id:"0",kind:"user" as const,at:6000,text:"계속",files:0}];
    const said = [{id:"b",text:"계속",at:5100,reach:"handed" as const}];
    expect(pending(own,{entered:["a"],said:[{...said[0],reach:"waiting"}],entries}).map(o => o.id + o.state)).toEqual(["bwaiting"]);
    // Its CLI took the first one, and nobody knows of the second one yet.
    expect(pending(own,{entered:["a"],said,entries}).map(o => o.id)).toEqual(["b"]);
    expect(pending(own,{entered:["a"],said,entries:[...entries,{...entries[0],id:"1",at:7000}]})).toEqual([]);
    // Also in a window that wrote neither.
    expect(pending([],{entered:["a"],said:[{...said[0],reach:"waiting"}],entries}).map(o => o.id)).toEqual(["b"]);
});
it("never swallows a definitively failed message when an identical delivered message is in transcript (Pass 8 talk #2)", async () => {
    const {deliveredIn,arrivedIn} = await import("../../web/talk/model.js");
    const entries = [{id:"0",kind:"user" as const,at:5000,text:"계속",files:0}];
    const defFailed = {id:"f1",text:"계속",at:5200,sent:false,failed:"연결이 끊겼습니다."};
    // Definitively failed (!unsure, !left) must stay failed and never be treated as delivered/arrived:
    expect(deliveredIn(defFailed,{entered:[],said:[],entries})).toBe(false);
    expect(arrivedIn(defFailed,{entered:[],said:[],entries})).toBe(false);
    expect(pending([defFailed],{entered:[],said:[],entries}).map(o => o.id + ":" + o.state)).toEqual(["f1:failed"]);
    // And it must NOT consume the transcript entry meant for a subsequent unsure/sent message with identical text!
    const realSent = {id:"u1",text:"계속",at:5300,sent:true,unsure:true as const};
    expect(pending([defFailed,realSent],{entered:[],said:[],entries}).map(o => o.id + ":" + o.state)).toEqual(["f1:failed"]);
    // Meanwhile, unsure failed and reloaded left messages still match transcript normally:
    const unsureFailed = {id:"u2",text:"계속",at:5200,sent:false,failed:"확인 불가",unsure:true as const};
    expect(deliveredIn(unsureFailed,{entered:[],said:[],entries})).toBe(true);
    expect(pending([unsureFailed],{entered:[],said:[],entries})).toEqual([]);
    const leftFailed = {id:"l1",text:"계속",at:5200,sent:false,failed:"이전 창",left:true as const};
    expect(deliveredIn(leftFailed,{entered:[],said:[],entries})).toBe(true);
    expect(pending([leftFailed],{entered:[],said:[],entries})).toEqual([]);
});

describe("files of the project after an @", () => {
    it("begin a word and end at the caret", () => {
        expect(mention("여기 @car",7)).toEqual({query:"car",from:3});
        expect(mention("@",1)).toEqual({query:"",from:0});
        expect(mention("a@b.com",7)).toBeUndefined();
        expect(mention("@a b",4)).toBeUndefined();
    });
    it("come by their own name first", () => {
        expect(matching(["cart/index.ts","src/my-cart.ts","src/deep/cart.ts","src/cart.ts","x.ts"],"cart")).toEqual(["src/cart.ts","src/deep/cart.ts","src/my-cart.ts","cart/index.ts"]);
    });
});

describe("what was said, over a restart of the server", () => {
    const store = () => { let kept: SavedSaid = {}; return {read:() => structuredClone(kept),keep(next: SavedSaid) { kept = structuredClone(next); }}; };
    it("still waits, is known as unsure if it was on its way, and is never entered twice", () => {
        const kept = store(), before = createSaid(() => 100_000,() => {},kept);
        before.asked("s",false);
        for (const id of ["1","2","3"]) before.say("s",id,"text " + id);
        before.asked("s",false); before.entered("s",["1"]); before.asked("s",false);
        const after = createSaid(() => 101_000,() => {},kept);
        expect(after.read("s")).toMatchObject({listens:true,entered:["1"],said:[{id:"2",reach:"handed"},{id:"3",reach:"waiting"}]});
        after.say("s","1","text 1");
        expect(after.asked("s",false)).toMatchObject({ids:["3"]});
        expect(after.read("s").said).toMatchObject([{id:"2",reach:"unsure"},{id:"3",reach:"handed"}]);
        after.settle("s",text => text === "text 2");
        expect(after.read("s")).toMatchObject({entered:["1","2"],said:[{id:"3"}]});
    });
    it("is refused if it cannot be stored", () => {
        const said = createSaid(() => 100_000,() => {},{read:() => ({}),keep(next) { if (next.s?.said.length) throw new Error("disk"); }});
        said.asked("s",false);
        expect(() => said.say("s","1","a")).toThrow("disk");
        expect(said.read("s").said).toEqual([]);
    });
});

describe("what the user said to a session whose CLI is gone", () => {
    const store = () => { let kept: SavedSaid = {}; return {read:() => structuredClone(kept),keep(next: SavedSaid) { kept = structuredClone(next); }}; };
    const cut = (kept = store()) => {
        const said = createSaid(() => 100_000,() => {},kept);
        said.asked("s",false);
        for (const id of ["1","2","3"]) said.say("s",id,"text " + id);
        said.asked("s",false); said.entered("s",["1"]); said.asked("s",false);
        return {said,kept};
    };
    const there = [{id:"2",reach:"unsure"},{id:"3",reach:"kept"}];
    it("stays there, and only the user can send or drop it", () => {
        const {said} = cut();
        said.end("s");
        expect(said.read("s")).toMatchObject({listens:false,busy:false,said:there});
        expect(() => said.say("s","4","text 4")).toThrow();
        // The same words can stand in the conversation from before.
        said.settle("s",text => text === "text 3");
        expect(said.read("s").said).toHaveLength(2);
        expect(said.unsay("s","3")).toBe(true);
    });
    it("goes on with the conversation and is never sent by itself", () => {
        const {said,kept} = cut();
        said.end("s"); said.asked("next",false); said.carry("s","next");
        expect(kept.read()).toMatchObject({next:{said:there,done:["1"]}});
        expect(kept.read().s).toBeUndefined();
        expect(said.asked("next",false)).toBeUndefined();
        expect(said.read("next")).toMatchObject({listens:true,said:there});
        said.unsay("next","3"); said.say("next","5","text 3");
        expect(said.asked("next",false)).toMatchObject({ids:["5"]});
    });
    it("is kept by the next server, until no list has the session", () => {
        const {kept} = cut(), after = createSaid(() => 101_000,() => {},kept,() => false);
        expect(after.read("s")).toMatchObject({listens:false,said:there});
        after.prune(id => id === "s");
        expect(after.read("s").said).toHaveLength(2);
        after.prune(() => false);
        expect(kept.read()).toEqual({});
    });
    it("leaves nothing behind if all of it arrived", () => {
        const kept = store(), said = createSaid(() => 100_000,() => {},kept);
        said.asked("s",false); said.end("s");
        expect(kept.read()).toEqual({});
    });
    it("never downgrades a confirmed entered message to unsure on busy end, carry, or restart (Pass 6 talk #1)", () => {
        // 1) Busy end with another message still waiting -> "1" dropped from said, kept in entered, unsay("1") refused!
        const kept1 = store(), said1 = createSaid(() => 100_000,() => {},kept1);
        said1.asked("s",false);
        said1.say("s","1","a");
        said1.say("s","2","b");
        said1.asked("s",false); // hands "1"
        said1.entered("s",["1"]); // still busy — NO asked("s", false)!
        said1.end("s");
        expect(said1.read("s")).toMatchObject({listens:false,busy:false,said:[{id:"2",reach:"kept"}],entered:["1"]});
        expect(said1.unsay("s","1")).toBe(false);
        expect(pending([{id:"1",text:"a",at:1,sent:true}],{entries:[],said:said1.read("s").said,entered:said1.read("s").entered}).map(m => ({id:m.id,state:m.state}))).toEqual([{id:"2",state:"kept"}]);
        expect(deliveredIn({id:"1",text:"a",at:1,sent:true},{entries:[],said:said1.read("s").said,entered:said1.read("s").entered})).toBe(true);

        // 2) Busy end when "1" was the ONLY message -> preserves entered:["1"] so client doesn't double-send, and prune still cleans up!
        const kept2 = store(), said2 = createSaid(() => 100_000,() => {},kept2);
        said2.asked("s",false);
        said2.say("s","1","a");
        said2.asked("s",false);
        said2.entered("s",["1"]);
        said2.end("s");
        expect(said2.read("s")).toMatchObject({said:[],entered:["1"]});
        expect(said2.unsay("s","1")).toBe(false);
        said2.prune(() => false);
        expect(kept2.read()).toEqual({});

        // 3) Busy carry("s", "next") without idle asked(false) -> next has entered:["1"], NOT unsure!
        const kept3 = store(), said3 = createSaid(() => 100_000,() => {},kept3);
        said3.asked("s",false);
        said3.say("s","1","a");
        said3.asked("s",false);
        said3.entered("s",["1"]);
        said3.asked("next",false);
        said3.carry("s","next");
        expect(said3.read("next")).toMatchObject({said:[],entered:["1"]});
        expect(said3.unsay("next","1")).toBe(false);
        said3.say("next","1","a");
        expect(said3.asked("next",false)).toBeUndefined();

        // 4) Server restart with isOpen: () => false while "1" has reach:"entered" -> restored with entered:["1"], NOT unsure!
        const kept4 = store(), before4 = createSaid(() => 100_000,() => {},kept4);
        before4.asked("s",false);
        before4.say("s","1","a");
        before4.asked("s",false);
        before4.entered("s",["1"]);
        const after4 = createSaid(() => 101_000,() => {},kept4,() => false);
        expect(after4.read("s")).toMatchObject({said:[],entered:["1"]});
        expect(after4.unsay("s","1")).toBe(false);
    });
});

describe("what a CLI asks", () => {
    const ask = {id:"a",tool:"Bash",about:{command:"rm x"}}, choice = {id:"b",tool:"AskUserQuestion",about:{},choices:[{question:"어디?",options:[{label:"여기"}]}]};
    it("waits for one answer", async () => {
        const asks = createAsks(() => 1000), waiting = asks.wait("s",ask,new AbortController().signal);
        expect(asks.read("s")).toMatchObject([{id:"a"}]);
        asks.answer("s","a",{allow:true});
        expect(await waiting).toEqual({decision:{allow:true}});
        expect(() => { asks.answer("s","a",{allow:false}); }).toThrow();
        expect(asks.read("s")).toEqual([]);
    });
    it("keeps a question of CCC itself until the user decides, also after a decision that could not be carried out", async () => {
        let now = 1000; const asks = createAsks(() => now), decided = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue(undefined);
        asks.ask("s",ask,decided);
        now += 60_000; asks.settle("s",() => true); asks.gone("s","a");
        expect([asks.read("s").length,asks.pending("s")]).toEqual([1,true]);
        await expect(asks.answer("s","a",{allow:true})).rejects.toThrow("no");
        expect(asks.pending("s")).toBe(true);
        await asks.answer("s","a",{allow:false});
        expect(decided).toHaveBeenLastCalledWith({allow:false});
        expect([asks.read("s"),asks.pending("s")]).toEqual([[],false]);
    });
    it("tells when CCC itself begins and ends to ask, and since when", async () => {
        let now = 1000; const changed = vi.fn(), asks = createAsks(() => now,changed);
        void asks.wait("s",choice,new AbortController().signal);
        expect([asks.since("s"),changed.mock.calls.length]).toEqual([undefined,0]);
        asks.ask("s",ask,() => undefined);
        now = 2000; asks.ask("s",{...ask,id:"c"},() => undefined);
        expect(asks.read("s").map(a => [a.id,"own" in a])).toEqual([["b",false],["a",true],["c",true]]);
        expect(asks.since("s")).toBe(1000);
        await asks.answer("s","a",{allow:true});
        expect(asks.since("s")).toBe(2000);
        await asks.answer("s","c",{allow:false});
        expect([asks.since("s"),changed.mock.calls]).toEqual([undefined,[["s"],["s"],["s"],["s"]]]);
    });
    it("is gone when it was answered in the terminal, and stays while its hook only asks again", async () => {
        let now = 1000; const asks = createAsks(() => now), stop = new AbortController(), waiting = asks.wait("s",choice,stop.signal);
        stop.abort(); await waiting;
        expect(asks.read("s")).toHaveLength(1);
        now += 5000;
        expect(asks.read("s")).toHaveLength(0);
    });
    it("closes when its step has a result", async () => {
        const asks = createAsks(() => 1000), waiting = asks.wait("s",{...ask,use:"t1"},new AbortController().signal);
        asks.settle("s",a => a.use === "other");
        expect(asks.read("s")).toHaveLength(1);
        asks.settle("s",a => a.use === "t1");
        expect(asks.read("s")).toEqual([]);
        expect(await waiting).toEqual({over:true});
        expect(() => { asks.answer("s","a",{allow:true}); }).toThrow();
    });
    it("learns its step later, because the conversation had it only then", async () => {
        const asks = createAsks(() => 1000), first = new AbortController(), early = asks.wait("s",{...ask,use:undefined},first.signal);
        first.abort(); await early;
        const waiting = asks.wait("s",{...ask,use:"t1"},new AbortController().signal);
        asks.settle("s",a => a.use === "t1");
        expect(await waiting).toEqual({over:true});
    });
    it("takes no empty answer to a question", () => {
        const asks = createAsks(() => 1000); void asks.wait("s",choice,new AbortController().signal);
        expect(() => { asks.answer("s","b",{allow:true}); }).toThrow();
        asks.answer("s","b",{allow:true,answers:{"어디?":"여기"}});
    });
});

it("wakes a CLI that asked again while its question before was given up",async () => {
    const host = coordinator(() => { throw new Error("nothing starts"); },20000), {id,key} = host.open("codex");
    try {
        host.server.listen(0,"127.0.0.1");
        await once(host.server,"listening");
        const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port + "/link/next";
        const next = (busy: boolean, signal?: AbortSignal) => fetch(url,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify({busy}),signal}).then(r => r.json());
        // The turn ends, so the CLI gives up its question and asks a new one at once. Both reach the server in any order.
        const old = new AbortController(), before = next(true,old.signal).catch(() => "given up");
        await vi.waitFor(() => { expect(host.said.read(id).busy).toBe(true); });
        const now = next(false);
        await vi.waitFor(() => { expect(host.said.read(id).busy).toBe(false); });
        old.abort();
        expect(await before).toBe("given up");
        await new Promise(done => setTimeout(done,100));
        const own = randomUUID();
        host.said.say(id,own,"그다음 일");
        expect(await Promise.race([now,new Promise(done => setTimeout(done,2000,"asleep"))])).toMatchObject({op:"prompt",ids:[own],text:"그다음 일"});
    } finally { host.shutdown(); }
});

it("does not crash in talk().read() when left is newer than all remaining entries after gone deletions", () => {
    const t = talk(2);
    t.take({id:"w1",at:10,kind:"user",text:"hi"});
    t.take({id:"s1",at:11,kind:"step",tool:"Read",about:"1",state:"running"});
    t.take({id:"s2",at:12,kind:"step",tool:"Read",about:"2",state:"running"});
    t.take({id:"s3",at:13,kind:"step",tool:"Read",about:"3",state:"running"}); // evicts s1 -> left = 1
    // Delete the remaining steps s2 and s3 with gone:true so left (1) > all remaining places (0)
    t.take({ends:"s2",failed:false,gone:true});
    t.take({ends:"s3",failed:false,gone:true});
    const out = t.read();
    expect(out.entries).toEqual([
        {id:"w1",at:10,kind:"user",text:"hi"},
        {id:"left",at:10,kind:"note",what:"left"},
    ]);
});

it("deduplicates concurrent createShown().show() calls with the same id and reports whether mark() found the file", async () => {
    const {createShown} = await import("../talk/application/shown.js");
    let state: {shown: any[]; pins: Record<string,any[]>} = {shown:[],pins:{}};
    let taken = 0;
    const shown = createShown({
        store:() => ({read:() => state,update:change => { change(state); return undefined as never; }}),
        kept:() => undefined,
        async take(_p,_s,path) {
            taken++;
            await new Promise(done => setTimeout(done,20));
            return {id:"f1",name:path,size:1,at:1};
        },
        drop:() => undefined,
        conversation:() => undefined,
        family:p => [p],
        changed:() => undefined,
        now:() => 100,
        id:() => "same-id",
    });
    const [a,b] = await Promise.all([
        shown.show("p","s",["a.png"],undefined,"req-1"),
        shown.show("p","s",["a.png"],undefined,"req-1"),
    ]);
    expect(a.id).toBe("req-1");
    expect(b.id).toBe("req-1");
    expect(state.shown).toHaveLength(1);
    expect(taken).toBe(1);
    expect(shown.mark("p","missing",[{x:1,y:1,text:"hi"}])).toBe(false);
    expect(shown.mark("p","f1",[{x:1,y:1,text:"hi"}])).toBe(true);
});

it("arrivedIn confirms only messages accepted by server/CLI or found in entries (R5 H1)", () => {
    const base = {id:"m1",text:"중요한 부탁",at:100,sent:true,session:"s1"};
    const empty = {entries:[],said:[],entered:[] as string[],taken:[] as string[]};
    expect(arrivedIn(base,empty)).toBe(false);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"entered"}]})).toBe(true);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"waiting"}]})).toBe(true);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"handed"}]})).toBe(true);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"kept"}]})).toBe(false);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"unsure"}]})).toBe(false);
    expect(arrivedIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"refused"}]})).toBe(false);
    expect(arrivedIn(base,{...empty,entered:["m1"]})).toBe(true);
    expect(arrivedIn(base,{...empty,taken:["m1"]})).toBe(true);
    expect(arrivedIn(base,{...empty,entries:[{kind:"user",id:"u1",at:105,text:"중요한 부탁"}]})).toBe(true);
    // Long resumed conversation whose opening prompt scrolled off entries (`more: true` and all entries >= at).
    expect(arrivedIn({...base,opens:true},{...empty,more:true,entries:[{kind:"answer",id:"a1",at:200,text:"답"}]})).toBe(true);
    expect(arrivedIn({...base,opens:true},{...empty,more:false,entries:[{kind:"answer",id:"a1",at:200,text:"답"}]})).toBe(false);
    expect(arrivedIn(base,{...empty,more:true,entries:[{kind:"answer",id:"a1",at:200,text:"답"}]})).toBe(false);
});

it("deliveredIn distinguishes delivered messages from taken-back-only messages (Step 4 P2A-1 & P2A-2)", () => {
    const base = {id:"m1",text:"중요한 부탁",at:100,sent:true,session:"s1"};
    const empty = {entries:[],said:[],entered:[] as string[],taken:[] as string[]};
    expect(deliveredIn(base,empty)).toBe(false);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"entered"}]})).toBe(true);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"waiting"}]})).toBe(true);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"handed"}]})).toBe(true);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"kept"}]})).toBe(false);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"unsure"}]})).toBe(false);
    expect(deliveredIn(base,{...empty,said:[{id:"m1",text:base.text,at:100,reach:"refused"}]})).toBe(false);
    expect(deliveredIn(base,{...empty,entered:["m1"]})).toBe(true);
    expect(deliveredIn(base,{...empty,entries:[{kind:"user",id:"u1",at:105,text:"중요한 부탁"}]})).toBe(true);
    // Taken back in another window: arrivedIn clears it, but deliveredIn is false (so talkMark is NOT flushed).
    const takenOnly = {...empty,taken:["m1"]};
    expect(arrivedIn(base,takenOnly)).toBe(true);
    expect(deliveredIn(base,takenOnly)).toBe(false);
});

it("isDefinitelyFailed identifies local definite send failures without unsure/left flags (Pass-9 talk #2)", () => {
    const base = {id:"m1",text:"고쳐 줘",at:100,sent:false,session:"s1"};
    expect(isDefinitelyFailed({...base,failed:"꺼져 있습니다."})).toBe(true);
    expect(isDefinitelyFailed({...base,failed:"꺼져 있습니다.",unsure:true})).toBe(false);
    expect(isDefinitelyFailed({...base,failed:"꺼져 있습니다.",left:true})).toBe(false);
    expect(isDefinitelyFailed({...base,failed:undefined})).toBe(false);
});
