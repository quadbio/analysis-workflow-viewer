"""``analysis-workflow-viewer``: serve the viewer for the analysis repo it is started in, and open it."""

import argparse
import webbrowser
from pathlib import Path

from analysis_workflow_viewer.repo import Repo
from analysis_workflow_viewer.server import serve


def main(argv: list[str] | None = None) -> None:
    """Start the viewer, open it in a browser and serve until interrupted.

    In a VS Code remote terminal, ``$BROWSER`` is VS Code's helper, which forwards the port and opens the page on
    the machine VS Code runs on; Python's `webbrowser` uses it.
    """
    parser = argparse.ArgumentParser(prog="analysis-workflow-viewer", description=__doc__)
    parser.add_argument("repo", nargs="?", default=".", type=Path, help="any path in the analysis repo")
    parser.add_argument("--host", default="127.0.0.1", help="where to listen; the default is this machine only")
    parser.add_argument("--port", type=int, default=8765, help="the port; 0 picks a free one")
    parser.add_argument("--no-open", action="store_true", help="do not open the page in a browser")
    args = parser.parse_args(argv)

    repo = Repo(args.repo)
    try:
        server = serve(repo, args.host, args.port)
    except OSError as err:
        parser.exit(1, f"Cannot listen on {args.host}:{args.port} ({err.strerror}): pass another --port.\n")
    host, port = server.server_address[:2]
    url = f"http://{host}:{port}/"
    print(f"Serving the lineage of {repo.roots[0].name} at {url}  (Ctrl-C stops it)")
    if not args.no_open and not webbrowser.open(url):
        print("No browser to open it in: forward the port and open the address yourself.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
