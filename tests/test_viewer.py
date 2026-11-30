import json
import subprocess
import threading
import urllib.error
import urllib.request

import anndata as ad
import numpy as np
import pandas as pd
import pytest
import yaml
import zarr
from analysis_workflow import commit_adata, writes

from analysis_workflow_viewer import Repo, serve

STORE = "data/ds/processed/working/a.zarr"
RAW = "data/ds/raw/counts.h5ad"
LABELS = "analysis/ds/topic/agent_annot_v1/outputs/labels.parquet"
FIGURE = "analysis/ds/topic/human_fig_v1/figures/fig.pdf"


def git(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=cwd, check=True, capture_output=True
    )


@pytest.fixture
def project(tmp_path):
    """A synthetic analysis repo: one task builds a store, one adds a key and a file, one makes a figure."""
    main = tmp_path / "proj"
    topic = main / "analysis" / "ds" / "topic"
    tasks = {}
    for number, name in enumerate(["agent_build_v1", "agent_annot_v1", "human_fig_v1"], start=1):
        tasks[name] = topic / name
        tasks[name].mkdir(parents=True)
        (tasks[name] / "README.md").write_text(
            f"# {name}\n\n**Date:** 2026-01-0{number}\n**Author:** A. Person\n**Id:** {number:08x}\n\n"
            f"<!-- guidance -->\n\nWhat {name} set out to answer,\nover two lines.\n\n## Deliverables\n\nNone.\n"
        )
    (main / RAW).parent.mkdir(parents=True)
    (main / RAW).write_text("raw")
    git("init", "-b", "main", cwd=main)
    git("add", ".", cwd=main)
    git("commit", "-m", "init", cwd=main)

    store = main / STORE
    store.parent.mkdir(parents=True)
    adata = ad.AnnData(np.ones((6, 2), dtype="float32"), obs=pd.DataFrame({"a": range(6)}, index=list("abcdef")))
    with writes(store, task=tasks["agent_build_v1"]):
        adata.write_zarr(store, consolidate_metadata=False)
    adata.obs["annot"] = "x"
    with writes(store, task=tasks["agent_annot_v1"]):
        commit_adata(adata, store, keys={"obs": ["annot"]}, yes=True)
    (main / LABELS).parent.mkdir(parents=True)
    (main / LABELS).write_text("labels")
    (main / FIGURE).parent.mkdir(parents=True)
    (main / FIGURE).write_text("figure")

    declare = {
        "agent_build_v1": [{"path": RAW}],
        "agent_annot_v1": [{"path": STORE, "keys": ["X", "obs/a"]}],
        "human_fig_v1": [{"path": STORE, "keys": ["obs/annot"]}, {"path": LABELS}],
    }
    for name, inputs in declare.items():
        (tasks[name] / "inputs.yaml").write_text(yaml.safe_dump(inputs))
    return main


def by_name(entries):
    return {entry["name"]: entry for entry in entries}


def test_the_explorer_marks_what_a_task_made(project):
    """What a task produced is traceable, its README and inputs are not; a folder is greyed when it holds none."""
    repo = Repo(project)
    top = by_name(repo.entries())
    assert top["analysis"]["holds"] and top["data"]["holds"] and ".git" not in top
    outputs = by_name(repo.entries("analysis/ds/topic/agent_annot_v1/outputs"))
    assert outputs["labels.parquet"]["traceable"]
    annot = by_name(repo.entries("analysis/ds/topic/agent_annot_v1"))
    assert not annot["README.md"]["traceable"] and not annot["inputs.yaml"]["traceable"]
    assert annot["outputs"]["holds"] and not annot["outputs"]["traceable"]
    topic = by_name(repo.entries("analysis/ds/topic"))
    assert not topic["agent_build_v1"]["holds"]  # it made a store's keys, but no file
    assert topic["human_fig_v1"]["holds"]
    ds = by_name(repo.entries("data/ds"))
    assert not ds["raw"]["holds"] and ds["processed"]["holds"]  # raw data is never searched
    raw = by_name(repo.entries("data/ds/raw"))
    assert not raw["counts.h5ad"]["traceable"] and raw["counts.h5ad"]["store"]
    working = by_name(repo.entries("data/ds/processed/working"))
    assert working["a.zarr"] == {
        "name": "a.zarr",
        "path": STORE,
        "dir": False,
        "store": True,
        "traceable": False,
        "holds": True,
    }


def test_a_store_lists_its_keys_and_which_have_a_record(project):
    ad.io.write_elem(zarr.open_group(str(project / STORE), mode="a")["obsm"], "X_stray", np.zeros((6, 2)))
    keys = {k["key"]: k["traceable"] for k in Repo(project).store_keys(STORE)}
    assert keys == {"X": True, "obs/a": True, "obs/annot": True, "obsm/X_stray": False}


def test_a_trace_is_the_graph_of_tasks(project):
    found = Repo(project).trace(FIGURE)
    assert found["target"]["task"].endswith("human_fig_v1")
    pairs = {(e["source"].rsplit("/", 1)[1], e["target"].rsplit("/", 1)[1]) for e in found["edges"]}
    assert pairs == {("agent_annot_v1", "human_fig_v1"), ("agent_build_v1", "agent_annot_v1")}
    annot_to_fig = next(e for e in found["edges"] if e["target"].endswith("human_fig_v1"))
    assert annot_to_fig["artifacts"] == [{"path": LABELS}, {"path": STORE, "keys": ["obs/annot"]}]
    build = found["tasks"]["analysis/ds/topic/agent_build_v1"]
    assert build["consumed"] == [{"path": RAW, "status": "source", "place": "this repo · ds · raw"}]


def test_a_task_lists_all_it_produced(project):
    repo = Repo(project)
    annot = repo.outputs("analysis/ds/topic/agent_annot_v1")
    assert annot == [
        {"path": LABELS, "group": "outputs/"},
        {"path": STORE, "keys": ["obs/annot"], "group": "shared stores"},
    ]
    build = repo.outputs("analysis/ds/topic/agent_build_v1")
    assert build == [{"path": STORE, "keys": ["X", "obs/a"], "group": "shared stores"}]
    with pytest.raises(ValueError, match="no task directory"):
        repo.outputs("analysis/ds")


def test_an_input_from_outside_says_where_it_lives(project, tmp_path, monkeypatch):
    repo = Repo(project)
    other = tmp_path / "other_repo"
    (other / ".git").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    assert repo.place("resources/conventions.yaml") == "this repo · resources"
    assert repo.place(str(other / "data" / "atlas.h5ad")) == "repo other_repo"
    assert repo.place("~/models/net.pt") == "home directory"
    assert repo.place("/opt/reference/genome.fa") == "elsewhere"


def test_a_task_shows_its_opening_sentence(project):
    task = Repo(project).task("analysis/ds/topic/agent_build_v1")
    assert task == {
        "path": "analysis/ds/topic/agent_build_v1",
        "id": "00000001",
        "author": "A. Person",
        "date": "2026-01-01",
        "summary": "What agent_build_v1 set out to answer, over two lines.",
    }


def test_an_artifact_is_described_from_its_metadata(project):
    repo = Repo(project)
    labels = repo.about(LABELS)
    assert labels["kind"] == "file" and labels["bytes"] == len("labels")
    assert repo.about(STORE) | {"modified": None} == {"kind": "AnnData object", "shape": [6, 2], "modified": None}
    x, annot = repo.about(STORE, ["X", "obs/annot"])
    assert x == {"key": "X", "kind": "dense array", "shape": [6, 2], "dtype": "float32"}
    assert annot["key"] == "obs/annot" and annot["shape"] == [6]
    assert repo.about(STORE, ["obsm/none"]) == [{"key": "obsm/none", "kind": "not in the store"}]
    with pytest.raises(ValueError, match="not there"):
        repo.about("analysis/missing.csv")


def test_the_repo_is_named(project):
    assert Repo(project).info() == {"name": "proj", "branch": "main", "worktree": False, "github": None}
    git("remote", "add", "origin", "git@github.com:someone/proj.git", cwd=project)
    assert Repo(project).info()["github"] == "https://github.com/someone/proj"


def test_no_path_leaves_the_repo(project):
    with pytest.raises(ValueError, match="not a path inside the repo"):
        Repo(project).entries("../")
    with pytest.raises(ValueError, match="not a path inside the repo"):
        Repo(project).trace("/etc/passwd")


@pytest.fixture
def url(project):
    server = serve(Repo(project))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def get(url):
    try:
        with urllib.request.urlopen(url) as response:
            return response.status, response.headers["Content-Type"], response.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers["Content-Type"], err.read()


def test_the_server(url):
    status, kind, body = get(f"{url}/")
    assert status == 200 and kind == "text/html" and b"cytoscape.min.js" in body
    for name in ("app.js", "style.css", "vendor/cytoscape.min.js", "vendor/dagre.min.js", "vendor/cytoscape-dagre.js"):
        assert get(f"{url}/static/{name}")[0] == 200
    assert get(f"{url}/static/../repo.py")[0] == 404

    assert json.loads(get(f"{url}/api/repo")[2])["name"] == "proj"
    keys = json.loads(get(f"{url}/api/about?path={STORE}&key=X&key=obs/a")[2])
    assert [k["key"] for k in keys] == ["X", "obs/a"]
    status, kind, body = get(f"{url}/api/trace?path={STORE}&key=obs/annot")
    assert status == 200 and kind == "application/json"
    assert json.loads(body)["target"]["task"].endswith("agent_annot_v1")

    status, _, body = get(f"{url}/api/trace?path={STORE}&key=*")
    assert status == 400 and "name the key" in json.loads(body)["error"]
    assert get(f"{url}/api/entries?path=..")[0] == 400
