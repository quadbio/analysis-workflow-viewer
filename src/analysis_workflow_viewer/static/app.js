"use strict";

// The page: the graph of the tasks a clicked artifact rests on, a file explorer beside it (resizable, collapsible),
// and a card over the graph with what is clicked. Everything leads with what matters and folds the rest away; a
// colour is explained by its swatch, where and when it is needed. The artifact traced is in the address
// (#path=...&key=...), so a view can be shared with someone on the same server.

const $ = (selector) => document.querySelector(selector);
let cy = null;
let repo = { github: null };
const opened = new Set(); // what is open in the explorer, kept when the repo is read again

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
const plural = (n, word) =>
    `${n.toLocaleString("en")} ${n === 1 ? word : word.replace(/([^aeiou])y$/, "$1ie")}${n === 1 ? "" : "s"}`;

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

// The one way a colour is explained: its swatch, then what it means.
function swatch(kind, meaning) {
    return el(
        "span",
        { className: "swatched" },
        el("i", { className: `swatch ${kind}` }),
        meaning,
    );
}

// A README's sentence, with its links, code and bold shown as such; #12 links to the repo's issue on GitHub.

const INLINE =
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|(https?:\/\/[^\s)]+)|(^|[\s(])#(\d+)\b/g;

function link(href, text) {
    return el("a", {
        href,
        target: "_blank",
        rel: "noopener",
        textContent: text,
    });
}

function inline(text) {
    const parts = [];
    let last = 0;
    for (const m of text.matchAll(INLINE)) {
        parts.push(text.slice(last, m.index));
        const [, label, url, code, bold, bare, before, issue] = m;
        if (url) parts.push(link(url, label));
        else if (code) parts.push(el("code", { textContent: code }));
        else if (bold) parts.push(el("strong", { textContent: bold }));
        else if (bare) parts.push(link(bare, bare));
        else if (issue)
            parts.push(
                before,
                repo.github
                    ? link(`${repo.github}/issues/${issue}`, `#${issue}`)
                    : `#${issue}`,
            );
        last = m.index + m[0].length;
    }
    parts.push(text.slice(last));
    return parts;
}

// Something folded away: a summary line, opened on a click. ``onOpen`` fills it the first time it opens.
function fold(summary, content, onOpen = null) {
    const body = el("div", { className: "folded" }, content);
    const details = el("details", {}, el("summary", {}, summary), body);
    if (onOpen) {
        details.addEventListener("toggle", function first() {
            if (!details.open) return;
            details.removeEventListener("toggle", first);
            onOpen(body);
        });
    }
    return details;
}

// What an artifact is, in a few words: "sparse matrix (CSR) · 91,195 × 38,606 · float32".

function bytes(n) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) {
        n /= 1024;
        i += 1;
    }
    return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
}

function shape(dims) {
    return dims.map((n) => n.toLocaleString("en")).join(" × ");
}

function summarise(about) {
    const parts = [about.kind];
    if (about.shape)
        parts.push(
            about.shape.length === 1
                ? plural(about.shape[0], "value")
                : shape(about.shape),
        );
    if (about.dtype) parts.push(about.dtype);
    if (about.categories !== undefined)
        parts.push(plural(about.categories, "category"));
    if (about.columns !== undefined)
        parts.push(plural(about.columns, "column"));
    if (about.bytes !== undefined) parts.push(bytes(about.bytes));
    if (about.entries !== undefined) parts.push(plural(about.entries, "entry"));
    if (about.elements)
        parts.push(
            Object.entries(about.elements)
                .map(([kind, n]) => `${n} ${kind}`)
                .join(", "),
        );
    return parts.join(" · ");
}

// The bar

async function showRepo() {
    repo = await api("/api/repo");
    $("#repo").textContent = repo.name;
    $("#branch").textContent =
        repo.worktree && repo.branch ? `on ${repo.branch}` : "";
    document.title = `${repo.name} · lineage`;
}

function setTitle(name, ...notes) {
    $("#title").replaceChildren(
        el("strong", { textContent: name }),
        ...notes
            .filter(Boolean)
            .map((note) =>
                el("span", { className: "muted", textContent: ` · ${note}` }),
            ),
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
    $("#refresh").addEventListener("click", refresh);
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
    $("#colour-key").append(
        swatch("traceable", "traceable"),
        swatch("empty", "not traceable"),
    );
}

// The card over the graph

function openCard(...content) {
    $("#card").replaceChildren(el("div", {}, content));
    $("#details").hidden = false;
}

// A card is moved by its heading line and resized at its corner; where and how large it was is remembered.
function cardControls() {
    const card = $("#details");
    const placed = recall("card");
    if (placed) Object.assign(card.style, JSON.parse(placed));
    const save = () =>
        remember(
            "card",
            JSON.stringify({
                left: card.style.left,
                top: card.style.top,
                right: card.style.right,
                width: card.style.width,
                height: card.style.height,
            }),
        );
    card.addEventListener("pointerdown", (event) => {
        if (!event.target.closest(".kicker")) return;
        event.preventDefault();
        const area = card.parentElement.getBoundingClientRect();
        const box = card.getBoundingClientRect();
        const dx = event.clientX - box.left;
        const dy = event.clientY - box.top;
        const move = (e) => {
            const left = Math.max(
                0,
                Math.min(e.clientX - dx - area.left, area.width - box.width),
            );
            const top = Math.max(
                0,
                Math.min(e.clientY - dy - area.top, area.height - 40),
            );
            Object.assign(card.style, {
                left: `${left}px`,
                top: `${top}px`,
                right: "auto",
            });
        };
        const stop = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", stop);
            save();
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", stop);
    });
    // The browser's own resize handle sets the size; keep it.
    new ResizeObserver(() => {
        if (!card.hidden && (card.style.width || card.style.height)) save();
    }).observe(card);
}

function closeCard() {
    $("#details").hidden = true;
    cy?.elements().unselect();
}

// Explorer: blue is traceable; grey is a file with nothing to trace, or a folder that holds none.

function row(
    label,
    {
        id = null,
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
        if (id) children.hidden ? opened.delete(id) : opened.add(id);
    };
    if (onOpen) twist.addEventListener("click", toggle);
    if (traceable && onTrace) {
        text.addEventListener("click", onTrace);
    } else if (onOpen) {
        text.addEventListener("click", toggle);
    }
    if (id && opened.has(id)) toggle(); // open again after the repo is read again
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
                    id: entry.path,
                    kind: "dir",
                    empty: !entry.holds,
                    onOpen: (sub) => openDirectory(sub, entry.path),
                }),
            );
        } else if (entry.store) {
            list.append(
                row(entry.name, {
                    id: entry.path,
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
    const render = (node, into, prefix) => {
        for (const [name, child] of node.children) {
            const options = {
                traceable: Boolean(child.recorded),
                onTrace: () => trace(path, child.key),
            };
            if (child.children.size) {
                Object.assign(options, {
                    id: `${path}#${prefix}${name}`,
                    kind: "group",
                    empty: !anyRecorded(child),
                    onOpen: async (sub) =>
                        render(child, sub, `${prefix}${name}/`),
                });
            } else {
                options.kind = "key";
            }
            into.append(row(name, options));
        }
    };
    render(root, list, "");
}

async function refresh() {
    $("#refresh").disabled = true;
    try {
        const tree = el("ul", { id: "tree", role: "tree" });
        await openDirectory(tree, "");
        $("#tree").replaceWith(tree);
        fromAddress();
    } finally {
        $("#refresh").disabled = false;
    }
}

// Cards

// What an artifact is, read when its fold first opens: for a file its kind, size and date; for a store, each key.
async function describeInto(body, a) {
    if (a.path.startsWith("/") || a.path.startsWith("~")) return; // outside the repo: its path is all there is
    try {
        if (!a.keys) {
            const about = await api("/api/about", { path: a.path });
            body.append(
                el(
                    "dl",
                    {},
                    el("dt", { textContent: "What" }),
                    el("dd", { textContent: summarise(about) }),
                    about.modified && el("dt", { textContent: "Changed" }),
                    about.modified && el("dd", { textContent: about.modified }),
                ),
            );
            return;
        }
        // Keys by element: X and the like on their own, obs/... under obs, tables/<name>/... under that table.
        const groups = new Map();
        for (const about of await api("/api/about", [
            ["path", a.path],
            ...a.keys.map((k) => ["key", k]),
        ])) {
            const parts = about.key.split("/");
            const depth =
                parts[0] === "tables" && parts.length > 2
                    ? 2
                    : parts.length > 1
                      ? 1
                      : 0;
            const group = parts.slice(0, depth).join("/");
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push([parts.slice(depth).join("/"), about]);
        }
        const facts = (rows) =>
            el(
                "div",
                { className: "facts" },
                rows.map(([name, about]) => {
                    const text = summarise(about);
                    return [
                        el("code", { textContent: name, title: about.key }),
                        el("span", {
                            className: "muted",
                            textContent: text,
                            title: text,
                        }),
                    ];
                }),
            );
        for (const [group, rows] of groups) {
            body.append(
                group
                    ? fold(
                          `${group} · ${plural(rows.length, "key")}`,
                          facts(rows),
                      )
                    : facts(rows),
            );
        }
    } catch (err) {
        body.append(el("p", { className: "muted", textContent: err.message }));
    }
}

// One artifact: its short name and how many keys; on a click, its path and what it is.
function artifact(a) {
    const name = a.keys
        ? `${baseName(a.path)} · ${plural(a.keys.length, "key")}`
        : baseName(a.path);
    const path = el(
        "dl",
        {},
        el("dt", { textContent: "Path" }),
        el("dd", {}, el("code", { textContent: a.path })),
    );
    return el(
        "li",
        {},
        fold(name, path, (body) => describeInto(body, a)),
    );
}

// Artifacts as the folders they are in, below the folder they all share: each folder folded under its name and
// how many artifacts it holds; a chain of folders with nothing else in them is one line. ``keep`` shared folders
// stay as the top of the tree, to say where the artifacts are, unless the group they are in (``label``) already
// ends with that folder's name.
function artifacts(list, keep = 1, label = "") {
    const dirs = list.map((a) => a.path.split("/").slice(0, -1));
    let shared = 0;
    while (
        dirs.every((d) => d.length > shared && d[shared] === dirs[0][shared])
    )
        shared += 1;
    if (shared && label.split(" · ").pop() === dirs[0][shared - 1]) keep = 0;
    shared = Math.max(0, shared - keep);
    const root = { dirs: new Map(), items: [] };
    for (const [i, a] of list.entries()) {
        let node = root;
        for (const part of dirs[i].slice(shared)) {
            if (!node.dirs.has(part))
                node.dirs.set(part, { dirs: new Map(), items: [] });
            node = node.dirs.get(part);
        }
        node.items.push(a);
    }
    const count = (node) =>
        node.items.length +
        [...node.dirs.values()].reduce((n, d) => n + count(d), 0);
    const render = (node) =>
        el(
            "ul",
            { className: "artifacts" },
            [...node.dirs].map(([name, dir]) => {
                let label = name;
                while (dir.items.length === 0 && dir.dirs.size === 1) {
                    const [[next, sub]] = dir.dirs;
                    label = `${label}/${next}`;
                    dir = sub;
                }
                return el(
                    "li",
                    {},
                    fold(`${label}/ · ${count(dir)}`, render(dir)),
                );
            }),
            node.items.map(artifact),
        );
    return render(root);
}

// Artifacts in groups: each group folded under its name and count.
function byGroup(list, groupOf, keep = 1) {
    const groups = new Map();
    for (const a of list) {
        const group = groupOf(a) || "other";
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(a);
    }
    return [...groups].map(([group, items]) =>
        fold(`${group} · ${items.length}`, artifacts(items, keep, group)),
    );
}

// Why no task on the path made an artifact: a short name, and a sentence.
const ELSEWHERE = "task not in this checkout";
function why(status) {
    if (status === "source")
        return {
            short: "source data",
            sentence:
                "This is source data (raw data, a resource or a file outside the repo): no task made it.",
        };
    if (status === "no record")
        return {
            short: "no record",
            sentence:
                "No task is recorded as having made this, so there is nothing to trace.",
        };
    const where = status.startsWith(ELSEWHERE)
        ? status.slice(ELSEWHERE.length + 2)
        : status;
    return {
        short: "made outside this checkout",
        sentence: `It was made by a task that is not in this checkout: ${where}.`,
    };
}

async function showTask(found, task) {
    const node = found.tasks[task];
    const head = [
        el("p", { className: "kicker", textContent: "Task card" }),
        el("h2", { textContent: baseName(task) }),
        task === found.target.task &&
            el("p", {}, swatch("target", "made the artifact you traced")),
        el(
            "dl",
            {},
            el("dt", { textContent: "Started" }),
            el("dd", { textContent: node.date || "—" }),
            el("dt", { textContent: "Author" }),
            el("dd", { textContent: node.author || "—" }),
            el("dt", { textContent: "Folder" }),
            el("dd", {}, el("code", { textContent: task })),
            el("dt", { textContent: "Task id" }),
            el("dd", {}, el("code", { textContent: node.id || "—" })),
        ),
        found.undeclared.includes(task) &&
            el(
                "p",
                { className: "status" },
                swatch(
                    "undeclared",
                    "It has no inputs.yaml, so what it used is unknown and the trace stops here.",
                ),
            ),
    ];
    openCard(head);
    let summary;
    try {
        summary = (await api("/api/task", { path: task })).summary;
    } catch (err) {
        summary = err.message;
    }
    // Every input it declared: what each earlier task passed it, then what no task on the path made, by place.
    const inputs = [
        ...found.edges
            .filter((e) => e.target === task)
            .flatMap((e) =>
                e.artifacts.map((a) => ({
                    ...a,
                    from: `from ${baseName(e.source)}`,
                })),
            ),
        ...node.consumed.map((a) => ({
            ...a,
            from:
                a.status === "source"
                    ? a.place
                    : `${a.place} · ${why(a.status).short}`,
        })),
    ];
    const outputsFold = fold("Outputs · …", []);
    openCard(
        head,
        summary && fold("What it set out to do", el("p", {}, inline(summary))),
        fold(
            `Inputs · ${inputs.length}`,
            inputs.length
                ? byGroup(inputs, (a) => a.from)
                : el("p", {
                      className: "muted",
                      textContent: "None declared.",
                  }),
        ),
        outputsFold,
    );
    // Read with the card, so the summary can say how many there are.
    try {
        const outputs = await api("/api/outputs", { path: task });
        outputsFold.querySelector("summary").textContent =
            `Outputs · ${outputs.length}`;
        outputsFold.querySelector(".folded").append(
            el(
                "div",
                {},
                outputs.length
                    ? byGroup(outputs, (a) => a.group, 0)
                    : el("p", {
                          className: "muted",
                          textContent: "None found.",
                      }),
            ),
        );
    } catch (err) {
        outputsFold
            .querySelector(".folded")
            .append(el("p", { className: "muted", textContent: err.message }));
    }
}

function showEdge(edge) {
    openCard(
        el("p", {
            className: "kicker",
            textContent: "Edge card",
        }),
        el("h2", {
            textContent: `${baseName(edge.source)} → ${baseName(edge.target)}`,
        }),
        artifacts(edge.artifacts),
    );
}

// Graph

// Lay the tasks out top to bottom with dagre, and give each edge dagre's route: an edge that skips ranks passes
// beside the tasks in between, never across them.
function route(graph) {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 60, edgesep: 20 });
    g.setDefaultEdgeLabel(() => ({}));
    graph.nodes().forEach((n) => {
        g.setNode(n.id(), { width: n.outerWidth(), height: n.outerHeight() });
    });
    graph.edges().forEach((e) => {
        g.setEdge(e.source().id(), e.target().id());
    });
    dagre.layout(g);
    graph.nodes().forEach((n) => {
        const { x, y } = g.node(n.id());
        n.position({ x, y });
    });
    graph.edges().forEach((e) => {
        const s = e.source().position();
        const t = e.target().position();
        const vx = t.x - s.x;
        const vy = t.y - s.y;
        const length2 = vx * vx + vy * vy || 1;
        const length = Math.sqrt(length2);
        // The route's bends, as cytoscape's segment points: how far along the line from source to target, and how
        // far to the side of it.
        const bends = g
            .edge(e.source().id(), e.target().id())
            .points.slice(1, -1);
        const weights = bends.map(
            (p) => ((p.x - s.x) * vx + (p.y - s.y) * vy) / length2,
        );
        const distances = bends.map(
            (p) => ((p.y - s.y) * vx - (p.x - s.x) * vy) / length,
        );
        e.style({
            "segment-weights": weights.join(" ") || "0.5",
            "segment-distances": distances.join(" ") || "0",
        });
    });
    graph.fit(undefined, 40);
}

function colour(name) {
    return getComputedStyle(document.documentElement)
        .getPropertyValue(name)
        .trim();
}

function showMessage(text) {
    if (cy) cy.elements().remove();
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
    const led = `${plural(Object.keys(found.tasks).length, "task")} led to it`;
    setTitle(name, led);
    // What the traced artifact is, once known.
    api(
        "/api/about",
        key
            ? [
                  ["path", path],
                  ["key", key],
              ]
            : { path },
    )
        .then((about) =>
            setTitle(
                name,
                summarise(Array.isArray(about) ? about[0] : about),
                led,
            ),
        )
        .catch(() => {});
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
        layout: { name: "preset" },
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
                    "curve-style": "round-segments",
                    "segment-radius": 12,
                    "edge-distances": "node-position",
                    "line-color": colour("--muted"),
                    "target-arrow-color": colour("--muted"),
                    "target-arrow-shape": "triangle",
                },
            },
            {
                // What the open card shows: a halo around it, which leaves its own colours as they are.
                selector: ":selected",
                style: {
                    "overlay-color": colour("--ink"),
                    "overlay-opacity": 0.12,
                    "overlay-padding": 7,
                },
            },
        ],
    });
    route(cy);
    // Tasks and arrows can be clicked: the pointer says so.
    cy.on("mouseover", "node, edge", () => {
        $("#graph").style.cursor = "pointer";
    });
    cy.on("mouseout", "node, edge", () => {
        $("#graph").style.cursor = "";
    });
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
            "Pick a blue file or key on the left to see the tasks that led to it.",
        );
}

layoutControls();
cardControls();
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
