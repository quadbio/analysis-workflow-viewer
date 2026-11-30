# analysis-workflow-viewer

[![Tests][badge-tests]][tests]
[![Documentation][badge-docs]][documentation]

[badge-tests]: https://img.shields.io/github/actions/workflow/status/quadbio/analysis-workflow-viewer/test.yaml?branch=main
[badge-docs]: https://app.readthedocs.org/projects/analysis-workflow-viewer/badge/

An interactive viewer for the lineage that [analysis-workflow](https://github.com/quadbio/analysis-workflow)
records in an analysis repo. Browse the repo's files; click one a task made, or a key of a shared store, and see
the tasks it rests on as a graph. Click a task for its date, author, id, opening sentence and what it consumed from
outside; click an arrow for exactly which files and keys one task took from the other.

It is optional: analysis-workflow runs without it, and it adds nothing to an analysis repo's environment.

## Use

```bash
uv tool install git+https://github.com/quadbio/analysis-workflow-viewer.git
cd <analysis repo>
analysis-workflow-viewer        # serves http://127.0.0.1:8765/ and opens it; --port, --no-open
```

In a VS Code remote terminal, tmux in it included, the page opens on your own machine: VS Code's `$BROWSER`
helper forwards the port, as it does for `cirro launch`. Elsewhere, forward the port and open the address. Every click reads the
repo afresh, so the view follows the analysis as it moves on, and nothing is written. Files are listed from the
main checkout, where shared data and task outputs are, together with the checkout it is started in.

The trace is `analysis_workflow.trace`'s: a task's `inputs.yaml` says what it consumed, a store's records say
which task wrote each key. A file or key that is grey has nothing to trace.

## Release notes

See the [changelog][].

## Contact

For questions and help requests, you can reach out in the [scverse discourse][].
If you found a bug, please use the [issue tracker][].

## Citation

> t.b.a

[uv]: https://github.com/astral-sh/uv
[scverse discourse]: https://discourse.scverse.org/
[issue tracker]: https://github.com/quadbio/analysis-workflow-viewer/issues
[tests]: https://github.com/quadbio/analysis-workflow-viewer/actions/workflows/test.yaml
[documentation]: https://analysis-workflow-viewer.readthedocs.io
[changelog]: https://analysis-workflow-viewer.readthedocs.io/page/changelog.html
[api documentation]: https://analysis-workflow-viewer.readthedocs.io/page/api.html
[pypi]: https://pypi.org/project/analysis-workflow-viewer
[venv]: https://docs.python.org/3/tutorial/venv.html
