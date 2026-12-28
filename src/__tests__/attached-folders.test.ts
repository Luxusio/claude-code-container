// The helper runs beside the engine. Here its own check of a folder runs on this computer, with an engine that shows what the test wants.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachFolders } from "../container/adapters/attached-folders.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const engine = vi.hoisted(() => ({run:vi.fn()}));
vi.mock("../container-runtime.js",async original => ({...await original<typeof import("../container-runtime.js")>(),
    runtimeCli:() => "docker",isContainerHostRemote:() => true,runtimeSpawnSync:engine.run}));

describe.skipIf(process.platform === "win32" || spawnSync("perl",["-e","1"]).status !== 0)("an engine in a virtual machine",() => {
    let home: string, photos: string, seen: string;
    /** What the engine has at the path of the folder. */
    let show: () => void;
    beforeEach(() => {
        home = realpathSync.native(temporaryHome());
        vi.stubEnv("HOME",home);
        [photos,seen] = ["photos","seen"].map(name => join(home,name));
        for (const path of [photos,join(home,".ccc","run")]) mkdirSync(path,{recursive:true});
        writeFileSync(join(photos,"file"),"");
        engine.run.mockReset().mockImplementation((args: string[]) => {
            if (args[0] === "inspect") return {status:0,stdout:"7 now image []\n"};
            if (args[0] === "exec") return {status:0,stdout:"1 0 0:1 / / rw - x x rw\n"};
            show();
            const same = /^sub same [^]*?split \/\\n\/,\$path \}$/m.exec(args[args.indexOf("-e") + 1])![0], key = args[args.length - 4];
            const {status} = spawnSync("perl",["-e",`my %source=($ARGV[0]=>"0:9 $ARGV[1]"); ${same} exit(same($ARGV[0],$ARGV[2]) ? 0 : 5)`,seen,photos,key]);
            return status === 0 ? {status,stdout:"tree 0 8 9 0:9 /\nthere 0\nccc-attach-ok\n"} : {status,stdout:"",stderr:"another"};
        });
    });
    afterEach(() => { vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });
    const attach = () => { attachFolders("c",[{host:photos,target:"/project/photos"}]); };

    it("attaches a folder that the engine sees under other numbers",() => {
        show = () => { rmSync(seen,{recursive:true,force:true}); cpSync(photos,seen,{recursive:true}); };
        attach();
        expect(readdirSync(photos)).toEqual(["file"]);
    });
    it("attaches no empty folder that the engine made at the path of one that it does not see",() => {
        show = () => { mkdirSync(seen,{recursive:true}); };
        expect(attach).toThrow(/photos could not be connected[^]*Share the folder with the engine/);
        expect(readdirSync(photos)).toEqual(["file"]);
    });
});
