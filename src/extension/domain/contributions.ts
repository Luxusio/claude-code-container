import { ExtensionError } from "./errors.js";
import type { Kind, Manifest, Permission } from "./manifest.js";

/** A contribution as it crosses the process boundary: its data, and which functions it has. */
export interface Described { kind: Kind; id: string; data: Record<string,unknown>; methods: string[] }

/** Functions the host may call. The first list is required. */
export const methods: Record<Kind,[required: string[], optional: string[]]> = {
    settings:[[],[]], widgets:[[],[]], panels:[[],[]],
    steps:[["execute"],["preview","reconcile","cancel"]],
    triggers:[["watch"],[]],
    issueTrackers:[["search","get"],[]],
    repositoryProviders:[["search"],["findMergeRequest","createMergeRequest"]],
    sessionListeners:[["handle"],[]],
    queries:[["run"],[]],
    gitActions:[["run"],[]],
    runtimes:[["command"],[]],
    environments:[["command"],[]],
};
const eventPermission: Record<string,Permission> = {session:"session.events",git:"git.read",project:"project.read"};

/** A lost answer of such a call may hide a finished change. */
export const writes = ({kind,data}: Pick<Described,"kind" | "data">, method: string) =>
    (kind === "steps" && method === "execute" && data.effect === "write") || (kind === "gitActions" && data.effect === "write") || method === "createMergeRequest";

/** Refuses everything the user did not see in the manifest. */
export function admit(manifest: Manifest, files: readonly string[], items: Described[]): Described[] {
    const refuse = (item: Described, reason: string): never => { throw new ExtensionError("contribution-refused",item.kind + " " + item.id + ": " + reason); };
    const seen = new Set<string>(), queries = items.filter(i => i.kind === "queries").map(i => i.id);
    if (items.length > 200) throw new ExtensionError("contribution-refused","Extension 하나는 기능 200개까지 등록할 수 있습니다.");
    for (const item of items) {
        const {kind,id,data} = item;
        const needs = (permission: Permission) => { if (!manifest.permissions.includes(permission)) refuse(item,permission + " 권한을 선언해야 합니다."); };
        if (!manifest.capabilities.includes(kind)) refuse(item,"capabilities에 선언하지 않은 기능입니다.");
        if (seen.has(kind + "\n" + id)) refuse(item,"같은 ID를 두 번 등록했습니다.");
        seen.add(kind + "\n" + id);
        const [required,optional] = methods[kind];
        for (const name of required) if (!item.methods.includes(name)) refuse(item,name + " 함수가 필요합니다.");
        for (const name of item.methods) if (!required.includes(name) && !optional.includes(name)) refuse(item,"모르는 함수입니다: " + name);
        const source = data.source as {page?: string; query?: string} | undefined;
        const page = kind === "panels" ? data.page as string : kind === "widgets" ? source?.page : undefined;
        if (page !== undefined && (!page.endsWith(".html") || !files.includes(page))) refuse(item,"화면 파일이 없습니다: " + page);
        const secret = kind === "widgets" && (data.settings as {key: string; type: string}[]).find(s => s.type === "secret");
        if (secret) refuse(item,"비밀 값은 위젯 설정이 될 수 없습니다. settings 기능으로 등록하세요: " + secret.key);
        if (kind === "widgets" && source?.query !== undefined && !queries.includes(source.query)) refuse(item,"등록하지 않은 조회입니다: " + source.query);
        if (kind === "sessionListeners") for (const event of data.events as string[]) {
            const area = event.split(".")[0];
            if (!Object.hasOwn(eventPermission,area)) refuse(item,"구독할 수 없는 이벤트입니다: " + event);
            needs(eventPermission[area]);
        }
        if (kind === "runtimes" || kind === "environments") needs("session.provide");
    }
    return items;
}
export const pagesOf = (items: readonly Described[]) => items.flatMap(({kind,data}) =>
    kind === "panels" ? [data.page as string] : kind === "widgets" && (data.source as {page?: string}).page ? [(data.source as {page: string}).page] : []);
