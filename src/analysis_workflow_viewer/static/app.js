"use strict";

// The page: a file explorer, the graph of the tasks a clicked artifact rests on, and the details of what is clicked.
// The artifact traced is in the address (#path=...&key=...), so a view can be shared with someone on the same server.

const $ = (selector) => document.querySelector(selector);
let cy = null;

async function api(route, params) {
    const response = await fetch(`${route}?${new URLSearchParams(params)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || response.statusText);
    return body;
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    for (const child of children.flat(Infinity)) {
        if (child !== null && child !== undefined) node.append(child);
    }
    return node;
}

const baseName = (path) => path.split("/").filter(Boolean).pop() || path;

// Explorer

function row(
    label,
    { kind = "file", traceable = false, onOpen = null, onTrace = null } = {},
) {
    const twist = el("span", {
        className: "twist",
        textContent: onOpen ? "▸" : "",
    });
    const text = el("span", {
        className: "label",
        textContent: label,
        title: label,
    });
    const line = el(
        "div",
        { className: `row ${kind}${traceable ? " traceable" : ""}` },
        twist,
        text,
    );
    const item = el("li", { role: "treeitem" }, line);
    let children = null;
    const toggle = async () => {
        if (children) {
            children.hidden = !children.hidden;
        } else {
            children = el("ul", { role: "group" });
            item.append(children);
            try {
                await onOpen(children);
            } catch (err) {
                children.append(
                    el("li", { className: "muted", textContent: err.message }),
                );
            }
        }
        twist.textContent = children.hidden ? "▸" : "▾";
    };
    if (onOpen) twist.addEventListener("click", toggle);
    if (traceable && onTrace) {
        text.addEventListener("click", onTrace);
    } else if (onOpen) {
        text.addEventListener("click", toggle);
    }
    return item;
}

function trace(path, key) {
    location.hash = new URLSearchParams(
        key ? { path, key } : { path },
    ).toString();
}

async function openDirectory(list, path) {
    for (const entry of await api("/api/entries", { path })) {
        if (entry.more) {
            list.append(
                el("li", { className: "muted", textContent: entry.name }),
            );
        } else if (entry.dir) {
            list.append(
                row(entry.name, {
                    kind: "dir",
                    onOpen: (sub) => openDirectory(sub, entry.path),
                }),
            );
        } else if (entry.store) {
            list.append(
                row(entry.name, {
                    kind: "store",
                    traceable: entry.traceable,
                    onOpen: (sub) =>
                        openStore(sub, entry.path, entry.traceable),
                    onTrace: () => trace(entry.path),
                }),
            );
        } else {
            list.append(
                row(entry.name, {
                    traceable: entry.traceable,
                    onTrace: () => trace(entry.path),
                }),
            );
        }
    }
}

async function openStore(list, path, traceable) {
    const keys = await api("/api/keys", { path });
    if (!keys.length) {
        list.append(
            el("li", {
                className: "muted",
                textContent: "no keys: not an AnnData or SpatialData store",
            }),
        );
        return;
    }
    if (traceable) {
        list.append(
            row("(the whole store, as a file)", {
                traceable: true,
                onTrace: () => trace(path),
            }),
        );
    }
    // Group keys by their parts: obs/leiden under obs; tables/table/obs/x under tables, tables/table, ...
    const root = { children: new Map() };
    for (const { key, traceable: recorded } of keys) {
        let node = root;
        for (const part of key.split("/")) {
            if (!node.children.has(part))
                node.children.set(part, { children: new Map() });
            node = node.children.get(part);
        }
        Object.assign(node, { key, recorded });
    }
    const render = (node, into) => {
        for (const [name, child] of node.children) {
            const options = {
                traceable: Boolean(child.recorded),
                onTrace: () => trace(path, child.key),
            };
            if (child.children.size) {
                options.kind = "group";
                options.onOpen = async (sub) => render(child, sub);
            } else {
                options.kind = "key";
            }
            into.append(row(name, options));
        }
    };
    render(root, list);
}

// Graph

function colour(name) {
    return getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim();
}

function describe(artifact) {
    return el(
        "li",
        {},
        el("code", { textContent: artifact.path }),
        artifact.keys
            ? el("div", {
                  className: "keys",
                  textContent: artifact.keys.join(", "),
              })
            : null,
    );
}

const STATUS = { source: "Source data", "no record": "No record of a task" };

async function showTask(found, task) {
    const node = found.tasks[task];
    const panel = $("#details");
    panel.replaceChildren(
        el("h2", { textContent: baseName(task) }),
        el("p", { className: "muted", textContent: "…" }),
    );
    let summary = "";
    try {
        summary = (await api("/api/task", { path: task })).summary;
    } catch (err) {
        summary = err.message;
    }
    const consumed = new Map();
    for (const artifact of node.consumed) {
        const label = STATUS[artifact.status] || artifact.status;
        if (!consumed.has(label)) consumed.set(label, []);
        consumed.get(label).push(artifact);
    }
    panel.replaceChildren(
        ...el(
            "div",
            {},
            el("h2", { textContent: baseName(task) }),
            el("p", { textContent: summary }),
            el(
                "dl",
                {},
                el("dt", { textContent: "Date" }),
                el("dd", { textContent: node.date || "—" }),
                el("dt", { textContent: "Author" }),
                el("dd", { textContent: node.author || "—" }),
                el("dt", { textContent: "Id" }),
                el("dd", { textContent: node.id || "—" }),
                el("dt", { textContent: "Path" }),
                el("dd", {}, el("code", { textContent: task })),
            ),
            found.undeclared.includes(task)
                ? el("p", {
                      className: "status",
                      textContent:
                          "Inputs not declared: the trace stops at this task.",
                  })
                : null,
            el("h3", { textContent: "Made, on this path" }),
            el("ul", { className: "artifacts" }, node.made.map(describe)),
            [...consumed].map(([label, artifacts]) => [
                el("h3", { textContent: `Consumed · ${label}` }),
                el("ul", { className: "artifacts" }, artifacts.map(describe)),
            ]),
        ).childNodes,
    );
}

function showEdge(found, edge) {
    $("#details").replaceChildren(
        el("h2", {
            textContent: `${baseName(edge.target)} took from ${baseName(edge.source)}`,
        }),
        el("ul", { className: "artifacts" }, edge.artifacts.map(describe)),
    );
}

async function showTrace(path, key) {
    const name = key ? `${baseName(path)}: ${key}` : path;
    $("#title").replaceChildren(
        el("strong", { textContent: name }),
        el("span", { className: "muted", textContent: " · tracing…" }),
    );
    $("#message").hidden = true;
    let found;
    try {
        found = await api("/api/trace", key ? { path, key } : { path });
    } catch (err) {
        $("#title").replaceChildren(el("strong", { textContent: name }));
        $("#message").textContent = err.message;
        $("#message").hidden = false;
        if (cy) cy.elements().remove();
        return;
    }
    const maker = found.target.task;
    $("#title").replaceChildren(
        el("strong", { textContent: name }),
        el("span", {
            className: "muted",
            textContent: maker
                ? ` · rests on ${Object.keys(found.tasks).length} task(s)`
                : ` · ${found.target.status}`,
        }),
    );
    if (!maker) {
        if (cy) cy.elements().remove();
        $("#message").textContent =
            `No task made this (${found.target.status}): there is nothing to trace.`;
        $("#message").hidden = false;
        $("#details").replaceChildren(
            el("p", { className: "muted", textContent: "Nothing to show." }),
        );
        return;
    }
    const elements = [
        ...Object.entries(found.tasks).map(([task, node]) => ({
            data: { id: task, label: `${baseName(task)}\n${node.date || ""}` },
            classes: [
                task === maker ? "target" : "",
                found.undeclared.includes(task) ? "undeclared" : "",
            ].join(" "),
        })),
        ...found.edges.map((edge) => ({
            data: { id: `${edge.source}→${edge.target}`, ...edge },
        })),
    ];
    if (cy) cy.destroy();
    cy = cytoscape({
        container: $("#graph"),
        elements,
        wheelSensitivity: 0.3,
        layout: { name: "dagre", rankDir: "LR", nodeSep: 24, rankSep: 80 },
        style: [
            {
                selector: "node",
                style: {
                    shape: "round-rectangle",
                    "background-color": colour("--node"),
                    "border-width": 1.5,
                    "border-color": colour("--line"),
                    label: "data(label)",
                    color: colour("--ink"),
                    "font-size": 11,
                    "text-wrap": "wrap",
                    "text-valign": "center",
                    width: "label",
                    height: "label",
                    padding: 10,
                },
            },
            {
                selector: "node.target",
                style: {
                    "border-color": colour("--target"),
                    "border-width": 3,
                },
            },
            {
                selector: "node.undeclared",
                style: {
                    "border-style": "dashed",
                    "border-color": colour("--warn"),
                },
            },
            {
                selector: "edge",
                style: {
                    width: 1.5,
                    "curve-style": "bezier",
                    "line-color": colour("--muted"),
                    "target-arrow-color": colour("--muted"),
                    "target-arrow-shape": "triangle",
                },
            },
            {
                selector: ":selected",
                style: {
                    "border-color": colour("--accent"),
                    "line-color": colour("--accent"),
                    "target-arrow-color": colour("--accent"),
                },
            },
        ],
    });
    cy.on("tap", "node", (event) => showTask(found, event.target.id()));
    cy.on("tap", "edge", (event) => showEdge(found, event.target.data()));
    cy.getElementById(maker).select();
    showTask(found, maker);
}

function fromAddress() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.get("path")) showTrace(params.get("path"), params.get("key"));
}

window.addEventListener("hashchange", fromAddress);
openDirectory($("#tree"), "").catch((err) =>
    $("#tree").append(
        el("li", { className: "muted", textContent: err.message }),
    ),
);
fromAddress();
