// Runs the real helper with a real Docker engine. Without one, or without an image that has Perl, there is nothing to check.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { attachFolders, changeAttached, FolderInUseError, hasFolders } from "../container/adapters/attached-folders.js";
import { isContainerHostRemote, runtimeSpawnSync } from "../container-runtime.js";
import { temporaryHome } from "./helpers/terminal-owner.js";

vi.mock("../container-runtime.js",async original => {
    const actual = await original<typeof import("../container-runtime.js")>();
    return {...actual,runtimeSpawnSync:vi.fn(actual.runtimeSpawnSync),isContainerHostRemote:vi.fn(actual.isContainerHostRemote)};
});
const docker = (...args: string[]) => execFileSync("docker",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const image = process.platform !== "linux" ? undefined : ["ccc","ubuntu:24.04"].find(name => spawnSync("docker",["image","inspect",name],{stdio:"ignore",timeout:20_000}).status === 0);

describe.runIf(image)("folders of a running container",{timeout:120_000},() => {
    let home: string, photos: string, music: string, id = "";
    // The image of CCC has a user of its own, who may not write into the folders of whoever runs the tests. And its working folder is
    // /project, which Docker makes anew for every command.
    const asRoot = ["-u","root","-w","/"];
    const inside = (command: string) => spawnSync("docker",["exec",...asRoot,id,"sh","-c",command],{encoding:"utf8"});
    const file = () => join(home,".ccc","run","attached",id + ".json");
    const saved = () => JSON.parse(readFileSync(file(),"utf8")) as object, save = (value: object) => { writeFileSync(file(),JSON.stringify(value)); };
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
    it("opens another folder that has taken the place of an opened one",() => {
        const again = (before: {target: string}[]) => [...before.filter(f => f.target !== "/project/photos"),at(photos,"/project/photos")] as never;
        attachFolders(id,[at(photos,"/project/photos"),at(music,"/project/music")]);
        const first = saved();
        changeAttached(id,again);
        expect(saved()).toEqual(first);
        renameSync(photos,photos + "-old");
        mkdirSync(photos);
        writeFileSync(join(photos,"file"),"another");
        try {
            changeAttached(id,again);
            expect(inside("cat /project/photos/file").stdout).toBe("another");
            expect(inside("cat /project/music/file").stdout).toBe(music);
        } finally { rmSync(photos,{recursive:true}); renameSync(photos + "-old",photos); }
    });
    it("takes a folder away whatever a program in the container says about its mounts",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        inside("mv /usr/bin/cat /usr/bin/cat.real; printf '#!/bin/sh\\nexit 0\\n' > /usr/bin/cat; chmod +x /usr/bin/cat");
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
    });
    it("finds a folder wherever its place was moved to",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        expect(inside("mv /project /elsewhere").status).toBe(0);
        changeAttached(id,() => [],"/project/photos");
        expect(inside("ls /elsewhere/photos/file").status).not.toBe(0);
    });
    it("says so, as often as it is asked, when an earlier version wrote down only the place and that was moved",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        const {folders,...rest} = saved() as {folders: {mount?: string}[]};
        save({...rest,folders:folders.map(({mount:_mount,...f}) => f)});
        inside("mv /project /elsewhere");
        for (let i = 0; i < 2; i++) expect(() => { changeAttached(id,() => []); }).toThrow(/photos could not be taken away.*Stop the container/);
        inside("mv /elsewhere /project");
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
    });
    it.each([
        ["stands in it","cd /project/photos && exec sleep 300"],
        ["has a file of it open","exec 7>>/project/photos/file; exec sleep 300"],
        ["has made it its root","mkdir -p /project/photos/bin; exec perl -e 'chroot q(/project/photos); sleep 300'"],
        ["runs a program from it","cp /usr/bin/sleep /project/photos/s && exec /project/photos/s 300"],
    ])("keeps a folder as leaving when a program %s, until the container has stopped",(_title,command) => {
        attachFolders(id,[at(photos,"/project/photos"),at(music,"/project/music")]);
        docker("exec","-d",...asRoot,id,"sh","-c",command);
        spawnSync("sleep",["1"]);
        const others = (before: {host: string}[]) => before.filter(f => f.host !== photos) as never;
        for (let i = 0; i < 2; i++) expect(() => { changeAttached(id,others,"/project/photos"); }).toThrow(FolderInUseError);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
        expect(inside("ls /project/music/file").status).toBe(0);
        // Another one is not concerned, and the container still runs.
        changeAttached(id,() => [],"/project/music");
        // It can have handed the folder to another one in a way that nobody sees.
        inside("kill -9 -1");
        expect(() => { changeAttached(id,() => [],"/project/photos"); }).toThrow(FolderInUseError);
        docker("restart","-t","0",id);
        changeAttached(id,() => [],"/project/photos");
        expect(saved()).not.toHaveProperty("held");
    });
    it("does not take the user of another folder on the same disk for one of this",() => {
        docker("rm","-f",id);
        id = docker("run","-d","--privileged","--entrypoint","sleep",image!,"600");
        attachFolders(id,[at(photos,"/project/photos"),at(music,"/project/music")]);
        docker("exec","-d",...asRoot,id,"sh","-c","cd /project/photos && exec sleep 300");
        spawnSync("sleep",["1"]);
        const others = (before: {host: string}[]) => before.filter(f => f.host !== photos) as never;
        expect(() => { changeAttached(id,others,"/project/photos"); }).toThrow(FolderInUseError);
        docker("exec","-d",...asRoot,id,"unshare","-m","sleep","300");
        spawnSync("sleep",["1"]);
        changeAttached(id,() => [],"/project/music");
        expect(saved()).toMatchObject({held:[{target:"/project/photos"}]});
    });
    it("finds the copy that a program made for itself",() => {
        docker("rm","-f",id);
        id = docker("run","-d","--privileged","--entrypoint","sleep",image!,"600");
        attachFolders(id,[at(photos,"/project/photos")]);
        docker("exec","-d",...asRoot,id,"unshare","-m","sleep","300");
        spawnSync("sleep",["1"]);
        const copies = () => inside("cat /proc/[0-9]*/mountinfo | grep -c /project/photos").stdout.trim();
        expect(Number(copies())).toBeGreaterThan(2);
        changeAttached(id,() => [],"/project/photos");
        expect(copies()).toBe("0");
        attachFolders(id,[at(photos,"/project/photos")]);
        docker("exec","-d",...asRoot,id,"unshare","-m","sh","-c","cd /project/photos && exec sleep 300");
        spawnSync("sleep",["1"]);
        for (let i = 0; i < 2; i++) expect(() => { changeAttached(id,() => [],"/project/photos"); }).toThrow(FolderInUseError);
    });
    it("leaves everything as it is while Docker does not answer",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        const before = saved(), refuses = vi.mocked(runtimeSpawnSync), ask = refuses.getMockImplementation()!;
        const mounts = () => inside("grep photos /proc/1/mountinfo").stdout, own = mounts();
        // The first question inside gets no answer. The kernel is asked beside the container then.
        const silent = {status:null,stdout:"",stderr:"",error:new Error("ETIMEDOUT")} as never;
        refuses.mockImplementation((args,options) => args[0] === "exec" ? silent : ask(args,options));
        try {
            expect(hasFolders(id,["/project/photos"])).toBeUndefined();
            attachFolders(id,[at(photos,"/project/photos")]);
            refuses.mockImplementation(() => silent);
            expect(() => { attachFolders(id,[at(photos,"/project/photos")]); }).toThrow("did not answer");
        } finally { refuses.mockImplementation(ask); }
        expect([saved(),mounts()]).toEqual([before,own]);
    });
    it("attaches what is wanted again when nobody can read what was written down, and takes the rest away",() => {
        attachFolders(id,[at(photos,"/project/photos"),at(music,"/project/music")]);
        writeFileSync(file(),"{");
        expect(() => { changeAttached(id,() => []); }).toThrow("cannot read");
        attachFolders(id,[at(photos,"/project/photos")]);
        expect(inside("ls /project/photos/file").status).toBe(0);
        expect(inside("ls /project/music/file").status).not.toBe(0);
    });
    it("attaches no other folder than the one that CCC saw",() => {
        const below = join(photos,"album"), other = join(photos,"other");
        for (const path of [below,other]) mkdirSync(path,{recursive:true});
        const run = vi.mocked(runtimeSpawnSync), ask = run.getMockImplementation()!;
        // A program that can write in the folder around it changes it at the last moment, and puts it back.
        run.mockImplementation((args,options) => {
            if (args[0] !== "run") return ask(args,options);
            rmSync(below,{recursive:true}); symlinkSync("other",below);
            try { return ask(args,options); } finally { rmSync(below); mkdirSync(below); }
        });
        try { expect(() => { attachFolders(id,[at(below,"/project/album")]); }).toThrow("another folder is in its place"); }
        finally { run.mockImplementation(ask); }
        expect(inside("ls -A /project").stdout).toBe("");
        attachFolders(id,[at(below,"/project/album")]);
        expect(hasFolders(id,["/project/album"])).toBe(true);
    });
    it("knows a folder by a file in it where the engine numbers files in another way, and by its name what can hold none",() => {
        const remote = vi.mocked(isContainerHostRemote).mockReturnValue(true), [below,song] = ["앨범 One","노래 One"].map(name => join(photos,name.normalize("NFD"))), run = vi.mocked(runtimeSpawnSync), ask = run.getMockImplementation()!;
        mkdirSync(below,{recursive:true});
        writeFileSync(song,"song");
        // The inode of another system.
        let path = (name: string) => name, marks = true;
        const asked: string[] = [];
        run.mockImplementation((args,options) => ask(args.map(a => a.replace(/^([0p]|\.\S+) \d+ \d+ ([^]*)$/,(_,how: string,name: string) => {
            asked.push(how[0]);
            return (marks ? how : "0") + " 1 1 " + path(name);
        })),options));
        const attach = (target: string, host = below) => { asked.length = 0; attachFolders(id,[at(host,target)]); return asked.join(""); };
        try {
            // An engine that does not see the folder has an empty one with the same name, so the name proves nothing.
            expect(attach("/project/album")).toBe("0.");
            expect(readdirSync(below)).toEqual([]);
            marks = false;
            expect(() => { attach("/project/third"); }).toThrow("another folder is in its place");
            marks = true;
            expect(attach("/project/song",song)).toBe("0p");
            expect(inside("cat /project/song").stdout).toBe("song");
            path = name => name.replaceAll("One","Two");
            expect(() => { attach("/project/other song",song); }).toThrow("another folder is in its place");
        } finally { run.mockImplementation(ask); remote.mockReset(); }
    });
    it("notices that another folder is at the path now, and attaches that one",() => {
        const project = join(home,"project"), one = [at(project,"/project/p")];
        mkdirSync(project);
        writeFileSync(join(project,"file"),"old");
        attachFolders(id,one);
        docker("exec","-d",...asRoot,id,"sh","-c","cd /project/p && exec sleep 300");
        expect(hasFolders(id,["/project/p"])).toBe(true);
        renameSync(project,project + "-old");
        expect(hasFolders(id,["/project/p"])).toBe(false);
        mkdirSync(project);
        writeFileSync(join(project,"file"),"new");
        expect(hasFolders(id,["/project/p"])).toBe(false);
        attachFolders(id,one);
        expect(hasFolders(id,["/project/p"])).toBe(true);
        expect(inside("cat /project/p/file").stdout).toBe("new");
    });
    it("takes a folder back also when another one is gone from the computer",() => {
        const gone = join(home,"gone");
        mkdirSync(gone);
        attachFolders(id,[at(photos,"/project/photos"),at(gone,"/project/gone")]);
        rmSync(gone,{recursive:true});
        changeAttached(id,before => before.filter(f => f.host !== photos),"/project/photos");
        expect(inside("ls /project/photos/file").status).not.toBe(0);
        expect(saved()).toMatchObject({folders:[{target:"/project/gone"}]});
    });
    it("takes a withdrawn folder away also if nothing was written down about it",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        save({...saved(),folders:[]});
        changeAttached(id,() => [],"/project/photos");
        expect(inside("ls /project/photos/file").status).not.toBe(0);
    });
    it("takes away what an interrupted change left behind",() => {
        attachFolders(id,[at(photos,"/project/photos")]);
        save({...saved(),folders:[],unsure:["/project/photos","/project/never"]});
        changeAttached(id,() => []);
        expect(inside("ls /project/photos/file").status).not.toBe(0);
        expect(saved()).not.toHaveProperty("unsure");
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
