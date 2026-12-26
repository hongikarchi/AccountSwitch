# Languages

Which language a part of a project is written in, how the choice is written down, and how parts in different languages meet. A part is a folder with one kind of code (`structure.md`, Parts and Three kinds of code).

The language is chosen up front, by what the code does, never by what was used last. There is no "write it in Python first and move it when it proves slow": what is written in Python first stays in Python (user, 2026-12-10).

## Which language

| What the part does | Language | Why | Recorded with |
|---|---|---|---|
| A screen, and anything that runs in the browser | TypeScript, strict | it compiles to the one language a browser runs, the `web` template is made for it, and the types catch what a screen gets wrong | the language |
| A page without a build that is opened from disk or sent as one packed file: a deck, a document page, made from a design system's templates | HTML, CSS and plain JavaScript (`html`), the `page` template | it opens by a double-click on any PC and packs into one file; its code only fills the templates with content. The day it needs packages, types or a build, it is the row above | the language |
| What runs on its own, outside a browser and outside a host program: a server, an engine, a background or scheduled program, a desktop shell, a command-line tool. Also when it only signs people in, keeps records and calls other services (an AI model's API is one) | Rust | memory (user, 2026-12-26): an empty Node program holds about 15 MB, an empty Rust one about 0.4 MB, and programs that are always on add up | the language |
| Computation, geometry, simulation, and core logic that lives long: code that runs for years on its own, as a program or a library | Rust | speed and memory under control without tuning later, a compiler that holds what years of changes would break, and one core that a server, a pipeline and the browser can all call | the language |
| A plugin that is installed into Rhino, Grasshopper or a .NET CAD host (ZWCAD, AutoCAD) | C# | the host loads .NET (next table) | the language; the part's folder names the host |
| What runs outside a browser and something **requires** to be TypeScript (below) | TypeScript | the thing that requires it | the language, and the host or library by name |
| What something **requires** to be Python (below) | Python | the thing that requires it | the language, and the library, host or study by name |
| A layer that must link an existing C++ library or SDK for which no binding exists | C++, that layer only | nothing else links it; everything above the layer stays in its own row | the language, and the library by name |
| A tool in `scripts/` | the language of the part it serves | no second toolchain for one script | nothing: it is of its part |

Where a server begins to compute, the computing is not the server's: checking and reshaping what passes through is the server, and anything beyond that is a core of its own that the server calls: a crate in a Rust server's workspace, a part of its own (Rust) beside a TypeScript server.

### When TypeScript outside the browser

For a new part, only when one of these two holds, and the record names it:

| What requires it | The record names | Not a reason |
|---|---|---|
| A place that runs JavaScript but neither Rust nor a container: a host of that kind; a skill's script, which reaches PCs as text and is not built there | the host or the place | a host that runs Rust too (What was checked); a host not chosen yet: propose one that runs Rust; sharing types with the screen |
| A library with no equal in Rust | the library, and what it does that the part needs | an SDK around an HTTP API: call the API |

### When Python

Python is right only when one of these three holds, and the record names it. "Requires" means that the named thing exists and has no equal in the row's own language; it never means quicker to write, familiar, or what the last project used.

| What requires it | The record names | Not a reason |
|---|---|---|
| A library with no equal elsewhere: geospatial data, scientific computing, running or training AI models | the library, and what it does that the part needs (`geopandas`: reads the cadastral shapefiles and reprojects them) | "data handling", "AI" or "analysis" without a library; calling a model over its API (that is a call to a service: Rust) |
| A host that takes only Python: a Blender add-on; a script inside Rhino or Grasshopper where no installed plugin is needed | the host | a Rhino or CAD plugin that others install (C#) |
| Exploratory analysis: notebooks, one study, something read once and reported | the study | a pipeline that will run again next year: that is core logic (Rust), calling Python only for the library it requires |

Python that is required stays as small as the requirement: the part that needs the library is Python, and the computing around it is not pulled in with it.

### Inside a host program

| Host | What is written | Language |
|---|---|---|
| Rhino 8, Grasshopper | a plugin that is installed: commands (`.rhp`), components (`.gha`) | C# on RhinoCommon, built for `net8.0` |
| Rhino 8, Grasshopper | a script run in one document, a Script component, where no plugin is needed | Python 3 |
| ZWCAD, AutoCAD | a plugin | C# on the host's .NET interface |
| Blender | an add-on | Python |

- A plugin stays thin: it reads and writes the host's document, and hands the work to the core across a boundary (below). Code that needs the host runs only inside it, so the less of it, the more is tested.
- C++ inside a host is the C++ row of the first table, not a choice of taste. A C++ plugin for Rhino 8 loads on Windows only.
- A host that is not listed: read its developer documentation first, write down what it loads, and add the row here.

## The choice is never silent

1. **Before the first file of a new part**, name the row and the language in one line to the user ("this part computes the daylight hours: Rust").
2. **Record it** in the part's entry in `structure.json`: `language`, and `why` whenever the row is Python, C++ or TypeScript outside the browser, or the language is not in the table (`structure.md`, Parts, has the keys). The checker reports a part without its record (`structure.md`, Several parts).
3. **A choice off the table is the user's**: Python or TypeScript outside the browser without one of its reasons, C# outside a host, a language the table does not name. Ask, write a decision record (`documents.md`), and let `why` name it.
4. **A later part repeats the steps.** A second part is a new choice, not a copy of the first.
5. **New code in a part is in that part's language**: a new endpoint of a TypeScript server is TypeScript. A part that exists is not rewritten in another language without the user's word, and a change of this table is not that word.

## How the languages meet

| Rule | Why |
|---|---|
| Parts meet across a process or a file: an HTTP call, a command run with arguments, a file one part writes and the other reads | each part builds, is tested and fails alone, and either side can be replaced without the other |
| What crosses is written once, as a contract in `contracts/` at the project's root, and the part that answers owns it: the server towards the screen, the core towards whatever calls it | two hand-written copies of one shape drift apart (one fact, one place); one owner means a change starts in one place and the callers follow |
| Between two TypeScript parts the contract is TypeScript: the types, with the schema that checks input where input is checked, imported by both | the shapes are written once and nothing is generated |
| Between two languages the contract is JSON Schema for a file or a message, or OpenAPI for an HTTP service (a Rust server and its TypeScript screen). Each part makes its types from it, or checks its own against it in a test that its checks run | a change of the contract then fails the part that did not follow it |
| A binding, one language loaded into the other's process, only where a call for every item across a process would eat what the core gains | a binding ties two builds and two releases together |

The two bindings in use:

| Binding | Tool | Where the built thing lives |
|---|---|---|
| Rust called from Python | PyO3, built with maturin | the Rust part is itself a Python package: `pyproject.toml` with `build-backend = "maturin"` beside `Cargo.toml`. The Python part names it as a path dependency (uv: `[tool.uv.sources]`), and installing builds it. Nothing built is tracked |
| Rust in the browser or in a TypeScript server | wasm-bindgen, built with wasm-pack | `wasm-pack build` writes `pkg/` into the Rust part: the `.wasm` file, its JavaScript wrapper, TypeScript declarations and a `package.json`. The TypeScript part takes that folder as a local dependency. `pkg/` is built, not tracked |

Either way the Rust part keeps its own tests, and the binding is a thin layer over functions that plain Rust tests reach.

## What was checked

Read in the publishers' documentation on 2026-12-10, the last two rows on 2026-12-26. A row above that rests on none of these is a choice, not a fact.

| Fact | Where |
|---|---|
| A RhinoCommon plugin is a .NET assembly on Windows and on Mac. Rhino 8 runs .NET Core on both, .NET 8 by default from 8.20; the .NET Framework fallback on Windows (`net48`) is marked as a path to avoid for new work, and Mac has .NET Core only | developer.rhino3d.com: "What is a Rhino plugin?", "Moving to .NET Core" |
| The Rhino C/C++ SDK builds DLLs on Windows; on Mac its plugins load from Rhino 9 on | developer.rhino3d.com: "What is the C/C++ SDK?" |
| The Rhino 8 script editor takes Python 3 (CPython, with packages from PyPI), IronPython 2 and C#, and publishes a project of scripts as a `.rhp` and a `.gha`; Grasshopper has a Python 3 Script component | developer.rhino3d.com: the scripting guides ("Python", "C#", "Grasshopper Python", "Creating projects") |
| ZWCAD offers a .NET interface beside ZRX (C++), LISP, VBA and COM | zwsoft.com: ZWCAD developer documents |
| AutoCAD offers the managed .NET interface beside ObjectARX (C++), Visual LISP and ActiveX | aps.autodesk.com: AutoCAD developer overview |
| A Blender add-on is a Python module | docs.blender.org, manual 5.3: "Add-on Tutorial" |
| PyO3 names maturin as the way to start; a maturin project holds `Cargo.toml`, `pyproject.toml` and `src/lib.rs`, builds through `pyproject.toml`, and `maturin build` writes wheels to `target/wheels` | pyo3.rs, maturin.rs |
| uv builds and installs a folder named as a path dependency; `uv.lock` is tracked | docs.astral.sh/uv: "Managing dependencies", "Working on projects" |
| What `wasm-pack build` writes into `pkg/`, and that its targets include the browser, a bundler and Node. wasm-bindgen and wasm-pack now live in the `wasm-bindgen` organisation on GitHub: the `rustwasm` organisation was wound up (announced in July 2025) | the wasm-pack book; blog.rust-lang.org, "Sunsetting the rustwasm GitHub org"; the note in the old wasm-pack repository |
| Hosts that run Rust: AWS Lambda (natively), Vercel Functions (beta, the `vercel_runtime` crate), Cloudflare Workers (as WebAssembly, the `workers-rs` crate), Google Cloud Run (a container in any language). Hosts that name no Rust: Firebase Functions (JavaScript, TypeScript, Python), Supabase Edge Functions (TypeScript, which may load WebAssembly) | each host's documentation of its functions |
| The memory of an empty Node and an empty Rust program, on Windows. A whole server in Rust was not compared | issue #389 of AccountSwitch |

Not checked, so not stated above: which .NET version the ZWCAD and AutoCAD interfaces need, AutoCAD on Mac, which script languages Rhino for Mac offers, which `--target` of wasm-pack fits Vite or a serverless host, and which Rust library stands in for which Python one. The first project that needs one reads it and adds the row.
