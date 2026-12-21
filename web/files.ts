type Editor = ReturnType<typeof import("./editor").edit>;
type Folder = FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
type Pickers = Window & {
    showDirectoryPicker(): Promise<Folder>;
    showOpenFilePicker(): Promise<FileSystemFileHandle[]>;
};
const picker = window as unknown as Pickers;
const limit = 2 * 1024 * 1024;
const hint = "폴더나 파일을 직접 선택하세요. 파일 내용은 이 브라우저에서만 편집합니다.";
async function read(handle: FileSystemFileHandle) {
    const file = await handle.getFile();
    if (file.size > limit) throw Error("2 MB 이하의 텍스트 파일만 열 수 있습니다.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.includes(0)) throw Error("바이너리 파일은 편집할 수 없습니다.");
    return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
}

export function files(explorer: HTMLElement, editor: HTMLElement, show: () => void) {
    explorer.innerHTML = '<div class="file-bar"><button>폴더 열기</button><button>파일 열기</button></div><p role="status"></p><div class="file-list"></div>';
    editor.innerHTML = '<div class="file-bar"><strong class="clip">에디터</strong><button disabled>저장</button></div><div class="buffer"></div><small role="status"></small>';
    const [folderButton,fileButton] = explorer.querySelectorAll("button");
    const info = explorer.querySelector("p")!;
    const tree = explorer.querySelector(".file-list")!;
    const name = editor.querySelector("strong")!;
    const save = editor.querySelector("button")!;
    const buffer = editor.querySelector<HTMLElement>(".buffer")!;
    const message = editor.querySelector("small")!;
    info.textContent = hint;
    let current: FileSystemFileHandle | undefined;
    let original = "", bom = "", newline = "\n", dirty = false, busy = false;
    let view: Editor | undefined;

    function changed(value: boolean) {
        dirty = value;
        name.textContent = (dirty ? "● " : "") + (current?.name ?? "에디터");
        save.disabled = !dirty || busy;
    }
    window.addEventListener("beforeunload", event => {
        if (dirty) { event.preventDefault(); event.returnValue = true; }
    });
    async function open(handle: FileSystemFileHandle) {
        if (busy) return;
        busy = true;
        try {
            const source = await read(handle);
            const module = await import(new URL("./editor.js",import.meta.url).href) as typeof import("./editor");
            if (dirty && !confirm("저장하지 않은 변경을 버리고 파일을 열까요?")) return;
            original = source;
            current = handle;
            bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
            newline = source.includes("\r\n") ? "\r\n" : "\n";
            view?.dispose();
            view = module.edit(buffer, handle.name, source.slice(bom.length), () => {
                changed(true);
                message.textContent = "저장하지 않은 변경";
            });
            info.textContent = handle.name;
            message.textContent = "UTF-8  ·  ⌘ / Ctrl + S";
            changed(false);
            show();
        } catch (error) {
            info.textContent = error instanceof Error && !(error instanceof TypeError) ? error.message : "UTF-8 파일과 에디터 연결을 확인하세요.";
        } finally { busy = false; changed(dirty); }
    }
    save.onclick = async () => {
        if (!view || !current || busy || !dirty) return;
        busy = save.disabled = true;
        const snapshot = view.text();
        const next = bom + snapshot.replaceAll("\n",newline);
        let writable: FileSystemWritableFileStream | undefined;
        try {
            if (new Blob([next]).size > limit) throw Error();
            // Ask for write access only on explicit save. Opening the stream does
            // not commit the replacement until close().
            writable = await current.createWritable({mode:"exclusive"} as FileSystemCreateWritableOptions);
            if (await read(current) !== original) {
                message.textContent = "외부에서 변경된 파일입니다. 편집 내용을 복사한 뒤 파일을 다시 열어 비교하세요.";
                return;
            }
            await writable.write(next);
            await writable.close();
            writable = undefined;
            if (await read(current) !== next) throw Error();
            original = next;
            changed(view.text() !== snapshot);
            message.textContent = dirty ? "추가 변경이 있습니다." : "저장 확인 완료";
        } catch { message.textContent = "저장을 확인할 수 없습니다. 권한·파일 크기·디스크 내용을 확인하세요."; }
        finally { await writable?.abort().catch(()=>{}); busy = false; changed(dirty); }
    };
    editor.addEventListener("keydown", event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault(); save.click();
        }
    });
    async function list(folder: Folder, target: Element) {
        const items: FileSystemHandle[] = [];
        for await (const item of folder.values()) {
            if (item.name === ".git") continue;
            items.push(item);
            if (items.length > 1000) break;
        }
        target.replaceChildren();
        const compare = new Intl.Collator("ko", {numeric:true});
        for (const item of items.slice(0,1000).sort((a,b) => a.kind.localeCompare(b.kind) || compare.compare(a.name,b.name))) {
            const row = document.createElement("button");
            row.textContent = (item.kind === "directory" ? "▸  " : "   ") + item.name;
            row.title = item.name;
            target.append(row);
            if (item.kind === "file") row.onclick = () => open(item as FileSystemFileHandle);
            else {
                const children = document.createElement("div");
                children.hidden = true;
                target.append(children);
                row.onclick = async () => {
                    children.hidden = !children.hidden;
                    row.textContent = (children.hidden ? "▸  " : "▾  ") + item.name;
                    if (!children.hidden) await list(item as Folder,children).catch(()=>{info.textContent="폴더를 읽을 수 없습니다."});
                    else children.replaceChildren();
                };
            }
        }
        if (items.length > 1000) target.append("처음 1,000개만 표시합니다. 파일 열기로 직접 선택할 수 있습니다.");
    }
    function failed(e: unknown) {
        if (!(e instanceof DOMException && e.name === "AbortError")) info.textContent="Chrome에서 파일 접근 권한을 확인하세요.";
    }
    folderButton.onclick = async () => {
        try { const dir = await picker.showDirectoryPicker(); await list(dir,tree); info.textContent = dir.name; }
        catch(e) { failed(e); }
    };
    fileButton.onclick = async () => {
        try { const [handle] = await picker.showOpenFilePicker(); if (handle) await open(handle); }
        catch(e) { failed(e); }
    };
}
