/** What a terminal sends by itself: answers to questions of the program, and reports about focus, mouse and size. One chunk may hold several.
 *  The answer about the cursor looks like Shift+F3, so this only decides whether input takes the terminal from another window. */
const answers = [
    /\x1b\[[IO]/,
    /\x1b\[<\d+;\d+;\d+[Mm]/,
    /\x1b\[M[^]{3}/,
    /\x1b\[[?>=]?[\d;:]*[cnRtx]/,
    /\x1b\[\?[\d;:]*u/,
    /\x1b\[\??[\d;]+\$y/,
    // Commands and other texts, up to their end. A text cannot hold what ends it, so there is only one way to read several.
    /\x1b[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)/,
];
const all = new RegExp("^(?:" + answers.map(a => a.source).join("|") + ")+$");
export const isAutomatic = (input: string) => all.test(input);
