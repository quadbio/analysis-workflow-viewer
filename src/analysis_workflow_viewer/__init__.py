"""An interactive viewer for the lineage that analysis-workflow records."""

from importlib.metadata import version

from analysis_workflow_viewer.repo import Repo
from analysis_workflow_viewer.server import serve

__all__ = ["Repo", "serve"]
__version__ = version("analysis-workflow-viewer")
