/** What the server agrees on with each program that it starts from the installed files. An update replaces those files
 *  while the server still runs. Raise a number if a server of the version before cannot work with the changed program.
 *  A running server reads the installed copy of this file. Keep its path and the name, and import nothing here. */
export const helperProtocols = {
    /** `extension/composition/host-process.js`: the messages of `extension/adapters/protocol.ts`. */
    extension:1,
    /** `environment/composition/environment-process.js`: its arguments, its answers and the saved operations. */
    environment:1,
    /** `index.js` as the command of an agent in Docker: its arguments and the `CCC_` variables from the server. */
    session:1,
};
export type Helper = keyof typeof helperProtocols;
