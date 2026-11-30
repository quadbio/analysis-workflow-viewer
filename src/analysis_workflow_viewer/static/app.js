"use strict";

// The page: the graph of the tasks a clicked artifact rests on, a file explorer beside it (resizable, collapsible),
// and a card over the graph with what is clicked. Each card leads with what matters and folds the rest away.
// The artifact traced is in the address (#path=...&key=...), so a view can be shared with someone on the same server.

const $ = (selector) => document.querySelector(selector);
let cy = null;
let repo = { github: null };

async function api(route, params = {}) {
    const response = await fetch(`${route}?${new URLSearchParams(params)}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || response.statusText);
    return body;
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    for (const child of children.flat(Infinity)) {
        if (child !== null && child !== undefined && child !== false)
            node.append(child);
    }
    return node;
}

const baseName = (path) => path.split("/").filter(Boolean).pop() || path;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Remembered per browser: whether the explorer is open, and its width. Storage may be unavailable.
function remember(name, value) {
    try {
        localStorage.setItem(`viewer.${name}`, value);
    } catch {}
}
function recall(name) {
    try {
        return localStorage.getItem(`viewer.${name}`);
    } catch {
        return null;
    }
}

// A README's sentence, with its links, code and bold shown as such; #12 links to the repo's issue on GitHub.

const INLINE =
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|(https?:\/\/[^\s)]+)|(^|[\s(])#(\d+)\b/g;

function inline(text) {
    const parts = [];
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
        parts.push(text.slice(last, m.index));
        const [, label, url, code, bold, bare, before, issue] = m;
        if (url)
            parts.push(
                el("a", {
                    href: url,
                    target: "_blank",
                    rel: "noopener",
                    textContent: label,
                }),
            );
        else if (code) parts.push(el("code", { textContent: code }));
        else if (bold) parts.push(el("strong", { textContent: bold }));
        else if (bare)
            parts.push(
                el("a", {
                    href: bare,
                    target: "_blank",
                    rel: "noopener",
                    textContent: bare,
                }),
            );
        else if (issue) {
            parts.push(before);
            parts.push(
                repo.github
                    ? el("a", {
                          href: `${repo.github}/issues/${issue}`,
                          target: "_blank",
                          rel: "noopener",
                          textContent: `#${issue}`,
                      })
                    : `#${issue}`,
            );
        }
        last = m.index + m[0].length;
    }
    parts.push(text.slice(last));
    return parts;
}

// Something folded away: a summary line, opened on a click.
function fold(summary, ...content) {
    return el(
        "details",
        {},
        el("summary", {}, summary),
        el("div", { className: "folded" }, content),
    );
}

// The bar

async function showRepo() {
    repo = await api("/api/repo");
    $("#repo").textContent = repo.name;
    $("#branch").textContent =
        repo.worktree && repo.branch ? `on ${repo.branch}` : "";
    document.title = `${repo.name} · lineage`;
}

function setTitle(name, note) {
    $("#title").replaceChildren(
        el("strong", { textContent: name }),
        note && el("span", { className: "muted", textContent: ` · ${note}` }),
    );
}

// Layout: the explorer can be hidden and resized; the graph takes the rest.

function setExplorer(open) {
    document.body.classList.toggle("collapsed", !open);
    $("#toggle").setAttribute("aria-expanded", String(open));
    remember("explorer", open ? "open" : "closed");
}

function layoutControls() {
    const width = recall("width");
    if (width) document.documentElement.style.setProperty("--nav-width", width);
    setExplorer(recall("explorer") !== "closed");
    $("#toggle").addEventListener("click", () =>
        setExplorer(document.body.classList.contains("collapsed")),
    );
    $("#resizer").addEventListener("pointerdown", (event) => {
        event.preventDefault();
        document.body.classList.add("resizing");
        const move = (e) => {
            const px = `${Math.max(160, Math.min(e.clientX, window.innerWidth * 0.7))}px`;
            document.documentElement.style.setProperty("--nav-width", px);
        };
        const stop = () => {
            document.body.classList.remove("resizing");
            remember(
                "width",
                getComputedStyle(document.documentElement)
                    .getPropertyValue("--nav-width")
                    .trim(),
            );
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", stop);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", stop);
    });
    // Whenever the graph's area changes size, the graph is fitted to it again.
    new ResizeObserver(() => {
        cy?.resize();
        cy?.fit(undefined, 40);
    }).observe($("#graph"));
    $("#close").addEventListener("click", closeCard);
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeCard();
    });
}

// The card over the graph

function openCard(...content) {
    $("#card").replaceChildren(el("div", {}, content));
    $("#details").hidden = false;
}

function closeCard() {
    $("#details").hidden = true;
    cy?.elements().unselect();
}

// Explorer: blue is traceable; grey is a file with nothing to trace, or a folder that holds none.

function row(
    label,
    {
        kind = "file",
        traceable = false,
        empty = false,
        onOpen = null,
        onTrace = null,
    } = {},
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
    const classes = ["row", kind, traceable && "traceable", empty && "empty"]
        .filter(Boolean)
        .join(" ");
    const item = el(
        "li",
        { role: "treeitem" },
        el("div", { className: classes }, twist, text),
    );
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
                    empty: !entry.holds,
                    onOpen: (sub) => openDirectory(sub, entry.path),
                }),
            );
        } else if (entry.store) {
            list.append(
                row(entry.name, {
                    kind: "store",
                    empty: !entry.holds,
                    onOpen: (sub) =>
                        openStore(sub, entry.path, entry.traceable),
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
    if (traceable) {
        list.append(
            row("trace this store as a whole", {
                traceable: true,
                onTrace: () => trace(path),
            }),
        );
    }
    if (!keys.length) {
        list.append(
            el("li", {
                className: "muted",
                textContent:
                    "No keys found: not an AnnData or SpatialData object.",
            }),
        );
        return;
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
    const anyRecorded = (node) =>
        node.recorded || [...node.children.values()].some(anyRecorded);
    const render = (node, into) => {
        for (const [name, child] of node.children) {
            const options = {
                traceable: Boolean(child.recorded),
                onTrace: () => trace(path, child.key),
            };
            if (child.children.size) {
                Object.assign(options, {
                    kind: "group",
                    empty: !anyRecorded(child),
                    onOpen: async (sub) => render(child, sub),
                });
            } else {
                options.kind = "key";
            }
            into.append(row(name, options));
        }
    };
    render(root, list);
}

// Cards

// An artifact: its short name, with how many keys; the full path and the keys on a click.
function artifact(a) {
    const name = a.keys
        ? `${baseName(a.path)} · ${plural(a.keys.length, "key")}`
        : baseName(a.path);
    return el(
        "li",
        {},
        fold(
            name,
            el(
                "dl",
                {},
                el("dt", { textContent: "Path" }),
                el("dd", {}, el("code", { textContent: a.path })),
                a.keys && el("dt", { textContent: "Keys" }),
                a.keys &&
                    el("dd", {
                        className: "keys",
                        textContent: a.keys.join(", "),
                    }),
            ),
        ),
    );
}

function artifacts(list) {
    return el("ul", { className: "artifacts" }, list.map(artifact));
}

// Why no task on the path made an artifact: a short name, a section heading, and a sentence.
const ELSEWHERE = "task not in this checkout";
function why(status) {
    if (status === "source")
        return {
            short: "source data",
            heading: "Read from raw data, resources or files outside the repo",
            sentence:
                "This is source data (raw data, a resource or a file outside the repo): no task made it.",
        };
    if (status === "no record")
        return {
            short: "no record",
            heading: "Read, but no task is recorded as having made it",
            sentence:
                "No task is recorded as having made this, so there is nothing to trace.",
        };
    const where = status.startsWith(ELSEWHERE)
        ? status.slice(ELSEWHERE.length + 2)
        : status;
    return {
        short: "made outside this checkout",
        heading:
            "Read from a task that is not in this checkout (on another branch, or removed)",
        sentence: `It was made by a task that is not in this checkout: ${where}.`,
    };
}

async function showTask(found, task) {
    const node = found.tasks[task];
    const traced = found.target.key
        ? `${baseName(found.target.path)}: ${found.target.key}`
        : baseName(found.target.path);
    const consumers = found.edges
        .filter((e) => e.source === task)
        .map((e) => baseName(e.target));
    const role =
        task === found.target.task
            ? `The task that made ${traced}`
            : `An earlier task · its output was used by ${consumers.join(", ")}`;
    const head = [
        el("p", { className: "kicker", textContent: role }),
        el("h2", { textContent: baseName(task) }),
        el(
            "dl",
            {},
            el("dt", { textContent: "Started" }),
            el("dd", { textContent: node.date || "—" }),
            el("dt", { textContent: "Author" }),
            el("dd", { textContent: node.author || "—" }),
            el("dt", { textContent: "Folder" }),
            el("dd", {}, el("code", { textContent: task })),
        ),
        found.undeclared.includes(task) &&
            el("p", {
                className: "status",
                textContent:
                    "It has no inputs.yaml, so what it used is unknown and the trace stops here.",
            }),
    ];
    openCard(head);
    let summary;
    try {
        summary = (await api("/api/task", { path: task })).summary;
    } catch (err) {
        summary = err.message;
    }
    const consumed = new Map();
    for (const a of node.consumed) {
        const label = why(a.status).heading;
        if (!consumed.has(label)) consumed.set(label, []);
        consumed.get(label).push(a);
    }
    openCard(
        head,
        summary && fold("What it set out to do", el("p", {}, inline(summary))),
        task === found.target.task
            ? fold(
                  "What it made: the artifact you traced",
                  artifacts(node.made),
              )
            : fold(
                  `What it made that later tasks used · ${node.made.length}`,
                  artifacts(node.made),
              ),
        [...consumed].map(([label, list]) =>
            fold(`${label} · ${list.length}`, artifacts(list)),
        ),
        fold(
            "Task id",
            el("p", {}, el("code", { textContent: node.id || "—" })),
            el("p", {
                className: "muted",
                textContent:
                    "Shared stores record what this task wrote under this id.",
            }),
        ),
    );
}

function showEdge(edge) {
    const keys = edge.artifacts.reduce((n, a) => n + (a.keys?.length || 0), 0);
    const files = edge.artifacts.filter((a) => !a.keys).length;
    const stores = edge.artifacts.length - files;
    const counted = [
        files && plural(files, "file"),
        stores && `${plural(keys, "key")} of ${plural(stores, "store")}`,
    ]
        .filter(Boolean)
        .join(" and ");
    openCard(
        el("p", {
            className: "kicker",
            textContent: "What one task took from another",
        }),
        el("h2", {
            textContent: `${baseName(edge.target)} took ${counted} from ${baseName(edge.source)}`,
        }),
        artifacts(edge.artifacts),
    );
}

// Graph

function colour(name) {
    return getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim();
}

function showMessage(text) {
    if (cy) cy.elements().remove();
    $("#legend").hidden = true;
    $("#message").textContent = text;
    $("#message").hidden = false;
}

async function showTrace(path, key) {
    const name = key ? `${baseName(path)}: ${key}` : baseName(path);
    setTitle(name, "tracing…");
    $("#message").hidden = true;
    closeCard();
    let found;
    try {
        found = await api("/api/trace", key ? { path, key } : { path });
    } catch (err) {
        setTitle(name);
        showMessage(err.message);
        return;
    }
    const maker = found.target.task;
    if (!maker) {
        setTitle(name, why(found.target.status).short);
        showMessage(why(found.target.status).sentence);
        return;
    }
    setTitle(
        name,
        `${plural(Object.keys(found.tasks).length, "task")} led to it`,
    );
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
        maxZoom: 1.25,
        wheelSensitivity: 0.3,
        layout: {
            name: "dagre",
            rankDir: "TB",
            nodeSep: 40,
            rankSep: 60,
            padding: 40,
        },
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
                    "font-size": 13,
                    "text-wrap": "wrap",
                    "text-valign": "center",
                    width: "label",
                    height: "label",
                    padding: 12,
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
                    width: 2,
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
    $("#legend").hidden = false;
    cy.on("tap", "node", (event) => showTask(found, event.target.id()));
    cy.on("tap", "edge", (event) => showEdge(event.target.data()));
    cy.on("tap", (event) => {
        if (event.target === cy) closeCard();
    });
}

function fromAddress() {
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.get("path")) showTrace(params.get("path"), params.get("key"));
    else
        showMessage(
            "Pick a blue file or key on the left to see the tasks it rests on.",
        );
}

layoutControls();
showRepo().catch((err) => {
    $("#repo").textContent = err.message;
});
window.addEventListener("hashchange", fromAddress);
openDirectory($("#tree"), "").catch((err) =>
    $("#tree").append(
        el("li", { className: "muted", textContent: err.message }),
    ),
);
fromAddress();
