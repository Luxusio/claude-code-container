/** What the server agrees on with each program that it starts from the installed files. An update replaces those files
 *  while the server still runs. Raise a number if a server of the version before cannot work with the changed program.
 *  A running server reads the installed copy of this file. Keep its path and the name, and import nothing here. */
export const helperProtocols = {
    /** `plugin/composition/host-process.js`: the messages of `plugin/adapters/protocol.ts`. */
    plugin:1,
    /** `environment/composition/environment-process.js`: its arguments, its answers and the saved operations. */
    environment:1,
    /** `server/composition/container-thread.js`: the questions and answers of `server/adapters/containers.ts`. */
    containers:1,
    /** `index.js` as the command of an agent in Docker: its arguments and the `CCC_` variables from the server. */
    session:1,
    /** `scripts/claude-link`, `scripts/codex-link` and `scripts/agent-hooks`: what they ask the server, and the answers. */
    link:1,
};
export type Helper = keyof typeof helperProtocols;
