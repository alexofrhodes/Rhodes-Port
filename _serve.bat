@echo off & cd /d "%~dp0" & (where python >nul 2>&1 || (echo Python was not found on PATH. Install Python or add it to PATH, then run this again. & pause & exit /b 1)) & python -x "%~f0" & goto :eof
# The line above is the Windows part; Python skips it (-x) and runs the rest of this file.
# Serves this folder on the first free port from BASE up, so two sites never share a port
# (a shared port would mix up their service workers and saved settings).
import functools, http.server, os, socket, sys, webbrowser

NAME = "Rhodes Ferries"
BASE = 8083

# Publish (commit + push) from the site: only when this folder sits inside the manager checkout
# (../scripts/local_push_api.py). Elsewhere the server stays a plain static server.
try:
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
    import json, local_push_api
except Exception:
    local_push_api = None


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = False  # Python's default would let us silently share a busy port on Windows
    request_queue_size = 128  # default 5 refuses connections when the page loads many data files at once

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        socket.socket.bind(self.socket, self.server_address)
        self.server_address = self.socket.getsockname()
        self.server_name, self.server_port = self.server_address[0], self.server_address[1]


class Handler(http.server.SimpleHTTPRequestHandler):
    disable_nagle_algorithm = True  # no ~200 ms delayed-ACK stall per request on Windows
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".mjs": "text/javascript", ".webmanifest": "application/manifest+json",
                      ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".md": "text/markdown"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")  # always see your latest edits
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def _git_api(self, method):
        if not local_push_api or not self.path.startswith(("/api/git/", "/api/cleanup")):
            return False
        body = {}
        if method == "POST":
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            except ValueError:
                body = {}
        code, obj = local_push_api.handle(method, self.path, self.headers, body)
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return True

    def do_GET(self):
        if not self._git_api("GET"):
            super().do_GET()

    def do_POST(self):
        if not self._git_api("POST"):
            self.send_error(404)


root = os.path.dirname(os.path.abspath(__file__))
handler = functools.partial(Handler, directory=root)
for port in range(BASE, BASE + 50):
    try:
        httpd = Server(("127.0.0.1", port), handler)
        break
    except OSError:
        continue
else:
    input(f"No free port between {BASE} and {BASE + 49}. Press Enter to close.")
    sys.exit(1)

url = f"http://127.0.0.1:{port}/"
print(f"Serving {NAME} at {url}" + ("" if port == BASE else f"  (port {BASE} was busy)"))
print("Close this window or press Ctrl+C to stop.")
webbrowser.open(url)
try:
    httpd.serve_forever()
except KeyboardInterrupt:
    pass
