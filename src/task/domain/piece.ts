/** What an agent puts on the page of its task. CCC draws every kind itself. Nothing here is markup or an address, and no button comes from it:
 *  whatever decides something is drawn by CCC alone. */
export type Piece = {title?: string} & (
    {type: "text"; text: string}
    | {type: "table"; columns: string[]; rows: string[][]}
    | {type: "images"; images: {image: string; caption?: string}[]}
    | {type: "chart"; unit?: string; bars: {label: string; value: number}[]}
    | {type: "checks"; items: {text: string; /** False: it was not checked, or it failed. */ ok: boolean}[]});
/** As the agent gives it: images are files of its folder, which are copied. */
export type NewPiece = Exclude<Piece,{type: "images"}> | {title?: string; type: "images"; images: {file: string; caption?: string}[]};

export const pieceLimits = {pieces:12,images:4,columns:8,rows:50,cell:200,bars:20,items:30,caption:200,imageBytes:5 * 1024 * 1024} as const;
export type ImageKind = "png" | "jpeg" | "webp" | "gif";
/** What a file is by its content. Its name says nothing. */
export function imageKind(bytes: Uint8Array): ImageKind | undefined {
    const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from,to));
    if (text(1,4) === "PNG" && bytes[0] === 0x89) return "png";
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
    if (text(0,4) === "RIFF" && text(8,12) === "WEBP") return "webp";
    return /^GIF8[79]a$/.test(text(0,6)) ? "gif" : undefined;
}
export const imagesOf = (pieces: Piece[] = []) => pieces.flatMap(p => p.type === "images" ? p.images.map(i => i.image) : []);
