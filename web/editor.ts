import { EditorView, basicSetup } from "codemirror";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";

export function edit(parent: HTMLElement, filename: string, doc: string, update: () => void) {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const language = /^[cm]?[jt]sx?$/.test(ext) ? javascript({typescript:ext.includes("t"),jsx:ext.endsWith("x")})
        : ext === "json" ? json() : ext === "md" ? markdown() : [];
    const view = new EditorView({parent,doc,extensions:[basicSetup,oneDark,language,EditorView.lineWrapping,
        // Any other \r belongs to the file. Text from the clipboard brings none.
        EditorState.lineSeparator.of("\n"),EditorView.clipboardInputFilter.of(text => text.replace(/\r\n?/g,"\n")),
        EditorView.contentAttributes.of({"aria-label":"파일 내용"}),
        EditorView.updateListener.of(change => { if (change.docChanged) update(); })]});
    return {
        text: () => view.state.doc.toString(),
        /** Takes over content from the disk. Undo still leads back to the earlier text. */
        replace: (text: string) => view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}}),
        focus: () => view.focus(),
        dispose: () => view.destroy(),
    };
}
