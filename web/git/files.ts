import { split } from "./words";
import { h, icon } from "../ui";
import "./icons";

/** What Git says about a file, as a sign and as a word. */
const signs: Record<string,[sign: string, word: string]> = {A:["plus","추가"],"?":["plus","새 파일"],D:["minus","삭제"],R:["renamed","이름 변경"],
    C:["renamed","복사"],T:["edit","종류 변경"],M:["edit","수정"]};
const known = (code: string) => signs[code] ?? ["warning","충돌"];
export const codeWord = (code: string) => known(code)[1];
export const codeSign = (code: string) => h("span",{class:"git-sign",data:{sign:known(code)[0]},title:codeWord(code)},icon(known(code)[0]));
/** The folder gives way first, so the name of the file stays readable. */
export function pathLine(path: string) {
    const {folder,name} = split(path);
    return h("span",{class:"git-path"},folder && h("span",{class:"folder"},folder),h("span",{class:"file"},name));
}

interface Named { path: string }
export type Line<R> = {folder: string; path: string; depth: number; open: boolean; rows: R[]} | {row: R; depth: number};
interface Node<R> { folders: Map<string,Node<R>>; rows: R[]; all: R[] }
const newNode = <R>(): Node<R> => ({folders:new Map(),rows:[],all:[]});

/** The files below their folders. Folders that hold only one other folder share a line with it. */
export function tree<R extends Named>(rows: readonly R[], closed: (path: string) => boolean): Line<R>[] {
    const root = newNode<R>(), lines: Line<R>[] = [];
    for (const row of rows) {
        let at = root;
        for (const part of split(row.path).folder.split("/").filter(Boolean)) {
            let next = at.folders.get(part);
            if (!next) at.folders.set(part,next = newNode());
            next.all.push(row);
            at = next;
        }
        at.rows.push(row);
    }
    const add = (node: Node<R>, above: string, depth: number) => {
        for (let [folder,inner] of node.folders) {
            while (!inner.rows.length && inner.folders.size === 1) {
                const [[name,only]] = inner.folders;
                folder += "/" + name;
                inner = only;
            }
            const path = above + folder + "/", open = !closed(path);
            lines.push({folder,path,depth,open,rows:inner.all});
            if (open) add(inner,path,depth + 1);
        }
        for (const row of node.rows) lines.push({row,depth});
    };
    add(root,"",0);
    return lines;
}
