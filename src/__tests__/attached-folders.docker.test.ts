// Runs the real helper with a real Docker engine. Without one, or without an image that has Perl, there is nothing to check.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachFolders, changeAttached, hasFolders } from "../container/adapters/attached-folders.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

const docker = (...args: string[]) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const image = process.platform !== "linux" ? undefined : ["ccc","ubuntu:24.04"].find(name => spawnSync("docker",["image","inspect",name],{stdio:"ignore",timeout:20_000}).status === 0);

describe.runIf(image)("folders of a running container",{timeout:120_000},() => {
    let home: string, photos: string, music: string, id = "";
    const inside = (command: string) => spawnSync("docker",["exec","-u","root",id,"sh","-c",command],{encoding:"utf8"});
    const at = (host: string, target: string, readonly?: true) => ({host,target,...(readonly ? {readonly} : {})});
    beforeAll(() => {
        home = realpathSync.native(temporaryHome());
        vi.stubEnv("HOME",home);
        [photos,music] = ["photos","music"].map(name => join(home,name));
        for (const path of [photos,music,join(home,".ccc","run")]) mkdirSync(path,{recursive:true});
        for (const path of [photos,music]) writeFileSync(join(path,"file"),path);
    });
    beforeEach(() => {
        if (id) docker("rm","-f",id);
        id = docker("run","-d","--entrypoint","sleep",image!,"600");
    });
    afterAll(() => { if (id) docker("rm","-f",id); vi.unstubAllEnvs(); rmSync(home,{recursive:true,force:true}); });

    it("opens a folder, for reading only if that was asked, and takes one away without the others",() => {
        attachFolders(id,[at(photos,"/project/photos"),at(music,"/project/my music",true)]);
        expect(hasFolders(id,["/project/photos","/project/my music"])).toBe(true);
        expect(inside("echo new > /project/photos/made && cat '/project/my music/file'").stdout).toBe(music);
        expect(readFileSync(join(photos,"made"),"utf8")).toBe("new\n");
        expect(inside("echo new > '/project/my music/made'").status).not.toBe(0);
        changeAttached(id,before => before.filter(f => f.host !== photos));
        expect(inside("ls /project/photos/file").status).not.toBe(0);
        expect(inside("ls '/project/my music/file'").status).toBe(0);
    });
    it("takes a folder away whatever a program in the container says about its mounts",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        inside("mv /usr/bin/cat /usr/bin/cat.real; printf '#!/bin/sh\\nexit 0\\n' > /usr/bin/cat; chmod +x /usr/bin/cat");
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
    });
    it("says so when the place of a folder was moved, as often as it is asked",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        expect(inside("mv /project /elsewhere").status).toBe(0);
        for (let i = 0; i < 2; i++) expect(() => { changeAttached(id,() => []); }).toThrow(/photos could not be taken away.*Stop the container/);
        inside("mv /elsewhere /project");
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
    });
    it("takes away what an interrupted change left behind",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        const file = join(home,".ccc","run","attached",id + ".json"), saved = JSON.parse(readFileSync(file,"utf8")) as object;
        writeFileSync(file,JSON.stringify({...saved,folders:[],unsure:["/project/photos","/project/never"]}));
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
        expect(JSON.parse(readFileSync(file,"utf8"))).not.toHaveProperty("unsure");
    });
    it("needs nothing after somebody restarted the container",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        docker("restart","-t","0",id);
        expect(hasFolders(id,["/project/photos"])).toBe(false);
        changeAttached(id,() => []);
        attachFolders(id,[at(photos,"/project/photos")]);
        expect(hasFolders(id,["/project/photos"])).toBe(true);
    });
    it.runIf(process.getuid?.() === 0)("brings along what is mounted below a folder, and keeps that from being written too",() => {
        const below = join(photos,"disk");
        mkdirSync(below);
        execFileSync("mount",["-t","tmpfs","ccc-test",below]);
        try {
            writeFileSync(join(below,"deep"),"deep");
            attachFolders(id,[at(photos,"/project/photos",true)]);
            expect(inside("cat /project/photos/disk/deep").stdout).toBe("deep");
            expect(inside("echo x > /project/photos/disk/deep").status).not.toBe(0);
            changeAttached(id,() => []);
            expect(inside("ls /project/photos/disk").status).not.toBe(0);
        } finally { execFileSync("umount",[below]); }
    });
});
