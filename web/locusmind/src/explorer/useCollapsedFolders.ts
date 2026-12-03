import { useCallback, useState } from "react";
import type { Workspace } from "../workspace";
import { workspaceFolders } from "./paths";

export function useCollapsedFolders(initialWorkspace: Workspace) {
  const [collapsed, setCollapsed] = useState<string[]>(() =>
    initialWorkspace.githubBase ? workspaceFolders(initialWorkspace) : [],
  );

  const toggle = useCallback((folder: string) => {
    setCollapsed((current) =>
      current.includes(folder)
        ? current.filter((value) => value !== folder)
        : [...current, folder],
    );
  }, []);

  const collapse = useCallback((folder: string) => {
    setCollapsed((current) => (current.includes(folder) ? current : [...current, folder]));
  }, []);

  const collapseAll = useCallback((folders: string[]) => {
    setCollapsed(folders);
  }, []);

  const expand = useCallback((folder: string) => {
    setCollapsed((current) => current.filter((value) => value !== folder));
  }, []);

  // Expands the folder and every ancestor so that something inside is visible.
  const reveal = useCallback((folder: string) => {
    setCollapsed((current) =>
      current.filter((value) => value !== folder && !folder.startsWith(`${value}/`)),
    );
  }, []);

  const remap = useCallback((rewrite: (path: string) => string) => {
    setCollapsed((current) => current.map(rewrite));
  }, []);

  return { collapsed, toggle, collapse, collapseAll, expand, reveal, remap };
}

export type CollapsedFolders = ReturnType<typeof useCollapsedFolders>;
