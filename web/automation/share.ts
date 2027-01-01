import { at, blanked, candidates, type Candidate } from "../../src/plugin/domain/index.js";
import type { App } from "../app/contract";
import { explain } from "../app/errors";
import { examplePath } from "../app/folder";
import { clipText } from "../app/text";
import { button, checkbox, choice, details, dialog, effects, field, form, h, input, loading, marked, notice, textarea } from "../ui";
import type { Catalog, Choices, Definition, JsonObject } from "./model";
import { isPluginList } from "./names";
import { connectionsOf } from "./prepared";

interface Made { warnings: string[]; files: {path: string; text: string}[]; name: string; content: string }
interface Shared { name: string; title: string; description?: string; automation: object }

function saveFile(name: string, content: string) {
    const url = URL.createObjectURL(new Blob([content],{type:"application/octet-stream"}));
    h("a",{href:url,download:name}).click();
    setTimeout(() => URL.revokeObjectURL(url),10000);
}
let sharing = false;
/** Makes a plugin out of one automation. What stays with the user becomes a blank, and they see every file before it leaves CCC. */
export async function share(app: App, {rule,name,definition,catalog,choices,signal}: {rule: string; name: string; definition: Definition; catalog: Catalog; choices: Choices; signal?: AbortSignal}) {
    if (sharing || signal?.aborted) return;
    sharing = true;
    const closing = new AbortController();
    const loadSignal = signal ? AbortSignal.any([signal,closing.signal]) : closing.signal;
    try {
        const document = definition as unknown as Record<string,unknown>, found = candidates(document,catalog as unknown as Parameters<typeof candidates>[1]);
        const always = found.filter(c => c.always), offered = found.filter(c => !c.always), chosen = new Set<Candidate>();
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,60);
        const title = input({value:clipText(name,100),max:100}), id = input({value:slug,code:true,max:64,placeholder:"alert-cause"}), about = textarea({rows:2,max:500});
        const named = field("영문 이름",id,{hint:"설치할 때 구분하는 이름입니다. 소문자, 숫자, 줄표만 씁니다."});
        const blanksHost = h("div",{class:"ui-stack"});
        let ready = found.length === 0, main: (state: {blocked?: string}) => void = () => undefined;
        if (!ready) {
            blanksHost.replaceChildren(loading());
            void (async () => {
                const connections = found.some(c => c.type === "connection") ? await connectionsOf(app,loadSignal).catch(() => []) : [];
                if (loadSignal.aborted) return;
                async function shown({type,value,at:[place]}: Candidate) {
                    if (type === "text") return value.length > 60 ? clipText(value,59) + "…" : value;
                    if (type === "connection") return connections.find(c => c.value === value)?.label ?? value;
                    if (!isPluginList(type)) return choices[type as keyof Choices]?.find(c => c.id === value)?.label ?? value;
                    const given = at(document,place.slice(0,-1)) as JsonObject;
                    await catalog.names?.read(type,given).catch(() => undefined);
                    return catalog.names?.of(type,given,value) ?? value;
                }
                const words = new Map(await Promise.all(found.map(async c => [c,await shown(c)] as const)));
                if (loadSignal.aborted) return;
                ready = true;
                const parts: HTMLElement[] = [];
                if (always.length > 0) parts.push(effects(always.map(c => ({text:c.title + ": " + words.get(c)})),"빼고 받는 사람이 고르게 하는 값"));
                if (offered.length > 0) parts.push(h("fieldset",{class:"auto-share"},h("legend",{},"받는 사람이 바꿀 값이 더 있으면 고르세요"),
                    ...offered.map(c => checkbox(c.title + ": " + words.get(c),{onchange(on) { if (on) chosen.add(c); else chosen.delete(c); }}))));
                blanksHost.replaceChildren(...parts);
                main({blocked:""});
            })();
        }
        let made: {input: Shared; result: Made} | undefined;
        const next = await form({title:"자동화 공유하기",about:rule,action:"다음",wide:true,signal,body:[
            h("p",{},"다른 사람이 설치할 수 있는 플러그인으로 만듭니다. 토큰과 비밀번호는 플러그인 설정에 따로 있어서 들어가지 않습니다."),
            field("제목",title).root,named.root,field("설명",about,{hint:"무엇을 하는 자동화인지 받는 사람에게 알려 줍니다."}).root,
            ...(found.length > 0 ? [blanksHost] : []),
        ],opened(change) { main = change; if (!ready) main({blocked:"항목을 불러오는 중입니다."}); },async submit() {
            if (!ready) throw new Unfinished();
            named.error();
            if (!/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(id.value.trim())) { named.error("소문자, 숫자, 줄표로 쓰세요. 예: alert-cause"); id.focus(); throw new Unfinished(); }
            const description = about.value.trim(), text = description ? {description} : {}, called = {title:title.value.trim() || name,...text};
            const input = {name:id.value.trim(),...called,automation:{...called,...blanked(document,[...always,...chosen])}};
            made = {input,result:await app.request<Made>("pluginShare",input)};
        },failed(error) { if (error instanceof Unfinished) return undefined; const said = explain(error); return said && notice(said); }});
        if (next && made && !signal?.aborted) await leave(app,made.input,made.result,signal);
    } finally { closing.abort(); sharing = false; }
}
class Unfinished extends Error {}

/** The last look, and where it goes. */
async function leave(app: App, shared: Shared, {warnings,files,name,content}: Made, signal?: AbortSignal) {
    const where = choice("저장할 곳",[{value:"folder",label:"Git에 올릴 폴더"},{value:"file",label:"파일 하나"}],{name:"share-to",value:"folder"});
    const path = input({code:true,placeholder:examplePath(shared.name)}), place = field("새 폴더의 전체 경로",path,{hint:"폴더를 새로 만들어 파일을 넣습니다. Git 저장소로 올리면 동료가 주소로 설치하고 업데이트도 받습니다."});
    const turn = () => { place.root.hidden = where.value !== "folder"; };
    where.root.addEventListener("change",turn);
    turn();
    let saved: string | undefined;
    await form({title:"내보낼 내용 확인",about:shared.name,action:"저장",wide:true,signal,body:[
        h("p",{},"받는 사람은 아래 내용을 모두 볼 수 있습니다."),
        warnings.length > 0 && notice({kind:"state",title:"보내도 되는 내용인지 보세요",text:warnings.join("\n")}),
        ...files.map(f => details(f.path,[h("pre",{class:"auto-shared",tabIndex:0},...marked(f.text))],f.path.startsWith("automations/"))),
        where.root,place.root,
    ],async submit() {
        place.error();
        if (where.value === "file") return saveFile(name,content);
        await app.change({about:"자동화 공유",done:() => "폴더에 저장했습니다.",run:send => send("pluginShareFolder",{...shared,path:path.value.trim()})});
        saved = path.value.trim();
        return undefined;
    },failed(error) {
        const said = explain(error);
        if (said?.kind === "input" && where.value === "folder") { place.error(said.text); return undefined; }
        return said && notice(said);
    }});
    if (saved && !signal?.aborted) await dialog("저장했습니다",close => [h("p",{},"이 폴더를 Git 저장소로 올리고 주소를 알려 주세요. 받는 사람은 플러그인 추가에서 그 주소를 넣으면 됩니다."),h("code",{class:"auto-code-line"},saved!),
        h("div",{class:"ui-actions end"},button("확인",() => close(),{kind:"main"}))],{signal});
}
