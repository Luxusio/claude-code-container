import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import type { LoginHost } from "../../credentials/adapters/login.js";

/** Stand-ins for the Keychain, the official CLIs and their OAuth server. No real login is involved. */
export interface Refresh { account: string; started: number; ended: number; accepted: boolean }
export async function standinLogins(home: string, delay = 300) {
    const refreshes: Refresh[] = [], valid = new Map<string,string>();
    let number = 0, failing = false, held: Promise<void> | undefined;
    const server = createServer((req,res) => void (async () => {
        let text = "";
        for await (const part of req) text += part;
        const {account,refresh} = JSON.parse(text) as {account: string; refresh: string};
        const entry: Refresh = {account,started:Date.now(),ended:0,accepted:!failing && valid.get(account) === refresh};
        refreshes.push(entry);
        // Like the real services, a refresh token works once.
        const next = "refresh-" + ++number;
        if (entry.accepted) valid.set(account,next);
        await (held ?? new Promise(done => setTimeout(done,delay)));
        entry.ended = Date.now();
        res.writeHead(entry.accepted ? 200 : 400).end(JSON.stringify(entry.accepted ? {access:"access-" + number,refresh:next} : {}));
    })());
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const url = "http://127.0.0.1:" + (server.address() as {port: number}).port;

    const bin = join(home,"bin"), keychain = join(home,"keychain.json");
    mkdirSync(bin,{recursive:true});
    const script = (name: string, body: string) => {
        writeFileSync(join(bin,name),"#!" + process.execPath + "\nconst fs=require('fs'),path=require('path');\n" + body);
        chmodSync(join(bin,name),0o700);
    };
    const renew = `async function renew(account,refresh){const r=await fetch(${JSON.stringify(url)},{method:"POST",body:JSON.stringify({account,refresh})});if(!r.ok)process.exit(1);return r.json();}\n`;
    const gemini = join(home,"gemini.json"), touched = join(home,"claude-touched");
    // Like the real program: 44 if there is no such item, another code for a locked Keychain. Nobody may ask it for the login of Claude.
    script("security",`if(!process.argv.includes("gemini")){fs.writeFileSync(${JSON.stringify(touched)},"");process.stdout.write(fs.readFileSync(${JSON.stringify(keychain)}));process.exit(0);}
if(fs.existsSync(${JSON.stringify(join(home,"locked"))}))process.exit(36);if(!fs.existsSync(${JSON.stringify(gemini)}))process.exit(44);
process.stdout.write(fs.readFileSync(${JSON.stringify(gemini)}));`);
    // CCC starts Claude for no login either.
    script("claude",`fs.writeFileSync(${JSON.stringify(touched)},"");`);
    const jwt = `const jwt=(a,exp,id)=>"x."+Buffer.from(JSON.stringify({exp,iat:exp-3600,jti:id,"https://api.openai.com/auth":{chatgpt_account_id:a,chatgpt_user_id:a}})).toString("base64url")+".x";\n`;
    script("codex",renew + jwt + `const file=path.join(process.env.CODEX_HOME||path.join(process.env.HOME,".codex"),"auth.json"),d=JSON.parse(fs.readFileSync(file)),a=d.tokens.account_id;
if(fs.existsSync(${JSON.stringify(join(home,"lazy"))})&&JSON.parse(Buffer.from(d.tokens.access_token.split(".")[1],"base64url")).exp*1000>Date.now()+Number(fs.readFileSync(${JSON.stringify(join(home,"lazy"))},"utf8")))process.exit(0);
renew(a,d.tokens.refresh_token).then(n=>{const t=jwt(a,Math.floor(Date.now()/1000)+3600,n.access);fs.writeFileSync(file,JSON.stringify({tokens:{account_id:a,access_token:t,id_token:t,refresh_token:n.refresh}}));});`);

    const host: LoginHost = {platform:"darwin",home,username:"tester",security:join(bin,"security"),binaries:[bin]};
    const write = (file: string, value: unknown) => { mkdirSync(dirname(file),{recursive:true,mode:0o700}); writeFileSync(file,JSON.stringify(value),{mode:0o600}); };
    const token = (account: string, expiresAt: number, id: string) => "x." + Buffer.from(JSON.stringify({exp:Math.floor(expiresAt/1000),iat:Math.floor(Date.now()/1000)+number,jti:id,
        "https://api.openai.com/auth":{chatgpt_account_id:account,chatgpt_user_id:account}})).toString("base64url") + ".x";
    const start = (account: string) => { const refresh = "refresh-" + ++number; valid.set(account,refresh); return refresh; };
    return {
        host,refreshes,
        /** The Keychain answers nobody any more. */
        lock(locked = true) { if (locked) writeFileSync(join(home,"locked"),""); else rmSync(join(home,"locked"),{force:true}); },
        fail(value: boolean) { failing = value; },
        /** Codex renews only what has expired by its clock, which is `ahead` milliseconds ahead. */
        lazy(ahead = 0) { writeFileSync(join(home,"lazy"),String(ahead)); },
        /** The OAuth server answers no request until the returned function is called. So a test sees what happens during a renewal, however long that takes. */
        hold() {
            let release!: () => void;
            held = new Promise(done => { release = done; });
            return () => { held = undefined; release(); };
        },
        /** From now on the OAuth server needs this long. */
        slow(milliseconds: number) { delay = milliseconds; },
        /** The Claude login of the stand-in Mac. CCC may read only whose it is. */
        claude(account: string, expiresAt: number) {
            write(join(home,".claude.json"),{oauthAccount:{accountUuid:account,organizationUuid:"org"}});
            write(keychain,{account,access:"access-of-" + account,refresh:start(account),expiresAt});
        },
        /** A Codex login of the stand-in Mac or of a CCC profile. */
        codex(source: string, account: string, expiresAt: number) {
            const directory = source === "mac" ? join(home,".codex") : join(home,".ccc/profiles",source,"codex");
            const value = token(account,expiresAt,"access-of-" + account);
            write(join(directory,"auth.json"),{tokens:{account_id:account,access_token:value,id_token:value,refresh_token:start(account)}});
        },
        /** What a process in a container can write into its profile without knowing any login. */
        forgedCodex(profile: string, account: string, expiresAt: number) {
            const value = token(account,expiresAt,"forged");
            write(join(home,".ccc/profiles",profile,"codex/auth.json"),{tokens:{account_id:account,access_token:value,id_token:value,refresh_token:"forged"}});
        },
        /** A Claude login that lives in a CCC profile. */
        claudeProfile(profile: string, account: string, expiresAt: number) {
            write(join(home,".ccc/profiles",profile,"claude/.credentials.json"),{claudeAiOauth:{accessToken:"access-of-" + account,refreshToken:start(account),expiresAt}});
            write(join(home,".ccc/profiles",profile,"claude.json"),{oauthAccount:{accountUuid:account,organizationUuid:"org"}});
        },
        /** The Antigravity login of the stand-in Mac, and its CLI. */
        antigravity(email: string, expiresAt: number) {
            script("agy","process.exit(1);");
            write(gemini,{token:{access_token:"access-agy",refresh_token:"refresh-agy",token_type:"Bearer",expiry:new Date(expiresAt).toISOString()},id_token_email:email});
        },
        /** Signs out of Antigravity. */
        noAntigravity() { rmSync(gemini,{force:true}); },
        /** Whether anybody asked for the Claude login of the Mac or started Claude because of it. */
        claudeTouched:() => existsSync(touched),
        close() { server.closeAllConnections(); server.close(); },
    };
}
export type StandinLogins = Awaited<ReturnType<typeof standinLogins>>;
