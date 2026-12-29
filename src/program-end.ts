/** In the environment of a `ccc` whose terminal another `ccc` shows: a word that only these two know. The program in the container never gets it,
 *  so nothing that it prints is taken for `endMark`. */
export const endVariable = "CCC_END_WORD";
/** Printed once the program of the user has ended, while CCC may still stop its container. Terminals show nothing of it. */
export const endMark = (word: string) => `\x1b]7502;ccc-end=${word}\x07`;

/** Finds the mark in output that comes in parts, and takes it out. */
export function endFinder(word: string) {
    const mark = endMark(word);
    let rest = "", over = false;
    return (output: string): {text: string; ended: boolean} => {
        if (over) return {text:output,ended:false};
        const all = rest + output, at = all.indexOf(mark);
        rest = "";
        if (at >= 0) {
            over = true;
            return {text:all.slice(0,at) + all.slice(at + mark.length),ended:true};
        }
        // The begin of it can stand at the end.
        const begin = all.lastIndexOf("\x1b");
        if (begin < 0 || !mark.startsWith(all.slice(begin))) return {text:all,ended:false};
        rest = all.slice(begin);
        return {text:all.slice(0,begin),ended:false};
    };
}

let word: string | undefined;
/** Before anything reads the environment: what is started here must not know the word. */
export function keepEndWord() {
    word = process.env[endVariable];
    delete process.env[endVariable];
}
/** Tells the window that shows this terminal, once, that nothing here reads the keyboard any more. */
export function tellProgramEnd() {
    if (word === undefined) return;
    const mark = endMark(word);
    word = undefined;
    process.stdout.write(mark);
}
