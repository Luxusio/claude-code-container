import { mkdirSync, readFileSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// eslint-disable-next-line n/no-unsupported-features/node-builtins -- as in the reader
import { zstdCompressSync } from "node:zlib";
import { talkFiles } from "../talk/adapters/files.js";
import { keptTalks } from "../talk/adapters/kept.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

let home: string;
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); vi.stubEnv("USERPROFILE",home); vi.stubEnv("CODEX_HOME",""); vi.stubEnv("CLAUDE_CONFIG_DIR",""); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
const lines = (...all: unknown[]) => all.map(l => JSON.stringify(l)).join("\n") + "\n";
function put(path: string, content: string | Buffer) { const file = join(home,path); mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,content); return file; }
const read = async (runtime: string, environment: "local" | "docker" = "local") => (await keptTalks().read({runtime,environment,profile:"default"},id))?.entries.map(e => [e.kind,"text" in e ? e.text : ""]);

it("reads what was said with Claude, without the steps in between, and leaves the file as it is", async () => {
    const at = "2026-12-01T00:00:00.000Z", content = lines({type:"user",uuid:"1",timestamp:at,message:{role:"user",content:"고쳐 줘"}},
        {type:"assistant",uuid:"2",timestamp:at,message:{id:"m1",role:"assistant",content:[{type:"tool_use",id:"t",name:"Bash",input:{command:"ls"}}]}},
        {type:"assistant",uuid:"3",timestamp:at,message:{id:"m2",role:"assistant",content:[{type:"text",text:"고쳤습니다"}]}});
    const file = put(".claude/projects/C--x/" + id + ".jsonl",content);
    expect(await read("claude")).toEqual([["user","고쳐 줘"],["answer","고쳤습니다"]]);
    expect(readFileSync(file,"utf8")).toBe(content);
});

it("tells whether an answer is still to come, also from the steps that it leaves out", async () => {
    const at = "2026-12-01T00:00:00.000Z", asked = {type:"user",uuid:"1",timestamp:at,message:{role:"user",content:"고쳐 줘"}}, says = {type:"assistant",uuid:"2",timestamp:at,message:{id:"m1",role:"assistant",content:[{type:"text",text:"볼게요"}]}};
    const step = {type:"assistant",uuid:"3",timestamp:at,message:{id:"m2",role:"assistant",content:[{type:"tool_use",id:"t",name:"Bash",input:{command:"ls"}}]}}, stopped = {type:"user",uuid:"4",timestamp:at,message:{role:"user",content:"[Request interrupted by user]"}};
    const owes = async (...all: unknown[]) => { put(".claude/projects/C--x/" + id + ".jsonl",lines(...all)); return (await keptTalks().read({runtime:"claude",environment:"local",profile:"default"},id))?.unanswered; };
    expect([await owes(asked),await owes(asked,says),await owes(asked,says,step),await owes(asked,stopped),await owes(asked,step,stopped)]).toEqual([true,false,true,false,false]);
});

it("reads a conversation that Codex compressed", async () => {
    const at = "2026-12-01T00:00:00.000Z";
    put(".codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-" + id + ".jsonl.zst",zstdCompressSync(Buffer.from(lines(
        {timestamp:at,type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text:"고쳐 줘"}]}},
        {timestamp:at,type:"response_item",payload:{type:"message",role:"assistant",content:[{type:"output_text",text:"고쳤습니다"}]}}))));
    expect((await read("codex"))?.map(e => e[1])).toEqual(["고쳐 줘","고쳤습니다"]);
});

it("shows a copy of a Codex conversation with what was said before the copying, and not with what the first one got since", async () => {
    const first = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", at = "2026-12-01T00:00:00.000Z", name = (of: string) => ".codex/sessions/2026/12/01/rollout-2026-12-01T00-00-00-" + of + ".jsonl";
    const says = (ordinal: number, text: string) => ({timestamp:at,ordinal,type:"response_item",payload:{type:"message",role:"user",content:[{type:"input_text",text}]}});
    put(name(first),lines({timestamp:at,type:"session_meta",payload:{id:first}},says(1,"처음"),says(2,"둘째"),says(3,"복사한 뒤")));
    put(name(id),lines({timestamp:at,type:"session_meta",payload:{id,history_base:{thread_id:first,end_ordinal_exclusive:3}}},says(4,"사본에서")));
    expect((await read("codex"))?.map(e => e[1])).toEqual(["처음","둘째","사본에서"]);
    expect((await talkFiles().read({runtime:"codex",environment:"local",profile:"default"},id))?.entries.map(e => "text" in e && e.text)).toEqual(["처음","둘째","사본에서"]);
});

it("reads a conversation of Antigravity", async () => {
    put(".gemini/antigravity-cli/brain/" + id + "/.system_generated/logs/transcript.jsonl",lines(
        {step_index:0,source:"USER_EXPLICIT",type:"USER_INPUT",created_at:"2026-12-01T00:00:00Z",content:"<USER_REQUEST>\n고쳐 줘\n</USER_REQUEST>"},
        {step_index:1,source:"MODEL",type:"PLANNER_RESPONSE",created_at:"2026-12-01T00:00:01Z",content:"고쳤습니다"}));
    expect(await read("antigravity")).toEqual([["user","고쳐 줘"],["answer","고쳤습니다"]]);
    // From the time when containers shared this folder, until the profile has a copy with which somebody went on.
    expect(await read("antigravity","docker")).toHaveLength(2);
    put(".ccc/tools/default/home/.gemini/antigravity-cli/brain/" + id + "/.system_generated/logs/transcript.jsonl",lines(
        {step_index:0,source:"USER_EXPLICIT",type:"USER_INPUT",created_at:"2026-12-01T00:00:00Z",content:"<USER_REQUEST>\n이어서\n</USER_REQUEST>"}));
    expect(await read("antigravity","docker")).toEqual([["user","이어서"]]);
    // Somebody went on in a container that still shares the folder of this computer.
    utimesSync(join(home,".ccc/tools/default/home/.gemini/antigravity-cli/brain",id,".system_generated/logs/transcript.jsonl"),1,1);
    expect(await read("antigravity","docker")).toHaveLength(2);
});

it("says so when a conversation is gone or belongs to a tool that it cannot read", async () => { expect(await read("claude")).toBeUndefined(); expect(await read("gemini")).toBeUndefined(); });
