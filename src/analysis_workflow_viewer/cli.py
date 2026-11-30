"""``analysis-workflow-viewer``: serve the viewer for the analysis repo it is started in."""

import argparse
from pathlib import Path

from analysis_workflow_viewer.repo import Repo
from analysis_workflow_viewer.server import serve


def main(argv: list[str] | None = None) -> None:
    """Start the viewer and serve until interrupted."""
    parser = argparse.ArgumentParser(prog="analysis-workflow-viewer", description=__doc__)
    parser.add_argument("repo", nargs="?", default=".", type=Path, help="any path in the analysis repo")
    parser.add_argument("--host", default="127.0.0.1", help="where to listen; the default is this machine only")
    parser.add_argument("--port", type=int, default=8765, help="the port; 0 picks a free one")
    args = parser.parse_args(argv)

    repo = Repo(args.repo)
    server = serve(repo, args.host, args.port)
    host, port = server.server_address[:2]
    print(f"Serving the lineage of {repo.roots[0].name} at http://{host}:{port}/")
    print("On a remote machine, forward this port (VS Code: Ports) and open the address there. Ctrl-C stops it.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
