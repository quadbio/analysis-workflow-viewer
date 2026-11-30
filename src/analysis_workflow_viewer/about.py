"""What a data artifact is, from its metadata alone: a file's size and date, the kind and shape of a store's keys.

AnnData elements are opened with anndata's lazy reader, which knows every encoding and reads no data. SpatialData
images and labels give the shape of their full-resolution level; shapes and points are only named.
"""

import datetime
from pathlib import Path

import zarr
from anndata.experimental import read_elem_lazy

#: AnnData encodings, in words.
KINDS = {
    "csr_matrix": "sparse matrix (CSR)",
    "csc_matrix": "sparse matrix (CSC)",
    "array": "dense array",
    "categorical": "categorical",
    "dataframe": "table",
    "string-array": "text",
    "nullable-integer": "integers, some missing",
    "nullable-boolean": "true/false, some missing",
    "nullable-string-array": "text, some missing",
    "numeric-scalar": "number",
    "string": "text",
    "dict": "nested values",
    "awkward-array": "ragged array",
    "anndata": "AnnData object",
    "raw": "raw AnnData",
}


def describe_path(path: Path) -> dict:
    """A file's size and when it was last changed; a folder's number of entries; an object's shape."""
    stat = path.stat()
    found = {"modified": datetime.datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M")}
    if path.is_file():
        return {"kind": "file", "bytes": stat.st_size, **found}
    root = _group(path)
    if root is None:
        return {"kind": "folder", "entries": sum(1 for _ in path.iterdir()), **found}
    if root.attrs.get("encoding-type") == "anndata":
        return {"kind": "AnnData object", "shape": [_rows(root["obs"]), _rows(root["var"])], **found}
    if "spatialdata_attrs" in root.attrs:
        elements = {
            kind: len(list(root[kind])) for kind in ("images", "labels", "points", "shapes", "tables") if kind in root
        }
        return {"kind": "SpatialData object", "elements": elements, **found}
    return {"kind": "zarr store", **found}


def describe_keys(path: Path, keys: list[str]) -> list[dict]:
    """Each key's kind, shape and type, read from the store at ``path``."""
    root = _group(path)
    return [describe_key(root, key) if root is not None else {"key": key} for key in keys]


def describe_key(root, key: str) -> dict:
    """One key of an open store: what kind of element it is, its shape and its type of values."""
    try:
        node = root[key]
    except KeyError:
        return {"key": key, "kind": "not in the store"}
    attrs = dict(node.attrs)
    encoding = attrs.get("encoding-type")
    if encoding in KINDS:
        found = {"key": key, "kind": KINDS[encoding]}
        try:
            lazy = read_elem_lazy(node)
            found["shape"] = [int(n) for n in lazy.shape]
            if encoding not in ("dataframe", "categorical") and getattr(lazy, "dtype", None) is not None:
                found["dtype"] = str(lazy.dtype)
        except Exception:  # noqa: BLE001 - an encoding the lazy reader does not open is still named
            if "shape" in attrs:
                found["shape"] = list(attrs["shape"])
        if encoding == "categorical":
            found["categories"] = int(node["categories"].shape[0])
        if encoding == "dataframe":
            found["columns"] = len(attrs.get("column-order", []))
        return found
    multiscales = attrs.get("multiscales") or attrs.get("ome", {}).get("multiscales")
    if multiscales:  # a SpatialData image or labels (OME-NGFF, which newer versions keep under "ome")
        level = multiscales[0]["datasets"][0]["path"]
        kind = "labels" if key.startswith("labels/") else "image"
        return {"key": key, "kind": kind, "shape": list(node[level].shape), "dtype": str(node[level].dtype)}
    if str(encoding).startswith("ngff:"):
        return {"key": key, "kind": encoding.removeprefix("ngff:")}
    if isinstance(node, zarr.Array):
        return {"key": key, "kind": "array", "shape": list(node.shape), "dtype": str(node.dtype)}
    return {"key": key, "kind": "group"}


def _group(path: Path):
    """The zarr group at ``path``, or None when it is no zarr store."""
    if not any((path / name).is_file() for name in ("zarr.json", ".zgroup")):
        return None
    return zarr.open_group(str(path), mode="r", use_consolidated=False)


def _rows(dataframe_group) -> int:
    return int(read_elem_lazy(dataframe_group).shape[0])
