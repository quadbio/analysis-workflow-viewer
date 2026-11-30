"""A small local web server: the page and its libraries, and a JSON API over `Repo`.

GET /                       the page
GET /static/<file>          its script, style and vendored libraries
GET /api/repo               the repo's name and branch
GET /api/entries?path=      the files in a directory
GET /api/keys?path=         the keys of a store
GET /api/trace?path=&key=   the trace of a file, or of a store's key
GET /api/task?path=         a task's README header and opening sentence
GET /api/outputs?path=      everything a task produced: files in its output folders, store keys credited to it
GET /api/about?path=&key=   what a file or store is, or what each of the given keys is: kind, shape, size
"""

import json
import mimetypes
from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from urllib.parse import parse_qs, urlparse

from analysis_workflow_viewer.repo import Repo

STATIC = files("analysis_workflow_viewer") / "static"


class Handler(BaseHTTPRequestHandler):
    """Answers the page's requests; anything that would change the repo has no route."""

    def __init__(self, *args, repo: Repo, **kwargs):
        self.repo = repo
        super().__init__(*args, **kwargs)

    def log_message(self, format, *args):
        """Stay quiet: the terminal shows where to open the page, not every request."""

    def send(self, status: HTTPStatus, body: bytes, content_type: str) -> None:
        """Send a response with no caching: every request reads the repo afresh."""
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, value, status: HTTPStatus = HTTPStatus.OK) -> None:
        """Send ``value`` as JSON."""
        self.send(status, json.dumps(value).encode(), "application/json")

    def do_GET(self):
        """Route a request."""
        url = urlparse(self.path)
        given = parse_qs(url.query)
        query = {name: values[0] for name, values in given.items()}
        api = {
            "/api/repo": self.repo.info,
            "/api/entries": lambda: self.repo.entries(query.get("path", "")),
            "/api/keys": lambda: self.repo.store_keys(query["path"]),
            "/api/trace": lambda: self.repo.trace(query["path"], query.get("key")),
            "/api/task": lambda: self.repo.task(query["path"]),
            "/api/about": lambda: self.repo.about(query["path"], given.get("key")),
            "/api/outputs": lambda: self.repo.outputs(query["path"]),
        }
        if url.path in api:
            try:
                self.send_json(api[url.path]())
            except (KeyError, ValueError, FileNotFoundError, NotADirectoryError) as err:
                self.send_json({"error": str(err)}, HTTPStatus.BAD_REQUEST)
            return
        name = "index.html" if url.path == "/" else url.path.removeprefix("/static/")
        resource = STATIC.joinpath(*name.split("/"))
        if url.path != "/" and (not url.path.startswith("/static/") or ".." in name.split("/")):
            resource = None
        if resource is None or not resource.is_file():
            self.send(HTTPStatus.NOT_FOUND, b"Not found", "text/plain")
            return
        content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
        self.send(HTTPStatus.OK, resource.read_bytes(), content_type)


def serve(repo: Repo, host: str = "127.0.0.1", port: int = 0) -> ThreadingHTTPServer:
    """A server for ``repo``, bound but not yet serving; port 0 picks a free one."""
    return ThreadingHTTPServer((host, port), partial(Handler, repo=repo))
