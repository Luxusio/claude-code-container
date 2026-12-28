import { h } from "../element";

/** The field of the browser for files, which nobody sees. It opens the window of the system in which files are chosen. */
export const files = ({accept = "",multiple = false,name = "",onchange,oncancel}: {accept?: string; multiple?: boolean; name?: string; onchange?(files: File[]): void; oncancel?(): void}) => {
    const made: HTMLInputElement = h("input",{type:"file",hidden:true,accept,multiple,name,onchange:() => onchange?.([...made.files ?? []]),oncancel:() => oncancel?.()});
    return made;
};
/** Asks for one file. Nothing if the user gives up. */
export const askFile = (accept: string) => new Promise<File | undefined>(done => files({accept,onchange:([file]) => done(file),oncancel:() => done(undefined)}).click());
