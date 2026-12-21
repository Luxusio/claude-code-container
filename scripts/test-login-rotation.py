"""Isolated native CLI contract test. Supply Linux binaries for the image architecture.
Tested versions: Claude Code 2.1.353 and Codex 0.167.0.

    docker run -i --rm --network none --cap-drop ALL --security-opt no-new-privileges \
      --add-host platform.claude.com:127.0.0.1 --add-host console.anthropic.com:127.0.0.1 \
      --add-host api.anthropic.com:127.0.0.1 --add-host claude.ai:127.0.0.1 \
      --add-host api.claude.ai:127.0.0.1 --add-host auth.openai.com:127.0.0.1 \
      --add-host chatgpt.com:127.0.0.1 --add-host api.openai.com:127.0.0.1 \
      -v "$CLAUDE_LINUX:/tmp/claude:ro" -v "$CODEX_LINUX:/tmp/codex:ro" \
      --entrypoint timeout ccc:latest 60 python3 - < scripts/test-login-rotation.py
"""

import base64
import datetime
import http.server
import json
import os
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from pathlib import Path

names = [
    "platform.claude.com",
    "console.anthropic.com",
    "api.anthropic.com",
    "claude.ai",
    "api.claude.ai",
    "auth.openai.com",
    "chatgpt.com",
    "api.openai.com",
]
if not __debug__ or not all(socket.gethostbyname(name) == "127.0.0.1" for name in names):
    raise SystemExit("Run with assertions enabled in the isolated test container")
os.umask(0o077)
root = tempfile.TemporaryDirectory()
os.chdir(root.name)


def openssl(*args):
    subprocess.run(["openssl", *args], check=True, stderr=subprocess.DEVNULL)


openssl(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "mock.key",
    "-out",
    "mock.pem",
    "-days",
    "1",
    "-subj",
    "/CN=mock",
)
openssl(
    "req",
    "-new",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.csr",
    "-subj",
    "/CN=chatgpt.com",
)
Path("ext").write_text("subjectAltName=" + ",".join("DNS:" + n for n in names))
openssl(
    "x509",
    "-req",
    "-in",
    "leaf.csr",
    "-CA",
    "mock.pem",
    "-CAkey",
    "mock.key",
    "-CAcreateserial",
    "-extfile",
    "ext",
    "-days",
    "1",
    "-out",
    "leaf.pem",
)
p = Path(root.name) / "guest"
host = Path(root.name) / "host"
p.mkdir()
host.mkdir()
e = {
    "HOME": str(p),
    "PATH": "/tmp:" + os.environ["PATH"],
    "CLAUDE_CONFIG_DIR": str(p),
    "CODEX_HOME": str(p),
    "CI": "true",
    "DISABLE_AUTOUPDATER": "1",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    "NODE_EXTRA_CA_CERTS": str(Path("mock.pem").resolve()),
    "CODEX_CA_CERTIFICATE": str(Path("mock.pem").resolve()),
    "SSL_CERT_FILE": str(Path("mock.pem").resolve()),
    "CODEX_REFRESH_TOKEN_URL_OVERRIDE": "http://127.0.0.1:18788/token",
}


def jwt(u, lifetime=3600):
    return (
        "synthetic."
        + base64.urlsafe_b64encode(
            json.dumps(
                {
                    "email": "A@example.invalid",
                    "exp": int(time.time()) + lifetime,
                    "sub": "A",
                    "jti": u,
                    "https://api.openai.com/auth": {
                        "chatgpt_account_id": "A",
                        "chatgpt_plan_type": "plus",
                        "chatgpt_user_id": "A",
                    },
                }
            ).encode()
        )
        .decode()
        .strip("=")
        + ".synthetic"
    )


def files(u):
    (p / ".credentials.json").write_text(
        json.dumps(
            {
                "claudeAiOauth": {
                    "accessToken": u,
                    "expiresAt": int(time.time() * 1000) + 3600000,
                    "scopes": ["user:inference", "user:profile"],
                    "subscriptionType": "max",
                }
            }
        )
    )
    (p / "auth.json").write_text(
        json.dumps(
            {
                "auth_mode": "chatgpt",
                "tokens": {
                    "account_id": "A",
                    "id_token": jwt(u),
                    "access_token": jwt(u),
                    "refresh_token": "",
                },
                "last_refresh": datetime.datetime.now(datetime.UTC).isoformat(),
            }
        )
    )


(p / "config.toml").write_text(
    "chatgpt_base_url='http://127.0.0.1:18788/backend-api/'\ncli_auth_credentials_store='file'\n"
)
expired = False
seen = {"codex": [], "claude": []}
refreshes = []


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        a = self.headers.get("Authorization", "")[7:]
        if a.startswith("synthetic."):
            a = json.loads(base64.urlsafe_b64decode(a.split(".")[1] + "=="))["jti"]

        status = 200
        if expired and a == "first" and ("responses" in self.path or "messages" in self.path):
            status = 401
            data = {"type": "error", "error": {"type": "authentication_error", "message": "expired"}}
        elif "accounts/check" in self.path:
            data = {
                "accounts": [
                    {
                        "id": "A",
                        "workspace_backend_origin": "https://chatgpt.com",
                        "account_routing_override": "NO_CONSTRAINT",
                    }
                ]
            }
        elif self.headers.get("Upgrade"):
            status = 426
            data = {}
        elif "/responses" in self.path:
            seen["codex"].append(a)
            items = [
                {"type": "response.created", "response": {"id": "resp_1"}},
                {
                    "type": "response.output_item.done",
                    "item": {
                        "type": "message",
                        "id": "m",
                        "role": "assistant",
                        "content": [{"type": "output_text", "text": "OK"}],
                    },
                },
                {"type": "response.completed", "response": {"id": "resp_1"}},
            ]
            data = "".join("event: " + i["type"] + "\ndata: " + json.dumps(i) + "\n\n" for i in items)
        elif "/usage" in self.path:
            data = {"plan_type": "plus"}
        elif "/profile" in self.path:
            data = {
                "account": {"uuid": "test", "email": "test@example.invalid"},
                "organization": {"uuid": "org", "organization_type": "claude_max"},
            }
        elif "/token" in self.path:
            tool = "codex" if self.path == "/token" else "claude"
            refreshes.append(tool)
            assert ("mock-" + tool).encode() in self.body
            data = {
                "access_token": jwt("second") if tool == "codex" else "second",
                "id_token": jwt("second"),
                "refresh_token": "next",
                "expires_in": 3600,
                "token_type": "Bearer",
                "scope": "user:inference user:profile",
            }
        elif "/v1/messages" in self.path:
            seen["claude"].append(a)
            usage = {"input_tokens": 5, "output_tokens": 1}
            items = [
                {
                    "type": "message_start",
                    "message": {
                        "id": "msg_1",
                        "type": "message",
                        "role": "assistant",
                        "model": "claude-sonnet-4-6",
                        "content": [],
                        "usage": usage,
                    },
                },
                {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
                {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "OK"}},
                {"type": "content_block_stop", "index": 0},
                {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": usage},
                {"type": "message_stop"},
            ]
            data = "".join("event: " + i["type"] + "\ndata: " + json.dumps(i) + "\n\n" for i in items)
        else:
            status = 400
            data = {}
        self.send_response(status)
        self.send_header(
            "Content-Length", str(len((data if isinstance(data, str) else json.dumps(data)).encode()))
        )
        self.send_header("Content-Type", "text/event-stream" if isinstance(data, str) else "application/json")
        self.end_headers()
        self.wfile.write((data if isinstance(data, str) else json.dumps(data)).encode())

    def do_POST(self):
        self.body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.do_GET()


for port in (443, 18788):
    s = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    if port == 443:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain("leaf.pem", "leaf.key")
        s.socket = ctx.wrap_socket(s.socket, server_side=True)
    threading.Thread(target=s.serve_forever, daemon=True).start()


def send(x, obj):
    x.stdin.write(json.dumps(obj) + "\n")
    x.stdin.flush()


def receive(x, key, expected):
    for line in x.stdout:
        j = json.loads(line)
        if j.get(key) == expected:
            assert "error" not in j
            return j
    raise RuntimeError("CLI closed unexpectedly")


def rpc(x, num, method, **params):
    send(x, {"id": num, "method": method, "params": params})
    return receive(x, "id", num)["result"]


def start(args, env=e):
    return subprocess.Popen(
        args.split(),
        env=env,
        text=True,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )


def codex(env):
    x = start("codex app-server --listen stdio://", env)
    rpc(x, 1, "initialize", clientInfo={"name": "ccc_auth_check", "title": "CCC", "version": "1.0.0"})
    send(x, {"method": "initialized", "params": {}})
    return x


def rotate():
    global expired
    expired = True
    env = dict(e, HOME=str(host), CODEX_HOME=str(host), CLAUDE_CONFIG_DIR=str(host))
    (host / "config.toml").write_text((p / "config.toml").read_text())
    cl = json.loads((p / ".credentials.json").read_text())
    cl["claudeAiOauth"].update(expiresAt=100, refreshToken="mock-claude")
    cd = json.loads((p / "auth.json").read_text())
    cd["tokens"].update(access_token=jwt("first", -100), refresh_token="mock-codex")
    (host / ".credentials.json").write_text(json.dumps(cl))
    (host / "auth.json").write_text(json.dumps(cd))
    subprocess.run(["claude", "auth", "status"], env=env, stdout=subprocess.DEVNULL, check=True)
    with codex(env) as x:
        # Explicit refresh would rotate twice as app-server refreshes expired credentials on startup.
        rpc(x, 2, "account/read", refreshToken=False)
        x.terminate()
    print("Refresh calls", refreshes)
    assert sorted(refreshes) == ["claude", "codex"]
    cl = json.loads((host / ".credentials.json").read_text())
    cd = json.loads((host / "auth.json").read_text())
    assert cl["claudeAiOauth"].pop("refreshToken") == "next"
    assert cd["tokens"]["refresh_token"] == "next"
    cd["tokens"]["refresh_token"] = ""
    for file, doc in [(".credentials.json", cl), ("auth.json", cd)]:
        temp = p / "new"
        temp.write_text(json.dumps(doc))
        temp.replace(p / file)
    time.sleep(2)


files("first")
with (
    codex(e) as c,
    start(
        "claude -p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --no-session-persistence"
    ) as a,
):
    try:
        tid = rpc(c, 2, "thread/start", ephemeral=True, model="gpt-5.4", cwd=str(p))["thread"]["id"]
        for i in (3, 4):
            if i == 4:
                rotate()
            turn = rpc(c, i, "turn/start", threadId=tid, input=[{"type": "text", "text": "hello"}])["turn"]
            done = receive(c, "method", "turn/completed")["params"]["turn"]
            print("Codex", c.pid, done["status"])
            assert done["id"] == turn["id"] and done["status"] == "completed"
            send(a, {"type": "user", "message": {"role": "user", "content": "hello " + str(i)}})
            answer = receive(a, "type", "result")
            print("Claude", a.pid, answer["subtype"])
            assert answer["result"] == "OK" and not answer["is_error"]
        for values in seen.values():
            assert values == ["first", "second"]
        print("PASS same processes, both second turns authenticated with new access tokens")
    finally:
        c.terminate()
        a.terminate()
