import type { Conflict, Row } from "../../src/git/domain/model";
import { RequestError } from "../app/contract";
import { createDrafts } from "../app/drafts";
import { withParticle } from "../app/particle";
import { h } from "../ui";
import type { Choice } from "./choices";
import { ConflictView, type Resolution } from "./conflict";
import type { Target } from "./folder";
import type { Git } from "./git";
import { toward } from "./words";

/** `rest`: what other windows left for the same file. The user has not seen that yet. */
interface Edit { path: string; seen: string; text: string; rest?: string[] }
const longest = 200_000;

/** Solving conflicts, and what the user typed for it. An unfinished edit waits here while another file or folder is shown. */
export class Conflicts {
    private readonly edits = createDrafts<Edit | undefined>({fresh:() => undefined,written:Boolean,
        join:(earlier,later) => !earlier || !later ? later ?? earlier : earlier.text === later.text ? later : {...later,rest:[...earlier.rest ?? [],earlier.text,...later.rest ?? []]},
        moved:(_,key) => { if (this.view.id !== undefined && this.key(this.view.id) === key) this.takeUp(this.edits.known(key)); },
        // A long one would be written anew with every letter.
        kept:{name:"conflict",out:edit => edit && edit.text.length <= longest ? edit : undefined,in:value => value as Edit,unkept:edit => !!edit && edit.text.length > longest}});
    readonly root = h("div",{class:"git-conflict",hidden:true});
    /** Files that are being resolved now. That their conflict is gone is no news then. */
    private readonly solving = new Set<string>();
    private readonly view = new ConflictView(this.root,(conflict,how) => this.resolve(conflict,how),() => this.put(this.view));
    constructor(private readonly git: Git) {}

    get dirty() { return this.edits.written(); }
    /** The shown file has an edit that is not saved. */
    get editing() { return this.view.dirty; }
    isSolving(id: string) { return this.solving.has(this.key(id)); }
    private key(id: string) { return this.git.folder.checkout + id; }
    /** Called before something else is shown, or the same file again. */
    put(next?: {id?: string}) {
        const {id} = this.view;
        if (id !== undefined) if (this.view.dirty) this.edits.set(this.key(id),this.view.edit); else this.edits.forget(this.key(id));
        if (id !== next?.id) this.clear();
        const {status} = this.git.folder;
        // The conflict can have gone while the user was typing.
        if (status) this.keep(status.changes);
    }
    /** Edits of files without a conflict cannot be saved any more, so the user gets them back. */
    keep(rows: Row[]) {
        const place = this.key(""), present = new Set([...rows,...(this.view.id === undefined ? [] : [{id:this.view.id}])].map(r => this.key(r.id))), left: {path: string; text: string}[] = [];
        this.edits.keep((key,edit) => {
            const stays = !key.startsWith(place) || present.has(key) || this.solving.has(key);
            if (!stays && edit) left.push(edit);
            return stays;
        });
        for (const {path,text} of left) this.git.message.giveBack(`${path}의 충돌이 그 사이 없어져 편집 내용을 파일에 넣지 않았습니다. 필요하면 아래에서 복사하세요.`,text);
    }
    end() { this.edits.end(); }
    clear() { this.view.show(undefined); }
    async load(row: Row, current: Choice) {
        const data = await this.git.folder.read<Conflict>("gitConflict",{id:row.id});
        if (!current()) return undefined;
        // What a closed window left comes a moment later. Shown without it, the file would count as unchanged, and the words be forgotten.
        await this.edits.fetched(this.key(data.id));
        if (!current()) return undefined;
        // The user can go on typing while the same file is read again.
        this.put(row);
        // As soon as the file is shown, nothing in it is changed yet.
        const kept = this.edits.known(this.key(data.id));
        this.view.show(data);
        this.git.message.done("edit");
        this.takeUp(kept);
        return data;
    }
    /** Puts an edit that is not finished into the file on screen. What does not fit there is given back. */
    private takeUp(kept: Edit | undefined) {
        if (!kept) return;
        const {edit,editable} = this.view, fits = editable && kept.seen === edit.seen, rest = [...kept.rest ?? [],...(fits ? [] : [kept.text])];
        if (fits && kept.text !== edit.text) this.view.edit = kept;
        if (rest.length) {
            const key = this.key(this.view.id!);
            if (!fits || !this.view.dirty) this.edits.forget(key);
            else if (kept.text === edit.text) this.edits.set(key,this.view.edit);
            this.git.message.giveBack(fits ? "이 파일을 다른 창에서도 고치고 있었습니다. 마지막에 고친 내용을 넣었습니다. 나머지는 필요하면 아래에서 복사하세요."
                : !editable ? "이 파일은 이제 여기서 편집할 수 없어 이전 편집 내용을 자동으로 넣지 않았습니다. 아래에서 복사하세요."
                : "이 파일이 그 사이 바뀌어 이전 편집 내용을 자동으로 넣지 않았습니다. 아래에서 복사하세요.",rest.join("\n\n"));
        }
    }
    private async resolve(conflict: Conflict, how: Resolution, target = this.git.folder.target(), prior?: {before?: string; typed?: string}): Promise<void> {
        const {app,folder,message,compare} = this.git, here = this.git.choices.now("folder");
        if (!target) return;
        // What was typed is in no file yet, and a resolved conflict does not open again.
        let after: Element | null = null;
        const key = target.checkout + conflict.id, shown = () => this.view.id === conflict.id;
        const before = prior ? prior.before : shown() ? this.view.edit.text : undefined;
        const typed = prior ? prior.typed : how.choice !== "content" && shown() && this.view.dirty ? this.view.edit.text : undefined;
        if (typed !== undefined && !how.markers) {
            const instead = how.choice === "file" ? "작업 폴더에 있는 파일" : "선택한 쪽의 내용";
            const sure = await app.confirm({title:"직접 고친 내용을 쓰지 않습니다",text:`결과 칸에서 고친 내용 대신 ${toward(instead)} 해결합니다. 계속할까요?`,
                action:"계속",danger:true});
            if (!sure || !here()) return;
        }
        this.solving.add(key);
        try {
            await folder.write([{request:{kind:"resolve",file:conflict.id,...how},seen:{[conflict.id]:conflict.seen}}],{
                done:() => "해결했습니다.",
                why:error => error instanceof RequestError && error.code === "confirm"
                    ? `${conflict.path} 파일에 충돌 표시가 남아 있어 확인이 필요하므로 해결하지 않았습니다. Git 화면에서 확인한 뒤 다시 실행하세요.` : undefined,
            },target);
            // The user can have gone to another file or folder, and the edit was put aside.
            const aside = this.edits.known(key)?.text, isHere = here();
            const now = isHere && shown() ? this.view.edit.text : aside ?? before;
            const later = now !== before ? now : undefined;
            const returned = later !== undefined
                ? {text:`${withParticle(conflict.path,"을","를")} 해결하는 동안 결과 칸에서 더 고친 내용은 파일에 들어가지 않았습니다. 필요하면 아래에서 복사하세요.`,words:later}
                : typed !== undefined
                    ? {text:`${conflict.path}의 결과 칸에서 고친 내용은 쓰지 않았습니다. 필요하면 아래에서 복사하세요.`,words:typed}
                    : undefined;
            if (isHere) this.edits.forget(key);
            else this.edits.forget(key,edit => !edit || edit.text === (aside ?? before));
            if (isHere && shown()) {
                const by = this.root.contains(document.activeElement);
                this.git.held(() => { this.clear(); compare.close(); });
                // The work goes on in the next one, unless the user went elsewhere meanwhile.
                if (by) after = document.activeElement;
            }
            if (returned) {
                if (folder.isShown(target)) message.giveBack(returned.text,returned.words);
                else this.git.tell(target,"충돌 해결",returned.text,{output:returned.words,kind:"state"});
            }
            if (!isHere) return;
        } catch (error) {
            const marked = error instanceof RequestError && error.code === "confirm";
            if (!marked || !here() || !folder.isShown(target)) this.git.failed(error,target,"충돌 해결");
            else if (await app.confirm({title:"충돌 표시가 남아 있습니다",text:"파일에 <<<<<<< 같은 표시가 남아 있습니다. 그대로 해결로 처리할까요?",
                action:"그대로 처리",danger:true}) && here()) return await this.resolve(conflict,{...how,markers:true},target,{before,typed});
        } finally { this.solving.delete(key); }
        // Another folder shows its own files, and only when the user asks.
        if (!here()) return;
        await folder.poll(target);
        // Looks that came meanwhile left this file alone.
        if (here() && folder.status) await compare.follow(folder.status,folder.status,false);
        const next = folder.status?.changes.find(r => r.layer === "conflict");
        if (!next || compare.isOpen) return;
        await compare.openRow(next);
        if (here() && after && document.activeElement === after && this.view.id === next.id) this.view.focus();
    }
}
