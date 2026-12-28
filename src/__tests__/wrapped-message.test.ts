import { expect, it } from "vitest";
import { antigravityLine } from "../talk/domain/antigravity.js";
import { claudeLine } from "../talk/domain/claude.js";
import { codexLine } from "../talk/domain/codex.js";
import { isUnanswered, finder, saidIn, type TalkEntry } from "../talk/domain/entry.js";
import { piecesOf, wordsIn } from "../talk/domain/wrapped.js";
import { wordsOf } from "../thread/domain/thread.js";

// All made up. The forms are those that Claude Code and Codex write into their conversations.
const at = "2026-12-24T01:00:00.000Z";
const claude = (content: unknown, more: object = {}) => claudeLine({type:"user",uuid:"u",timestamp:at,message:{role:"user",content},...more});
const codex = (...texts: string[]) => codexLine({timestamp:at,type:"response_item",payload:{type:"message",role:"user",content:texts.map(text => ({type:"input_text",text}))}},3);
const relay = `<relay from="coordinator" session="s" current-time="t">
  Fixed words.
  <cited id="1" author="coordinator" session="s" at="t" where="timeline">
      **끝** &lt;b&gt;

      - 하나
        - 둘
  </cited>
  <cited id="2" author="user" name="A" at="t" where="timeline">
      ㅇㅇ 해 줘
  </cited>
  <note>
      Please do it.
  </note>
</relay>`;

it("takes a relay apart, each with the words as they were written", () => {
    expect(piecesOf(relay,"given")).toEqual([{by:"session",who:"coordinator",text:"**끝** <b>\n\n- 하나\n  - 둘",quoted:true},{by:"user",text:"ㅇㅇ 해 줘",passed:true},
        {by:"session",who:"coordinator",text:"Please do it."},{by:"machine",what:"fixed",about:"",text:"Fixed words."}]);
    for (const name of ["coordinator-relay","project_claude_message"]) expect(piecesOf(`<${name}>\n${relay}\n</${name}>`,"given")).toMatchObject(piecesOf(relay,"given")!);
});
it("finds the words of the user in an envelope of a project", () => {
    const wake = '<wake reason="mention">\n<message from="human" id="1">earlier</message>\n<message trigger="true" from="human" id="2">a &lt; b &amp; c</message>\n<system-note>x</system-note>\n</wake>';
    expect(piecesOf(wake,"given")).toMatchObject([{by:"user",text:"a < b & c"},{by:"machine",what:"fixed"}]);
    expect(claude(wake,{origin:{kind:"human"},promptSource:"sdk"})).toMatchObject([{kind:"wrapped",proof:"given",raw:wake}]);
    expect(claude('<wake reason="timer"></wake>')).toEqual([]);
});
it("names who sent it, a job and how it ended, and what the user did in the CLI", () => {
    expect(piecesOf('Another Claude session sent a message:\n<cross-session-message from="uds:x" from-session="l" from-name="검색">\n다 됐습니다.\n</cross-session-message>\n\nThis came from another session.',"given"))
        .toMatchObject([{what:"fixed"},{by:"session",who:"검색",text:"다 됐습니다."},{what:"fixed"}]);
    expect(piecesOf('<agent-message from="a1">\nok\n</agent-message>',"given")).toEqual([{by:"session",who:"a1",text:"ok",agent:true}]);
    const task = (status: string) => piecesOf(`<task-notification>\n<task-id>1</task-id>\n<status>${status}</status>\n<summary>Agent "x"</summary>\n<result>**둘**</result>\n</task-notification>`,"given");
    expect(task("completed")).toEqual([{by:"machine",what:"task",about:'Agent "x"',text:"**둘**",state:"done"}]);
    expect([task("failed"),task("killed"),task("new")].map(p => p![0])).toMatchObject([{state:"failed"},{state:"failed"},{about:'Agent "x"'}]);
    expect(piecesOf("<command-name>/compact</command-name>\n  <command-message>compact</command-message>\n  <command-args>짧게</command-args>")).toEqual([{by:"machine",what:"command",about:"/compact 짧게",text:""}]);
    expect(piecesOf("<bash-input>ls</bash-input>\n<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>","typed")).toMatchObject([{what:"command",about:"! ls"},{what:"output",text:"a"}]);
});
it("keeps the words of the user beside what they pasted or their CLI added", () => {
    const pasted = '왜 이래?\n<pasted_content id="1">\n  a\n    b\n</pasted_content id="1">\n고쳐 줘';
    expect(piecesOf(pasted,"typed")).toEqual([{by:"user",text:"왜 이래?"},{by:"pasted",text:"a\n  b"},{by:"user",text:"고쳐 줘"}]);
    expect(wordsIn(pasted,"typed")).toBe("왜 이래?\n\n고쳐 줘");
    expect(claude([{type:"text",text:"<system-reminder>x</system-reminder>"},{type:"text",text:"안녕"}],{origin:{kind:"human"},promptSource:"sdk"})).toMatchObject([{kind:"wrapped",proof:"typed"}]);
});
it("leaves text alone that only looks like it, and loses no tag that it does not know", () => {
    for (const text of ["<wake up> is a tag","Explain <wake> to me","<my-tag>a</my-tag>","```\n<relay from=\"a\">x</relay>\n```","<relay from=\"a\">never closed","보기:\n```\n<pasted_content id=\"1\">x</pasted_content>\n```"]) expect(piecesOf(text)).toBeUndefined();
    // The CLI says that somebody typed it, so it comes from nobody else.
    expect(piecesOf(relay,"typed")).toBeUndefined();
    expect(claude(relay,{origin:{kind:"human"},promptSource:"typed"})).toMatchObject([{kind:"user",text:relay}]);
    expect(piecesOf('<cross-session-message from-name="a">see <new-tag>this</new-tag></cross-session-message>',"given")).toMatchObject([{text:"see <new-tag>this</new-tag>"}]);
    // No notes of a CLI beside it: the form is shown, and the page says that nothing proves it.
    expect(claude(relay)[0]).not.toHaveProperty("proof");
    expect(claude("No tags at all",{isMeta:true,origin:{kind:"peer"}})).toMatchObject([{kind:"wrapped",proof:"given"}]);
    expect(piecesOf("No tags at all","given")).toEqual([{by:"machine",what:"given",about:"",text:"No tags at all"}]);
});
it("shows the rest of one that was too long to keep", () => {
    expect(piecesOf('<cross-session-message from-name="a">\n긴 글…',"given")).toMatchObject([{by:"session",who:"a",text:"긴 글…"}]);
});
it("leaves out what only the agent reads", () => {
    expect(claude("<local-command-caveat>x</local-command-caveat>",{isMeta:true})).toEqual([]);
    expect(claude("<system-reminder>x</system-reminder>")).toEqual([]);
    expect(codex("<environment_context>x</environment_context>")).toEqual([]);
    expect(codex("# AGENTS.md instructions for /a\n<INSTRUCTIONS>x</INSTRUCTIONS>")).toEqual([]);
});
it("reads what Codex adds, and keeps what the user wrote about a tag", () => {
    expect(codex("<my_tag> 이게 뭐야?")).toMatchObject([{kind:"user",text:"<my_tag> 이게 뭐야?"}]);
    const [given] = codex("# Files mentioned by the user:\n\n## a.png: C:/tmp/a.png\nImage attachment: true\n\n## My request:\n이거 봐 줘") as TalkEntry[];
    expect(given.kind === "wrapped" && piecesOf(given.raw)).toEqual([{by:"machine",what:"files",about:"a.png",text:""},{by:"user",text:"이거 봐 줘"}]);
    const [reply] = codex('<send_user_message_question_reply>\n[{"id":"1","question":"할까요?","answer":"응"}]\n</send_user_message_question_reply>') as TalkEntry[];
    expect(reply.kind === "wrapped" && piecesOf(reply.raw)).toEqual([{by:"session",who:"",text:"할까요?",quoted:true},{by:"user",text:"응"}]);
    expect(codex("This session is being continued from a previous conversation that ran out of context.")).toMatchObject([{kind:"note",what:"summary"}]);
});
it("counts only their own words as said by the user", () => {
    const [entry] = claude(relay,{origin:{kind:"task-notification"}}) as TalkEntry[], [task] = claude("<task-notification><summary>x</summary></task-notification>",{origin:{kind:"task-notification"}}) as TalkEntry[];
    expect([saidIn(entry),saidIn(task)]).toEqual(["ㅇㅇ 해 줘",undefined]);
    expect(wordsOf({entries:[entry,task],unanswered:isUnanswered([entry,task])})).toEqual({said:"ㅇㅇ 해 줘",unanswered:true});
    expect(finder([entry])("ㅇㅇ 해 줘",Date.parse(at))).toBe(true);
});
it("reads a long message in one go, whatever it repeats", () => {
    const long = 100_000, many = (piece: string) => piece.repeat(Math.ceil(long / piece.length)), began = performance.now();
    for (const text of ["a" + many("\n") + "<system-reminder>x</system-reminder>","a\n" + many("<system-reminder>\n"),many("<wake>\n"),"<wake>" + many("<message>") + "</wake>",
        "<relay>" + many("<cited>") + "</relay>",many("<relay>"),"# Files mentioned by the user:" + many("\n") + "x"]) for (const proof of [undefined,"given","typed"] as const) piecesOf(text,proof);
    antigravityLine({source:"USER_EXPLICIT",type:"USER_INPUT",created_at:at,content:many("<USER_REQUEST>")});
    // Some of these took minutes.
    expect(performance.now() - began).toBeLessThan(5000);
    expect(piecesOf("a" + many("\n") + "<system-reminder>x</system-reminder>")).toEqual([{by:"user",text:"a"},{by:"machine",what:"fixed",about:"",text:"x"}]);
    // More envelopes in each other than any app writes are no reason to fail.
    const deep = 20_000, pair = ["coordinator-relay","project_claude_message"], tags = Array.from({length:deep},(_,i) => pair[i % 2]);
    expect(piecesOf(tags.map(t => `<${t}>`).join("") + "x" + tags.toReversed().map(t => `</${t}>`).join(""),"given")).toMatchObject([{by:"machine",what:"fixed"}]);
});
