export const DEFAULT_ENV_FORWARD_BYTE_LIMIT = 64 * 1024;

/**
 * Environment variables to exclude when forwarding to container
 */
export const EXCLUDE_ENV_KEYS = new Set([
    // Unix system
    "PATH", "HOME", "USER", "SHELL", "LOGNAME", "PWD", "OLDPWD",
    "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID",
    "TMPDIR", "TEMP", "TMP", "XPC_SERVICE_NAME", "XPC_FLAGS", "SHLVL", "_",
    "LaunchInstanceID", "SECURITYSESSIONID", "SSH_AUTH_SOCK",
    // Host display servers — forwarding makes clipboard libs (arboard used by
    // codex) try to reach the host's X11/Wayland socket from inside the
    // container and hang/time out. Clipboard bridges via the CCC HTTP server.
    "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_SESSION_TYPE",
    "XDG_RUNTIME_DIR", "XDG_SESSION_ID", "XDG_SESSION_CLASS",
    // macOS
    "Apple_PubSub_Socket_Render", "COMMAND_MODE", "COLORTERM",
    "TERM", "ITERM_SESSION_ID", "ITERM_PROFILE", "COLORFGBG",
    "LC_TERMINAL", "LC_TERMINAL_VERSION", "__CF_USER_TEXT_ENCODING",
    // Claude
    "CLAUDE_CONFIG_DIR",
    // Which Docker or Podman this computer talks to, and how. The container has its own way or none.
    "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "DOCKER_SSH_COMMAND",
    "CONTAINER_HOST", "CONTAINER_CONNECTION", "CONTAINER_SSHKEY", "CONTAINER_PROXY", "PODMAN_CONNECTIONS_CONF",
    "CONTAINERS_CONF", "CONTAINERS_CONF_OVERRIDE", "CONTAINERS_CONF_MODULE", "CONTAINERS_STORAGE_CONF", "STORAGE_DRIVER", "STORAGE_OPTS",
    // CCC internal
    "CCC_TOOL", "CCC_CONTAINER_NAME", "CCC_TEST_HOME",
    // Windows system (paths are meaningless inside Linux container)
    "APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "ProgramFiles", "ProgramFiles(x86)", "ProgramData",
    "CommonProgramFiles", "CommonProgramFiles(x86)",
    "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT",
    "PSModulePath", "OS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER",
    "NUMBER_OF_PROCESSORS", "COMPUTERNAME",
    // Windows package managers (contain Windows paths like C:\Users\...\AppData)
    "PNPM_HOME", "NPM_CONFIG_PREFIX", "NPM_CONFIG_CACHE",
    // Where this computer keeps settings, caches, tools and certificates. The container has its own.
    "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_BIN_HOME", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS",
    "CODEX_HOME", "ZDOTDIR", "HISTFILE", "MANPATH", "INFOPATH",
    "MISE_DATA_DIR", "MISE_CONFIG_DIR", "MISE_CACHE_DIR", "MISE_STATE_DIR", "MISE_GLOBAL_CONFIG_FILE", "ASDF_DIR", "ASDF_DATA_DIR",
    "NODE_PATH", "NVM_DIR", "NVM_BIN", "NVM_INC", "FNM_DIR", "FNM_MULTISHELL_PATH", "VOLTA_HOME", "N_PREFIX", "BUN_INSTALL", "DENO_DIR", "DENO_INSTALL", "COREPACK_HOME",
    "JAVA_HOME", "JDK_HOME", "JRE_HOME", "SDKMAN_DIR", "SDKMAN_CANDIDATES_DIR", "GRADLE_HOME", "GRADLE_USER_HOME", "M2_HOME", "MAVEN_HOME", "KOTLIN_HOME",
    "ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_NDK_HOME",
    "PYTHONHOME", "PYTHONPATH", "PYTHONUSERBASE", "PYENV_ROOT", "VIRTUAL_ENV", "CONDA_PREFIX", "CONDA_EXE", "CONDA_PYTHON_EXE", "POETRY_HOME", "PIPX_HOME", "PIP_CACHE_DIR", "UV_CACHE_DIR",
    "GOROOT", "GOPATH", "GOBIN", "GOCACHE", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME",
    "GEM_HOME", "GEM_PATH", "RBENV_ROOT", "RVM_PATH", "COMPOSER_HOME",
    "HOMEBREW_PREFIX", "HOMEBREW_CELLAR", "HOMEBREW_REPOSITORY",
    "LD_LIBRARY_PATH", "LD_PRELOAD", "CHROME_BIN", "PUPPETEER_EXECUTABLE_PATH", "PLAYWRIGHT_BROWSERS_PATH",
    "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO", "AWS_CA_BUNDLE", "PIP_CERT",
]);

// Options and commands of programs. A path in them names a file of this computer, and the program would not start without it.
const OPTION_KEYS = new Set(["NODE_OPTIONS", "JAVA_OPTS", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS", "RUBYOPT", "PERL5OPT", "GIT_SSH_COMMAND"]);

const EXCLUDE_ENV_PREFIXES = [
    "__MISE_",
    "BASH_FUNC_",
    "npm_config_",
    "npm_package_",
    "NPM_CONFIG_",
    "DYLD_",
];

export interface ForwardedEnvPlan {
    forwarded: Array<[string, string]>;
    skippedDueToLimit: string[];
    totalBytes: number;
}

export function isValidEnvKey(key: string): boolean {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

function isWindowsPathLike(value: string): boolean {
    return /^["']?[A-Za-z]:[/\\]/.test(value) || /;[A-Za-z]:[/\\]/.test(value);
}

/** Inside the container there is no home folder of this computer, so such a path leads nowhere. */
function isBelowHome(value: string, home: string | undefined): boolean {
    const folder = home?.replace(/\/+$/, "");
    return Boolean(folder?.startsWith("/")) && value.split(":").some(path => path === folder || path.startsWith(`${folder}/`));
}

function namesFile(options: string): boolean {
    // `/dev/null` is the same everywhere. Windows starts a path with a drive or two backslashes, also right after an option such as `-I`.
    const names = options.replace(/\/dev\/null(?![^\s"',;:])/g, "");
    return /(?:^|[\s="',;]|:(?!\/\/))\//.test(names) || /[A-Za-z]:\\|(?:^|[\s="',;:])(?:[A-Za-z]:\/|\\\\)/.test(names);
}

function shouldExcludeEnvKey(key: string, excludeUpper: Set<string>): boolean {
    if (excludeUpper.has(key.toUpperCase())) {
        return true;
    }

    return EXCLUDE_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function planForwardedEnvironment(
    environment: Record<string, string | undefined>,
    measureEntryBytes: (key: string, value: string) => number,
    options: { byteLimit?: number } = {},
): ForwardedEnvPlan {
    const byteLimit = options.byteLimit ?? DEFAULT_ENV_FORWARD_BYTE_LIMIT;
    const excludeUpper = new Set([...EXCLUDE_ENV_KEYS].map((key) => key.toUpperCase()));
    const candidates: Array<{ key: string; value: string; bytes: number }> = [];

    for (const [key, value] of Object.entries(environment)) {
        if (value === undefined) continue;
        if (!isValidEnvKey(key)) continue;
        if (shouldExcludeEnvKey(key, excludeUpper)) continue;
        if (isWindowsPathLike(value) || isBelowHome(value, environment.HOME)) continue;
        if (OPTION_KEYS.has(key) && namesFile(value)) continue;

        candidates.push({
            key,
            value,
            bytes: measureEntryBytes(key, value),
        });
    }

    candidates.sort((left, right) => (
        left.bytes - right.bytes
        || left.key.localeCompare(right.key)
    ));

    const forwarded: Array<[string, string]> = [];
    const skippedDueToLimit: string[] = [];
    let totalBytes = 0;

    for (const candidate of candidates) {
        if (totalBytes + candidate.bytes > byteLimit) {
            skippedDueToLimit.push(candidate.key);
            continue;
        }
        forwarded.push([candidate.key, candidate.value]);
        totalBytes += candidate.bytes;
    }

    return { forwarded, skippedDueToLimit, totalBytes };
}
