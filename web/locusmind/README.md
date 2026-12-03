# locusmind

A React, TypeScript, and Zod workspace for Markdown notes and Excalidraw scene
files.

## Run locally

```sh
pnpm install
pnpm dev
```

Run `pnpm build` to type-check and create a production build.
Run `node --test tests/github.test.mjs` with Node.js 24 or newer to test the
repository-selection data flow.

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
a commit message, and commit them to the selected repository branch. The sync preserves
other repository files and refuses to proceed if the branch has changed since
the import or if a path conflicts with a non-regular file. Reselect the
repository and review the resulting changes before retrying. For an empty
repository, all new files are included in one Git Data commit. Protected
branches, missing write permissions, expired authorization, and GitHub rate
limits are reported with recovery guidance. Changes made locally during a sync
remain in the workspace and are not included in that commit.

## Current scope

The app supports browsing, searching, creating, editing, renaming, deleting,
and downloading workspace files. Markdown uses a text editor with a rendered
preview. Code files use CodeMirror 6, with language support for
JavaScript/TypeScript, Python, HTML, CSS, and JSON. Drawings use the Excalidraw canvas. Users can
continue as a guest or authenticate with GitHub through Firebase Auth.
For Markdown, **Split** shows the editor and live preview side by side. Drag
the divider to resize them, or focus it and use the arrow keys (Shift for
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
