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
    ".cm-textfield":{backgroundColor:"var(--bg-field)",border:"1px solid var(--border-field)",fontSize:"var(--size-small)"},
    ".cm-panel.cm-search label":{fontSize:"var(--size-small)"},
    // Buttons of the page are `flex`, which would give each one a line of its own.
    ".cm-button":{display:"inline-flex",fontSize:"var(--size-small)",backgroundImage:"none",border:"1px solid var(--border-control)",
        "&:active":{backgroundImage:"none",backgroundColor:"var(--active)"}},
});
/** All that the libraries say, also to a screen reader. `$` is a number. */
const words = EditorState.phrases.of({
    "Find":"찾기","Replace":"바꿀 내용","next":"다음","previous":"이전","all":"모두 선택",
    "match case":"대소문자 구분","regexp":"정규식","by word":"단어 단위",
    "replace":"바꾸기","replace all":"모두 바꾸기","close":"닫기",
    "Go to line":"이동할 줄","go":"이동",
    "current match":"찾은 곳","on line":"줄",
    "replaced match on line $":"$번째 줄에서 바꿈","replaced $ matches":"$곳을 바꿈",
    "Fold line":"접기","Unfold line":"펼치기","folded code":"접힌 코드","unfold":"펼치기",
    "Folded lines":"접은 줄","Unfolded lines":"펼친 줄","to":"부터",
    "Completions":"자동 완성","Selection deleted":"선택한 내용을 지움","Control character":"제어 문자",
    "Diagnostics":"문제","No diagnostics":"문제 없음",
});
/** What the library draws itself: search, tooltips, brackets, the current line. */
const widgets = () => theme() === "dark" ? oneDarkTheme : [];

export function edit(parent: HTMLElement, filename: string, doc: string, update: () => void) {
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const language = /^[cm]?[jt]sx?$/.test(ext) ? javascript({typescript:ext.includes("t"),jsx:ext.endsWith("x")})
        : ext === "json" ? json() : ext === "md" ? markdown() : [];
    const look = new Compartment();
    const view = new EditorView({parent,doc,extensions:[surface,words,look.of(widgets()),code,basicSetup,language,EditorView.lineWrapping,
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
