type Layer = "staged" | "unstaged" | "untracked";
type Row = {id:string; layer:Layer; path:string; code:string};
type Snapshot = {repository:string; branch:string; changes:Row[]; truncated:boolean};
type Diff = {lines:string[]; truncated:boolean; binary:boolean};
const layers = new Map<Layer,string>([["staged","스테이징"],["unstaged","작업 중"],["untracked","새 파일"]]);

const css = `
.git-panel{display:flex;flex-direction:column;overflow:hidden;height:100%;width:100%;container-type:inline-size;color:#d9d9dd;background:#19191a}
.git-panel .git-bar{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid #38383b}
.git-panel .git-bar strong,.git-panel .git-bar span,.git-file span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.git-panel .git-bar span{color:#9fbaec}
.git-panel .git-refresh{margin-left:auto;flex:none;border:1px solid #414146}
.git-panel .git-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(180px,32%) minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.git-panel .git-files{padding:5px;overflow:auto;border-right:1px solid #38383b}
.git-panel .git-files h3{font-size:12px;color:#aeaeb5;padding:8px}
.git-panel .git-files p{padding:8px;color:#e6be61}
.git-panel .git-file{display:flex;width:100%;gap:8px;padding:5px 8px}
.git-panel .git-file[aria-pressed=true]{background:#31343b}
.git-panel .git-file b{color:#e6be61;font:12px ui-monospace,monospace}
.git-panel .git-file b[data-code="?"]{color:#83cba4}
.git-panel .git-file b[data-code="D"]{color:#f29c9e}
.git-panel .git-preview{display:flex;flex-direction:column;min-height:0;overflow:hidden}
.git-panel .git-note{padding:12px;overflow-wrap:anywhere;color:#b7b7c0;max-height:40%;overflow:auto}
.git-panel .git-diff{margin:0;overflow:auto;flex:1;font:12px/1.65 ui-monospace,monospace;tab-size:4;white-space:pre}
.git-panel .git-diff>div{min-height:1.65em;min-width:100%;width:max-content;padding:0 12px}
.git-panel .git-plus{background:#1b3229;color:#a0dfba}
.git-panel .git-minus{background:#3a252a;color:#f1acb4}
.git-panel .git-hunk{background:#202d42;color:#95bfee}
@container (max-width:600px){.git-panel .git-body{grid-template-columns:minmax(0,1fr);grid-template-rows:34% minmax(0,1fr)}
.git-panel .git-files{border:0;border-bottom:1px solid #38383b}}
`;

function append<K extends keyof HTMLElementTagNameMap>(parent:Node, tag:K, cls="", text="") {
    const item = document.createElement(tag);
    item.className = cls;
    item.textContent = text;
    parent.appendChild(item);
    return item;
}

export function mount(root:HTMLElement, rpc:(action:string, params?:object)=>Promise<unknown>) {
    root.classList.add("git-panel");
    append(root,"style","",css);
    const bar = append(root,"div","git-bar");
    const repo = append(bar,"strong","","Git");
    const branch = append(bar,"span");
    const refresh = append(bar,"button","git-refresh","새로고침");
    const body = append(root,"div","git-body");
    const list = append(body,"div","git-files");
    const preview = append(body,"div","git-preview");
    const note = append(preview,"div","git-note");
    note.setAttribute("role","status");
    const diff = append(preview,"pre","git-diff");
    let visible = false, generation = 0, loaded = false;
    let selected: HTMLButtonElement | undefined;

    async function select(row:Row, button:HTMLButtonElement) {
        if (!visible || button===selected) return;
        const request = ++generation;
        selected?.setAttribute("aria-pressed","false");
        selected = button;
        button.setAttribute("aria-pressed","true");
        diff.replaceChildren();
        note.textContent = "변경 내용 확인 중…";
        try {
            const data = await rpc("gitDiff",{id:row.id}) as Diff;
            if (request !== generation) return;
            const detail = data.binary ? "바이너리 파일" : data.truncated ? "일부만 표시 · 최대 128 KiB 또는 1,500줄"
                : !data.lines.length ? "비어 있거나 변경이 사라졌습니다." : "";
            note.textContent = [layers.get(row.layer),row.path,detail].filter(Boolean).join("  ·  ");
            const fragment = document.createDocumentFragment();
            for (const line of data.lines) {
                const cls = line.startsWith("@@") ? "git-hunk" : line.startsWith("+") ? "git-plus"
                    : line.startsWith("-") ? "git-minus" : "";
                append(fragment,"div",cls,line);
            }
            diff.replaceChildren(fragment);
            diff.scrollTo(0,0);
        } catch {
            if (request !== generation) return;
            note.textContent = "변경 내용을 열 수 없습니다. 일반 파일인지 확인하고 목록을 새로고침하세요.";
            selected = undefined;
            button.setAttribute("aria-pressed","false");
        }
    }

    async function load() {
        if (!visible || refresh.disabled) return;
        const request = ++generation;
        refresh.disabled = true;
        note.textContent = "작업 사본 확인 중…";
        list.replaceChildren();
        diff.replaceChildren();
        selected = undefined;
        try {
            const data = await rpc("gitStatus",{}) as Snapshot;
            if (request !== generation) return;
            repo.textContent = data.repository;
            branch.textContent = branch.title = data.branch;
            const fragment = document.createDocumentFragment();
            if (data.truncated) append(fragment,"p","","일부 항목만 표시합니다.");
            for (const [layer,title] of layers) {
                const rows = data.changes.filter(row=>row.layer===layer);
                if (!rows.length) continue;
                append(fragment,"h3","",title+"  "+rows.length);
                for (const row of rows) {
                    const button = append(fragment,"button","git-file");
                    button.title = row.path;
                    button.setAttribute("aria-pressed","false");
                    append(button,"b","",row.code).dataset.code = row.code;
                    append(button,"span","",row.path);
                    button.onclick = ()=>select(row,button);
                }
            }
            list.replaceChildren(fragment);
            note.textContent = data.changes.length ? "파일을 선택해 변경 내용을 확인하세요." :
                data.truncated ? "표시 가능한 변경이 없습니다." : "변경된 파일이 없습니다.";
            loaded = true;
        } catch {
            if (request === generation) {
                branch.textContent = "";
                note.textContent = "이 프로젝트의 저장소를 열 수 없습니다. 작업 폴더가 Git 저장소 루트인지 확인하세요.";
            }
        } finally { if (request === generation) refresh.disabled = false; }
    }

    refresh.onclick = load;
    return {setVisible(next:boolean) {
        if (next === visible) return;
        visible = next;
        if (visible && !loaded) void load();
    }};
}
