import { FileCode2, FilePlus2, FolderPlus, PencilRuler, RefreshCw, Search, X } from "lucide-react";
import { useState } from "react";
import { getGithubChanges, type Workspace, type WorkspaceFile } from "../workspace";
import { FileExplorer } from "./FileExplorer";
import type { Selection } from "./types";
import type { CollapsedFolders } from "./useCollapsedFolders";
import type { ExplorerActions } from "./useExplorerActions";
import type { Navigate } from "./useWorkspaceSelection";

type Props = {
  workspace: Workspace;
  selection: Selection;
  navigate: Navigate;
  actions: ExplorerActions;
  collapse: CollapsedFolders;
  search: string;
  onSearchChange: (value: string) => void;
  onCreateFile: (type: WorkspaceFile["type"]) => void;
  onCreateFolder: () => void;
  onSync: () => void;
  syncDisabled: boolean;
  syncDisabledReason: string;
  branch?: string;
  branches?: string[];
  branchesLoading?: boolean;
  branchError?: string;
  branchDisabledReason?: string;
  onBranchChange?: (branch: string) => void;
  onCreateBranch?: (branch: string) => void;
  onRetryBranches?: () => void;
};

export function ExplorerPanel({
  workspace,
  selection,
  navigate,
  actions,
  collapse,
  search,
  onSearchChange,
  onCreateFile,
  onCreateFolder,
  onSync,
  syncDisabled,
  syncDisabledReason,
  branch,
  branches,
  branchesLoading = false,
  branchError = "",
  branchDisabledReason = "",
  onBranchChange,
  onCreateBranch,
  onRetryBranches,
}: Props) {
  const [newBranch, setNewBranch] = useState("");
  const deleted = workspace.githubBase ? getGithubChanges(workspace).deleted : [];
  return (
    <>
      <button
        className="sync-button"
        onClick={onSync}
        disabled={syncDisabled}
        title={syncDisabled ? syncDisabledReason : "Review and sync workspace changes to GitHub"}
      >
        <RefreshCw size={15} />
        Sync to GitHub
      </button>
      {syncDisabled && syncDisabledReason && <p className="sync-hint">{syncDisabledReason}</p>}
      {branch !== undefined && (
        <div className="branch-controls">
          <label htmlFor="github-branch">Branch</label>
          <select
            id="github-branch"
            value={branch}
            onChange={(event) => onBranchChange?.(event.target.value)}
            disabled={branchesLoading || Boolean(branchDisabledReason)}
          >
            {!branches?.includes(branch) && branch && <option value={branch}>{branch}</option>}
            {branches?.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
          {branchesLoading && <p className="sync-hint">Loading branches…</p>}
          {branchDisabledReason && <p className="sync-hint">{branchDisabledReason}</p>}
          {branchError && <p className="auth-error" role="alert">{branchError}</p>}
          {branchError && onRetryBranches && (
            <button type="button" className="workspace-menu-action" onClick={onRetryBranches}>
              Refresh branches
            </button>
          )}
          {onCreateBranch && (
            <form
              className="branch-create"
              onSubmit={(event) => {
                event.preventDefault();
                if (!newBranch.trim()) return;
                onCreateBranch(newBranch.trim());
                setNewBranch("");
              }}
            >
              <input
                value={newBranch}
                onChange={(event) => setNewBranch(event.target.value)}
                aria-label="New branch name"
                placeholder="New branch"
                disabled={Boolean(branchDisabledReason)}
              />
              <button type="submit" disabled={!newBranch.trim() || Boolean(branchDisabledReason)}>
                Create
              </button>
            </form>
          )}
        </div>
      )}
      <label className="search-field explorer-search">
        <Search size={15} />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Find anything..."
          aria-label="Search files"
        />
        {search && (
          <button
            className="search-clear"
            onClick={() => onSearchChange("")}
            aria-label="Clear search"
            type="button"
          >
            <X size={14} />
          </button>
        )}
      </label>

      <div className="section-actions">
        <button
          className="icon-button small-icon"
          onClick={() => onCreateFile("markdown")}
          aria-label="Create note"
          title="Create note"
        >
          <FilePlus2 size={15} />
        </button>
        <button
          className="icon-button small-icon"
          onClick={() => onCreateFile("excalidraw")}
          aria-label="Create drawing"
          title="Create drawing"
        >
          <PencilRuler size={15} />
        </button>
        <button
          className="icon-button small-icon"
          onClick={() => onCreateFile("code")}
          aria-label="Create code file"
          title="Create code file"
        >
          <FileCode2 size={15} />
        </button>
        <button
          className="icon-button small-icon"
          onClick={onCreateFolder}
          aria-label="Create folder"
          title="Create folder"
        >
          <FolderPlus size={15} />
        </button>
      </div>

      {actions.error && (
        <div className="explorer-error" role="alert">
          <span>{actions.error}</span>
          <button onClick={actions.clearError} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}

      {workspace.githubBase && <div className="explorer-change-heading">Uncommitted changes</div>}
      <FileExplorer
        workspace={workspace}
        query={search}
        selection={selection}
        navigate={navigate}
        actions={actions}
        collapse={collapse}
      />
      {deleted.length > 0 && (
        <div className="explorer-deleted" aria-label="Deleted uncommitted files">
          <strong>Deleted from workspace</strong>
          {deleted.map((path) => <div key={path} title={path}>D {path}</div>)}
        </div>
      )}
    </>
  );
}
