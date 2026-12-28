import { relative, sep } from "node:path";

/** The same files as a program names them that works in `folder`. Those beside it are there too. */
export function seenFrom(root: string, folder: string, paths: readonly string[]) {
    const way = relative(root,folder).split(sep).filter(Boolean);
    return way.length === 0 ? [...paths] : paths.map(path => {
        const parts = path.split("/");
        let same = 0;
        while (same < way.length && same < parts.length - 1 && parts[same] === way[same]) same++;
        return [...way.slice(same).map(() => ".."),...parts.slice(same)].join("/");
    });
}
