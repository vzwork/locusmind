# Shared Dev Workspace: Phased Build Plan

Dec 2, 2026 · @Vladislav Zakharov

Eight phases take the platform from a single-player GitHub editor to a shared workspace with AI agents and cloud compute. Each phase ships something usable on its own, and Phase 3 is the first point worth putting in front of other developers.

## Overview

| Phase | Goal | Done when |
| --- | --- | --- |
| **0. Foundations** | App shell, hosting, GitHub sign-in | A user signs in with GitHub and sees their repos |
| **1. Single-player editor** | Edit and commit files from a repo | A multi-file change is edited and committed in one commit |
| **2. Live document layer** | Every open file becomes a Yjs document | Edits survive a reload and sync across two tabs |
| **3. Multi-user sessions** | Pair and group work from a link | Two people co-edit a repo with cursors and commit together |
| **4. Diagrams and notebooks** | Excalidraw and notebooks in the session | A diagram and a notebook are co-edited beside the code |
| **5. Runs (local + browser)** | Run code without paying for cloud compute | Tests run and the output streams to everyone in the session |
| **6. AI** | AI chat, then assisted and delegated agents | Assisted suggestions are accepted live; a delegated proposal is reviewed and merged |
| **7. Cloud compute + analytics** | Sandboxed cloud runs and datasets | Agents and users run tests in the cloud; datasets are queryable |

Phase 3 is the wedge: the first version worth sharing with other developers. Phases 4 to 7 can be reordered based on what early users ask for.

## Session model and access

Work splits by timing, not by who does it: **synchronous** work shares one live diff, and **asynchronous** work produces a separate proposal that is reviewed before merging. Every session is attached to one working branch; every change set is either **shared** (the session's live diff) or **proposed** (a separate diff awaiting review).

| Mode | Who | Diff | Review | Phase |
| --- | --- | --- | --- | --- |
| **Solo** | 1 human | Shared | On commit | 1–2 |
| **Collaborative** | 2+ humans | One shared diff | Live, while working | 3 |
| **Assisted** | Humans + AI in the room | Shared, AI edits arrive as suggestions | Accept or reject inline | 6b |
| **Delegated** | AI working alone | Proposed, stored in the app | Diff review before merge | 6c |

**Access rules**

1. **GitHub is the ceiling.** Effective permission is the session role and the user's GitHub permission, whichever is narrower.
2. **Agents hold no GitHub credentials.** They work on a repo snapshot plus the session's uncommitted edits, and return a proposed change set. An agent only reaches what the person who launched it could see; the agent records "requested by", and its compute is billed to the delegator.
3. **Only humans commit.** Every agent change reaches GitHub when a person approves it and commits from their own browser, with the agent credited as co-author.

| Capability | Owner | Editor | Viewer |
| --- | --- | --- | --- |
| View files, presence, run output | Yes | Yes | Yes |
| Edit the live diff | Yes | Yes | No |
| Commit / push | Yes | Yes, with GitHub write | No |
| Trigger runs | Yes | Configurable | No |
| Start AI agents | Yes | Configurable | No |
| Approve and merge AI proposals | Yes | Configurable | No |
| Invite people, change roles | Yes | No | No |

**Token flow**

| Actor | GitHub access | Lives where | Commits as |
| --- | --- | --- | --- |
| Human, any mode | Own OAuth token | Their browser, memory only | Themselves; co-authors credited |
| Agent, assisted | None; edits go through the sync server | – | The human committer, agent as co-author |
| Agent, delegated | None; works on a snapshot the delegator's browser provides | Snapshot in app storage | The approving human, agent as co-author |
| Cloud run | None; runs on the same snapshot | Inside the sandbox | Doesn't commit |

Open question: in collaborative mode, does only the owner commit the shared diff, or any editor (which needs a commit lock)?

## Phase 0: Foundations

Set up the app shell and GitHub sign-in that every later phase builds on.

- [x] Create the SPA (React + TypeScript + Vite) with Redux Toolkit for local UI state
- [x] Host on Firebase Hosting
- [ ] Configure one GitHub OAuth App in Firebase Authentication, requesting the `repo` scope (no GitHub App)
- [x] Take the GitHub token from the Firebase sign-in result, and retire the local GitHub App code exchange function
- [x] List the signed-in user's repos with RTK Query
- [x] Let guests open public repositories by owner/name; include the selected repository in shareable URLs
- [x] Keep the token in Redux memory only; never persist it or include it in logs
- [x] Re-authorize after a page reload, since the token is memory-only: use a redirect on the matching HTTPS Firebase auth domain and a popup elsewhere
- [x] Add a strict Content Security Policy to reduce XSS risk to the in-memory token
- [x] Keep all GitHub API access behind one module (e.g. `getGitHubClient()`) so the token source can change later

**Done when:** a user signs in with GitHub and sees their repos. Redux holds local UI and query state, not document contents. CodeMirror and Yjs are intentionally deferred to the editor and live-document phases.

**Token handling:** the GitHub token lives only in Redux memory. OAuth App tokens don't expire, so the only re-authorization is after a reload. No token is stored on a server at any phase.

**Decision:** use one GitHub OAuth App for both sign-in and repository access; no GitHub App. Humans act on GitHub with their own OAuth token. Agents and cloud runs never receive GitHub credentials: they work on repo snapshots, and every change reaches GitHub only when a person approves and commits it from their browser. A GitHub App stays optional for later, if bot identity, agent-pushed branches or company customers require it.

**External setup remaining:** register the GitHub OAuth App, enter its client ID and secret in Firebase Authentication, and deploy. An OAuth App allows a single callback URL, which Firebase's sign-in handler uses.

## Phase 1: Single-player editor

Make the app a useful GitHub file editor for one person.

- [x] File tree for a chosen repo and branch, cached with RTK Query
- [x] CodeMirror 6 editor with language packages for code and markdown
- [x] Tabs, active file and unsaved-changes flags in Redux; file text stays in CodeMirror
- [x] Multi-file commits through GitHub's Git Data API (trees and commits)
- [x] Branch switching and creating a branch
- [x] Handle rate limits and errors (expired token, missing permissions)

**Done when:** a multi-file change is edited and committed in one commit.

## Phase 2: Live document layer

Move every open file onto Yjs while the app is still single-player, so multi-user later is just more people joining the same documents.

- [x] Load each opened file into a Yjs document, bound to CodeMirror with `y-codemirror.next`
- [x] Persist uncommitted edits in the browser with IndexedDB
- [x] Connect matching files peer-to-peer with manual WebRTC signaling; retain local-only checkpoints
- [x] Commit from the live state: read each document's current text and commit it to GitHub
- [x] Detect when the branch moved on GitHub under uncommitted edits, and offer a merge

**Done when:** edits survive a reload and sync across two browser tabs.

**Implementation:** Open tabs use Yjs documents persisted through IndexedDB.
Tabs in the same browser synchronize locally. Two peers can exchange connection
codes manually and synchronize matching files over WebRTC, optionally using
user-configured STUN/TURN. The joining peer must accept replacement of
conflicting local contents. Offers include the host's repository and branch;
guests import public repositories before joining. There are no server
checkpoints or GitHub access checks for the peer connection. GitHub sync reads live document text, detects
a moved branch and offers a file-level merge; conflicting files require choosing
the local or GitHub version.

## Phase 3: Multi-user sessions

The wedge: open a link and pair-code on a repo. This is the first version to put in front of other developers.

- [ ] Session links scoped to a repo and branch
- [ ] Access check: only people with access to the repo on GitHub can join
- [ ] Roles (owner, editor, viewer), with effective permission capped by each person's GitHub access
- [ ] Each participant uses their own OAuth token; nobody borrows the owner's access
- [ ] Presence with Yjs awareness: who's here, live cursors and selections with names and colors
- [ ] Follow mode: jump to and track another participant's view
- [ ] Simple session chat or comments
- [ ] Commit policy (owner-only, or any editor with a commit lock) and attribution, with co-authors credited in the commit message

**Done when:** two people co-edit a repo with live cursors and commit their work together.

After this phase, get real users and let their feedback decide the order of phases 4 to 7.

## Phase 4: Diagrams and notebooks

Bring diagrams and notebooks into the same session, on the same sync layer.

- [ ] Excalidraw files (`.excalidraw`) opened and co-edited in the session, saved to the repo
- [ ] Notebooks (`.ipynb`) rendered and co-edited, with cell execution added in Phase 5
- [ ] Strip notebook outputs before committing, to keep git history small
- [ ] Split views: a diagram or notebook beside a code file

The manual two-peer connection supports matching Excalidraw files at the shape
level; full session features and access controls remain pending.

**Done when:** a diagram and a notebook are co-edited beside the code in one session.

## Phase 5: Runs on local and in-browser compute

Run code without paying for cloud machines yet.

- [ ] In-browser runtimes: WebContainers for Node, Pyodide for Python and notebook cells
- [ ] Local agent: a small CLI the user runs on their machine, which connects to the session and executes commands in their checkout
- [ ] Run configs in the repo (test, build, script commands)
- [ ] Shared terminal: output streams to everyone in the session (xterm.js)
- [ ] Run history and status as shared session state

**Done when:** tests run from the session and the output streams to every participant.

## Phase 6: AI integration

Start with AI chat, then add agents that work in the session with people (assisted), then agents that work alone and hand back proposals (delegated).

**6a. AI chat**

- [ ] Provider settings for external AI providers; keys kept in a vault, calls through a backend proxy
- [ ] Chat panel with the open files and selection as context
- [ ] Apply suggested changes to a file with one click

**6b. Assisted agents (synchronous)**

- [ ] Agent runs on the backend as a headless Yjs client and joins the session like a person
- [ ] Edits arrive as suggestions in the shared diff, attributed to the agent, accepted or rejected inline
- [ ] Selective undo: undo the agent's edits without touching people's edits (Yjs UndoManager by origin)
- [ ] No GitHub credentials for the agent: a human commits, with the agent credited as co-author
- [ ] Agent reads run output and can trigger runs through the session's local agent

**6c. Delegated agents (asynchronous)**

- [ ] Start a task from a session: the delegator's browser downloads a repo snapshot at the current commit with their OAuth token, adds the session's uncommitted edits, and uploads it to app storage
- [ ] Agent works on the snapshot on app compute, with no GitHub credentials, and returns a proposed change set (a diff stored in the app)
- [ ] Only roles allowed to start agents can launch one; "requested by" recorded on every task
- [ ] Review screen: diff against the snapshot's base, accept all or hunk by hunk into the live session
- [ ] Approved changes are committed from the reviewer's browser with their OAuth token, agent credited as co-author
- [ ] If the branch moved on GitHub during the task, flag it and offer a merge (same check as Phase 2)
- [ ] Task status, logs and cost shown in the session; compute billed to the delegator

**Done when:** an assisted agent's suggestions are accepted live and undone on their own, and a delegated agent's proposal is reviewed and merged by a person.

## Phase 7: Cloud compute and analytics

Add paid, sandboxed cloud runs and dataset work, the most expensive and riskiest phase.

- [ ] Sandboxed environments (containers or microVMs) defined by a config in the repo, such as `.devcontainer.json`
- [ ] Time, CPU, memory and network limits per run; usage tracking and billing
- [ ] Runs work on a repo snapshot provided by the app; no GitHub credentials inside the sandbox
- [ ] Compute billed to the person who triggered the run, or to the delegator for agent runs; per-role run permissions
- [ ] Agents run tests in the cloud without anyone's machine online
- [ ] Datasets in object storage (S3 or GCS), referenced from the repo, never committed
- [ ] Analytics: query and explore datasets from notebooks, with queries versioned in git
- [ ] Secrets vault for automation and integrations

**Done when:** users and agents run tests in the cloud, and datasets can be queried from a session.
