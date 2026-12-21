export interface FileText { bom: string; newline: "\n" | "\r\n"; text: string; /** Line ends of more than one kind. They stay as they are. */ mixed: boolean }

/** What the editor shows. `encode` gives back the same characters for every file.
 *  With one kind of line end the editor works with \n. Otherwise each \r stays in the text, where the editor marks it. */
export function decode(content: string): FileText {
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "", body = content.slice(bom.length);
    if (!body.includes("\r")) return {bom,newline:"\n",text:body,mixed:false};
    const text = body.replaceAll("\r\n","\n");
    return !text.includes("\r") && text.replaceAll("\n","\r\n") === body ? {bom,newline:"\r\n",text,mixed:false} : {bom,newline:"\n",text:body,mixed:true};
}
export const encode = ({bom,newline}: Pick<FileText,"bom" | "newline">, text: string) => bom + (newline === "\n" ? text : text.replaceAll("\n",newline));
