# ==========================================================
# Stage 1: Download Chromium via Playwright CDN (amd64/arm64)
# ==========================================================
FROM node:24-slim AS chromium-dl
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
WORKDIR /tmp/pw
RUN npm install playwright && npx playwright install chromium

# ==========================================================
# Stage 2: Build localhost proxy (Go static binary)
# ==========================================================
FROM golang:1.22-alpine AS proxy-builder
WORKDIR /build
COPY scripts/localhost-proxy/ .
RUN CGO_ENABLED=0 go build -ldflags='-s -w' -o ccc-proxy .

# ==========================================================
# Stage 3: Build bundled Device Lab MCP
# ==========================================================
FROM node:24-slim AS mcp-builder
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
COPY packages/hyper-v/package.json ./packages/hyper-v/package.json
COPY packages/device-lab/package.json ./packages/device-lab/package.json
COPY device-lab-mcp/package.json ./device-lab-mcp/package.json
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY packages ./packages
COPY device-lab-mcp ./device-lab-mcp
COPY scripts/workspace-build.mjs scripts/windows-lx-workspace-link.mjs ./scripts/
RUN node scripts/workspace-build.mjs build && npm run build:device-lab-mcp && node scripts/workspace-build.mjs assemble

# ==========================================================
# Stage 4: Main image
# ==========================================================
FROM ubuntu:24.04

# ============================================================
# LAYER 0: Optional faster mirror for ARM64 (ports.ubuntu.com is slow)
# ============================================================
ARG USE_CN_MIRROR=false
RUN if [ "$USE_CN_MIRROR" = "true" ]; then \
        sed -i 's|http://ports.ubuntu.com|https://mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/ubuntu.sources; \
    fi

# ============================================================
# LAYER 1: Base packages (절대 안 바뀜)
# ============================================================
RUN apt-get update && apt-get install -y \
    ca-certificates \
    curl \
    gnupg \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# ============================================================
# LAYER 2: Chromium binary (multi-stage에서 복사, 캐시 독립)
# ============================================================
COPY --from=chromium-dl /opt/browsers /opt/browsers
# Everybody can add browsers with `playwright install`, whatever UID ccc gets. Chromium
# stays with root: Playwright deletes browsers it does not need, but only if it may.
RUN install -d -m 1777 /opt/browsers /opt/browsers/.links && \
    ln -s "$(find /opt/browsers -name chrome -type f | head -1)" /usr/bin/chromium

# ============================================================
# LAYER 3: Docker CLI (무겁고 절대 안 바뀜)
# ============================================================
RUN curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /usr/share/keyrings/docker-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/docker-archive-keyring.gpg] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list && \
    apt-get update && \
    apt-get install -y docker-ce-cli && \
    rm -rf /var/lib/apt/lists/*

# ============================================================
# LAYER 4: Chromium dependencies + dev tools (거의 안 바뀜)
# ============================================================
RUN DEBIAN_FRONTEND=noninteractive apt-get update && apt-get install -y \
    git \
    sudo \
    bubblewrap \
    unzip \
    wget \
    locales \
    tzdata \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libgbm1 \
    libasound2t64 \
    libcups2t64 \
    libxfixes3 \
    libcairo2 \
    libpango-1.0-0 \
    xvfb \
    xclip \
    xdotool \
    scrot \
    iptables \
    nftables \
    qemu-system-x86 \
    qemu-utils \
    ovmf \
    cpu-checker \
    && rm -rf /var/lib/apt/lists/* \
    && update-alternatives --set iptables /usr/sbin/iptables-nft \
    && update-alternatives --set ip6tables /usr/sbin/ip6tables-nft \
    && locale-gen en_US.UTF-8 \
    && locale-gen ko_KR.UTF-8 \
    && locale-gen ja_JP.UTF-8 \
    && locale-gen zh_CN.UTF-8 \
    && locale-gen de_DE.UTF-8 \
    && locale-gen fr_FR.UTF-8 \
    && locale-gen es_ES.UTF-8 \
    && locale-gen pt_BR.UTF-8 \
    && update-locale LANG=en_US.UTF-8

# ============================================================
# LAYER 5: User setup (절대 안 바뀜)
# ============================================================
RUN set -eu; \
    uid_owner="$(getent passwd 1000 || true)"; \
    if [ -n "$uid_owner" ]; then \
        if [ "$(echo "$uid_owner" | cut -d: -f1)" != ubuntu ] || \
           [ "$(echo "$uid_owner" | cut -d: -f6)" != /home/ubuntu ]; then \
            echo "Cannot create ccc: UID 1000 belongs to an unrelated account" >&2; exit 1; \
        fi; \
        userdel ubuntu; \
    fi; \
    groupadd -o -g 1000 ccc; \
    useradd -r -s /usr/sbin/nologin ccc-proxy; \
    useradd -m -u 1000 -g ccc -d /home/ccc -s /bin/bash ccc; \
    chmod o+x /home/ccc && \
    echo "ccc ALL=(ALL) NOPASSWD:ALL" >> /etc/sudoers && \
    (getent group docker || groupadd docker) && usermod -aG docker ccc

# Localhost proxy binary (transparent proxy for Docker Desktop)
COPY --from=proxy-builder /build/ccc-proxy /usr/local/bin/ccc-proxy

# ============================================================
# LAYER 8: Fonts (root로 실행)
# ============================================================
RUN apt-get update && apt-get install -y \
    fonts-liberation \
    fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

# ============================================================
# LAYER 9: Clipboard shims (host clipboard bridge for image paste)
# ============================================================
COPY --chmod=755 scripts/clipboard-shims/xclip /usr/local/bin/xclip
COPY --chmod=755 scripts/clipboard-shims/xsel /usr/local/bin/xsel
COPY --chmod=755 scripts/clipboard-shims/wl-paste /usr/local/bin/wl-paste
COPY --chmod=755 scripts/clipboard-shims/wl-copy /usr/local/bin/wl-copy
COPY --chmod=755 scripts/clipboard-shims/pbpaste /usr/local/bin/pbpaste
COPY --chmod=755 scripts/ccc-x11-bridge /usr/local/bin/ccc-x11-bridge
RUN install -d -m 755 /usr/local/lib/ccc
COPY --chmod=644 scripts/lib/clipboard-x11-sync.sh /usr/local/lib/ccc/clipboard-x11-sync.sh
# Strip Windows CRLF line endings (git on Windows may convert LF→CRLF)
RUN sed -i 's/\r$//' /usr/local/bin/xclip /usr/local/bin/xsel /usr/local/bin/wl-paste /usr/local/bin/wl-copy /usr/local/bin/pbpaste /usr/local/bin/ccc-x11-bridge /usr/local/lib/ccc/clipboard-x11-sync.sh

USER ccc
WORKDIR /home/ccc

# Trust all directories (container is isolated, ownership mismatches from bind mounts)
RUN git config --global --add safe.directory '*'
USER root
# /home/ccc/.codex/packages is the mount point of the ccc-codex-packages volume;
# owning it here makes Docker initialize a new volume as ccc:ccc.
RUN mkdir -p /home/ccc/.ccc/labs /home/ccc/.codex/packages /host-stage && \
    touch /host-stage/gitconfig && \
    chown -R ccc:ccc /home/ccc/.ccc /home/ccc/.codex /host-stage
USER ccc

# ============================================================
# LAYER 6: mise 설치 + 설정 (거의 안 바뀜)
# ============================================================
RUN curl https://mise.run | sh && \
    mkdir -p ~/.config/mise && \
    echo '[settings]' > ~/.config/mise/config.toml && \
    echo 'experimental = true' >> ~/.config/mise/config.toml && \
    echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc && \
    printf '# Reset MISE_NODE_VERSION so Claude Bash tool uses project node version.\n# MISE_NODE_VERSION=24 is set for OMC hooks (which run via sh -c, ignoring BASH_ENV).\nunset MISE_NODE_VERSION\neval "$(~/.local/bin/mise activate bash)"\n' > ~/.bashrc_hooks

# ============================================================
# LAYER 7: mise global tools (가끔 바뀜 - 버전 고정)
# ============================================================
RUN --mount=type=secret,id=github_token,uid=1000,mode=0444 \
    if [ -f /run/secrets/github_token ]; then export GITHUB_TOKEN=$(cat /run/secrets/github_token); fi && \
    ~/.local/bin/mise use -g node@24 && \
    ~/.local/bin/mise use -g maven@3 && \
    ~/.local/bin/mise use -g gradle@8 && \
    ~/.local/bin/mise use -g yarn@4 && \
    ~/.local/bin/mise use -g pnpm@9 && \
    ~/.local/bin/mise use -g uv@latest

# ============================================================
# LAYER 7.5: Device Lab MCP baked into image
# /opt/ccc/dist/*/server.mjs paths are referenced by src/mcp-forward.ts and
# spawned in-container via `mise exec node@24 -- node ...`. We bake bundled
# server and its embedded workspace runtime together. The Device Lab source
# path remains a thin launcher; the core package owns provider and Appium assets.
# ============================================================
USER root
RUN mkdir -p /opt/ccc/device-lab-mcp /opt/ccc/dist && chown -R ccc:ccc /opt/ccc
USER ccc
COPY --from=mcp-builder --chown=ccc:ccc /build/dist/device-lab-mcp /opt/ccc/dist/device-lab-mcp
COPY --from=mcp-builder --chown=ccc:ccc /build/dist/packages /opt/ccc/dist/packages
RUN cd /opt/ccc/dist/packages/device-lab/appium-runtime && ~/.local/bin/mise exec node@24 -- npm ci --omit=dev --no-audit --no-fund
RUN printf '%s\n' 'import "../dist/device-lab-mcp/server.mjs";' > /opt/ccc/device-lab-mcp/server.mjs

# ============================================================
# claude-code is installed at runtime. Its native install directory is kept in
# the mise volume and reached through a symlinked ~/.local/share/claude, so
# `claude update` inside the container works and survives container recreation.
# See ensureClaudeInContainer() in src/container-setup.ts
# ============================================================

# ============================================================
# Environment variables
# ============================================================
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
ENV PATH="/home/ccc/.local/bin:/home/ccc/.local/share/mise/shims:/home/ccc/.claude/local:$PATH"
ENV MISE_SHIMS_DIR="/home/ccc/.local/share/mise/shims"
ENV DISPLAY=":99"
ENV CHROME_PATH="/usr/bin/chromium"
ENV CHROMIUM_PATH="/usr/bin/chromium"
ENV CHROME_BIN="/usr/bin/chromium"
ENV LANG=en_US.UTF-8
ENV TZ=UTC

WORKDIR /project

# ============================================================
# Entrypoint: bounded iptables setup + ccc-proxy daemon launch.
# Runs as the Dockerfile USER (ccc) and elevates via NOPASSWD sudo for the
# iptables/daemon steps. Gated by CCC_PROXY_ENABLED=1 so native-Linux
# containers pay nothing. See scripts/ccc-entrypoint.sh for the protocol.
# CRLF strip handles Windows checkouts that flipped LF→CRLF.
# ============================================================
USER root
COPY --chmod=755 scripts/ccc-entrypoint.sh /usr/local/bin/ccc-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/ccc-entrypoint.sh
USER ccc

ENTRYPOINT ["/usr/local/bin/ccc-entrypoint.sh"]
CMD ["tail", "-f", "/dev/null"]
