// Runs inside of CCC. Only a plugin that adds to CCC itself needs this file: the tools, the skill and the view work without it.
// Everything registered here disappears when the plugin is turned off.

/** @param {import("@ccc/plugin-sdk").PluginContext} context */
export function activate(context) {
    /** @param {any} input Checked against `input` of the step before it arrives. */
    const sentence = input => context.settings.prefix + ": " + input.text;
    // The notes belong to the server of this plugin, so they are written through its tool.
    /** @param {string} project @param {string} text */
    const add = (project, text) => context.call("tools.call", { project, tool: "notes_add", input: { text } });

    context.register("steps", {
        id: "sentence", title: "메모 문장 만들기", effect: "read",
        input: { type: "object", properties: { text: { type: "string", title: "내용" } }, required: ["text"] },
        output: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        async preview(input) { return { text: sentence(input) }; },
        async execute(input) { return { output: { text: sentence(input) } }; },
    });
    context.register("steps", {
        id: "add", title: "메모 남기기", effect: "write",
        input: { type: "object", properties: { project: { type: "string", format: "uuid", title: "프로젝트" }, text: { type: "string", title: "내용", maxLength: 900 } }, required: ["project", "text"] },
        output: { type: "object", properties: {} },
        /** @param {any} input */
        async execute(input) {
            await add(input.project, sentence(input));
            return { output: {} };
        },
    });
    context.register("sessionListeners", {
        id: "ended", events: ["session.ended"],
        async handle({ project }) { if (context.settings.ends && project) await add(project, context.settings.prefix + ": 세션이 끝났습니다."); },
    });
}
