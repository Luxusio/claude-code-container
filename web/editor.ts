import { EditorView, basicSetup } from "codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";

export function edit(parent: HTMLElement, filename: string, doc: string, update: () => void) {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const language = /^[cm]?[jt]sx?$/.test(ext) ? javascript({typescript:ext.includes("t"), jsx:ext.endsWith("x")})
        : ext === "json" ? json() : ext === "md" ? markdown() : [];
    const view = new EditorView({
        parent, doc, extensions: [basicSetup, oneDark, language, EditorView.lineWrapping,
            EditorView.contentAttributes.of({"aria-label":"파일 내용"}),
            EditorView.updateListener.of(change => { if (change.docChanged) update(); })]
    });
    return {
        text: () => view.state.doc.toString(),
        dispose: () => view.destroy(),
    };
}
