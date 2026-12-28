// Version detection file patterns by language
const VERSION_FILES: Record<string, string[]> = {
    // JavaScript/TypeScript ecosystem
    node: ["package.json", ".nvmrc", ".node-version", "volta.json", ".volta.json", "package-lock.json", "yarn.lock", ".yarnrc.yml", ".npmrc", "pnpm-lock.yaml"],
    deno: ["deno.json", "deno.jsonc", "import_map.json"],
    bun: ["bunfig.toml"],

    // JVM languages
    java: ["pom.xml", "build.gradle", "build.gradle.kts", "gradle.properties", "gradle-wrapper.properties", ".java-version", ".sdkmanrc", "system.properties", "settings.gradle.kts", "settings.gradle"],
    kotlin: ["build.gradle.kts", "gradle.properties"],
    scala: ["build.sbt", ".scala-version", "build.properties"],
    groovy: ["build.gradle"],
    clojure: ["project.clj", "deps.edn", "shadow-cljs.edn"],

    // Python ecosystem
    python: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile", ".python-version", "runtime.txt", "environment.yml", "conda.yaml", "poetry.lock", "uv.lock", "Pipfile.lock"],

    // Systems languages
    go: ["go.mod", "go.work", "go.sum"],
    rust: ["Cargo.toml", "rust-toolchain", "rust-toolchain.toml"],
    zig: ["build.zig", "build.zig.zon"],
    c_cpp: ["CMakeLists.txt", "Makefile", "configure.ac", "meson.build", "conanfile.txt", "conanfile.py", "vcpkg.json", ".clang-version"],

    // Ruby ecosystem
    ruby: ["Gemfile", ".ruby-version", ".rvmrc", ".ruby-gemset", "Rakefile"],

    // PHP ecosystem
    php: ["composer.json", ".php-version", "artisan"],

    // Elixir/Erlang
    elixir: ["mix.exs", ".elixir-version", ".erlang-version", "rebar.config", "rebar3.config"],

    // Mobile/Cross-platform
    swift: ["Package.swift", ".swift-version", "Podfile"],
    flutter: ["pubspec.yaml", ".flutter-version", ".dart-version", "analysis_options.yaml"],
    kotlin_mobile: ["build.gradle.kts", "gradle.properties"],
    react_native: ["app.json", "metro.config.js"],

    // .NET ecosystem
    dotnet: ["*.csproj", "*.fsproj", "*.vbproj", "global.json", ".dotnet-version", "Directory.Build.props", "nuget.config"],

    // Functional languages
    haskell: ["stack.yaml", "cabal.project", "*.cabal", ".ghc-version", "hie.yaml"],
    ocaml: ["dune-project", "dune", "*.opam", ".ocaml-version", ".ocamlformat"],
    fsharp: ["*.fsproj", "global.json"],
    elm: ["elm.json"],
    purescript: ["spago.dhall", "packages.dhall"],

    // Scripting languages
    perl: ["cpanfile", "Makefile.PL", "Build.PL", ".perl-version"],
    lua: [".lua-version", ".luarocks", "*.rockspec"],
    r: ["DESCRIPTION", ".Rversion", "renv.lock"],

    // Scientific/Data
    julia: ["Project.toml", "Manifest.toml"],

    // Infrastructure/DevOps
    terraform: [".terraform-version", "versions.tf", "main.tf", "providers.tf", ".terraformrc", ".terraform.lock.hcl"],
    ansible: ["ansible.cfg", "requirements.yml", "galaxy.yml"],
    pulumi: ["Pulumi.yaml", "Pulumi.yml"],
    kubernetes: ["skaffold.yaml", "kustomization.yaml", "helmfile.yaml", "Chart.yaml"],

    // Container/Runtime
    docker: ["Dockerfile", "docker-compose.yml", "docker-compose.yaml", ".dockerignore"],
    nix: ["flake.nix", "shell.nix", "default.nix", ".envrc"],

    // Universal version managers
    universal: [".tool-versions", ".mise.toml", ".rtx.toml", ".asdf"]
};

// Combine explicit common names with the scanner-specific ignored directories.
export function createVersionScanIgnoredDirectories(commonNames: Iterable<string>): Set<string> {
    return new Set([
        ...commonNames,
        ".svn", ".hg", ".gradle", ".maven", ".venv", "venv", ".tox", ".pytest_cache",
        "Pods", ".flutter", ".dart_tool", ".pub-cache", "bin", "obj", ".vs", ".idea"
    ]);
}

// All patterns flattened for matching
const ALL_PATTERNS = Object.values(VERSION_FILES).flat();

// Check if filename matches any pattern
export function matchesPattern(filename: string): boolean {
    return ALL_PATTERNS.some(pattern => {
        if (pattern.startsWith("*")) {
            return filename.endsWith(pattern.slice(1));
        }
        return filename === pattern;
    });
}

// Version hint for pre-parsed tool versions
export interface VersionHint {
    tool: string;
    version: string;
    source: string;
}

// The paths are those of the system that was scanned: Windows separates them with "\\".
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
const depthOf = (path: string) => path.split(/[\\/]/).length;

type Found = Omit<VersionHint, "source">;

/**
 * A version that a range of npm, pip, Poetry or RubyGems allows, as `places` numbers ("20", "3.11"), or undefined.
 * mise takes the newest release that starts with these numbers.
 */
export function allowedVersion(range: string, places: 1 | 2): string | undefined {
    const text = range.split("||")[0].replace(/(\d[\w.]*)\s+-\s+(?=\d)/g, ">=$1 <=");
    const found: {sign: string; numbers: number[]}[] = [];
    for (const [, sign = "", version] of text.matchAll(/(?:(~=|~>|===?|!=|>=|<=|[<>=^~])\s*|(?<![\w.*+-]))v?(\d+(?:\.(?:\d+|[*xX]))*)/g)) {
        const parts = version.split(".");
        const wild = parts.findIndex(part => !/^\d+$/.test(part));
        found.push({sign, numbers: parts.slice(0, wild < 0 ? undefined : wild).map(Number)});
    }
    const is = (...signs: string[]) => found.find(one => signs.includes(one.sign))?.numbers;

    const named = is("", "=", "==", "===");
    if (named) return named.join(".");
    const near = is("~", "~=", "~>");
    if (near) return near.slice(0, 2).join(".");

    const below = is("<");
    const upTo = is("<=");
    // The last version line before the one that is not allowed any more: <23.0.0 gives 22, <3.12 gives 3.11.
    const before = (limit: number[]) => {
        const numbers = [...limit];
        while (numbers.at(-1) === 0) numbers.pop();
        if (!numbers.length) return undefined;
        numbers[numbers.length - 1] -= 1;
        return numbers.join(".");
    };
    const highest = below ? before(below) : upTo?.join(".");
    const above = is(">");
    const lowest = is("^", ">=") ?? (above?.length === 1 ? [above[0] + 1] : above);
    if (!lowest) return highest;

    const line = lowest.slice(0, places);
    const limit = below ?? upTo;
    // The limit lies within this line, so its newest release may be too new.
    if (limit && limit.length > line.length && line.every((number, at) => number === limit[at])) {
        return lowest.length >= limit.length ? lowest.join(".") : highest;
    }
    return line.join(".");
}

// "3" would be the newest Python there is, which nobody asked for with ">=3".
function pythonVersion(range: string | undefined): string | undefined {
    const version = range && allowedVersion(range, 2);
    return version && /\./.test(version) ? version : undefined;
}
const first = (text: string, ...patterns: RegExp[]): string | undefined => {
    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) return match[1];
    }
    return undefined;
};
const found = (tool: string, version: string | undefined): Found[] => version ? [{tool, version}] : [];
const line = (tool: string) => (content: string) => found(tool, content.trim());

function gradleJava(content: string): Found[] {
    return found("java", first(content,
        /JavaLanguageVersion\.of\(\s*["']?(\d+)/,
        /\bjvmToolchain\(\s*(\d+)/,
        /\b(?:source|target)Compatibility\s*(?:=|\()?\s*(?:JavaVersion\.)?(?:VERSION_|toVersion\(\s*)?["']?(\d+(?:[._]\d+)?)/,
    )?.replace("_", "."));
}

// Files that are there to name a version, each with how it says so
const VERSION_ONLY_FILES: Record<string, (content: string) => Found[]> = {
    ".nvmrc": content => found("node", content.trim().replace(/^v/, "")),
    ".node-version": content => found("node", content.trim().replace(/^v/, "")),
    ".python-version": line("python"),
    ".ruby-version": line("ruby"),
    ".java-version": content => found("java", content.trim() && `temurin-${content.trim()}`),
    ".terraform-version": line("terraform"),
    "rust-toolchain": content => found("rust", first(content, /channel\s*=\s*["']([^"']+)/) ?? content.trim()),
    "rust-toolchain.toml": content => found("rust", first(content, /channel\s*=\s*["']([^"']+)/)),
    ".sdkmanrc": content => found("java", first(content, /^java=(.+)$/m)?.trim()),
    // asdf and mise
    ".tool-versions": content => content.split(/\r?\n/).flatMap(text => {
        const match = text.match(/^(\w+)\s+(.+)$/);
        return match ? found(match[1], match[2].trim()) : [];
    }),
    "volta.json": content => found("node", JSON.parse(content).node?.replace(/^v/, "")),
    ".volta.json": content => found("node", JSON.parse(content).node?.replace(/^v/, "")),
    "global.json": content => found("dotnet", JSON.parse(content).sdk?.version),
};

// Files that name a version among other things
const MANIFEST_FILES: Record<string, (content: string) => Found[]> = {
    "package.json": content => {
        const range = JSON.parse(content).engines?.node;
        return typeof range === "string" ? found("node", allowedVersion(range, 1)) : [];
    },
    "pyproject.toml": content => found("python", pythonVersion(first(content,
        /^\s*requires-python\s*=\s*["']([^"']+)/m, /^\s*python\s*=\s*["']([^"']+)/m))),
    "setup.py": content => found("python", pythonVersion(first(content, /python_requires\s*=\s*["']([^"']+)/))),
    "setup.cfg": content => found("python", pythonVersion(first(content, /^\s*python_requires\s*=\s*(.+)$/m))),
    "Pipfile": content => found("python", pythonVersion(first(content, /^\s*python(?:_full)?_version\s*=\s*["']([^"']+)/m))),
    "Gemfile": content => found("ruby", allowedVersion(first(content, /^\s*ruby[\s(]+["']([^"']+)/m) ?? "", 2)),
    "go.mod": content => found("go", first(content, /^go\s+(\d+\.\d+)/m)),
    // Edition 2024 needs a newer Rust than the default.
    "Cargo.toml": content => found("rust", first(content, /rust-version\s*=\s*["'](\d+\.\d+)/)
        ?? (/^\s*edition\s*=\s*["']2024["']/m.test(content) ? "stable" : undefined)),
    "pom.xml": content => found("java", first(content,
        /<maven\.compiler\.release>\s*([\d.]+)\s*</, /<java\.version>\s*([\d.]+)\s*</,
        /<maven\.compiler\.(?:target|source)>\s*([\d.]+)\s*</, /<release>\s*(\d+)\s*</)),
    "build.gradle": gradleJava,
    "build.gradle.kts": gradleJava,
};

/** What the files say about versions: nearest to the top first, and a version file before a manifest beside it. */
function versionHints(files: Map<string, string>): VersionHint[] {
    const hints: (VersionHint & {depth: number; rank: number})[] = [];
    files.forEach((content, path) => {
        const name = fileName(path);
        for (const [rank, readers] of [VERSION_ONLY_FILES, MANIFEST_FILES].entries()) {
            if (!Object.hasOwn(readers, name)) continue;
            try {
                for (const {tool, version} of readers[name](content)) hints.push({tool, version, source: path, depth: depthOf(path), rank});
            } catch { /* Not the JSON it should be: it says nothing. */ }
        }
    });
    return hints.sort((a, b) => a.depth - b.depth || a.rank - b.rank).map(({tool, version, source}) => ({tool, version, source}));
}

// The first version that the files name for each tool
export function extractVersionHints(files: Map<string, string>): VersionHint[] {
    const seen = new Set<string>();
    return versionHints(files).filter(({tool}) => !seen.has(tool) && seen.add(tool));
}


const MISE_TOOLS = new Set(["node", "java", "python", "go", "rust", "ruby", "php", "deno", "bun", "terraform", "kotlin", "elixir", "zig", "dotnet"]);

// asdf names of the same tools
const ASDF_NAMES = new Map([["nodejs", "node"], ["golang", "go"]]);

// Used when a project file shows the tool but no file names its version
const DEFAULT_TOOLS: {tool: string; version: string; files: string[]}[] = [
    {tool: "node", version: "24", files: ["package.json"]},
    {tool: "python", version: "3.12", files: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile"]},
    {tool: "java", version: "temurin-21", files: ["pom.xml", "build.gradle", "build.gradle.kts"]},
    {tool: "go", version: "1.23", files: ["go.mod"]},
    {tool: "rust", version: "1.83", files: ["Cargo.toml"]},
];

// A version as mise names it, or undefined. mise runs templates in its config, so nothing but a plain version may pass.
function miseVersion(tool: string, value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    let version = value.trim().split(/\s+/)[0];
    if (tool === "node") {
        if (version === "lts/*") version = "lts";
        else if (version === "node" || version === "stable") version = "latest";
    }
    if (tool === "java") {
        // .java-version may name the vendor itself; SDKMAN and "1.8" style versions become temurin-<major>.
        version = version.replace(/^temurin-(?=[a-z])/, "");
        const major = version.match(/^(?:(?:temurin-)?1\.)?(\d+)/);
        if (major) version = `temurin-${major[1]}`;
    }
    // rvm and rbenv also write ruby-3.3.0 and 3.3.0@gemset.
    if (tool === "ruby") version = version.replace(/^ruby-(?=\d)/, "").replace(/@.*$/, "");
    // Any other name is one of pyenv's virtual environments, which only that computer has.
    if (tool === "python" && !/^(?:\d|(?:pypy|graalpy|miniconda|miniforge|mambaforge|anaconda|stackless|jython|micropython)[\d.-])/.test(version)) return undefined;
    if (/^(?:latest|lts|lts\/[a-z]+|stable|beta|nightly)$/.test(version)) return version;
    return /^[A-Za-z0-9][\w.+-]*$/.test(version) && /\d/.test(version) ? version : undefined;
}

export interface DetectedTools {
    readonly tools: Map<string, string>;
    /** Those that the project uses without naming a version that can be read. */
    readonly assumed: Set<string>;
}

// Tools and versions for mise.toml
export function detectMiseTools(files: Map<string, string>): DetectedTools {
    const tools = new Map<string, string>();
    for (const hint of versionHints(files)) {
        const tool = ASDF_NAMES.get(hint.tool) ?? hint.tool;
        const version = miseVersion(tool, hint.version);
        if (version && MISE_TOOLS.has(tool) && !tools.has(tool)) tools.set(tool, version);
    }
    const assumed = new Set<string>();
    const names = new Set([...files.keys()].map(fileName));
    for (const {tool, version, files: shownBy} of DEFAULT_TOOLS) {
        if (tools.has(tool) || !shownBy.some(name => names.has(name))) continue;
        tools.set(tool, version);
        assumed.add(tool);
    }
    return {tools, assumed};
}

export function formatMiseConfig({tools, assumed}: DetectedTools): string {
    return "[tools]\n" + [...tools].map(([tool, version]) => `${tool} = "${version}"`
        + (assumed.has(tool) ? " # the project names no version; change it if this one does not fit" : "") + "\n").join("");
}
