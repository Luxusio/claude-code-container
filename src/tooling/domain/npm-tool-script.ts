/** `install`: where it is missing or does not run. `update`: its newest version. */
export type NpmToolChange = "install" | "update";

/** Beside each installed Node: `partial` while npm works and after it was cut off, `ready` once the tool ran. Without it the tool has to be tried. */
export const npmToolRecord = (cmd: string) => `.ccc-${cmd}`;

/**
 * Every project's container installs into the same volume. One at a time: npm removes and renames
 * the folders another npm is writing. Who waited finds the tool there and is done.
 * npm leaves a version that it takes for installed as it is, so a broken or partial one is removed first.
 * A tool that runs is kept beside Node (hard links) until its update is done: one that was cut off goes back to it.
 */
export function buildNpmToolInstallScript(tool: { readonly cmd: string; readonly pkg: string }, change: NpmToolChange = "install"): string {
    const [scope, name] = tool.pkg.includes("/") ? tool.pkg.split("/") : ["", tool.pkg];
    const folder = `$modules/${scope ? `${scope}/` : ""}`;
    const remove = `rm -rf "${folder}${name}" "$tool"`;
    return `set -e
cd ~
mise=~/.local/bin/mise
data="\${MISE_DATA_DIR:-$HOME/.local/share/mise}"
exec 9>"$data/.ccc-npm.lock"
flock -w 280 9 || { echo "Another container is still installing tools; try again shortly." >&2; exit 124; }
node_dir=$("$mise" where node@24)
tool="$node_dir/bin/${tool.cmd}"
record="$node_dir/${npmToolRecord(tool.cmd)}"
kept="$node_dir/${npmToolRecord(tool.cmd)}.kept"
works() {
    code=0
    PATH="$node_dir/bin:$PATH" timeout -k 1s 10s "$tool" --version >/dev/null 2>&1 || code=$?
    case "$code" in 0|124|137) return 0 ;; *) return 1 ;; esac
}
restore() { [ -d "$kept" ] && ${remove} && cp -al "$kept/package" "${folder}${name}" && cp -a "$kept/program" "$tool" && works; }
whole=false
if [ "$(cat "$record" 2>/dev/null)" != partial ]; then
    if works; then whole=true; fi
elif [ -d "$kept" ]; then
    modules=$("$mise" exec node@24 -- npm root -g)
    if restore; then echo ready > "$record"; rm -rf "$kept"; whole=true; fi
fi
${change === "install" ? `if [ "$whole" = true ]; then echo ready > "$record"; exit 0; fi
` : ""}modules=$("$mise" exec node@24 -- npm root -g)
rm -rf "$kept" "$kept.new"
if [ "$whole" = true ]; then
    # Without room for it the update goes on as well.
    { mkdir "$kept.new" && cp -al "${folder}${name}" "$kept.new/package" && cp -a "$tool" "$kept.new/program" && mv "$kept.new" "$kept"; } 2>/dev/null || rm -rf "$kept.new"
fi
echo partial > "$record"
rm -rf "${folder}.${name}-"*
rm -f "$data/shims/${tool.cmd}"
if [ "$whole" = false ]; then ${remove}; fi
"$mise" exec node@24 -- npm install -g ${tool.pkg}${change === "update" ? "@latest" : ""} || {
    failed=$?
    # npm itself puts the earlier version back, as a rule.
    if [ "$whole" = true ] && { works || restore; }; then echo ready > "$record"; rm -rf "$kept"; fi
    exit "$failed"
}
if works; then echo ready > "$record"; else rm -f "$record"; fi
rm -rf "$kept"
${change === "update" ? `[ -e "$record" ] || { echo "${tool.cmd} was installed again and still does not run:" >&2; PATH="$node_dir/bin:$PATH" "$tool" --version >&2; exit 1; }
echo "${tool.cmd} $(PATH="$node_dir/bin:$PATH" "$tool" --version)"
` : ""}"$mise" reshim`;
}
