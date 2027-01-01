import { button, h, iconButton, restFocus, select, setButton, setOptions, textarea, bare } from "../ui";
import { closeSelect } from "../ui/molecules/select";
import { createIntent } from "../app/change";
import { createDrafts } from "../app/drafts";
import type { Spot } from "./diff";
import type { Git } from "./git";

/** A line of a file in one version, as the user saw it. */
export interface Place {
    /** The version: a commit, two commits that are compared, or the changes that are not saved yet. */
    version: string;
    path: string;
    line: number;
    /** The line was removed, and the number is the one it had before. */
    removed: boolean;
    code: string;
}
interface Note extends Place { words: string; id?: string }
/** `typing`: is being written, and no note yet. */
interface Remarks { notes: Note[]; typing?: Note }
interface Known { session: {id: string; receives: boolean}; others: {id: string; receives: boolean}[] }

/** The server takes no longer message. */
const longest = 8192, codeShown = 200;
const same = (a: Place, b: Place) => a.version === b.version && a.path === b.path && a.line === b.line && a.removed === b.removed && a.code === b.code;
let noteSeq = 0;
const nextNoteId = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2,8) + "-" + (++noteSeq);
const sameSent = (curr: Note, sent: Note) => {
    if (curr.words !== sent.words) return false;
    if (curr === sent) return true;
    if (sent.id !== undefined || curr.id !== undefined) return curr.id === sent.id;
    return curr.version === sent.version && curr.path === sent.path && curr.removed === sent.removed && curr.code === sent.code;
};
const where = ({path,line,removed}: Place) => `${path} ${line}행${removed ? " (지운 줄)" : ""}`;
const spotKey = ({removed,line}: Pick<Spot,"removed" | "line">) => `${removed}:${line}`;
/** Moves remarks of `(version, path)` whose line shifted to the nearest matching line with the same `code`. */
export function relocateNotes<T extends Place>(notes: readonly T[], version: string, path: string, spots: readonly Spot[]): {notes: T[]; changed: boolean} {
    const exact = new Map(spots.map(s => [spotKey(s),s])), used = new Set<string>();
    for (const note of notes) if (note.version === version && note.path === path) {
        const key = spotKey(note);
        if (exact.get(key)?.code === note.code) used.add(key);
    }
    let changed = false;
    const next = notes.map(note => {
        if (note.version !== version || note.path !== path) return note;
        if (exact.get(spotKey(note))?.code === note.code) return note;
        const candidates = spots.filter(s => s.removed === note.removed && s.code === note.code);
        if (!candidates.length) return note;
        const free = candidates.filter(s => !used.has(spotKey(s))), pool = free.length ? free : candidates;
        const best = pool.reduce((a,b) => Math.abs(b.line - note.line) < Math.abs(a.line - note.line) ? b : a);
        used.add(spotKey(best));
        if (best.line === note.line) return note;
        changed = true;
        return {...note,line:best.line};
    });
    return {notes:next,changed};
}
/** What the session reads. It has to find the place without this page, on this computer or in a container. */
export function requestText(notes: readonly Note[], place?: {name: string; path: string}) {
    return "코드 리뷰에서 나온 수정 요청입니다. 고친 뒤 무엇을 바꿨는지 알려 주세요.\n\n" + (place ? `작업 폴더: ${place.name} (이 컴퓨터의 ${place.path}, 컨테이너 안에서는 /project 아래에 있음)\n\n` : "") + notes.map((note,i) =>
        `${i + 1}. ${note.version} — ${where(note)}\n> ${note.code.trim().slice(0,codeShown)}\n${note.words}`).join("\n\n");
}

/** What the user has to say about lines, collected until it goes to a session as one request. Nothing is sent before the user presses the button. */
export class Review {
    /** By folder. They stay while the user looks at other commits and folders. */
    private readonly drafts = createDrafts<Remarks>({fresh:() => ({notes:[]}),written:r => r.notes.length > 0 || !!r.typing,
        join:(a,b) => ({notes:[...a.notes,...a.typing && b.typing ? [a.typing] : []].filter(n => !b.notes.some(o => same(n,o))).concat(b.notes).map(n => n.id ? n : {...n,id:nextNoteId()}),typing:b.typing ?? a.typing}),
        moved:(_,to) => { if (to === this.folder) this.draw(); },
        kept:{name:"review",out:({notes,typing}) => notes.length || typing ? {notes,typing} : undefined,in:value => {
            const r = value as Remarks;
            return {notes:(r.notes ?? []).map(n => n.id ? n : {...n,id:nextNoteId()}),...(r.typing ? {typing:r.typing} : {})};
        }}});
    private place: Place | undefined;
    /** The folder of that line. */
    private of = "";
    /** The sessions that can get a message now. Undefined: not known. */
    private receivers: string[] | undefined;
    /** The identity of a message whose answer may have been lost. The server recognizes it if the same is sent again. */
    private readonly asking = createIntent(undefined,"review");
    private sending = false;
    private drawn = "";
    /** The remarks in the list. Drawn anew without need, it would take a press and the keys away. */
    private listed: readonly Note[] = [];
    private reading = 0;
    private pendingReceivers = false;
    private loadFailed = false;
    private readonly spot = h("p",{class:"ui-quiet"});
    private readonly words = textarea({label:"의견",placeholder:"무엇을 어떻게 고칠지 적으세요",rows:2,oninput:() => { this.type(); this.enable(); }});
    private readonly add = button("의견 추가",() => this.keep(),{kind:"main"});
    private readonly editor = h("div",{class:"git-remark"},this.spot,this.words,h("div",{class:"git-line"},this.add,button("취소",() => this.leave(),{kind:"quiet"})));
    private readonly list = h("ul",{class:"git-remarks",ariaLabel:"남긴 의견"});
    private readonly target = select([],{label:"요청을 받을 세션"});
    private readonly send = button("수정 요청 보내기",() => this.request(),{kind:"main"});
    private readonly none = h("span",{class:"ui-quiet"});
    private readonly retry = button("다시 확인",() => void this.refresh(),{kind:"quiet"});
    private readonly foot = h("div",{class:"git-line"},this.target,this.send,this.none,this.retry,
        button("복사",() => this.copy(),{kind:"quiet"}));
    readonly root = h("section",{class:"git-review",ariaLabel:"코드 리뷰 의견",hidden:true},this.list,this.editor,this.foot);
    constructor(private readonly git: Git) {
        this.words.addEventListener("keydown",event => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") this.leave();
            else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) this.keep();
            else return;
            event.preventDefault();
            event.stopPropagation();
        });
        this.target.addEventListener("focusout",() => setTimeout(() => {
            if (this.pendingReceivers && !this.targetBusy() && this.root.isConnected) {
                this.pendingReceivers = false;
                this.draw();
            }
        }));
    }
    private targetBusy() { return this.target.getAttribute("aria-expanded") === "true" || document.activeElement === this.target; }
    private get folder() { return this.git.folder.checkout ?? ""; }
    /** The request about the shown folder. The session may work in several ones. */
    private get text() { return requestText(this.notes,this.git.folder.repositories.find(r => r.checkout === this.folder)); }
    private notesOf(folder: string) { return this.drafts.known(folder)?.notes ?? []; }
    private get notes() { return this.notesOf(this.folder); }
    private setNotes(folder: string, notes: Note[]) { this.drafts.of(folder).notes = notes; this.drafts.save(); }
    private type(words = this.words.value) {
        if (!this.place) return;
        this.drafts.of(this.of).typing = words.trim() ? {...this.place,words} : undefined;
        this.drafts.save();
    }
    get dirty() { return this.drafts.written(); }
    end() { this.drafts.end(); }
    has(place: Place) { return this.notes.some(note => same(note,place)); }
    /** Updates uncommitted remarks whose line numbers shifted after lines were added or removed above them. */
    relocate(version: string, path: string, spots: () => readonly Spot[]) {
        const {notes,place} = this;
        const hasNote = notes.some(n => n.version === version && n.path === path);
        const hasPlace = !!place && place.version === version && place.path === path;
        if (!hasNote && !hasPlace) return;
        const found = spots();
        let moved = false;
        if (hasNote) {
            const {notes:next,changed} = relocateNotes(notes,version,path,found);
            if (changed) { this.setNotes(this.folder,next); moved = true; }
        }
        if (hasPlace && place) {
            const {notes:[next],changed} = relocateNotes([place],version,path,found);
            if (changed) {
                this.place = next;
                const draft = this.drafts.known(this.of);
                if (draft?.typing) { draft.typing = {...draft.typing,line:next.line}; this.drafts.save(); }
                moved = true;
            }
        }
        if (moved) this.draw();
    }

    /** The user turned to a line. What was typed for another one is kept for that one. */
    write(place: Place) {
        this.keep(false);
        this.place = place;
        this.of = this.folder;
        this.words.value = this.notes.find(note => same(note,place))?.words ?? "";
        this.draw();
        this.words.focus();
    }
    private keep(back = true) {
        const {place} = this, words = this.words.value.trim();
        if (!place || !words) return;
        const {of} = this, notes = this.notesOf(of), at = notes.findIndex(note => same(note,place));
        const id = at < 0 ? nextNoteId() : notes[at].id ?? nextNoteId();
        const note: Note = {...place,words,id};
        this.setNotes(of,at < 0 ? [...notes,note] : notes.map((n,i) => i === at ? note : n));
        this.leave(back);
        void this.refresh();
    }
    private leave(back = true) {
        this.type("");
        this.place = undefined;
        this.words.value = "";
        this.draw();
        if (!back) return;
        if (this.git.compare.focus()) return;
        if (this.notes.length && !this.list.hidden) { restFocus(this.list); return; }
        const {changes,history,branches} = this.git;
        const lists = this.git.main.dataset.tab === "graph"
            ? [history.body,changes.body,branches.body]
            : [changes.body,history.body,branches.body];
        const fallback = lists.find(el => el.checkVisibility?.() !== false);
        if (fallback) restFocus(fallback);
    }
    private remove(note: Note) {
        this.setNotes(this.folder,this.notes.filter(n => n !== note));
        this.git.held(() => {
            this.draw();
            if (this.notes.length) restFocus(this.list);
        });
    }
    private enable() {
        setButton(this.add,{blocked:this.words.value.trim() ? "" : "의견을 적으세요."});
        const length = this.text.length;
        setButton(this.send,{busy:this.sending,blocked:length > longest ? "한 번에 보내기에는 너무 깁니다. 의견을 줄이거나 나누어 보내세요." : ""});
    }
    /** What an earlier page was writing goes on where it was. */
    private resume() {
        const typing = this.place ? undefined : this.drafts.known(this.folder)?.typing;
        if (!typing) return;
        const {words,...place} = typing;
        this.place = place;
        this.of = this.folder;
        this.words.value = words;
    }
    /** The folder is only known now, and there may be remarks about it. */
    arrive() { if (this.drawn !== this.folder) { this.draw(); void this.refresh(); } }
    draw(force = false) { this.git.held(() => this.paint(force)); }
    private paint(force = false) {
        this.drawn = this.folder;
        this.resume();
        const {notes,place,receivers} = this, {app,folder:{scope}} = this.git;
        this.root.hidden = !notes.length && !place;
        this.editor.hidden = !place;
        this.spot.textContent = place ? where(place) : "";
        this.list.hidden = this.foot.hidden = !notes.length;
        if (notes.length !== this.listed.length || notes.some((note,i) => note !== this.listed[i])) this.list.replaceChildren(...notes.map(note => h("li",{},
            bare({class:"git-remark-text",tip:note.version + "\n" + where(note),onclick:() => this.write(note)},
                h("span",{},note.words),h("small",{class:"ui-quiet"},where(note))),
            iconButton("close","의견 지우기",() => this.remove(note)))));
        this.listed = notes;
        const known = receivers?.map(id => ({value:id,label:scope.project && app.sessionName?.(scope.project,id) || "세션"})) ?? [];
        if (!force && this.targetBusy()) this.pendingReceivers = true;
        else {
            this.pendingReceivers = false;
            setOptions(this.target,known,known.some(o => o.value === this.target.value) ? this.target.value : known[0]?.value);
            this.target.hidden = this.send.hidden = !known.length;
        }
        const shownList = !this.target.hidden;
        this.retry.hidden = shownList || !scope.session || !this.loadFailed;
        this.none.textContent = shownList ? "" : !scope.session ? "세션을 열면 그 세션에 보낼 수 있습니다."
            : this.loadFailed ? "요청을 받을 세션을 확인하지 못했습니다."
            : receivers ? "메시지를 받을 수 있는 Claude·Codex 세션이 없습니다." : "";
        this.enable();
        this.git.compare.mark();
    }
    /** Asks who can get a message. The session beside the panel comes first. */
    async refresh() {
        const {app,folder} = this.git, {project,session} = folder.scope, {signal} = folder, turn = ++this.reading;
        if (!folder.visible || !this.notes.length) return;
        let found: string[] | undefined, failed = false;
        if (project && session) {
            try {
                const known = await app.request<Known>("messageList",{project,session},signal);
                found = [known.session,...known.others].filter(s => s.receives).map(s => s.id);
            } catch (error) {
                if (turn === this.reading && !signal.aborted) {
                    failed = true;
                    app.failed(error,{about:"요청을 받을 세션을 읽지 못했습니다."});
                }
            }
        }
        if (turn !== this.reading || signal.aborted) return;
        this.loadFailed = failed;
        this.receivers = found;
        this.draw();
    }
    /** The user turned to another session or folder. */
    follow() {
        const wasInTargetMenu = Boolean((this.target.popoverTargetElement as HTMLElement | null)?.contains(document.activeElement));
        closeSelect(this.target);
        if (wasInTargetMenu && this.git.folder.visible && this.target.checkVisibility?.() !== false) this.target.focus({preventScroll:true});
        // A line of the earlier folder. What was typed for it stays there.
        if (this.place && this.of !== this.folder) {
            this.keep(false);
            if (this.place && this.of !== this.folder) this.leave(false);
        }
        this.receivers = undefined;
        this.loadFailed = false;
        this.pendingReceivers = false;
        this.draw(true);
        void this.refresh();
    }
    private async request() {
        const {app,folder:{scope:{project}}} = this.git, target = this.git.folder.target(), {folder,notes} = this, session = this.target.value, {text} = this;
        if (this.sending || !project || !session) return;
        const name = app.sessionName?.(project,session) ?? "세션", about = `‘${name}’ 세션의 수정 요청`, said = `‘${name}’에 수정 요청을 보냈습니다.`;
        this.sending = true;
        this.enable();
        try {
            const {told} = await app.change({about,of:{project,session},shown:() => this.git.folder.visible && this.folder === folder,
                done:() => said,run:send => this.asking.run([session,text],requestId => send("messageSend",{project,session,text,requestId}))});
            // The user may have added or edited something meanwhile.
            const sent = [...notes];
            this.setNotes(folder,this.notesOf(folder).filter(note => {
                const at = sent.findIndex(item => sameSent(note,item));
                if (at < 0) return true;
                sent.splice(at,1);
                return false;
            }));
            if (!told) this.git.message.say(said);
        } catch (error) {
            // In the panel, because a message of the page would lie over the button to send it again.
            this.git.failed(error,target,about);
            void this.refresh();
        } finally {
            this.sending = false;
            this.draw();
        }
    }
    private async copy() {
        const {text} = this;
        try {
            await navigator.clipboard.writeText(text);
            this.git.message.say("수정 요청을 복사했습니다.");
        } catch { this.git.message.say(text); }
    }
}
