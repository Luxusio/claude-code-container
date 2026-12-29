import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { conversationIn, failureIn, finalText, nativeArguments } from "../agent/adapters/native.js";
import { CccError } from "../failure/domain/index.js";
import { comparisonIn } from "../several/adapters/comparison.js";
import { severalStore } from "../server/composition/several.js";
import { createSeveral, type Outcome } from "../several/application/index.js";
import { limits, roundOf, type Asked } from "../several/domain/index.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

/** The real rules and the real file. Stand-ins: the runs of the AIs. */
const project = "p1", place = {environment:"local",profile:"default"} as const, all = ["claude","codex","antigravity"] as const;
interface Run { tool: Asked; text: string; request: string; talk?: string }
/** Runs that take as long to start as the test wants. */
let starting: Map<Asked,Promise<unknown>>;
let home: string, runs: (Run & {id: string})[], outcomes: Map<string,Outcome>, refused: Map<Asked,string>, isGone = false;
const report = vi.fn(), end = vi.fn(async () => true);
beforeEach(() => { home = temporaryHome(); vi.stubEnv("HOME",home); runs = []; outcomes = new Map(); refused = new Map(); starting = new Map(); isGone = false; report.mockReset(); end.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); expect(report).not.toHaveBeenCalled(); });
const make = () => createSeveral({store:severalStore,report,end,now:Date.now,id:randomUUID,changed() {},prefers:() => ["claude","codex","antigravity"],
    comparison:comparisonIn,hand:async (_,_place,text) => text,pack:async (_,_place,task) => Object.values(task).join("\n\n"),outcome:async (_,session) => outcomes.get(session),
    async run(_,{tool,text,request,talk}) {
        const code = refused.get(tool);
        if (code) throw new CccError(code,"refused");
        if (talk === "talk-codex" && isGone) throw new CccError("conversation-gone","refused");
        await starting.get(tool);
        const known = runs.find(r => r.request === request);
        if (known) return known.id;
        runs.push({id:"s" + (runs.length + 1),tool,text,request,talk});
        return runs.at(-1)!.id;
    }});
type Several = ReturnType<typeof make>;
const round = (s: Several) => roundOf(s.read(project)[0]);
const answer = (tool: Asked, text: string) => outcomes.set(runs.findLast(r => r.tool === tool)!.id,{answer:text,talk:"talk-" + tool});
const ask = (s: Several, tools: readonly Asked[] = all, question = "q1") => s.ask(project,{question,text:"알림 기능 기획\n자세히",tools,place});
const letterOf = (text: string, words: string) => new RegExp("=== Answer (\\w) ===\\n" + words).exec(text)![1];
/** All answer, and the comparison has begun. */
async function answered(s: Several) {
    await ask(s);
    answer("claude","하나"); answer("codex","매번"); answer("antigravity","셋");
    await s.look(project);
    return runs.at(-1)!;
}
const compared = (task: string, advised = [true,false]) => JSON.stringify({advice:"세 번만",same:["푸시"],different:[{about:"얼마나 자주",stances:[{text:"세 번",by:[letterOf(task,"하나"),letterOf(task,"셋")],advised:advised[0]},{text:"매번",by:[letterOf(task,"매번")],advised:advised[1]}]}],only:[{text:"기록",by:letterOf(task,"매번"),advised:true}]});

it("asks each AI on its own, and has one of them compare the answers without telling whose they are", async () => {
    const s = make(), task = await answered(s);
    expect(runs.map(r => r.tool)).toEqual(["claude","codex","antigravity","claude"]);
    expect(runs.slice(0,3).every(r => r.text === runs[0].text && r.talk === undefined)).toBe(true);
    expect(task.text).not.toMatch(/claude|codex|antigravity/i);
    outcomes.set(task.id,{answer:"```json\n" + compared(task.text) + "\n```"});
    await s.look(project);
    expect(round(s).merged).toMatchObject({tool:"claude",advice:"세 번만",different:[{stances:[{by:expect.arrayContaining(["claude","antigravity"]),advised:true},{by:["codex"]}]}],only:[{by:"codex",advised:true}]});
    expect(s.read(project)[0]).toMatchObject({title:"알림 기능 기획",talks:{claude:"talk-claude",codex:"talk-codex",antigravity:"talk-antigravity"}});
});

it("recommends nothing where the comparison named two", async () => {
    const s = make(), task = await answered(s);
    outcomes.set(task.id,{answer:compared(task.text,[true,true])}); await s.look(project);
    expect(round(s).merged!.different[0].stances.some(x => x.advised)).toBe(false);
});

it("lets the user go on without one that cannot answer, or ask it again", async () => {
    const s = make(); refused.set("antigravity","tool-missing"); await ask(s);
    answer("claude","하나"); answer("codex","둘"); await s.look(project);
    expect(runs).toHaveLength(2); // the comparison waits for the user
    expect(round(s).parts[2].failure).toMatchObject({code:"tool-missing"});
    refused.clear(); await s.again(project,"q1","antigravity");
    expect(runs.at(-1)!.tool).toBe("antigravity");
    outcomes.set(runs.at(-1)!.id,{failure:{code:"no-answer",text:"quota"}}); await s.look(project);
    await s.leave(project,"q1","antigravity"); await s.look(project);
    expect(runs.at(-1)!.text).toContain("=== Answer B ===");
    expect(runs.at(-1)!.text).not.toContain("=== Answer C ===");
});

it("ends the run of one that the user leaves out while it works", async () => {
    const s = make(); await ask(s); answer("claude","하나"); answer("codex","둘");
    await s.leave(project,"q1","antigravity"); await s.look(project);
    expect(end).toHaveBeenCalledWith(project,"s3");
    expect(round(s).merging).toBeDefined();
});

it("asks nobody and keeps nothing if none of them can start for the same reason", async () => {
    const s = make(); for (const t of all) refused.set(t,"environment-not-ready");
    await expect(ask(s)).rejects.toMatchObject({code:"environment-not-ready"});
    expect(s.read(project)).toEqual([]);
    refused.clear(); await ask(s);
    expect(runs).toHaveLength(3);
});

it("asks nobody twice for a repeated request, and finds the runs again after the server changed", async () => {
    const s = make(); await ask(s); await ask(s);
    severalStore(project).update(({questions}) => { delete questions[0].rounds[0].parts[1].session; }); // it ended before that was noted
    const next = make(); await next.look(project);
    expect(runs).toHaveLength(3);
    expect(round(next).parts[1].session).toBe("s2");
});

it("sends the next words to each in its own conversation, and compares again", async () => {
    const s = make(), task = await answered(s); outcomes.set(task.id,{answer:compared(task.text)}); await s.look(project);
    await s.more(project,"q1","비용도 따져 줘");
    expect(runs.slice(4).map(r => [r.tool,r.talk])).toEqual(all.map(t => [t,"talk-" + t]));
    await expect(s.more(project,"q1","또")).rejects.toMatchObject({code:"busy"});
    for (const t of all) answer(t,"답 " + t);
    await s.look(project);
    expect(runs.at(-1)!.text).toContain("Later the user added: \"비용도 따져 줘\"");
});

it("tries a comparison that it cannot read once more, then leaves the answers to the user", async () => {
    const s = make(); outcomes.set((await answered(s)).id,{answer:"모르겠습니다"}); await s.look(project);
    expect(runs).toHaveLength(5);
    outcomes.set(runs.at(-1)!.id,{answer:'{"advice":"x","different":[{"about":"?","stances":[{"text":"a","by":["Z"]},{"text":"b","by":["A"]}]}]}'}); await s.look(project); await s.look(project);
    expect(runs).toHaveLength(5);
    expect(round(s).merging!.failed).toBe(true);
    await s.compareAgain(project,"q1");
    expect(runs).toHaveLength(6);
});

it("compares nothing if only one answered, and keeps a limited number of questions", async () => {
    const s = make(); await ask(s,["claude","codex"]); answer("claude","하나"); await s.leave(project,"q1","codex"); await s.look(project);
    expect(runs).toHaveLength(2);
    for (let i = 0; i <= limits.questions; i++) await ask(s,["claude","codex"],"n" + i);
    expect(s.read(project)).toHaveLength(limits.questions);
});

it("gives a thread for the conversation with one of them", async () => {
    const s = make(); await ask(s);
    expect(() => s.open(project,"q1","claude")).toThrow("not known");
    answer("claude","하나"); await s.look(project);
    expect([s.open(project,"q1","claude"),s.open(project,"q1","claude")]).toEqual(["talk-claude","talk-claude"]);
    // It stays one after the question has made room for others, or was removed.
    for (let i = 0; i < limits.questions; i++) await ask(s,["claude","codex"],"n" + i);
    expect(s.read(project).some(q => q.id === "q1")).toBe(false);
    expect(s.opened(project)).toMatchObject([{id:"talk-claude",tool:"claude",title:"알림 기능 기획",place}]);
});

it("reads the answer, the conversation and the reason of a failure from what each CLI writes", () => {
    const agy = JSON.stringify({conversation_id:"c-1",status:"SUCCESS",response:"네"},null,2);
    expect([finalText("antigravity","Starting\n" + agy),conversationIn("antigravity",agy)]).toEqual(["네","c-1"]);
    expect(failureIn("antigravity",JSON.stringify({status:"ERROR",response:"",error:"no login"}))).toBe("no login");
    const claude = JSON.stringify({type:"result",is_error:true,result:"Please run /login",session_id:"s-1"});
    expect([finalText("claude",claude),failureIn("claude",claude),conversationIn("claude",claude)]).toEqual([undefined,"Please run /login","s-1"]);
    const codex = [{type:"thread.started",thread_id:"t-1"},{type:"turn.failed",error:{message:"limit"}}].map(e => JSON.stringify(e)).join("\n");
    expect([failureIn("codex",codex),conversationIn("codex",codex)]).toEqual(["limit","t-1"]);
});

it("lets a run that is only asked change no files", () => {
    const given = {text:"묻기",mode:"job",reads:true} as const;
    expect(nativeArguments("codex","http://x",undefined,given)).toEqual(expect.arrayContaining(["--sandbox=read-only","--skip-git-repo-check"]));
    expect(nativeArguments("codex","http://x",undefined,{text:"일",mode:"job"})).not.toContain("--skip-git-repo-check");
    expect(nativeArguments("claude","http://x",undefined,given)).toEqual(expect.arrayContaining(["--permission-mode=dontAsk","--disallowedTools=Edit,Write,NotebookEdit"]));
    expect(nativeArguments("claude","http://x",undefined,{text:"일",mode:"job"}).join(" ")).not.toContain("--disallowedTools");
});

it("tells a new conversation what was said when its CLI has cleared the old one away", async () => {
    const s = make(), task = await answered(s);
    outcomes.set(task.id,{answer:compared(task.text)}); await s.look(project);
    isGone = true;
    await s.more(project,"q1","더 짧게");
    const claude = runs.findLast(r => r.tool === "claude")!, codex = runs.findLast(r => r.tool === "codex")!;
    expect([claude,codex].map(r => r.tool)).toEqual(["claude","codex"]);
    expect([claude.talk,codex.talk]).toEqual(["talk-claude",undefined]);
    expect(claude.text).not.toContain("매번");
    for (const words of ["알림 기능 기획","매번","더 짧게"]) expect(codex.text).toContain(words);
    expect(codex.text).not.toContain("하나");
});

it("asks one that broke off again in a new conversation", async () => {
    const s = make(); await ask(s);
    outcomes.set(runs[2].id,{failure:{code:"no-answer",text:"Quota exceeded"},talk:"talk-broken"}); await s.look(project);
    await s.again(project,"q1","antigravity");
    expect(runs.at(-1)).toMatchObject({tool:"antigravity",talk:undefined});
});

it("ends a run that only started after the user had left it out, or had removed the question", async () => {
    const s = make(); let go!: () => void;
    starting.set("antigravity",new Promise<void>(done => { go = done; }));
    const asking = ask(s); await vi.waitFor(() => expect(runs).toHaveLength(2));
    await s.leave(project,"q1","antigravity"); expect(end).not.toHaveBeenCalled();
    go(); await asking;
    expect(end).toHaveBeenCalledWith(project,runs.find(r => r.tool === "antigravity")!.id);
    expect(round(s).parts[2]).toMatchObject({left:true}); expect(round(s).parts[2].session).toBeUndefined();
});

it("sees at once that a run has ended which the server before it had started", async () => {
    const s = make(), task = await answered(s);
    outcomes.set(task.id,{answer:compared(task.text)});
    // It ended before it noted any of them, and nothing will tell of their ends any more.
    severalStore(project).update(({questions}) => { const last = questions[0].rounds[0]; for (const p of last.parts) { delete p.session; delete p.answer; } delete last.merging; });
    const next = make(); await next.look(project);
    expect(round(next).parts.map(p => p.answer)).toEqual(["하나","매번","셋"]);
    severalStore(project).update(({questions}) => { delete questions[0].rounds[0].merging!.session; });
    outcomes.set(runs.at(-1)!.id,{answer:compared(runs.at(-1)!.text)}); await make().look(project);
    expect(round(next).merged?.advice).toBe("세 번만"); expect(runs).toHaveLength(5);
});

it("leaves a start to the next server when this one ends", async () => {
    const s = make(); for (const t of all) refused.set(t,"closing"); await ask(s);
    expect(round(s).parts.every(p => p.failure === undefined && p.session === undefined)).toBe(true);
    refused.clear(); await make().look(project);
    expect(runs.map(r => r.tool)).toEqual([...all]);
});

it("tells what was said to one whose conversation is not known", async () => {
    const s = make(); await ask(s,["claude","codex"]); answer("claude","하나"); outcomes.set(runs[1].id,{answer:"둘"}); await s.look(project);
    outcomes.set(runs.at(-1)!.id,{failure:{code:"no-answer",text:""}}); await s.look(project);
    await s.more(project,"q1","더 짧게");
    const codex = runs.findLast(r => r.tool === "codex")!;
    expect(codex.talk).toBeUndefined(); for (const words of ["알림 기능 기획","둘","더 짧게"]) expect(codex.text).toContain(words);
    expect(runs.findLast(r => r.tool === "claude")!.text).toBe("더 짧게");
});
