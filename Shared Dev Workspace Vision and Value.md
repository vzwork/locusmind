# Shared Dev Workspace: Vision and Value

Dec 2, 2026 · @Vladislav Zakharov

A browser-based workspace where developers, and AI agents, work together live on code, docs, diagrams and notebooks, with GitHub as the source of truth.

## The problem

A developer's day is split across many tools and machines, and none of them are shared by default.

- **Code** lives in a local editor, on one person's machine.
- **Docs, diagrams and notebooks** live in separate apps (wikis, Miro or Excalidraw, Colab or Jupyter).
- **Collaboration** means screen sharing, or add-ons like Live Share bolted onto single-player tools.
- **AI assistants** work inside one person's editor and hand back finished diffs, with no shared view of what they did.

The result is constant context switching and copying between tools, and no single place where a team, or a team plus an AI, can see and shape the same work together.

## Value

The platform turns development into one shared, observable space: open a link and everyone, human or AI, is looking at and editing the same work.

| For | Value |
| --- | --- |
| **Individual developers** | One place for code, docs, diagrams, notebooks and runs. Nothing to install; work resumes from any machine. |
| **Pairs and teams** | Real-time co-editing, shared cursors and shared run output. Pair coding, design reviews and debugging sessions start from a link. |
| **AI-assisted work** | Agents join the same session as people. Their work is visible live, attributed and individually undoable. |
| **Organizations** | GitHub stays the source of truth, so existing review, CI and history keep working. Environments are consistent across the team. |

The core principle: **everything happening in a session is shared, observable state, and AI uses the same interface as humans.**

## Core functionality

Six capabilities make up the platform, all working on files from the user's GitHub repos.

| Capability | What users can do |
| --- | --- |
| **Editing** | Edit code and markdown in one editor (CodeMirror 6), browse the repo, commit changes back to GitHub. |
| **Live collaboration** | Join a session from a link, co-edit files with shared cursors and presence, follow another person's view. |
| **Diagrams and notebooks** | Sketch diagrams (Excalidraw) and work in data science notebooks in the same session, also multiplayer. |
| **Runs** | Run tests, scripts and automation on cloud compute or on the user's own machine, with output streamed to everyone in the session. |
| **Analytics** | Query and explore datasets kept in object storage, with the code and queries versioned in git. |
| **AI integration** | Bring in external AI providers as chat assistants or as agents that edit, run tests and read results inside the session. |

## How state works

State is split into four layers by how long it lives and how often it changes. Every open document is a live multi-user document from the start; a solo session is just a room with one person in it.

| Layer | What's in it | Persisted? | Tech |
| --- | --- | --- | --- |
| **Persistent** | Committed files, large datasets | Yes, long-term | GitHub + object storage |
| **Live document** | Uncommitted edits to files, diagrams, notebooks | Checkpointed | Yjs (CRDT) + sync server |
| **Presence** | Who's here, cursors, selections, who's following whom | No | Yjs awareness |
| **Local UI** | Panels, layout, theme | Per user, optional | Redux |

The transitions between layers are where the hard problems are:

- **Persistent → Live:** loading a file at a specific commit into a session.
- **Live → Persistent:** committing everyone's edits back to GitHub.
- **Persistent changes underneath a live session:** someone pushes while a session has uncommitted edits, which needs detection and a merge step.

## AI as a participant

Because the live layer is multi-user, an AI agent is simply another participant in the session. It runs on the backend as a headless Yjs client and joins the room like a person would.

- **Visible work:** the agent's cursor and edits appear live, so people can step in mid-change instead of reviewing a finished diff.
- **Attribution:** every change carries its author, so it's always clear which lines the AI wrote.
- **Selective undo:** undo the AI's edits without touching your own, or the reverse.
- **Mixed teams:** two people and an agent can work in the same file at once.
- **Suggestions or direct edits:** the agent can propose changes for a person to accept, through the same layer.

To be useful, the agent needs the same context people have: the repo at the current commit, the uncommitted live state, run output (tests, logs, errors), and the ability to trigger runs itself. That makes the compute layer the shared backbone of both collaboration and AI.

## Landscape and differentiation

Browser-based development is a crowded category, so "a browser IDE on GitHub" alone is not a differentiator.

| Product | Focus | Gap this platform fills |
| --- | --- | --- |
| **GitHub Codespaces** | Cloud VS Code environments from a repo, set up through `.devcontainer.json` | Single-player by default; no shared diagrams or notebooks |
| **Ona (formerly Gitpod)** | Rebranded and pivoted toward AI agent orchestration | Agents work in the background, not alongside people in a shared session |
| **Replit, StackBlitz, CodeSandbox** | Fast browser coding, prototypes, AI app-building | Aimed at new apps and prototypes more than a team's existing repos |
| **Firebase Studio** | Google's browser IDE for Firebase apps; reportedly sunsetting in 2027 (unconfirmed) | Tied to one ecosystem |

**Where this stands apart:** one live, multiplayer space where code, docs, diagrams, notebooks, run output and AI agents all share the same state, with GitHub as the durable store. Existing tools split these across separate products.

**Adoption wedge:** start with link-based pair and group sessions on a repo (co-editing, a diagram beside the code, shared output), used alongside existing editors rather than replacing them on day one.

## Open questions and risks

- **Compute cost and security:** running untrusted code in the cloud needs sandboxing and limits, and is the most expensive part. Local and in-browser runs can delay it.
- **Developer habits:** people are attached to their local editors, extensions and keybindings. Replacing them head-on is a hard fight; the wedge approach avoids it early.
- **GitHub limits:** API rate limits, 100MB file cap, notebook outputs bloating history. Large data goes to object storage.
- **Merge conflicts:** pushes to GitHub while a live session holds uncommitted edits need a clear merge flow.
- **Secrets and AI keys:** need a vault and usually a backend proxy, not the repo or the browser.
- **Lock-in:** GitHub only at first; GitLab and Bitbucket support would need an abstraction later.

## Sources

- [Cloud Dev Environments Compared: Codespaces vs Gitpod vs CodeSandbox](https://dev.to/jangwook_kim_e31e7291ad98/cloud-dev-environments-compared-codespaces-vs-gitpod-vs-codesandbox-1kmh)
- [6 Web-Based IDEs for Developers](https://dev.to/riteshkokam/6-web-based-ides-for-developers-1e78)
- [Cloud IDE on phone (Firebase Studio sunset report)](https://cosyra.com/guides/cloud-ide-on-phone.html)
