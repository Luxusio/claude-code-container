import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { program, type Tree } from "./hook-moves.js";
import { quoted } from "./hooks.js";

/**
 * The `git` that a hook finds first. It works in the real folder in the place of the one in the tree (hook-tree.ts), so that nothing
 * that it does is lost. What the hook has written on the way up from its own folder goes to its real place before (hook-moves.ts),
 * because Git reads those files there. That takes a program of its own, so the shell first looks for a difference: another name, a
 * link that leads elsewhere, or a file that is newer than the last look.
 */
export function gitFor(place: string, trees: Tree[]) {
    const bin = join(place,"bin");
    mkdirSync(bin,{mode:0o700});
    const all = trees.map(({root,base}) => ({at:quoted(realpathSync(root)),to:quoted(base === "/" ? "" : base)}));
    const moved = (value: string) => all.map(({at,to}) => `${at}|${at}/*) ${value}=${to}\${${value}#${at}};;`).join(" ");
    const folders = trees.flatMap(({root,base,folders}) => folders.filter(folder => folder !== join(base,".git")).map(folder => `look ${quoted(join(root,relative(base,folder)))} ${quoted(folder === "/" ? "" : folder)}`));
    const path = join(bin,"git"), usual = quoted(join(place,"usual"));
    writeFileSync(path,`#!/bin/sh
# Git of CCC for a hook: it works in the real folder.
real= rest=$PATH:
while [ -n "$rest" ]; do
    folder=\${rest%%:*} rest=\${rest#*:}
    if [ "$folder" != ${quoted(bin)} ] && [ -f "$folder/git" ] && [ -x "$folder/git" ]; then real=$folder/git; break; fi
done
if [ -z "$real" ]; then echo "git: not found" >&2; exit 127; fi
look() {
    for at in "$1"/* "$1"/.[!.]*; do
        if [ -L "$at" ]; then
            if [ "$at" -ef "$2/\${at##*/}" ]; then all="$all $at"; else all="$all ~$at"; fi
        elif [ -e "$at" ]; then
            all="$all =$at"
            if [ -f "$at" ] && ! [ ${usual} -nt "$at" ]; then newer=1; fi
        fi
    done
}
names() {
    all= newer=
    ${folders.join("\n    ")}
}
names
if [ ! -f ${usual} ] || [ -n "$newer" ] || [ "$all" != "$(cat ${usual})" ]; then
    # Without it the files go to their place when Git has ended.
    if NODE_OPTIONS= ELECTRON_RUN_AS_NODE=1 ${quoted(process.execPath)} ${quoted(program)} ${quoted(place)} 2>/dev/null; then
        names
        printf '%s' "$all" > ${usual}.$$ && mv -f ${usual}.$$ ${usual}
    fi
fi
here=$(pwd -P)
case $here in ${moved("here")} esac
if [ "$here" != "$(pwd -P)" ]; then cd "\${here:-/}" || exit 1; fi
case $GIT_DIR in ${moved("GIT_DIR")} esac
case $GIT_WORK_TREE in ${moved("GIT_WORK_TREE")} esac
for arg do
    shift
    start=
    case $arg in --*=/*) start=\${arg%%=*}= arg=\${arg#*=};; esac
    case $arg in ${moved("arg")} esac
    set -- "$@" "$start$arg"
done
exec "$real" "$@"
`,{mode:0o700});
    // The mask of this process may have taken the right to run it.
    chmodSync(path,0o700);
    return bin;
}
