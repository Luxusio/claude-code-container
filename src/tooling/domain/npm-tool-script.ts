/** `install`: where it is missing. `repair`: also where it is there and does not run. `update`: its newest version. */
export type NpmToolChange = "install" | "repair" | "update";

/**
 * Every project's container installs into the same volume. One at a time: npm removes and renames
 * the folders another npm is writing. Who waited finds the tool there and is done.
 * npm leaves a version that it takes for installed as it is, so a broken one is removed first.
 */
export function buildNpmToolInstallScript(tool: { readonly cmd: string; readonly pkg: string }, change: NpmToolChange = "install"): string {
    const [scope, name] = tool.pkg.includes("/") ? tool.pkg.split("/") : ["", tool.pkg];
    const folder = `$modules/${scope ? `${scope}/` : ""}`;
    const install = `"$mise" exec node@24 -- npm install -g ${tool.pkg}${change === "update" ? "@latest" : ""}`;
    const works = `works() {
    code=0
    PATH="$node_dir/bin:$PATH" timeout -k 1s 10s "$tool" --version >/dev/null 2>&1 || code=$?
    case "$code" in 0|124|137) return 0 ;; *) return 1 ;; esac
}
`;
    const remove = `rm -rf "${folder}${name}" "$tool"`;
    const steps = {
        install: { before: 'if [ -x "$tool" ]; then exit 0; fi', after: "" },
        repair: { before: `${works}if works; then exit 0; fi`, after: "" },
        update: {
            before: works,
            after: `if ! works; then
    ${remove}
    ${install}
    works || { echo "${tool.cmd} was installed again and still does not run:" >&2; PATH="$node_dir/bin:$PATH" "$tool" --version >&2; exit 1; }
fi
echo "${tool.cmd} $(PATH="$node_dir/bin:$PATH" "$tool" --version)"
`,
        },
    }[change];
    return `set -e
cd ~
mise=~/.local/bin/mise
data="\${MISE_DATA_DIR:-$HOME/.local/share/mise}"
exec 9>"$data/.ccc-npm.lock"
flock -w 280 9 || { echo "Another container is still installing tools; try again shortly." >&2; exit 124; }
node_dir=$("$mise" where node@24)
tool="$node_dir/bin/${tool.cmd}"
${steps.before}
modules=$("$mise" exec node@24 -- npm root -g)
rm -rf "${folder}.${name}-"*
rm -f "$data/shims/${tool.cmd}"
${change === "repair" ? `${remove}\n` : ""}${install}
${steps.after}"$mise" reshim`;
}
