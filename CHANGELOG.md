# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog][],
and this project adheres to [Semantic Versioning][].

[keep a changelog]: https://keepachangelog.com/
[semantic versioning]: https://semver.org/

## [0.1.0] - 2026-11-30

### Added

- `analysis-workflow-viewer`: a local server and page for an analysis repo's lineage. A file explorer marks
  what can be traced; a click draws the tasks a file or store key rests on; task cards show a task's metadata,
  inputs and outputs, edge cards what one task passed to another, and each artifact unfolds into its kind,
  shape and size.
