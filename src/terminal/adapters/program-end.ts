import { endMark, endVariable } from "../domain/program-end.js";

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
