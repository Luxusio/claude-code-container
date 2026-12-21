// A complete extension: a screen, settings, an automation step and a session event.
// Everything registered here disappears when the extension is disabled.

/** @param {import("@ccc/extension-sdk").ExtensionContext} context */
export function activate(context) {
    const ended = [];

    context.register("settings",{key:"prefix",title:"문장 앞에 붙일 말",type:"text",default:"기록"});
    context.register("settings",{key:"token",title:"외부 서비스 토큰",type:"secret",description:"예제에서는 저장 여부만 확인합니다."});

    context.register("sessionListeners",{id:"ended",events:["session.started","session.ended"],handle(event) {
        if (event.type !== "session.ended") return;
        ended.unshift({session:event.session,project:event.project,at:Date.now()});
        ended.length = Math.min(ended.length,50);
    }});

    // Pages have no access to this process. They ask through a declared query.
    context.register("queries",{id:"summary",async run() {
        return {prefix:context.settings.prefix,token:context.settings.token !== undefined,version:context.extension.version,ended};
    }});
    context.register("panels",{id:"notes",title:"세션 기록",place:"right",page:"pages/notes.html"});
    context.register("widgets",{id:"count",title:"끝난 세션",minimum:[2,1],settings:[],source:{page:"pages/notes.html"}});

    const sentence = input => context.settings.prefix + ": " + input.text;
    context.register("steps",{
        id:"sentence",title:"기록 문장 만들기",effect:"read",
        input:{type:"object",properties:{text:{type:"string",title:"내용"}},required:["text"]},
        output:{type:"object",properties:{text:{type:"string"}},required:["text"]},
        async preview(input) { return {text:sentence(input)}; },
        async execute(input) { return {output:{text:sentence(input)}}; },
    });
}
