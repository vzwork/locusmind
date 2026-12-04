# locusmind

A React, TypeScript, and Zod workspace for Markdown notes and Excalidraw scene
files.

## Run locally

```sh
pnpm install
pnpm dev
```

Run `pnpm build` to type-check and create a production build.
Run `node --test --test-concurrency=1 tests/*.test.mjs` with Node.js 24 or newer to test editor,
repository, merge, and peer-sync behavior.

## Firebase Hosting

After configuring `.env.local` as described below, build and deploy from this
directory:

```sh
pnpm build
pnpm dlx firebase-tools deploy --only hosting --project YOUR_FIREBASE_PROJECT_ID
```

Firebase Hosting serves the generated `dist/` directory, rewrites SPA routes
to `index.html`, and applies a Content Security Policy. The policy permits
inline styles used by the UI and fonts loaded by Excalidraw from `esm.sh`,
plus the Google API script used by Firebase popup authentication. It does not
allow inline scripts. It applies to Hosting, not the Vite development server.

The old GitHub App exchange function is no longer deployed by this project.
If it was deployed previously, remove it separately after confirming no
deployed clients still use it.

## GitHub sign-in and repository access

1. Create a Firebase project and register a web app.
2. Copy `.env.example` to `.env.local` and fill in the Firebase web app values.
3. In Firebase Console, enable **Authentication → Sign-in method → GitHub**.
   Register a GitHub OAuth App with the callback URL shown by Firebase, then
   enter its client ID and secret in the Firebase provider settings.
4. Add the local and production hostnames under Firebase Authentication's
   authorized domains.

For automatic redirect re-authorization, serve the app over HTTPS on the
same host configured as `VITE_FIREBASE_AUTH_DOMAIN`. For example, use the
Firebase Hosting `PROJECT_ID.firebaseapp.com` domain and configure the GitHub
OAuth App callback as `https://PROJECT_ID.firebaseapp.com/__/auth/handler`.
For `web.app` or custom domains, follow Firebase's [redirect setup guidance](https://firebase.google.com/docs/auth/web/redirect-best-practices)
and update the OAuth callback accordingly. GitHub OAuth Apps have one callback
URL, so changing it can affect existing clients.

The OAuth App client secret belongs in Firebase, never in `.env.local` or
frontend code. Firebase handles the OAuth exchange and the app requests the
`repo` scope, including read and write access to private repositories.
The GitHub token lives only in Redux memory; Redux DevTools is disabled, and
tokens saved by older versions are removed from local storage on startup.
After a reload, the app automatically redirects to re-authorize the same GitHub
account on a matching HTTPS auth domain. On localhost or other mismatched
domains, it attempts a popup instead. Browsers may block automatic popups; if
that happens, use **Reconnect GitHub** to open it. If GitHub rejects a revoked
or expired token, reconnect again. Firebase and GitHub configuration is
optional for guest access.

Visitors open the guest workspace by default unless already signed in. Use
**Sign in** in the workspace to open the GitHub sign-in screen. The guest
workspace is stored in the browser and remains available on return. It is
separate from signed-in workspaces and is not merged when signing in. Clearing
browser storage removes locally stored workspaces.

Guests can open a public repository from the repository dropdown by entering
`owner/repository`. Public imports and branch lists use unauthenticated GitHub
requests and are subject to GitHub's lower anonymous rate limits. Guests can
edit their local workspace but must sign in to create branches or sync.

The selected repository appears in the URL as `?repo=owner/repository`, while
the file or folder remains in the URL hash. Opening a repository link imports
it into the current workspace, preserving local files as described below.
Private repositories require access through the signed-in GitHub account.

After GitHub sign-in, signed-in users can open the repository dropdown at the
bottom of the sidebar and select a repository. The app loads a cached file tree for
the chosen branch and imports supported text files, including Markdown and
common code/config formats, plus Excalidraw files. Individual files larger than
2 MB and binary/unsupported files are left out of the editor.
Existing local files are preserved if paths overlap. GitHub organization restrictions
may limit the repositories shown. Archived and read-only repositories cannot
be selected. Use **Refresh repositories** to update the background-loaded list.
Use **Create repository** in the dropdown to create an empty repository under
the signed-in GitHub account, choosing private or public visibility. Creation
does not switch repositories; select the new repository to import it.
The selected repository appears in the repository dropdown. The imported
repository and its base commit are stored with the workspace in this browser.
Folders are collapsed when a repository is selected or its workspace is reloaded.
RTK Query loads and caches the repository list. If GitHub rejects the token,
repository access is cleared and the user can reconnect without signing out.
Selecting the same repository again imports newly added remote files and updates
the comparison base; previously deleted local files remain deleted. Import is read-only.

Use the branch selector to switch branches or create a branch from the current
commit. Switching is disabled while there are uncommitted repository changes.
Use **Sync to GitHub** to review additions, modifications, and deletions, enter
a commit message, and commit them to the selected repository branch. The sync
reads open files from their live Yjs documents when it starts. If the branch
moved since import, locusmind fetches the new branch state, merges one-sided
changes, and asks you to choose local or GitHub versions for files changed on
both sides. It refuses to overwrite non-regular GitHub files. For an empty
repository, all new files are included in one Git Data commit. Protected
branches, missing write permissions, expired authorization, and GitHub rate
limits are reported with recovery guidance. Edits made after a sync starts stay
uncommitted in the workspace.

## Live documents (Phase 2)

Every open editor tab has a Yjs document. Code and Markdown editors use the
CodeMirror Yjs binding; Excalidraw content is also kept in a Y.Text document.
Yjs updates are persisted in IndexedDB and synchronized between tabs in the
same browser. Workspace file data remains available through the existing
browser workspace storage.

For one-to-one live sync between browsers, use **Connect peer**:

1. Both people open their workspaces. The host chooses **Host workspace** and
   creates an offer; the joiner chooses **Join workspace**, pastes the offer,
   and creates an answer. If the host selected a repository, its name and branch
   are included in the offer. A guest imports that public repository and branch
   before creating the answer. Private repositories require GitHub sign-in and
   must be opened by the signed-in joiner.
   Import preserves existing local files. Switching branches is blocked when
   there are uncommitted changes and replaces the previous branch's tracked files.
2. The joiner sends the answer to the host, who pastes it and selects
   **Connect**. Exchange both codes privately over a trusted channel.
3. The joiner reviews the differing matching files and explicitly accepts the
   host's current versions. This replaces the joiner's contents for those
   files. Files without matching paths and types are left untouched.

The connection uses WebRTC without a sync or signaling server. STUN and TURN
can be configured in the connection panel; credentials stay in memory and are
not saved. Without STUN/TURN, connections may be limited to reachable local
networks. STUN services see network addresses; TURN may relay encrypted
traffic. Connection codes can expose network addresses and must only be shared
with trusted peers. Possession of the codes grants editing access: GitHub
repository permissions are not checked.

Changes to matching Markdown, code, and Excalidraw files synchronize while the
connection is active. Different drawing shapes can merge; concurrent changes
to the same shape resolve to one complete version. File and folder creation,
deletion, and renaming are not synchronized; changing the workspace file list
disconnects the peer. Encoded protocol messages are limited to 32 MB.

Edits are saved locally, not checkpointed on a server. After a disconnect,
exchange new codes and review the host's files again; offline changes are not
automatically merged. Each person still commits using their own GitHub access.

## Current scope

The app supports browsing, searching, creating, editing, renaming, deleting,
and downloading workspace files. Markdown uses a text editor with a rendered
preview. Code files use CodeMirror 6, with language support for
JavaScript/TypeScript, Python, HTML, CSS, and JSON. Drawings use the Excalidraw canvas. Users can
continue as a guest or authenticate with GitHub through Firebase Auth.
Text editor lines wrap to fit, including Markdown in **Edit** and **Split** views.
**Split** shows the editor and live preview side by side. Drag the divider to
resize them, or focus it and use the arrow keys (Shift for
larger steps, Home/End for the limits).
Workspace data is validated with Zod and stored in local storage, separately
for guests and each signed-in account on that browser. Authentication and import
do not automatically sync or commit data to GitHub or Firebase.
Open file tabs, the active tab, and unsaved indicators are kept in Redux UI
state; repository trees and branch lists use RTK Query caching.
The sidebar's **Open Editors** section lists open tabs. Opening a file uses a
replaceable preview tab (shown in italics); double-click its file explorer row,
tab, or Open Editors entry, or edit the file, to keep it open. Closing a tab
does not delete the file.

In the file explorer, green **N** marks files not present in a previously saved
local version and amber **M** marks files whose content or name has changed since
that version. Without a saved version, all files are marked new. These
indicators track versions, not browser auto-save. after importing a repository,
they instead compare paths and contents against the imported GitHub commit,
and deleted files are listed separately. Unsupported/binary files, symbolic
links, submodules, and text files larger than 2 MB are not imported or included
in this comparison.

The explorer's repository or local workspace heading collapses the file tree;
its adjacent buttons create notes, drawings, code files, and folders.
The explorer works like the VS Code file explorer. Folders are listed before
files; click a file to open it, or click a folder to select it and toggle it open
(selecting a folder closes the current file). Selection is reflected in the URL
and supports browser back and forward. Links refer to files in the current
browser workspace, not synced or shared content.
Hover over a folder breadcrumb in the top bar to browse it, or use its button
with a keyboard or touch. Select a file or folder in the list to open it.
Drag the sidebar's right edge to resize it, or focus the divider and use the
arrow keys (Shift for larger steps, Home/End for the limits).

| Action | How |
| --- | --- |
| Navigate | Arrow keys, Home/End; Right expands a folder or enters it, Left collapses it or goes to its parent |
| Open or toggle | Space, or click |
| Rename | Enter or F2 on a row. Enter or clicking away saves a valid name, Escape cancels |
| Delete | Delete (Cmd+Backspace on Mac) on a row, or drag it onto the Trash that appears while dragging |
| Undo delete | Ctrl+Z / Cmd+Z outside editors, or the Undo button in the notification |
| Move | Drag a file or folder onto a folder (or onto a file to move it beside that file). Drop on empty space to move to the top level. Hovering a collapsed folder while dragging opens it |

The folder button creates a folder inside the selected folder or selected
file's folder, or at the workspace root if nothing is selected. When a folder is
selected, new notes and drawings are created inside it. New files and folders
are created with a unique default name and immediately open for inline renaming.

Moves preserve content and cannot overwrite existing files or folders. Folders
cannot be moved into themselves or their descendants, and folders emptied by a
move or delete remain available. Deleting a folder deletes everything inside it;
undo restores it, and refuses to overwrite anything that now uses the same path.

Changing a file's extension between `.md` and `.excalidraw` switches its editor
and discards its existing content, leaving an empty file of the new type.

Realtime Database/Yjs collaboration and AI assistance from
the technical design are not connected yet. Document text remains outside
Redux; it is edited in CodeMirror and will move to Yjs in a later phase.
