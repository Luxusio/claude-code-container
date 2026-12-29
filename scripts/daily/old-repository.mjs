// The repository of an old and big company: 20,000 files, 5,000 commits, 300 branches, 200 tags and whatever gathers in fifteen years.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const people = ["김민수","이영희","박지훈","John Smith","José García","최은지","田中太郎","정하늘"], areas = ["billing","orders","stock","customers","reports","auth"];
/** "안녕하세요" and more in the encoding of old Korean Windows programs. */
export const korean = {hello:Buffer.from([0xbe,0xc8,0xb3,0xe7,0xc7,0xcf,0xbc,0xbc,0xbf,0xe4]),price:Buffer.from([0xb0,0xa1,0xb0,0xdd])};
export const mebibyte = 1024 * 1024;
const line = (file, n) => `    int value${n} = ${(file * 31 + n * 17) % 9973}; // ${areas[(file + n) % areas.length]}`;
export const source = (file, lines = 20 + file % 60) => `package com.acme.${areas[file % areas.length]};\n\npublic class Service${file} {\n${Array.from({length:lines},(_,n) => line(file,n)).join("\n")}\n}\n`;
export const sourcePath = file => `src/main/java/com/acme/${areas[file % areas.length]}/module${String(Math.floor(file / 60) % 40).padStart(2,"0")}/impl/Service${String(file).padStart(5,"0")}.java`;
/** A path as an old Java project has them. Windows takes no more than 260 letters with the folder of the project. */
export const long = "enterprise/" + ["applicationserver-integrationlayer","customerrelationshipmanagement","abstractfactoryimplementations","internalframeworkextensions"].join("/") + "/AbstractSingletonProxyFactoryBeanConfigurationImpl.java";
export const special = {
    "환경/환율 데이터.csv":Buffer.from(Array.from({length:110000},(_,i) => `2011-03-${String(i % 28 + 1).padStart(2,"0")},KRW,USD,${1000 + i % 300}.${i % 100},서울 지점 ${i % 40}\n`).join("")),
    "web/vendor/legacy.min.js":Buffer.from("!function(){" + Array.from({length:40000},(_,i) => `var a${i}=function(b){return b+${i}};`).join("").slice(0,mebibyte - 40) + "}();\n"),
    "assets/logo.png":Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.from(Array.from({length:60000},(_,i) => (i * 7919) % 251))]),
    "batch/정산.bat":Buffer.from("@echo off\r\nrem 매월 정산\r\nset MONTH=%1\r\ncall java -jar settle.jar %MONTH%\r\npause\r\n"),
    "batch/섞인 줄.txt":Buffer.from("첫째 줄\r\n둘째 줄\n셋째 줄\r\n넷째 줄\n"),
    "batch/marked.txt":Buffer.from("\uFEFF표시가 있는 파일\r\n둘째 줄\r\n"),
    "docs/lisezmoi.txt":Buffer.from("Bien re\xe7u\nL'\xe9t\xe9 \xe0 S\xe8te\nPrix: 10\nFin\n".repeat(6),"latin1"),
    "docs/안내_2009.txt":Buffer.concat([korean.hello,Buffer.from("\r\n"),korean.price,Buffer.from(": 1000\r\nend\r\n")]),
    "docs/옛 매뉴얼.txt":Buffer.concat(Array.from({length:40},(_,i) => Buffer.concat([Buffer.from(i + ". "),korean.hello,Buffer.from("\r\n")]))),
    "web/vendor/chart.min.js":Buffer.from("!function(){" + "var a=function(b){return b+1};".repeat(13000) + "}();\n"),
    "docs/끝줄 없음.txt":Buffer.from("줄 끝이 없는 파일"),
    [long]:Buffer.from("public class AbstractSingletonProxyFactoryBeanConfigurationImpl {}\n"),
};
/** Migrations of a database, all in one folder. */
export const migrations = 1500, migration = n => `db/migrations/V${String(n).padStart(4,"0")}__change_table.sql`;

/** `env`: that of the user. */
export function makeOldRepository(path, env) {
    const out = [], put = text => out.push(Buffer.isBuffer(text) ? text : Buffer.from(text));
    const data = content => { const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content); put(`data ${bytes.length}\n`); put(bytes); put("\n"); };
    const file = (name, content, mode = "100644") => { put(`M ${mode} inline ${/[^ -~]/.test(name) || name.includes(" ") ? JSON.stringify(name) : name}\n`); data(content); };
    const began = Date.UTC(2011,2,2) / 1000, person = i => `${people[i % people.length]} <dev${i % people.length}@example.com>`;
    const total = 5000, sources = 18300;
    const commit = (ref, i, message, from, merge) => {
        put(`commit ${ref}\nmark :${i}\nauthor ${person(i)} ${began + i * 90000} +0900\ncommitter ${person(i)} ${began + i * 90000} +0900\n`);
        data(message);
        if (from) put(`from :${from}\n`);
        if (merge) put(`merge :${merge}\n`);
    };
    put("feature done\n");
    commit("refs/heads/main",1,"SVN에서 옮김 (r48213)");
    for (let i = 0; i < sources; i++) file(sourcePath(i),source(i));
    for (let i = 0; i < migrations; i++) file(migration(i),`ALTER TABLE t${i % 90} ADD c${i} INT;\n`);
    for (let i = 0; i < 180; i++) file(`업무/${["회계","인사","영업","구매"][i % 4]}/${2008 + i % 15}년/보고서 ${i}.md`,`# 보고서 ${i}\n\n- 담당: ${people[i % people.length]}\n`);
    for (const [name,content] of Object.entries(special)) file(name,content);
    file(".gitignore","node_modules/\n*.log\nbuild/\n");
    file("current","src/main/java/com/acme","120000"); file("batch/latest.bat","정산.bat","120000"); file("gone","nowhere/at/all","120000");
    let main = 1, side;
    for (let i = 2; i <= total; i++) {
        const words = `${["Fix","Add","Update","수정:","추가:"][i % 5]} ${areas[i % areas.length]} #${10000 + i}`;
        if (i === 3000) {
            commit("refs/heads/main",i,"라이선스 문구를 모든 파일에 (2,000개)",main);
            for (let n = 0; n < 2000; n++) file(sourcePath(n),"// (c) 2018 Acme\n" + source(n));
            main = i;
        } else if (i % 25 === 0) { commit("refs/heads/side",i,"side: " + words,main); file(sourcePath(6000 + i),source(i,30)); side = i; }
        else if (i % 25 === 3 && side) { commit("refs/heads/main",i,"Merge side #" + i,main,side); main = i; side = undefined; }
        else {
            commit("refs/heads/main",i,i === 1234 ? "환불 금액이 두 번 빠지는 문제 고침\n\n고객 문의 7781에서 찾음." : words,main);
            for (let n = 0; n < 1 + i % 3; n++) file(sourcePath(3000 + (i * 7 + n * 13) % 15000),source(i + n,25 + i % 40));
            main = i;
        }
    }
    for (let i = 0; i < 299; i++) {
        const name = `refs/heads/${["feature","bugfix","release","개선"][i % 4]}/${2012 + i % 14}-${["결제","login","재고","export"][i % 4]}-${i}`, from = total - 3 - i * 16;
        const start = from % 25 === 0 ? from - 1 : from;
        if (i % 3) { put(`reset ${name}\nfrom :${start}\n\n`); continue; }
        commit(name,total + 1 + i,`WIP ${i}`,start);
        file(`work/branch-${i}.txt`,`branch ${i}\n`);
    }
    for (let i = 0; i < 200; i++) {
        const name = `v${Math.floor(i / 20)}.${i % 20}.0`, at = 10 + i * 24;
        if (i % 2) { put(`tag ${name}\nfrom :${at}\ntagger ${person(i)} ${began + at * 90000} +0900\n`); data("Release " + name); }
        else put(`reset refs/tags/${name}\nfrom :${at}\n\n`);
    }
    put("reset refs/heads/side\nfrom 0000000000000000000000000000000000000000\n\ndone\n");
    mkdirSync(path,{recursive:true});
    const git = (args, input) => execFileSync("git",args,{cwd:path,env,input,windowsHide:true,maxBuffer:64 * mebibyte});
    git(["init","-q","-b","main"]);
    git(["config","core.autocrlf","false"]);
    git(["fast-import","--quiet","--done"],Buffer.concat(out));
    git(["reset","-q","--hard"]);
    around(path);
}
/** What no commit has: packages that Git ignores, and folders without a file. */
function around(path) {
    for (let i = 0; i < 400; i++) for (let n = 0; n < 10; n++) {
        const file = join(path,`node_modules/package-${i}/lib/part-${n}.js`);
        mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,"module.exports = " + n + ";\n");
    }
    for (const folder of ["빈 폴더","uploads/tmp/empty"]) mkdirSync(join(path,folder),{recursive:true});
}
