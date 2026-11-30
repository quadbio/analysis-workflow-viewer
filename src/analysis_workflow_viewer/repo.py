"""What the viewer shows of an analysis repo: its files, the keys of its stores, traces and task READMEs.

Everything is read from disk when asked for, so the view follows the analysis as it moves on; nothing is written.
Files are listed from the main checkout, where shared data and the untracked outputs of tasks are, together with
the checkout the viewer was started in, whose tasks may be on a branch that is not merged yet.

What can be traced is what a task produced: a file in one of its output directories, or a key of a store that a
record credits to a task. A task's README, ``inputs.yaml``, code and logs are not.
"""

import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from analysis_workflow.paths import (
    NON_TASK_DIRS,
    TRACKED_TASK_DIRS,
    UNTRACKED_TASK_DIRS,
    checkout,
    main_checkout,
    task_field,
    task_id,
)
from analysis_workflow.provenance import keys, records
from analysis_workflow.trace import ROOT_SOURCE_DIR, SOURCE_DIRS, owner, trace

from analysis_workflow_viewer.about import describe_keys, describe_path

#: Suffixes of files and directories that may hold the keys of an AnnData or SpatialData object.
STORE_SUFFIXES = (".zarr", ".h5ad")
#: The directories of a task that hold what it produced; its logs record a run, not data.
PRODUCT_DIRS = frozenset({*TRACKED_TASK_DIRS, *UNTRACKED_TASK_DIRS}) - {"logs"}
#: How many entries of one directory are listed; the rest are counted.
MAX_ENTRIES = 2000
#: How many entries a directory's search for something traceable looks at before it gives up and says yes.
MAX_SEARCH = 5000
#: README lines that are not its opening sentence: the header fields and the guidance comments.
HEADER = re.compile(r"^(\*\*[^*]+:\*\*|<!--|#)")
#: A GitHub remote, over https or ssh.
GITHUB = re.compile(r"github\.com[:/](?P<repo>[^/]+/[^/]+?)(?:\.git)?/?$")


def _hidden(name: str) -> bool:
    return name.startswith(".") or name in NON_TASK_DIRS


@dataclass
class Repo:
    """An analysis repo, seen from ``start``: any path in one of its checkouts."""

    start: Path
    roots: list[Path] = field(init=False)

    def __post_init__(self):
        self.start = Path(self.start).resolve()
        self.roots = list(dict.fromkeys([main_checkout(self.start), checkout(self.start)]))

    def _git(self, *args: str, where: Path) -> str:
        return subprocess.run(["git", "-C", str(where), *args], capture_output=True, text=True).stdout.strip()

    def info(self) -> dict:
        """The repo's name, from its main checkout; the branch it is viewed on; its GitHub page, if it has one."""
        here = self.roots[-1]
        found = GITHUB.search(self._git("remote", "get-url", "origin", where=self.roots[0]))
        return {
            "name": self.roots[0].name,
            "branch": self._git("branch", "--show-current", where=here) or None,
            "worktree": here != self.roots[0],
            "github": found and f"https://github.com/{found['repo']}",
        }

    def _rel(self, rel: str) -> Path:
        """``rel`` as a path inside the repo; ValueError if it would leave it."""
        path = Path(rel or ".")
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"{rel!r} is not a path inside the repo.")
        return path

    def on_disk(self, rel: Path) -> Path:
        """Where ``rel`` is: in the first checkout that has it, else where the main checkout would have it."""
        return next((root / rel for root in self.roots if (root / rel).exists()), self.roots[0] / rel)

    def _children(self, rel: Path) -> dict[str, Path]:
        """The visible entries of the directory ``rel``, from every checkout, by name."""
        found: dict[str, Path] = {}
        for root in self.roots:
            directory = root / rel
            if directory.is_dir() and not directory.name.endswith(STORE_SUFFIXES):
                for child in directory.iterdir():
                    if not _hidden(child.name):
                        found.setdefault(child.name, child)
        return found

    def traceable(self, rel: Path) -> bool:
        """Whether ``rel`` is something a task produced: an entry in one of its output directories."""
        task = owner(rel)
        if task is None or not any((root / task / "README.md").exists() for root in self.roots):
            return False
        inside = rel.relative_to(task).parts
        return len(inside) > 1 and inside[0] in PRODUCT_DIRS

    def _recorded(self, rel: Path) -> bool:
        """Whether a record credits any key of the store ``rel`` to a task."""
        return bool(records(self.on_disk(rel)))

    @staticmethod
    def _source(rel: Path) -> bool:
        """Whether ``rel`` holds data from outside the repo, which no task made."""
        return rel.parts[:1] == (ROOT_SOURCE_DIR,) or (
            rel.parts[:1] == ("data",) and bool(SOURCE_DIRS & {*rel.parts[2:3]})
        )

    def holds_traceable(self, rel: Path) -> bool:
        """Whether the directory ``rel`` holds anything traceable, at any depth.

        Data from outside the repo is not searched. Past MAX_SEARCH entries the answer is yes: too large to tell.
        """
        stack, seen = [rel], 0
        while stack:
            current = stack.pop()
            for name, child in self._children(current).items():
                seen += 1
                child_rel = current / name
                if self.traceable(child_rel):
                    return True
                if name.endswith(STORE_SUFFIXES):
                    if self._recorded(child_rel):
                        return True
                elif child.is_dir() and not self._source(child_rel):
                    stack.append(child_rel)
                if seen > MAX_SEARCH:
                    return True
        return False

    def entries(self, rel: str = "") -> list[dict]:
        """The files and directories in the directory ``rel``, from every checkout; directories first.

        Each entry has its ``name``, its ``path`` in the repo, whether it is a ``dir``, whether it may hold the
        keys of a ``store``, whether it is ``traceable`` itself, and whether it is or ``holds`` anything
        traceable. Past MAX_ENTRIES, one last entry counts the rest.
        """
        rel_path = self._rel(rel)
        listed = []
        for name, child in sorted(self._children(rel_path).items(), key=lambda i: (not i[1].is_dir(), i[0].lower())):
            child_rel = rel_path / name
            store = name.endswith(STORE_SUFFIXES)
            directory = child.is_dir() and not store
            traceable = self.traceable(child_rel)
            if store:
                holds = traceable or self._recorded(child_rel)
            elif directory:
                holds = traceable or (not self._source(child_rel) and self.holds_traceable(child_rel))
            else:
                holds = traceable
            listed.append(
                {
                    "name": name,
                    "path": child_rel.as_posix(),
                    "dir": directory,
                    "store": store,
                    "traceable": traceable,
                    "holds": holds,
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

    def about(self, rel: str, keys: list[str] | None = None) -> dict | list[dict]:
        """What ``rel`` is, from its metadata; or, given ``keys`` of the store ``rel``, what each of them is."""
        path = self.on_disk(self._rel(rel))
        if not path.exists():
            raise ValueError(f"{rel} is not there.")
        return describe_keys(path, keys) if keys else describe_path(path)

    def place(self, path: str) -> str:
        """Where an input from outside lives, in a few words: a dataset's raw data, another repo, the home directory."""
        p = Path(path).expanduser()
        if not p.is_absolute():
            parts = p.parts
            if parts[:1] == ("data",) and len(parts) > 2:
                return f"this repo · {parts[1]} · {parts[2]}"
            return f"this repo · {parts[0]}"
        for parent in p.parents:
            if (parent / ".git").exists() and not Path.home().is_relative_to(parent):
                return f"repo {parent.name}"
        return "home directory" if p.is_relative_to(Path.home()) else "elsewhere"

    def trace(self, rel: str, key: str | None = None) -> dict:
        """The trace of the file ``rel``, or of the key ``key`` of the store ``rel``, as `analysis_workflow` gives it.

        Each input a task read that no task made also says where it lives (``place``).
        """
        found = trace(self.on_disk(self._rel(rel)), key or None, start=self.start)
        for node in found.tasks.values():
            for entry in node["consumed"]:
                entry["place"] = self.place(entry["path"])
        return {"target": found.target, "tasks": found.tasks, "edges": found.edges, "undeclared": found.undeclared}

    def stores(self) -> list[Path]:
        """The zarr stores under ``data/`` that tasks can write to: not the data from outside the repo."""
        found, stack = [], [Path("data")]
        while stack:
            current = stack.pop()
            for name, child in self._children(current).items():
                child_rel = current / name
                if name.endswith(".zarr"):
                    found.append(child_rel)
                elif child.is_dir() and not self._source(child_rel):
                    stack.append(child_rel)
        return sorted(found)

    def outputs(self, rel: str) -> list[dict]:
        """Everything the task ``rel`` produced: the files in its output folders, and the store keys credited to it.

        Each entry is an artifact, ``{"path": ...}`` with the ``"keys"`` of a store, and its ``group``: the output
        folder, or "shared stores".
        """
        task = self._rel(rel)
        if not any((root / task / "README.md").is_file() for root in self.roots):
            raise ValueError(f"{rel} is no task directory: it has no README.md.")
        identity = task_id(self.on_disk(task))
        found = []
        for folder in sorted(PRODUCT_DIRS):
            stack = [task / folder]
            while stack and len(found) < MAX_ENTRIES:
                current = stack.pop()
                for name, child in sorted(self._children(current).items()):
                    if child.is_dir() and not name.endswith(STORE_SUFFIXES):
                        stack.append(current / name)
                    else:
                        found.append({"path": (current / name).as_posix(), "group": f"{folder}/"})
        for store in self.stores():
            keys = sorted(
                k for record in records(self.on_disk(store)) if record["task"] == identity for k in record["keys"]
            )
            if keys:
                found.append({"path": store.as_posix(), "keys": keys, "group": "shared stores"})
        return found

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
