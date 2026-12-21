import { ExtensionError } from "./errors.js";
import { checkPath } from "./package.js";

export const manifestFile = "ccc-extension.json";
export const permissions = ["project.read","session.read","session.events","session.start","session.provide","git.read","notice.write","automation.start"] as const;
export const kinds = ["settings","widgets","panels","steps","triggers","issueTrackers","repositoryProviders","sessionListeners",
    "queries","gitActions","runtimes","environments"] as const;
export type Permission = typeof permissions[number];
export type Kind = typeof kinds[number];

export interface Manifest {
    id: string;
    name: string;
    description: string;
    version: string;
    sdk: string;
    main: string;
    capabilities: Kind[];
    permissions: Permission[];
    queries: string[];
}

const refuse = (reason: string): never => { throw new ExtensionError("manifest-invalid",manifestFile + ": " + reason); };
function text(value: unknown, name: string, limit: number) {
    if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) return refuse(name + " 값을 확인하세요.");
    return value;
}
function choices<T extends string>(value: unknown, name: string, allowed: readonly T[]): T[] {
    if (!Array.isArray(value)) return refuse(name + " 목록이 필요합니다.");
    for (const item of value) if (!allowed.includes(item as T)) refuse(name + "에 이 CCC가 모르는 값이 있습니다: " + String(item).slice(0,60));
    return [...new Set(value as T[])];
}

/** `sdk` is the lowest version the extension needs. A new major version may have removed something. */
export function compatible(needed: string, offered: string) {
    const [major,minor] = needed.split(".").map(Number), [ownMajor,ownMinor] = offered.split(".").map(Number);
    return major === ownMajor && minor <= ownMinor;
}

export function parseManifest(content: string, host: {sdk: string; platform: string; queries: readonly string[]}): Manifest {
    let value: Record<string,unknown>;
    try { value = JSON.parse(content) as Record<string,unknown>; } catch { return refuse("올바른 JSON이 아닙니다."); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return refuse("객체가 필요합니다.");
    if (value.manifest !== 1) return refuse("이 CCC는 manifest 1만 읽습니다.");
    const known = ["manifest","id","name","description","version","sdk","main","capabilities","permissions","queries","platforms"];
    for (const key of Object.keys(value)) if (!known.includes(key)) refuse("모르는 항목입니다: " + key.slice(0,60));
    const id = text(value.id,"id",64), sdk = text(value.sdk,"sdk",20), version = text(value.version,"version",60);
    if (!/^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/.test(id)) refuse("id는 소문자, 숫자, 점, 줄표로 작성하세요.");
    if (id === "ccc" || id.startsWith("ccc.") || id.startsWith("ccc-")) refuse("ccc로 시작하는 id는 기본 기능이 사용합니다.");
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) refuse("version은 1.0.0 형식으로 작성하세요.");
    if (!/^\d+\.\d+$/.test(sdk)) refuse("sdk는 1.0 형식으로 작성하세요.");
    if (!compatible(sdk,host.sdk)) throw new ExtensionError("incompatible","SDK " + sdk + "가 필요하지만 이 CCC는 " + host.sdk + "를 제공합니다.");
    if (value.platforms !== undefined && !choices(value.platforms,"platforms",["darwin","linux","win32"]).includes(host.platform as "linux"))
        throw new ExtensionError("incompatible","이 운영체제를 지원하지 않는 Extension입니다.");
    const main = text(value.main,"main",400);
    checkPath(main);
    if (!/\.m?js$/.test(main)) refuse("main은 .js 또는 .mjs 파일이어야 합니다.");
    return {id,name:text(value.name,"name",100),version,sdk,main,
        description:value.description === undefined ? "" : text(value.description,"description",500),
        capabilities:choices(value.capabilities,"capabilities",kinds),
        permissions:choices(value.permissions,"permissions",permissions),
        queries:value.queries === undefined ? [] : choices(value.queries,"queries",host.queries)};
}
