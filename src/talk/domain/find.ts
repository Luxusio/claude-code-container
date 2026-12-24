/** The files that the user most likely means: by the name of the file before the names of its folders, and short ones first. */
export function matching(paths: readonly string[], query: string, most = 8) {
    const wanted = query.normalize("NFC").toLowerCase();
    const rank = (path: string) => {
        const whole = path.normalize("NFC").toLowerCase(), name = whole.slice(whole.lastIndexOf("/") + 1);
        return name === wanted ? 0 : name.startsWith(wanted) ? 1 : name.includes(wanted) ? 2 : whole.includes(wanted) ? 3 : 4;
    };
    return paths.map(path => ({path,rank:rank(path)})).filter(p => p.rank < 4)
        .sort((a,b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1)).slice(0,most).map(p => p.path);
}
/** What the user is typing after an `@` that begins a word, up to the caret. */
export function mention(text: string, caret: number) {
    const found = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0,caret));
    return found ? {query:found[1],from:caret - found[1].length - 1} : undefined;
}
