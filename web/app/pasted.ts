/** Whether a paste means its files. Office programs add a picture of the copied text, and the text is what the user wants then.
 *  A copied file comes with its own name as text. */
export function meansFiles(text: string, files: readonly {name: string}[]) {
    const names = new Set(files.map(f => f.name)), lines = text.split(/[\r\n]+/).filter(line => line.trim());
    return files.length > 0 && lines.every(line => names.has(line.split(/[\\/]/).at(-1)!));
}
