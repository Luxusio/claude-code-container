import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Login files as the CLIs of this computer and of the profiles keep them. No real login is involved. Nobody may open them, so whoever tries fails. */
export function standinLogins(home: string) {
    const sealed = new Map<string,string>();
    const write = (file: string, value: unknown) => { mkdirSync(dirname(file),{recursive:true,mode:0o700}); writeFileSync(file,JSON.stringify(value),{mode:0o600}); };
    const seal = (file: string) => {
        rmSync(file,{force:true});
        write(file,{secret:"token-" + sealed.size});
        sealed.set(file,readFileSync(file,"utf8"));
        chmodSync(file,0);
    };
    const profile = (name: string, path: string) => join(home,".ccc/profiles",name,path);
    const record = (account: string) => ({oauthAccount:{accountUuid:account,organizationUuid:"org",emailAddress:account.toLowerCase() + "@example.com"}});
    const codexFile = (place: string) => place === "mac" ? join(home,".codex/auth.json") : profile(place,"codex/auth.json");
    return {
        /** Codex on this computer ("mac") or in a profile. */
        codex(place: string) { seal(codexFile(place)); },
        noCodex(place: string) { rmSync(codexFile(place),{force:true}); },
        /** Claude on this computer keeps its login in the Keychain. Only the record beside it says whose it is. */
        claude(account: string) { write(join(home,".claude.json"),record(account)); },
        claudeProfile(name: string, account?: string) {
            seal(profile(name,"claude/.credentials.json"));
            if (account) write(profile(name,"claude.json"),record(account));
        },
        /** Where Antigravity signed in inside a container, because this computer had no login. */
        antigravityInside(profile: string) { seal(join(home,".ccc/tools",profile,"home/.gemini/antigravity-cli/antigravity-oauth-token")); },
        /** Without a name in the folder that profiles share. */
        antigravity(name?: string) { seal(join(name === undefined ? home : profile(name,"shared"),".gemini/antigravity-cli/antigravity-oauth-token")); },
        /** Whether every login is as its CLI left it. */
        untouched: () => [...sealed].every(([file,content]) => {
            // Windows knows only whether a file may be written.
            if ((statSync(file).mode & 0o777) !== (process.platform === "win32" ? 0o444 : 0)) return false;
            chmodSync(file,0o600);
            const same = readFileSync(file,"utf8") === content;
            chmodSync(file,0);
            return same;
        }),
    };
}
export type StandinLogins = ReturnType<typeof standinLogins>;
