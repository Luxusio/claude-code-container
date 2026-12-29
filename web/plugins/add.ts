import { createIntent } from "../app/change";
import { RequestError, type App } from "../app/contract";
import type { List } from "./model";
import { explain } from "../app/errors";
import { examplePath } from "../app/folder";
import { choice as choose, details, field, form, h, input, notice, tabs, type Child, type Field, fileField } from "../ui";

const packageLimit = 12 * 1024 * 1024, part = 90000;
/** Splits text into UTF-8 byte-bounded chunks without breaking surrogate pairs. */
export function splitUpload(text: string, limit = part): string[] {
    const chunks: string[] = [];
    let start = 0, bytes = 0;
    for (let i = 0; i < text.length;) {
        const code = text.codePointAt(i)!, width = code > 0xffff ? 2 : 1;
        const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
        if (bytes > 0 && bytes + size > limit) {
            chunks.push(text.slice(start,i));
            start = i;
            bytes = 0;
        }
        bytes += size;
        i += width;
    }
    if (start < text.length) chunks.push(text.slice(start));
    return chunks;
}
interface Source {
    label: string;
    text: string;
    fields: Field[];
    more?: Child;
    /** Why its last request failed. Only this place shows it. */
    failure?: HTMLElement;
    /** What is still missing. */
    blocked(): string;
    submit(): Promise<unknown>;
}

/** Asks for a new plugin. `add` sends a request that answers with the new list, and rejects with its failure. */
export function addPlugin(app: App, {kit,shipped = [],signal,add,check}: {kit?: string; shipped?: List["shipped"]; signal?: AbortSignal; add(action: string, params: object): Promise<unknown>; check(): unknown}) {
    /** `sent` is the place whose request runs or ran last. The user may look at another one before it ends. */
    let selected = shipped.length ? "shipped" : "folder", sent = selected, main: (state: {blocked?: string}) => void = () => undefined;
    const update = () => main({blocked:sources[selected].blocked()}), getting = createIntent();
    const edited = () => {
        for (const f of sources[selected].fields) f.error();
        update();
    };
    const text = (name: string, placeholder: string) => {
        const control = input({code:true,placeholder,oninput:edited});
        control.name = name;
        return control;
    };
    const path = text("path",examplePath("my-plugin")), url = text("url","https://git.example.com/team/plugin.git"), ref = text("ref","main");
    const file = fileField({accept:".cccplugin",name:"file",onchange:edited});

    async function install(chosen: File) {
        let content: string;
        try { content = await chosen.text(); }
        catch { throw new RequestError("not-readable","패키지 파일을 읽지 못했습니다. 파일을 다시 고르세요.",undefined,{kind:"input"}); }
        const upload = crypto.randomUUID(), chunks = splitUpload(content);
        await app.change({about:"플러그인 파일 " + chosen.name,done:() => undefined,async run(send) {
            for (const [index,data] of chunks.entries())
                await send("pluginUpload",{upload,index,data});
        }});
        return add("pluginInstallFile",{upload,name:chosen.name});
    }
    const ours = choose("CCC가 만든 플러그인",shipped.map(({id,title,description}) => ({value:id,label:title})),{name:"shipped",value:shipped[0]?.id});
    const about = h("p",{}), ofOurs = () => shipped.find(e => e.id === ours.value), describe = () => { about.textContent = ofOurs()?.description ?? ""; };
    ours.root.addEventListener("change",describe);
    describe();
    const sources: Record<string,Source> = {
        ...(shipped.length ? {shipped:{label:"CCC 제공",text:"CCC와 함께 설치된 플러그인입니다. CCC를 업데이트하면 함께 바뀝니다.",fields:[],more:h("div",{},shipped.length > 1 ? ours.root : h("h3",{},shipped[0].title),about),blocked:() => "",
            submit:() => add("pluginConnect",{path:ofOurs()!.path})}} : {}),
        folder:{label:"폴더",text:"이 컴퓨터에 있는 플러그인 폴더를 연결합니다. 그 안의 파일을 저장하면 새 내용을 불러옵니다. 컨테이너에서 작업하는 프로젝트의 폴더라면 바뀔 때마다 먼저 확인을 받습니다.",
            fields:[field("폴더의 전체 경로",path)],
            more:kit && details("직접 만들려면",[h("p",{},"아래 폴더의 README.md를 보세요. 예제와 검사 도구가 함께 있습니다."),h("code",{class:"plugin-path"},kit)]),
            blocked:() => path.value.trim() ? "" : "폴더 경로를 입력하세요.",
            submit:() => add("pluginConnect",{path:path.value.trim()})},
        git:{label:"Git 저장소",text:"이 컴퓨터의 Git 로그인으로 파일만 내려받습니다. 저장소의 스크립트는 실행하지 않습니다.",
            fields:[field("저장소 주소",url),field("브랜치 또는 태그",ref,{hint:"비워 두면 저장소의 기본 브랜치를 씁니다."})],
            blocked:() => url.value.trim() ? "" : "저장소 주소를 입력하세요.",
            submit() {
                const name = ref.value.trim();
                const wanted = {url:url.value.trim(),...(name ? {ref:name} : {})};
                return getting.run(wanted,requestId => add("pluginInstallGit",{...wanted,requestId}));
            }},
        file:{label:"파일",text:"다른 CCC에서 저장한 .cccplugin 파일을 설치합니다. 파일이 손상됐는지는 확인하지만 누가 만들었는지는 확인하지 못합니다.",
            fields:[field("패키지 파일",file.control,{around:file.root})],
            blocked() {
                const chosen = file.file;
                if (!chosen) return "패키지 파일을 고르세요.";
                const name = chosen.name.trim();
                if (!name) return "파일 이름이 비어 있습니다. 다른 파일을 고르세요.";
                if (name.length > 200) return "파일 이름은 200자까지 쓸 수 있습니다.";
                if (!chosen.size) return "빈 파일입니다. 다른 파일을 고르세요.";
                return chosen.size > packageLimit ? "패키지 파일은 12MB까지 설치할 수 있습니다." : "";
            },
            submit:() => install(file.file!)},
    };
    const body = h("div");
    const show = () => {
        const {text,fields,more,failure} = sources[selected];
        body.replaceChildren(h("p",{class:"ui-quiet"},text),...fields.map(f => f.root));
        for (const part of [more,failure]) if (part) body.append(part);
    };
    function open(id: string) {
        selected = id;
        show();
        update();
    }
    const choice = tabs("가져올 곳",Object.entries(sources).map(([id,{label}]) => ({id,label})),{selected,panel:body,onselect:open});
    show();
    /** Stands in the open place until the user goes to another one. */
    let elsewhere: HTMLElement | undefined;
    return form({title:"플러그인 추가",about:"",action:"추가",signal,body:[choice.root,body],opened(change) { main = change; update(); },
        async submit() {
            sent = selected;
            const source = sources[sent];
            for (const f of source.fields) f.error();
            source.failure?.remove();
            source.failure = undefined;
            elsewhere?.remove();
            await source.submit();
        },
        failed(error) {
            const shown = explain(error), source = sources[sent];
            if (!shown) return undefined;
            if (shown.kind === "input" && source.fields.length === 1) source.fields[0].error(shown.text);
            else source.failure = notice(shown,{check});
            // Whoever types in another place meanwhile keeps it, with the focus and an unfinished syllable.
            if (selected !== sent) elsewhere = notice({kind:shown.kind,text:`'${source.label}' 추가에 실패했습니다. 이유는 그 탭에 있습니다.`});
            const added = selected === sent ? source.failure : elsewhere;
            if (added) {
                body.append(added);
                added.scrollIntoView?.({block:"nearest"});
            }
            return undefined;
        }});
}
