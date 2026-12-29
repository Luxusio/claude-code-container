import { button, field, h, notice, textarea } from "../ui";
import { parsed, type Definition } from "./model";
import { unreadIn, type Work } from "./work";

/** The whole document as text. `current` says whether this view is still wanted once the editor was loaded. */
export function codeView(w: Work, {current,made}: {current(): boolean; made(editor: {dispose(): void}): void; failed?(error: unknown): void}) {
    const problem = h("div"), host = h("div",{class:"auto-code whole"});
    const mark = () => problem.replaceChildren(...w.unread !== undefined ? [notice({kind:"input",text:unreadIn(w)!})] : []);
    const update = (source: string) => {
        const next = parsed(source), before = w.unread;
        if (next) w.draft = next;
        w.unread = next ? undefined : source;
        if ((before === undefined) !== !!next) mark();
    };
    mark();
    const initial = w.unread ?? JSON.stringify(w.draft,null,2);
    void import("../editor").then(({edit}) => {
        if (!current() || !host.isConnected) return;
        const editor = edit(host,"automation.json",initial,() => update(editor.text()));
        made(editor);
    },() => {
        if (!current() || !host.isConnected) return;
        host.style.height = "auto";
        host.replaceChildren(notice({kind:"outside",text:"코드 편집기를 불러오지 못했습니다. 아래 입력란에서 바로 고칠 수 있습니다."}),
            textarea({rows:16,code:true,label:"전체 코드",value:initial,oninput:update}));
    });
    return [h("p",{class:"ui-quiet"},"화면 편집과 같은 문서입니다. 여기서 복사하거나 고칠 수 있습니다."),problem,host];
}
export function importView(open: (draft: Definition) => void) {
    const source = textarea({rows:16,code:true,oninput:() => content.error()});
    const content = field("가져올 내용",source,{hint:"전체 코드에서 복사한 내용을 붙여 넣으세요. 저장하고 코드를 검토해 켜기 전에는 실행하지 않습니다."});
    const start = button("열기",() => {
        const draft = parsed(source.value);
        if (draft) open(draft);
        else content.error("자동화 문서가 아닙니다. 전체 코드의 내용을 모두 복사했는지 확인하세요.");
    },{kind:"main"});
    return {source,content:[content.root,h("div",{class:"ui-actions"},start)]};
}
