import type { PanelModule, RequestError, Scope } from "../app/contract";
import { h } from "../app/dom";
import { onOpen, taken, type FileTarget } from "./selection";
import "./files.css";

type Editor = ReturnType<typeof import("../editor").edit>;
interface Content { revision: string; text?: string }
interface Document { target: FileTarget; root: HTMLElement; editor: Editor; revision: string; bom: string; newline: string; saved: string; message: string; outside?: string }
const place = (s: Scope | FileTarget) => s.project + "/" + s.checkout;
const watchMs = 4000;

/** One open file per checkout. An unsaved text stays with its checkout while the user works elsewhere. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, busy = false, timer = 0, wanted = 0;
    const documents = new Map<string,Document>();
    const name = h("strong",{class:"clip"}), save = h("button",{type:"button",class:"primary",data:{action:"save"}},"저장");
    const buffer = h("div",{class:"buffer"}), empty = h("p",{class:"empty"},"파일 패널에서 편집할 파일을 선택하세요.");
    const text = h("span",{}), reread = h("button",{type:"button",data:{action:"reread"}},"디스크 내용으로 바꾸기"), keep = h("button",{type:"button",data:{action:"keep"}},"내 편집으로 덮어쓰기");
    const status = h("div",{class:"file-status"},text,reread,keep);
    status.setAttribute("role","status");
    root.append(h("div",{class:"editor"},h("div",{class:"file-bar"},name,save),empty,buffer,status));

    const current = () => documents.get(place(scope));
    const encode = (d: Document) => d.bom + d.editor.text().replaceAll("\n",d.newline);
    const dirty = (d: Document) => d.editor.text() !== d.saved;
    const normal = (content: string) => ({bom:content.startsWith("\uFEFF") ? "\uFEFF" : "",newline:content.includes("\r\n") ? "\r\n" : "\n",text:content.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n")});
    function draw() {
        const d = current();
        for (const other of documents.values()) other.root.hidden = other !== d;
        empty.hidden = !!d;
        save.hidden = !d;
        save.disabled = busy || !d || !dirty(d);
        name.textContent = d ? (dirty(d) ? "● " : "") + d.target.path : "에디터";
        name.title = d?.target.path ?? "";
        text.textContent = d ? d.outside ? "다른 프로그램이 이 파일을 바꿨습니다. 저장하지 않은 편집과 다릅니다." : d.message : "";
        reread.hidden = keep.hidden = !d?.outside;
    }
    const read = (target: FileTarget, known?: string) => app.request<Content>("fileRead",{...target,...(known ? {known} : {})});
    function adopt(d: Document, content: Content, message: string) {
        const next = normal(content.text!);
        Object.assign(d,{revision:content.revision,bom:next.bom,newline:next.newline,saved:next.text,outside:undefined,message});
        if (d.editor.text() !== next.text) d.editor.replace(next.text);
        draw();
    }
    async function open(target: FileTarget) {
        const request = ++wanted, key = place(target);
        const before = documents.get(key);
        if (before?.target.path === target.path) { taken(); scope = {...scope,project:target.project,checkout:target.checkout}; draw(); return; }
        if (before && dirty(before) && !await app.confirm({title:"저장하지 않은 변경이 있습니다",text:before.target.path + "의 변경을 버리고 다른 파일을 열까요?",action:"변경을 버리고 열기",danger:true})) return taken();
        try {
            const [content,module] = await Promise.all([read(target),import("../editor")]);
            // A later choice wins, whatever order the answers arrive in.
            if (request !== wanted) return;
            taken();
            const next = normal(content.text!);
            before?.editor.dispose();
            before?.root.remove();
            const element = h("div",{class:"document"});
            buffer.append(element);
            const made: Document = {target,root:element,revision:content.revision,...next,saved:next.text,message:"UTF-8 · ⌘/Ctrl + S로 저장",
                editor:module.edit(element,target.path,next.text,() => { made.message = dirty(made) ? "저장하지 않은 변경" : ""; draw(); })};
            documents.set(key,made);
            if (scope.project === target.project) scope = {...scope,checkout:target.checkout};
            draw();
        } catch (error) { if (request === wanted) { taken(); app.say((error as Error).message,"error"); } }
    }
    async function store() {
        const d = current();
        if (!d || busy || !dirty(d)) return;
        busy = true;
        draw();
        const wantedText = encode(d), snapshot = d.editor.text();
        try {
            const {revision} = await app.request<Content>("fileWrite",{...d.target,text:wantedText,revision:d.revision});
            // Believe the disk, not the answer.
            const after = await read(d.target);
            if (after.revision !== revision || after.text !== wantedText) throw Object.assign(new Error("저장한 뒤 파일 내용이 다시 바뀌었습니다."),{code:"changed"});
            Object.assign(d,{revision,saved:snapshot,outside:undefined,message:d.editor.text() === snapshot ? "저장하고 디스크 내용을 확인했습니다." : "저장 후 추가 변경이 있습니다."});
        } catch (error) {
            const {code,message} = error as RequestError;
            if (code === "changed") await check(d);
            else d.message = message;
        } finally { busy = false; draw(); }
    }
    /** Compares with the disk. Unsaved text is never replaced without a decision of the user. */
    async function check(d = current()) {
        if (!d) return;
        try {
            const content = await read(d.target,d.revision);
            if (content.text === undefined) { if (d.outside) { d.outside = undefined; draw(); } return; }
            if (dirty(d)) { d.outside = content.revision; draw(); }
            else adopt(d,content,"다른 프로그램의 변경을 다시 읽었습니다.");
        } catch (error) {
            const {code,message} = error as RequestError;
            if (code !== "offline" && code !== "aborted") { d.message = message; draw(); }
        }
    }
    function watch() {
        clearTimeout(timer);
        if (visible) timer = window.setTimeout(() => void (busy ? Promise.resolve() : check()).finally(watch),watchMs);
    }
    save.onclick = () => void store();
    reread.onclick = async () => {
        const d = current();
        if (!d) return;
        try { adopt(d,await read(d.target),"디스크 내용을 다시 읽었습니다."); }
        catch (error) { app.say((error as Error).message,"error"); }
    };
    keep.onclick = () => {
        const d = current();
        if (!d?.outside) return;
        // Overwrites exactly the version the user was told about, and no later one.
        d.revision = d.outside;
        d.outside = undefined;
        void store();
    };
    root.addEventListener("keydown",event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void store(); }
    });
    const off = onOpen(target => void open(target));
    draw();
    return {
        setVisible(next) { visible = next; if (visible && !busy) void check(); watch(); },
        setScope(next) {
            wanted++;
            scope = next;
            for (const [key,d] of documents) if (key !== place(scope) && !dirty(d)) { d.editor.dispose(); d.root.remove(); documents.delete(key); }
            draw();
            if (visible && !busy) void check();
        },
        dirty: () => [...documents.values()].some(dirty),
        dispose() { off(); clearTimeout(timer); for (const d of documents.values()) d.editor.dispose(); },
    };
};
