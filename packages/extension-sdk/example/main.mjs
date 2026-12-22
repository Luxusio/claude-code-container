// A complete extension: a screen, settings, an automation step and a session event.
// Everything registered here disappears when the extension is disabled.

import { appendFileSync, existsSync, readFileSync } from "node:fs";

// The working folder belongs to this extension. All of its versions share it, it survives restarts,
// and CCC deletes it with the extension. Several versions may run at once, so each fact is one appended line.
const file = "ended.jsonl";
const ended = () => existsSync(file) ? readFileSync(file,"utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];

/** @param {import("@ccc/extension-sdk").ExtensionContext} context */
export function activate(context) {
    context.register("settings",{key:"prefix",title:"문장 앞에 붙일 말",type:"text",default:"기록"});
    context.register("settings",{key:"token",title:"외부 서비스 토큰",type:"secret",description:"예제에서는 저장 여부만 확인합니다."});

    context.register("sessionListeners",{id:"ended",events:["session.started","session.ended"],handle(event) {
        if (event.type !== "session.ended") return;
        appendFileSync(file,JSON.stringify({session:event.session,project:event.project,at:Date.now()}) + "\n");
    }});

    // Pages have no access to this process. They ask through a declared query.
    context.register("queries",{id:"summary",async run() {
        const all = ended();
        return {prefix:context.settings.prefix,token:context.settings.token !== undefined,version:context.extension.version,count:all.length,ended:all.slice(-50).reverse()};
    }});
    context.register("panels",{id:"notes",title:"세션 기록",place:"right",page:"pages/notes.html"});
    context.register("widgets",{id:"count",title:"끝난 세션",minimum:[2,1],settings:[],source:{page:"pages/notes.html"}});

    /** @param {any} input Checked against `input` below before it arrives. */
    const sentence = input => context.settings.prefix + ": " + input.text;
    context.register("steps",{
        id:"sentence",title:"기록 문장 만들기",effect:"read",
        input:{type:"object",properties:{text:{type:"string",title:"내용"}},required:["text"]},
        output:{type:"object",properties:{text:{type:"string"}},required:["text"]},
        async preview(input) { return {text:sentence(input)}; },
        async execute(input) { return {output:{text:sentence(input)}}; },
    });
}
