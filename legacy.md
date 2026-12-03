# Locusmind Feature Summary

Locusmind is a browser-based workspace for organizing thoughts as Markdown
notes and Excalidraw drawings. It is built with React and TypeScript.

## Current features

- **Workspace and storage:** Visitors can start as guests without configuring
  Firebase. Workspaces are saved in browser local storage, separately for guest
  use and each signed-in account on that browser.
- **File explorer:** Browse and search a workspace; create, open, rename, move,
  delete, and download Markdown and Excalidraw files. Folder navigation,
  keyboard controls, drag-and-drop, undo for deletions, and resizable panels
  support everyday file management.
- **Note and drawing editors:** Write Markdown with edit, rendered-preview, or
  resizable split views. Create and edit drawings with the Excalidraw canvas.
- **GitHub account and repositories:** Firebase Authentication can provide
  GitHub sign-in. A GitHub App authorization code is exchanged by a Firebase
  Cloud Function, and RTK Query loads the signed-in user's repositories.
  Signed-in users can create repositories, then import Markdown and Excalidraw
  files from a repository's default branch. Existing local files are preserved
  when paths overlap.
- **Review and sync:** After import, the app tracks the imported commit as a
  comparison baseline. Users can review additions, modifications, and
  deletions before syncing changes to the repository's default branch. Sync
  checks for branch changes and path conflicts; it does not overwrite unrelated
  repository files.
- **Change indicators:** The explorer marks new and modified files relative to
  the saved local version, or relative to the imported GitHub baseline.
  Deletions from an imported repository are shown separately.
- **Validation and recovery:** Workspace data is validated with Zod. Invalid
  drawings show an error and can be downloaded to recover their contents.

## Storage and security behavior

Guest and signed-in workspaces remain separate; signing in does not merge them.
Authentication and repository import do not automatically sync workspace
content. GitHub sync is an explicit user action. The GitHub App access token is kept in
Redux memory only and is removed on sign-out; refreshing the page requires
reauthorization. Firebase and GitHub App configuration is optional for guest
use.

## Not implemented

The technical design also describes shared live workspaces, presence and
collaborator roles, Yjs-based real-time editing, automatic GitHub checkpoints,
and an AI assistant that edits workspace files. These are design proposals,
not current app features.
