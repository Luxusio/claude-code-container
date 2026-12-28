import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ServerError } from "../../../server/adapters/errors.js";

/** What is needed of the Android tools on this computer. */
export interface Sdk { root: string; adb: string; emulator: string; /** Changes with every update of the emulator, which cannot go on from the state that another one saved. */ version: string; /** Below the root, such as system-images/android-36/google_apis/x86_64. */ image: string }

const program = (name: string) => process.platform === "win32" ? name + ".exe" : name;
/** Where Android Studio puts it, unless the user said otherwise. */
function roots() {
    const usual = process.platform === "win32" ? [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,"Android","Sdk")]
        : process.platform === "darwin" ? [join(homedir(),"Library","Android","sdk")] : [join(homedir(),"Android","Sdk")];
    return [process.env.ANDROID_HOME,process.env.ANDROID_SDK_ROOT,...usual].filter(root => !!root).map(root => root!);
}
const folders = (path: string) => { try { return readdirSync(path,{withFileTypes:true}).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };
const revision = (folder: string) => { try { return /^Pkg\.Revision\s*=\s*(\S+)/m.exec(readFileSync(join(folder,"source.properties"),"utf8"))?.[1]; } catch { return undefined; } };

/** The newest Android that this processor runs by itself. One with the shop of Google cannot be looked into, so it comes last. */
export function newestImage(images: {api: string; tag: string; abi: string}[], arch: string) {
    const abi = arch === "arm64" ? "arm64-v8a" : "x86_64", level = ({api}: {api: string}) => Number(/^android-(\d+(?:\.\d+)?)/.exec(api)?.[1] ?? 0);
    const fits = images.filter(i => i.abi === abi && level(i) > 0 && /^(default|google_apis|google_apis_playstore)(_ps16k)?$/.test(i.tag));
    const last = (i: {tag: string}) => i.tag.includes("playstore") ? 1 : 0;
    return fits.sort((a,b) => last(a) - last(b) || level(b) - level(a) || (a.tag < b.tag ? -1 : 1)).at(0);
}
/** Looked for each time, so that it is found as soon as the user has it. */
export function findSdk(): Sdk {
    const complete = roots().map(root => ({root,adb:join(root,"platform-tools",program("adb")),emulator:join(root,"emulator",program("emulator"))})).filter(s => existsSync(s.adb) && existsSync(s.emulator));
    if (!complete.length) throw new ServerError("android-missing","The Android emulator is not installed on this computer.");
    for (const sdk of complete) {
        const at = join(sdk.root,"system-images");
        const image = newestImage(folders(at).flatMap(api => folders(join(at,api)).flatMap(tag => folders(join(at,api,tag)).filter(abi => existsSync(join(at,api,tag,abi,"system.img"))).map(abi => ({api,tag,abi})))),process.arch);
        if (image) return {...sdk,version:revision(join(sdk.root,"emulator")) ?? "0",image:["system-images",image.api,image.tag,image.abi].join("/")};
    }
    throw new ServerError("android-image-missing","No Android for the emulator is installed on this computer.");
}
