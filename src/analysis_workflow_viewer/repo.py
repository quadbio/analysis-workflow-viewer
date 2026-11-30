"""What the viewer shows of an analysis repo: its files, the keys of its stores, traces and task READMEs.

Everything is read from disk when asked for, so the view follows the analysis as it moves on; nothing is written.
Files are listed from the main checkout, where shared data and the untracked outputs of tasks are, together with
the checkout the viewer was started in, whose tasks may be on a branch that is not merged yet.
"""

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from analysis_workflow.paths import NON_TASK_DIRS, checkout, main_checkout, task_field, task_id
from analysis_workflow.provenance import keys, records
from analysis_workflow.trace import owner, trace

#: Suffixes of files and directories that may hold the keys of an AnnData or SpatialData object.
STORE_SUFFIXES = (".zarr", ".h5ad")
#: How many entries of one directory are listed; the rest are counted.
MAX_ENTRIES = 2000
#: README lines that are not its opening sentence: the header fields and the guidance comments.
HEADER = re.compile(r"^(\*\*[^*]+:\*\*|<!--|#)")


@dataclass
class Repo:
    """An analysis repo, seen from ``start``: any path in one of its checkouts."""

    start: Path
    roots: list[Path] = field(init=False)

    def __post_init__(self):
        self.start = Path(self.start).resolve()
        self.roots = list(dict.fromkeys([main_checkout(self.start), checkout(self.start)]))

    def info(self) -> dict:
        """The repo's name, from its main checkout; the branch of the checkout the viewer was started in."""
        here = self.roots[-1]
        branch = subprocess.run(
            ["git", "-C", str(here), "branch", "--show-current"], capture_output=True, text=True
        ).stdout.strip()
        return {"name": self.roots[0].name, "branch": branch or None, "worktree": here != self.roots[0]}

    def _rel(self, rel: str) -> Path:
        """``rel`` as a path inside the repo; ValueError if it would leave it."""
        path = Path(rel or ".")
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"{rel!r} is not a path inside the repo.")
        return path

    def on_disk(self, rel: Path) -> Path:
        """Where ``rel`` is: in the first checkout that has it, else where the main checkout would have it."""
        return next((root / rel for root in self.roots if (root / rel).exists()), self.roots[0] / rel)

    def traceable(self, rel: Path) -> bool:
        """Whether a file belongs to a task, which its trace starts from."""
        task = owner(rel)
        return task is not None and any((root / task / "README.md").exists() for root in self.roots)

    def entries(self, rel: str = "") -> list[dict]:
        """The files and directories in the directory ``rel``, from every checkout; directories first.

        Each entry has its ``name``, its ``path`` in the repo, whether it is a ``dir``, whether it may hold the
        keys of a ``store``, and whether it is ``traceable``. Past MAX_ENTRIES, one last entry counts the rest.
        """
        rel_path = self._rel(rel)
        found: dict[str, Path] = {}
        for root in self.roots:
            directory = root / rel_path
            if directory.is_dir() and not directory.name.endswith(STORE_SUFFIXES):
                for child in directory.iterdir():
                    if not child.name.startswith(".") and child.name not in NON_TASK_DIRS:
                        found.setdefault(child.name, child)
        listed = []
        for name, child in sorted(found.items(), key=lambda item: (not item[1].is_dir(), item[0].lower())):
            child_rel = rel_path / name
            store = name.endswith(STORE_SUFFIXES)
            listed.append(
                {
                    "name": name,
                    "path": child_rel.as_posix(),
                    "dir": child.is_dir() and not store,
                    "store": store,
                    "traceable": self.traceable(child_rel),
                }
            )
        if len(listed) > MAX_ENTRIES:
            listed = [*listed[:MAX_ENTRIES], {"name": f"… {len(listed) - MAX_ENTRIES} more", "more": True}]
        return listed

    def store_keys(self, rel: str) -> list[dict]:
        """The keys of the store ``rel``, each with whether a record names the task that wrote it."""
        path = self.on_disk(self._rel(rel))
        covered = {k for record in records(path) for k in record["keys"]}
        return [{"key": key, "traceable": key in covered} for key in sorted(keys(path))]

    def trace(self, rel: str, key: str | None = None) -> dict:
        """The trace of the file ``rel``, or of the key ``key`` of the store ``rel``, as `analysis_workflow` gives it."""
        found = trace(self.on_disk(self._rel(rel)), key or None, start=self.start)
        return {"target": found.target, "tasks": found.tasks, "edges": found.edges, "undeclared": found.undeclared}

    def task(self, rel: str) -> dict:
        """A task's id, author, date and opening sentence, from its README."""
        directory = self.on_disk(self._rel(rel))
        readme = directory / "README.md"
        if not readme.is_file():
            raise ValueError(f"{rel} is no task directory: it has no README.md.")
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", readme.read_text())]
        summary = next((p for p in paragraphs if p and not HEADER.match(p)), "")
        return {
            "path": rel,
            "id": task_id(directory),
            "author": task_field(directory, "Author"),
            "date": task_field(directory, "Date"),
            "summary": " ".join(summary.split()),
        }
