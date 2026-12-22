import { EditorView, basicSetup } from "codemirror";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { oneDarkTheme } from "@codemirror/theme-one-dark";
import { tags as t } from "@lezer/highlight";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { onTheme, theme } from "./app/theme";

const code = syntaxHighlighting(HighlightStyle.define([
    {tag:t.keyword,color:"var(--code-keyword)"},
    {tag:[t.name,t.deleted,t.character,t.propertyName,t.macroName],color:"var(--code-name)"},
    {tag:[t.function(t.variableName),t.labelName],color:"var(--code-function)"},
    {tag:[t.color,t.constant(t.name),t.standard(t.name),t.atom,t.bool,t.special(t.variableName)],color:"var(--code-constant)"},
    {tag:[t.definition(t.name),t.separator],color:"var(--editor-text)"},
    {tag:[t.typeName,t.className,t.number,t.changed,t.annotation,t.modifier,t.self,t.namespace],color:"var(--code-type)"},
    {tag:[t.operator,t.operatorKeyword,t.url,t.escape,t.regexp,t.special(t.string)],color:"var(--code-operator)"},
    {tag:[t.meta,t.comment],color:"var(--code-comment)"},
    {tag:[t.processingInstruction,t.string,t.inserted],color:"var(--code-string)"},
    {tag:t.link,color:"var(--code-comment)",textDecoration:"underline"},
    {tag:t.heading,color:"var(--code-name)",fontWeight:"bold"},
    {tag:t.strong,fontWeight:"bold"},{tag:t.emphasis,fontStyle:"italic"},{tag:t.strikethrough,textDecoration:"line-through"},
    {tag:t.invalid,color:"var(--red)"},
]));
const surface = EditorView.theme({
    "&":{backgroundColor:"var(--editor)",color:"var(--editor-text)"},
    ".cm-gutters":{backgroundColor:"var(--editor-side)",color:"var(--muted)",border:"none"},
    ".cm-content":{caretColor:"var(--focus)"},
    ".cm-cursor, .cm-dropCursor":{borderLeftColor:"var(--focus)"},
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        {backgroundColor:"var(--editor-selected)"},
    ".cm-panels":{backgroundColor:"var(--editor-side)",color:"var(--text)"},
    ".cm-textfield":{backgroundColor:"var(--bg-field)",border:"1px solid var(--border-field)"},
    ".cm-button":{backgroundImage:"none",border:"1px solid var(--border-control)",
        "&:active":{backgroundImage:"none",backgroundColor:"var(--active)"}},
});
/** What the library draws itself: search, tooltips, brackets, the current line. */
const widgets = () => theme() === "dark" ? oneDarkTheme : [];

export function edit(parent: HTMLElement, filename: string, doc: string, update: () => void) {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const language = /^[cm]?[jt]sx?$/.test(ext) ? javascript({typescript:ext.includes("t"),jsx:ext.endsWith("x")})
        : ext === "json" ? json() : ext === "md" ? markdown() : [];
    const look = new Compartment();
    const view = new EditorView({parent,doc,extensions:[surface,look.of(widgets()),code,basicSetup,language,EditorView.lineWrapping,
        // Any other \r belongs to the file. Text from the clipboard brings none.
        EditorState.lineSeparator.of("\n"),EditorView.clipboardInputFilter.of(text => text.replace(/\r\n?/g,"\n")),
        EditorView.contentAttributes.of({"aria-label":"파일 내용"}),
        EditorView.updateListener.of(change => { if (change.docChanged) update(); })]});
    const recolor = onTheme(() => view.dispatch({effects:look.reconfigure(widgets())}));
    return {
        text: () => view.state.doc.toString(),
        /** Takes over content from the disk. Undo still leads back to the earlier text. */
        replace: (text: string) => view.dispatch({changes:{from:0,to:view.state.doc.length,insert:text}}),
        focus: () => view.focus(),
        dispose: () => { recolor(); view.destroy(); },
    };
}
