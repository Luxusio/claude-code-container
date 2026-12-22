import type { PanelModule, RequestError, Scope } from "../app/contract";
import { h } from "../app/dom";
import { load, page } from "../app/page";
import { onOpen, taken, type FileTarget } from "./selection";
import { decode, encode } from "./text";
import "./files.css";

type Editor = ReturnType<typeof import("../editor").edit>;
const same = (a: Scope, b: Scope) => a.project === b.project && a.checkout === b.checkout && a.session === b.session;
interface Content { revision: string; text?: string }
interface Document { target: FileTarget; root: HTMLElement; editor: Editor; revision: string; bom: string; newline: "\n" | "\r\n";
    saved: string; message: string;
    /** What the disk has instead of the version that was read: another revision, or no file at all (null). */
    outside?: string | null;
    /** Why the last decision about that could not be carried out. */
    refused?: string }
const place = (s: Scope | FileTarget) => s.project + "/" + s.checkout;
const watchMs = 4000;

/** One open file per checkout. An unsaved text stays with its checkout while the user works elsewhere. */
export const mount: PanelModule["mount"] = (root,app,first) => {
    let scope: Scope = first, visible = false, busy = false, timer = 0, wanted = 0;
    const documents = new Map<string,Document>();
    const name = h("strong",{class:"clip"}), copy = h("small",{class:"clip"}), save = h("button",{type:"button",class:"primary",data:{action:"save"}},"저장");
    const buffer = h("div",{class:"buffer"}), empty = h("p",{class:"empty"},"파일 패널에서 편집할 파일을 선택하세요.");
    const text = h("span",{}), reread = h("button",{type:"button",data:{action:"reread"}},"디스크 내용으로 바꾸기"), keep = h("button",{type:"button",data:{action:"keep"}},"내 편집으로 덮어쓰기");
    const again = h("button",{type:"button",data:{action:"recreate"}},"다시 만들기");
    const status = h("div",{class:"file-status"},text,reread,keep,again);
    status.setAttribute("role","status");
    root.append(h("div",{class:"editor"},h("div",{class:"file-bar"},name,copy,save),empty,buffer,status));

    const current = () => documents.get(place(scope));
    const dirty = (d: Document) => d.editor.text() !== d.saved;
    /** Which working copy an open file belongs to, if the project has several. */
    function folder({project,checkout}: FileTarget) {
        const all = page().store.project(project)?.checkouts ?? [], own = all.find(c => c.id === checkout)?.path;
        const last = (path: string) => path.split(/[\\/]/).pop();
        if (all.length < 2 || !own) return undefined;
        return {path:own,label:all.filter(c => last(c.path) === last(own)).length > 1 ? own : last(own)!};
    }
    function draw() {
        const d = current(), place = d && folder(d.target);
        for (const other of documents.values()) other.root.hidden = other !== d;
        empty.hidden = !!d;
        save.hidden = !d;
        save.disabled = busy || !d || !dirty(d);
        name.textContent = d ? (dirty(d) ? "● " : "") + d.target.path : "에디터";
        name.title = d?.target.path ?? "";
        copy.hidden = !place;
        copy.textContent = place?.label ?? "";
        copy.title = place?.path ?? "";
        const gone = d?.outside === null, changed = !!d?.outside;
        const problem = gone ? "파일이 디스크에서 삭제되었거나 이름이 바뀌었습니다. 이 내용으로 다시 만들 수 있습니다."
            : changed ? "다른 프로그램이 이 파일을 바꿨습니다. 저장하지 않은 편집과 다릅니다." : undefined;
        text.textContent = problem ? [problem,d?.refused].filter(Boolean).join(" ") : d?.message ?? "";
        reread.hidden = keep.hidden = !changed;
        again.hidden = !gone;
        reread.disabled = keep.disabled = again.disabled = busy;
    }
    const address = ({project,checkout,path}: FileTarget) => ({project,checkout,path});
    const read = (target: FileTarget, known?: string) => app.request<Content>("fileRead",{...address(target),...(known ? {known} : {})});
    function adopt(d: Document, content: Content, message: string) {
        const next = decode(content.text!);
        // First, because the editor reports this like any other change and that sets a message of its own.
        if (d.editor.text() !== next.text) d.editor.replace(next.text);
        Object.assign(d,{revision:content.revision,bom:next.bom,newline:next.newline,saved:next.text,outside:undefined,message});
        draw();
    }
    /** The reason of a refusal stays only as long as the disk has what the user decided about. */
    function differs(d: Document, outside: Document["outside"]) {
        if (d.outside !== outside) d.refused = undefined;
        d.outside = outside;
        draw();
    }
    async function open(target: FileTarget) {
        const request = ++wanted, key = place(target);
        // A later choice wins, whatever order the answers arrive in. After a change of the session nothing opens.
        const late = () => {
            if (request !== wanted) return true;
            if (same(target.from,page().store.scope())) return false;
            taken();
            return true;
        };
        const show = () => { taken(); scope = {...target.from,checkout:target.checkout}; draw(); };
        if (late()) return;
        if (documents.get(key)?.target.path === target.path) return show();
        try {
            const [content,module] = await Promise.all([read(target),load(() => import("../editor"))]);
            if (late()) return;
            // Asked with the answer at hand, so nothing typed meanwhile is missed.
            const before = documents.get(key);
            if (before && dirty(before) && !await app.confirm({title:"저장하지 않은 변경이 있습니다",text:before.target.path + "의 변경을 버리고 다른 파일을 열까요?",action:"변경을 버리고 열기",danger:true})) return taken();
            if (late()) return;
            const next = decode(content.text!);
            before?.editor.dispose();
            before?.root.remove();
            const element = h("div",{class:"document"});
            buffer.append(element);
            const made: Document = {target,root:element,revision:content.revision,bom:next.bom,newline:next.newline,saved:next.text,
                message:next.mixed ? "줄 끝 문자가 섞인 파일입니다. 기존 줄은 그대로 두고 새 줄만 LF로 저장합니다." : "UTF-8 · ⌘/Ctrl + S로 저장",
                editor:module.edit(element,target.path,next.text,() => { made.message = dirty(made) ? "저장하지 않은 변경" : ""; draw(); })};
            documents.set(key,made);
            show();
        } catch (error) { if (!late()) { taken(); app.say((error as Error).message,"error"); } }
    }
    /** `over`: what the user decided to replace, also with text that was saved before. Null creates the file again. */
    async function store(over?: string | null) {
        const d = current(), decided = over !== undefined;
        if (!d || busy || (!decided && !dirty(d))) return;
        busy = true;
        d.refused = undefined;
        draw();
        const snapshot = d.editor.text(), wantedText = encode(d,snapshot);
        try {
            const {revision} = await app.request<Content>("fileWrite",{...address(d.target),text:wantedText,revision:decided ? over : d.revision});
            // Believe the disk, not the answer.
            const after = await read(d.target);
            if (after.revision !== revision || after.text !== wantedText) throw Object.assign(new Error("저장한 뒤 파일 내용이 다시 바뀌었습니다."),{code:"changed"});
            Object.assign(d,{revision,saved:snapshot,outside:undefined,message:d.editor.text() === snapshot ? "저장하고 디스크 내용을 확인했습니다." : "저장 후 추가 변경이 있습니다."});
        } catch (error) {
            const {code,message} = error as RequestError;
            if (code === "changed" || code === "file-missing") await check(d,decided);
            else if (decided) d.refused = message;
            else d.message = message;
        } finally { busy = false; draw(); }
    }
    /** Compares with the disk. Unsaved text is never replaced without a decision of the user. */
    async function check(d = current(), decided = false) {
        if (!d) return;
        try {
            const content = await read(d.target,d.revision);
            if (content.text === undefined) {
                if (d.outside !== undefined) differs(d,undefined);
                return;
            }
            if (decided || dirty(d)) differs(d,content.revision);
            else adopt(d,content,"다른 프로그램의 변경을 다시 읽었습니다.");
        } catch (error) {
            const {code,message} = error as RequestError;
            if (code === "offline" || code === "aborted") return;
            if (code === "file-missing") {
                // The user asked for a new file and there is still none. Nothing else on the page would show that.
                if (decided && d.outside === null)
                    d.refused = "이 위치에 만들지 못했습니다. 상위 폴더 자리에 다른 파일이 있거나 접근 권한이 없는지 확인하세요.";
                return differs(d,null);
            }
            if (decided) d.refused = message; else d.message = message;
            draw();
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
        void store(d.outside);
    };
    // Only while there is still no such file. Otherwise the user has to compare again.
    again.onclick = () => { if (current()?.outside === null) void store(null); };
    root.addEventListener("keydown",event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void store(); }
    });
    const off = onOpen(target => void open(target));
    draw();
    return {
        setVisible(next) { visible = next; if (visible && !busy) void check(); watch(); },
        setScope(next) {
            scope = next;
            for (const [key,d] of documents) if (key !== place(scope) && !dirty(d)) { d.editor.dispose(); d.root.remove(); documents.delete(key); }
            draw();
            if (visible && !busy) void check();
        },
        dirty: () => [...documents.values()].some(dirty),
        dispose() { off(); clearTimeout(timer); for (const d of documents.values()) d.editor.dispose(); },
    };
};
