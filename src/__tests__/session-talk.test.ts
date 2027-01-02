import { wordsOf } from "../thread/domain/thread.js";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { saidFile } from "../agent/adapters/said-file.js";
import { temporaryHome } from "./helpers/terminal-owner.js";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { coordinator } from "../agent/adapters/server.js";
import { createAsks } from "../agent/application/asks.js";
import { createSaid, type SavedSaid } from "../agent/application/said.js";
import { transcript } from "../talk/adapters/transcript.js";
import { claudeLine, claudeLines } from "../talk/domain/claude.js";
import { codexLine } from "../talk/domain/codex.js";
import { isUnanswered, talk, type TalkEntry } from "../talk/domain/entry.js";
import { matching, mention } from "../talk/domain/find.js";
import { asWords, isCommand, saidWords } from "../slash/domain/index.js";
import { filesIn, plainName, spoken, withFiles } from "../talk/domain/files.js";
import { madeBy } from "../../web/threads/model.js";
import { awaited, awaitedWords, beganOtherwise, cutOff, doingNow, failureOf, missesAnswerIn, parts, pending, summary, verbOf } from "../../web/talk/model.js";

const at = "2026-12-24T01:00:00.000Z", folders: string[] = [];
afterEach(() => { for (const f of folders.splice(0)) rmSync(f,{recursive:true,force:true}); });
const claude = (type: string, content: unknown, more = {}) => claudeLine({type,uuid:"u1",timestamp:at,message:{content},...more});

describe("a line of a conversation file", () => {
    it("names those whose answers a conversation waits for, and how long already",() => {
        const job = (id: string, runtime: string, more = {}) => ({id,parent:"a",state:"running",createdAt:1000,refs:{runtime},agent:{job:true},...more});
        const jobs = awaited([job("1","codex"),job("2","antigravity",{createdAt:90_000}),job("3","claude",{state:"exited"}),job("4","claude",{parent:"b"}),job("5","claude",{agent:{}})],"a");
        expect([awaitedWords(jobs,30_000),awaitedWords(jobs,125_000)]).toEqual(["Codex, Antigravity의 답을 기다리는 중","Codex, Antigravity의 답을 기다리는 중 · 2분"]);
        expect(verbOf("mcp__ccc_agent__ask_agents")).toBe("다른 AI에게 묻기");
    });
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
        // As Claude Code 2.1.358 keeps the row of the plugin. Rows of others say nothing.
        const row = (name: string) => claudeLine({type:"system",subtype:"informational",uuid:"u1",timestamp:at,content:"Stopped by the user in CCC",pluginRow:{plugin:name.split(".")[0],name}});
        expect(row("ccc-link.stopped")).toMatchObject([{kind:"note",what:"stopped"}]); expect(row("notes.stopped")).toEqual([]);
    });
    it("of Claude that only fills a turn without an answer is none, but a failure is", () => {
        const own = (more = {}) => claudeLine({type:"assistant",uuid:"u1",timestamp:at,message:{model:"<synthetic>",content:[{type:"text",text:"No response requested."}]},...more});
        expect(own()).toEqual([]); expect(own({isApiErrorMessage:true})).toMatchObject([{kind:"answer",failed:"other"}]);
        expect(["rate_limit","authentication_failed"].flatMap(error => own({isApiErrorMessage:true,error}))).toMatchObject([{failed:"limit"},{failed:"login"}]);
    });
    // The words of Claude Code 2.1.358.
    it("of Claude tells whether it goes on by itself after a limit, and the page then does not ask to say the same again", () => {
        const failed = (error: string, text = "You've hit your 5-hour limit") => claudeLine({type:"assistant",uuid:"a",timestamp:at,isApiErrorMessage:true,error,message:{model:"<synthetic>",content:[{type:"text",text}]}}) as TalkEntry[];
        const says = (content: string) => claudeLine({type:"system",subtype:"informational",uuid:"n",timestamp:at,content}) as TalkEntry[], goesOn = says("Usage limit reached · set to continue automatically at 11:21pm"), stopped = says("Automatic continue stopped · the usage limit now resets more than 24 hours out");
        const whys = (...entries: TalkEntry[]) => parts(entries).map(p => p.kind === "failed" ? p.why : p.kind), limit = failed("rate_limit");
        expect(whys(...limit,...goesOn)).toEqual(["answer","resumes"]); expect(whys(...limit,...goesOn,...stopped)).toEqual(["answer","limit"]); expect(whys(...stopped,...limit)).toEqual(["answer","limit"]);
        expect(says("Usage limit reset · Continuing automatically")).toEqual([]); expect(whys(...failed("model_not_found"))).toEqual(["answer","model"]);
        const all = (...told: TalkEntry[]) => { const known = talk(); told.forEach((e,i) => { known.take({...e,id:String(i)}); }); return whys(...known.read().entries); }, more = {id:"m",at:1,kind:"user",text:"하나 더"} as const, answer = {id:"o",at:1,kind:"answer",text:"네"} as const;
        expect(all(...limit,...goesOn,more,...limit)).toEqual(["answer","resumes","user","answer","resumes"]); expect(all(...limit,...goesOn,answer,...limit).at(-1)).toBe("limit"); expect(all(...limit,...goesOn,more,...stopped,...limit).at(-1)).toBe("limit");
        expect(codexLine({type:"event_msg",timestamp:at,payload:{type:"task_complete",error:{message:"The model is not supported",codex_error_info:"model_not_found"}}},1)).toMatchObject([{kind:"failed",why:"model"}]);
        expect(failureOf("resumes","Claude",true)).toMatch(/스스로 이어서/); expect(failureOf("resumes","Claude",false)).toBe(failureOf("limit","Claude",true));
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
        // A tool of CCC is known as one, also where Codex calls it without a script. A thread that it started is shown below it.
        const [started] = line({type:"function_call",call_id:"t",name:"thread_start",namespace:"mcp__ccc_agent",arguments:'{"title":"장바구니","tool":"codex","task":"고치기"}'});
        expect(started).toMatchObject({tool:"mcp__ccc_agent__thread_start",about:"장바구니"});
        expect(madeBy([started as never],[])).toEqual([{thread:undefined,title:"장바구니",how:"started"}]);
        expect(line({type:"function_call",call_id:"a",name:"spawn_agent",namespace:"agents",arguments:"{}"})).toMatchObject([{tool:"spawn_agent"}]);
        expect(line({type:"function_call",call_id:"q",name:"request_user_input",arguments:'{"questions":[{"id":"w","question":"어디에 올릴까요?"}]}'})).toMatchObject([{about:"어디에 올릴까요?"}]);
        expect(verbOf("request_user_input")).toBe("질문");
        expect(line({type:"custom_tool_call",call_id:"d",name:"apply_patch",input:"*** Begin Patch\n*** Update File: a.ts\n"})).toMatchObject([{about:"a.ts"}]);
        expect(line({type:"function_call_output",call_id:"c",output:"ok"})).toEqual([{ends:"c",failed:false}]);
        expect(line({type:"message",role:"assistant",content:[{type:"output_text",text:"<proposed_plan>\n# 계획\n- 하나\n</proposed_plan>"}]})).toMatchObject([{kind:"answer",text:"# 계획\n- 하나\n"}]);
    });
    it("of Codex says why no answer came", () => {
        const why = (error?: object) => codexLine({timestamp:at,type:"event_msg",payload:{type:"task_complete",last_agent_message:null,error}},7);
        expect(why()).toEqual([]);
        // As Codex 0.180 writes them.
        for (const [error,cause] of [[{message:"You’ve hit your usage limit.",codex_error_info:"usage_limit_exceeded"},"limit"],[{message:"unexpected status 401",codex_error_info:{http_connection_failed:{http_status_code:401}}},"login"],
            [{message:"stream disconnected before completion: error sending request",codex_error_info:"other"},"connection"],[{message:"x",codex_error_info:{response_stream_disconnected:{http_status_code:null}}},"connection"],
            [{message:"{}",codex_error_info:"other"},"other"],[{message:"x"},"other"]] as const) expect(why(error)).toMatchObject([{kind:"failed",why:cause}]);
        // The user was told, so nothing is left to go on with after a restart.
        expect(isUnanswered([{id:"1",at:1,kind:"user",text:"해 줘"},{id:"2",at:2,kind:"failed",why:"limit"}])).toBe(false);
    });
    it("of Codex tells the files of a patch, a command that failed, and no summary for itself", () => {
        const all = talk(), take = (payload: object, type = "response_item") => { for (const told of codexLine({timestamp:at,type,payload},7)) all.take(told); };
        const run = (id: string, item: object) => { take({type:"function_call",call_id:id,name:"exec_command",arguments:'{"cmd":"cat a"}'}); take({type:"item_completed",item:{id,...item}},"event_msg"); take({type:"function_call_output",call_id:id,output:"x"}); };
        run("a",{type:"CommandExecution",status:"failed"}); run("b",{type:"CommandExecution",status:"completed"});
        run("c",{type:"FileChange",status:"completed",changes:{"/shop/a.js":{},"/shop/b.js":{}}});
        expect(all.read().entries.map(e => e.kind === "step" && [e.tool,e.about,e.state])).toEqual([["exec_command","cat a","failed"],["exec_command","cat a","done"],["apply_patch","a.js, b.js","done"]]);
        take({type:"message",role:"assistant",content:[{type:"output_text",text:"요약"}]}); take({message:"Another language model …\n요약"},"compacted");
        expect(all.read().entries.slice(3)).toMatchObject([{kind:"note",what:"summary"}]);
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

describe("a conversation of Claude that goes on from an earlier place", () => {
    const said = (uuid: string, parentUuid: string | null | undefined, content: unknown = uuid) => ({type:"user",uuid,parentUuid,timestamp:at,message:{content}});
    const answer = (uuid: string, parentUuid: string) => ({type:"assistant",uuid,parentUuid,timestamp:at,message:{content:[{type:"text",text:uuid}]}});
    const begun = [said("하나",null),answer("a1","하나"),said("둘","a1"),answer("a2","둘")];
    const backs = (...lines: object[]) => { const read = claudeLines(); return lines.flatMap((line,i) => read(line,i + 1)).flatMap(t => "kind" in t && t.kind === "note" && t.what === "back" ? [[t.id.slice(5),t.to]] : []); };
    it("says so before the words that follow a step back", () => {
        expect(backs(...begun,said("셋","a2"))).toEqual([]);
        expect(backs(...begun,said("다시","a1"),answer("a3","다시"),said("그다음","a3"))).toEqual([["다시","하나"]]);
        expect(backs(...begun,said("처음부터",null))).toEqual([["처음부터",undefined]]);
    });
    it("says so each time when two programs write to it", () => {
        expect(backs(...begun,said("왼쪽","a2"),answer("l","왼쪽"),said("오른쪽","a2"),answer("r","오른쪽"),said("왼쪽 또","l"))).toEqual([["오른쪽","둘"],["왼쪽 또","왼쪽"]]);
    });
    it("takes a summary, several steps at once and words during the work for no step back", () => {
        const step = (uuid: string, parentUuid: string) => ({type:"assistant",uuid,parentUuid,timestamp:at,message:{content:[{type:"tool_use",id:uuid,name:"Read",input:{}}]}});
        const result = (uuid: string, parentUuid: string) => said(uuid,parentUuid,[{type:"tool_result",tool_use_id:parentUuid}]);
        expect(backs(...begun,{type:"system",subtype:"compact_boundary",uuid:"s",parentUuid:null,logicalParentUuid:"a2",timestamp:at},said("셋","s"),answer("a3","셋"),said("넷","a3"))).toEqual([]);
        expect(backs(said("하나",null),step("t1","하나"),step("t2","t1"),result("r1","t1"),{type:"attachment",uuid:"q",parentUuid:"r1",timestamp:at,attachment:{type:"queued_command",prompt:"끼어든 말"}},result("r2","t2"),answer("a1","r2"),said("둘","a1"))).toEqual([]);
    });
    it("says nothing where the file does not tell, and begins anew when it is read again", () => {
        expect(backs(said("하나",undefined),said("둘",undefined))).toEqual([]);
        expect(backs(said("하나","cut"),said("둘","cut"))).toEqual([]);
        expect(backs(said("하나",null),said("x","y"),said("y","x"))).toEqual([]);
        const read = claudeLines();
        for (const again of [1,2]) expect(begun.flatMap((line,i) => read(line,i + 1)).filter(t => "kind" in t && t.kind === "note"),String(again)).toEqual([]);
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
    it("get a name that Claude Code reads without asking: no dot or space at the end, no short name of Windows", () => {
        for (const [given,name] of [["끝에 점.","끝에 점"],["초안...","초안"],["초안 . ","초안"],["v1.2 정리.txt.","v1.2 정리.txt"],["보고서~1.txt","보고서_1.txt"],["~메모~.txt","~메모~.txt"]]) expect(plainName(given)).toBe(name);
        for (const mark of [" ","."]) { const cut = plainName("가".repeat(59) + mark + "나".repeat(30)); expect([cut,plainName(cut)]).toEqual(["가".repeat(59),cut]); }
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

it("shows what waits in the order in which the server got it, in the window that wrote it too", () => {
    const said = [{id:"left",text:"왼쪽",at:20,reach:"waiting" as const},{id:"right",text:"오른쪽",at:30,reach:"waiting" as const}], ids = (own: Parameters<typeof pending>[0]) => pending(own,{entries:[],entered:[],said}).map(o => o.id);
    // The one on the right was sent first, and its request arrived later.
    expect(ids([{id:"right",text:"오른쪽",at:5,sent:true}])).toEqual(["left","right"]);
    expect(ids([{id:"left",text:"왼쪽",at:10,sent:true}])).toEqual(["left","right"]);
    expect(ids([])).toEqual(["left","right"]);
});
it("keeps a message in sight that its CLI took and could not write down, for example on a full disk", () => {
    const at = Date.now() - 60_000, own = [{id:"a",text:"가득 찬 동안",at,after:"0",sent:true}], now = {entered:["a"],said:[],busy:false,readable:true}, before = {id:"0",kind:"answer" as const,at:at - 1000,text:"앞의 답"};
    expect(pending(own,{...now,entries:[before]}).map(o => o.state)).toEqual(["unwritten"]);
    // Nobody knows what is missing in a conversation that was not found or cannot be read.
    expect(pending(own,{...now,readable:false,entries:[before]})).toEqual([]);
    // Something came since then, so it is there in other words. While the CLI works, and right after, it may still come.
    expect(pending(own,{...now,entries:[before,{...before,id:"1",at:at + 500}]})).toEqual([]);
    expect(pending(own,{...now,busy:true,entries:[before]})).toEqual([]);
    // The clock of the page is an hour ahead of the one of the CLI.
    expect(pending(own,{...now,entries:[before,{...before,id:"1",at:at - 3_600_000}]})).toEqual([]);
    expect(pending([{...own[0],at:Date.now()}],{...now,entries:[before]})).toEqual([]);
});
it("tells that an answer is missing once its CLI is done, and not while it can still come", () => {
    const at = Date.now() - 60_000, said = {id:"1",kind:"user" as const,at,text:"가득 찬 동안",files:0};
    expect(missesAnswerIn([said],true)).toBe(0);
    expect([missesAnswerIn([said],false),missesAnswerIn([said,{id:"2",kind:"answer",at,text:"답"}],true),missesAnswerIn([said,{id:"2",kind:"note",at,what:"stopped"}],true),missesAnswerIn([],true)]).toEqual([Infinity,Infinity,Infinity,Infinity]);
    const soon = missesAnswerIn([{...said,at:Date.now()}],true);
    expect(soon).toBeGreaterThan(0); expect(soon).toBeLessThanOrEqual(5000);
});
it("does not show a message twice when the conversation has it before its CLI says so", () => {
    const own = [{id:"a",text:"같은 말",at:5000,sent:true},{id:"b",text:"같은 말",at:6000,sent:true}], said = own.map(o => ({id:o.id,text:o.text,at:o.at,reach:"handed" as const}));
    expect(pending(own,{entered:[],said,entries:[{id:"0",kind:"user",at:1000,text:"같은 말",files:0},{id:"1",kind:"user",at:5500,text:"같은 말",files:0}]}).map(o => o.id)).toEqual(["b"]);
});
it("knows by the order what arrived if the clock was set back meanwhile", () => {
    const entry = (id: string, at: number) => ({id,kind:"user" as const,at,text:"가격",files:0}), own = {id:"a",text:"가격",at:90_000,after:"1",sent:true};
    expect(pending([own],{entered:[],said:[],entries:[entry("0",1000),entry("1",2000)]}).map(o => o.state)).toEqual(["unsure"]);
    expect(pending([own],{entered:[],said:[],entries:[entry("0",1000),entry("1",2000),entry("2",3000)]})).toEqual([]);
    expect(pending([own,{...own,id:"b"}],{entered:[],said:[],entries:[entry("1",2000),entry("2",3000)]}).map(o => o.id)).toEqual(["b"]);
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
it("knows words again that got something before their slash", () => {
    expect(saidWords(asWords("/tmp/shop.log 봐 줘"))).toBe("/tmp/shop.log 봐 줘"); expect(saidWords("Message: 안녕")).toBe("Message: 안녕");
    // Otherwise the page would say of what arrived that nobody knows it, and offer to send it again.
    const own = {id:"o",text:"/tmp/shop.log 봐 줘",at:5000,sent:true}, entry = {id:"1",kind:"user" as const,at:6000,text:"Message: /tmp/shop.log 봐 줘"};
    expect(pending([own],{entered:[],said:[],entries:[entry]})).toEqual([]);
});
it("knows the commands of a user by any name, and no path", () => {
    for (const text of ["/clear","/인사 길동","/team:deploy 운영","/팀:배포-2",("/인사").normalize("NFD")]) { expect(isCommand(text),text).toBe(true); expect(asWords(text)).toBe(text); }
    for (const text of ["/tmp/shop.log 봐 줘","/가게/메모.txt","/메모.txt 봐 줘","/ 하나","1/인사"]) expect(isCommand(text),text).toBe(false);
});
it("names a tool of CCC only if it is one", () => {
    expect(["mcp__ccc_agent__thread_start","mcp__other__thread_start","mcp__notes__file_show","Read"].map(verbOf)).toEqual(["스레드에 맡기기","other · thread_start","notes · file_show","파일 읽기"]);
    const step = (tool: string) => ({id:tool,kind:"step" as const,at:1,tool,about:"일",state:"done" as const});
    expect(madeBy([step("mcp__other__thread_start"),step("mcp__ccc_agent__thread_start")],[])).toHaveLength(1);
});
it("reads the waiting messages that an earlier version stored", () => {
    const home = temporaryHome(), id = randomUUID(), folder = join(home,".ccc/server/said"), said = [{id:"1",text:"일",at:1,reach:"waiting"}], report = vi.fn();
    vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home);
    try {
        saidFile(id,report).keep({}); writeFileSync(join(folder,id + ".json"),JSON.stringify({version:1,sessions:{s:{said,done:[]}}}),{mode:0o600});
        expect(saidFile(id,report).read()).toEqual({s:{said,done:[]}}); expect(report).not.toHaveBeenCalled();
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

it("takes words while the question of its CLI is open, also right after the computer slept for hours", () => {
    let now = 100_000; const said = createSaid(() => now,() => {}); said.asked("s",false); const release = said.holds("s"), hours = 4 * 3_600_000;
    now += hours; expect(said.read("s").listens).toBe(true); said.say("s","1","a");
    // It asks again in a moment.
    release(); expect(said.read("s").listens).toBe(true); now += hours; expect(said.read("s").listens).toBe(false);
    // An end counts more than a question that nobody has closed yet.
    said.asked("s",true); const late = said.holds("s"); said.end("s"); late(); expect(said.read("s").listens).toBe(false);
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
    it("is no longer kept once its turn is over, so a sudden end of the server makes no doubt of it", () => {
        const kept = store(), said = createSaid(() => 100_000,() => {},kept);
        said.asked("s",false); said.say("s","1","text 1"); said.asked("s",false); said.entered("s",["1"]); said.asked("s",false);
        const after = createSaid(() => 101_000,() => {},kept,() => false);
        after.carry("s","next");
        expect(after.read("next")).toMatchObject({said:[],entered:["1"]});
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
    it("tells every window what the user took back, also in the session that goes on", () => {
        const {said} = cut();
        said.unsay("s","3");
        expect(said.read("s")).toMatchObject({said:[{id:"2"}],taken:["3"]});
        said.asked("next",false); said.carry("s","next");
        expect(said.read("next").taken).toEqual(["3"]);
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
    it("is taken back from the session that goes on with it, also by a page that still shows the ended one", () => {
        const {said} = cut();
        said.end("s"); said.asked("next",false); said.carry("s","next");
        expect(said.unsay("s","3")).toBe(true);
        expect(said.read("next").said).toMatchObject([{id:"2"}]);
        said.end("next"); said.asked("last",false); said.carry("next","last");
        expect(said.unsay("s","2")).toBe(true);
        expect([said.read("last").said,said.unsay("s","9")]).toEqual([[],false]);
    });
    it("is kept by the next server, also after its session has left the list, for a month", () => {
        const {kept} = cut(), after = createSaid(() => 101_000,() => {},kept,() => false);
        expect(after.read("s")).toMatchObject({listens:false,said:there});
        after.prune(id => id === "s");
        expect(after.read("s").said).toHaveLength(2);
        // The conversation can go on without it.
        after.prune(() => false);
        expect(after.left()).toMatchObject([{session:"s",said:there}]); expect(kept.read().s.said).toHaveLength(2);
        const late = createSaid(() => 100_000 + 31 * 86400_000,() => {},kept,() => false); late.prune(() => false);
        expect(kept.read()).toEqual({});
    });
    it("leaves nothing behind if all of it arrived", () => {
        const kept = store(), said = createSaid(() => 100_000,() => {},kept);
        said.asked("s",false); said.end("s");
        expect(kept.read()).toEqual({});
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
        asks.withdraw("s","c"); asks.withdraw("s","c");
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

it("knows at once that an idle CLI has begun a turn by itself, although its question is still open",async () => {
    const host = coordinator(() => { throw new Error("nothing starts"); },20000), {id,key} = host.open("claude");
    try {
        host.server.listen(0,"127.0.0.1");
        await once(host.server,"listening");
        const url = "http://127.0.0.1:" + (host.server.address() as {port: number}).port + "/link/";
        const post = (path: string, data: object) => fetch(url + path,{method:"POST",headers:{Authorization:"Bearer " + key},body:JSON.stringify(data)}).then(r => r.json());
        const open = post("next",{busy:false});
        await vi.waitFor(() => { expect(host.said.read(id).listens).toBe(true); });
        await post("begun",{});
        expect(host.said.read(id).busy).toBe(true);
        expect(await Promise.race([open,new Promise(done => setTimeout(done,2000,"still open"))]),"it asks again as a busy one, so that it can be stopped").toEqual({op:"none"});
    } finally { host.shutdown(); }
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

it("makes one plain line of an answer, wherever there is room for no more", () => {
    const line = (text: string) => wordsOf({entries:[{kind:"answer",id:"a",at:1,text}],unanswered:false}).answer;
    expect(line("## 결론\n\n**서버**에 `cart.json`으로 저장하세요.\n\n- 기기를 바꿔도 남습니다\n- [안내](https://example.com/cart)와 [표](src/a.md)")).toBe("결론 서버에 cart.json으로 저장하세요. · 기기를 바꿔도 남습니다 · 안내와 표");
    expect(line("| 이름 | 값 |\n|---|---|\n| a | **1** |")).toBe("이름 값 · a 1");
    expect(line("1. 하나\n2. 둘\n> 인용\n```sh\nls **/*.md\n```\n끝")).toBe("1. 하나 2. 둘 인용 ls **/*.md 끝");
    // What is no mark stays.
    expect(line("2**3 * 4 = 32, a_b, <b>")).toBe("2**3 * 4 = 32, a_b, <b>");
    // Cut only afterwards, so that no half of a mark is left.
    expect(line("**" + "가".repeat(300) + "**")).toBe("가".repeat(239) + "…");
});
