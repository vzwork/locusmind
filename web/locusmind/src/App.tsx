import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  Check,
  Circle,
  Github,
  PanelLeftOpen,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import {
  createStarterWorkspace,
  getFileName,
  loadWorkspace,
  mergeGithubFiles,
  persistWorkspace,
  mergeGithubBranch,
  type GithubMergeChoice,
  type GithubBase,
  type WorkspaceFile,
} from "./workspace";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  auth,
  isFirebaseConfigured,
  reconnectGithub,
  restoreGithubSession,
  signInWithGithub,
  signOutFromFirebase,
} from "./firebase";
import { clearGithubToken, setGithubToken } from "./app/authSlice";
import { setSidebarOpen, setSidebarWidth, setSplitPosition, setViewMode } from "./app/uiSlice";
import {
  clearEditorTabs,
  closeEditorTab,
  openEditorTab,
  pinEditorTab,
  setActiveEditorTab,
  setEditorTabDirty,
  updateEditorTabs,
} from "./app/editorSlice";
import { useAppDispatch, useAppSelector, useAppStore } from "./app/hooks";
import { githubApi, useGetGithubBranchesQuery, useLazyGetGithubRepositoryTreeQuery } from "./services/githubApi";
import { removeLegacyGithubTokens } from "./legacyGithubTokens";
import { Sidebar } from "./components/Sidebar";
import { Breadcrumbs } from "./components/Breadcrumbs";
import { RepositoryPicker } from "./components/RepositoryPicker";
import { createGithubBranch, getGithubSyncChanges, GithubAuthorizationError, GithubBranchChangedError, importGithubRepository, loadSelectedRepository, repositoryNameFromUrl, resolveGithubRepository, saveSelectedRepository, syncGithubWorkspace, urlWithRepository, type SelectedRepository } from "./github";
import { useGithubRepositories } from "./useGithubRepositories";
import { ExplorerPanel } from "./explorer/ExplorerPanel";
import { workspaceFolders } from "./explorer/paths";
import type { Notice } from "./explorer/types";
import { useCollapsedFolders } from "./explorer/useCollapsedFolders";
import { useExplorerActions } from "./explorer/useExplorerActions";
import { useWorkspaceSelection } from "./explorer/useWorkspaceSelection";
import { CodeEditor } from "./components/CodeEditor";
import { PeerConnection, type PeerRepository } from "./components/PeerConnection";
import { openLiveDocument, type LiveFileDocument } from "./liveDocuments";

const DrawingEditor = lazy(() => import("./DrawingEditor"));

function getQueryError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "object" && error !== null) {
    const queryError = error as { status?: unknown; data?: unknown; error?: unknown };
    const dataMessage = typeof queryError.data === "string"
      ? queryError.data
      : typeof queryError.data === "object" && queryError.data !== null &&
          "message" in queryError.data && typeof queryError.data.message === "string"
        ? queryError.data.message
        : "";
    const message = dataMessage || (typeof queryError.error === "string" ? queryError.error : "GitHub request failed.");
    if (queryError.status === 401) return new GithubAuthorizationError(message);
    return new Error(message);
  }
  return new Error("GitHub request failed.");
}

function mergePreview(file: WorkspaceFile | undefined, deletedLabel: string): string {
  if (!file) return deletedLabel;
  if (!file.content) return "(empty file)";
  return file.content.length > 1_000
    ? `${file.content.slice(0, 1_000)}\n... (truncated)`
    : file.content;
}

type WorkspaceDialog =
  | { type: "reset" }
  | { type: "sync"; base: GithubBase; files: WorkspaceFile[]; message: string }
  | { type: "merge"; base: GithubBase; localFiles: WorkspaceFile[]; remoteBase: GithubBase; choices: Record<string, GithubMergeChoice>; error?: string };

export default function App() {
  const dispatch = useAppDispatch();
  const store = useAppStore();
  const githubToken = useAppSelector((state) => state.auth.githubToken);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState("");
  const [signInPending, setSignInPending] = useState(false);
  const [showAuthScreen, setShowAuthScreen] = useState(false);
  const previousUserId = useRef<string | null>(null);

  useEffect(() => {
    try {
      removeLegacyGithubTokens(localStorage);
    } catch {
      setAuthError("Could not remove old GitHub tokens from browser storage. Clear this site's browser storage.");
    }
  }, []);

  useEffect(() => {
    if (!auth) {
      setAuthLoading(false);
      return;
    }

    const firebaseAuth = auth;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    async function initialize() {
      try {
        const session = await restoreGithubSession();
        if (!active) return;
        if (session) {
          if (firebaseAuth.currentUser?.uid !== session.userId) {
            throw new Error("The signed-in account changed. Please sign in again.");
          }
          previousUserId.current = session.userId;
          dispatch(setGithubToken(session.token));
        }
      } catch (error) {
        if (!active) return;
        setAuthError(error instanceof Error ? error.message : "Could not reconnect GitHub.");
      }
      if (!active) return;
      unsubscribe = onAuthStateChanged(
        firebaseAuth,
        (nextUser) => {
          if (previousUserId.current !== (nextUser?.uid ?? null)) {
            dispatch(clearGithubToken());
            dispatch(githubApi.util.resetApiState());
          }
          setUser(nextUser);
          previousUserId.current = nextUser?.uid ?? null;
          if (nextUser) setShowAuthScreen(false);
          setAuthLoading(false);
        },
        (error) => {
          setAuthError(error.message);
          setAuthLoading(false);
        },
      );
    }
    void initialize();
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [dispatch]);

  async function handleReconnect(currentUser: User) {
    setAuthError("");
    setSignInPending(true);
    try {
      const session = await reconnectGithub(currentUser);
      if (auth?.currentUser?.uid !== session.userId) {
        throw new Error("The signed-in account changed. Please sign in again.");
      }
      dispatch(setGithubToken(session.token));
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not reconnect GitHub.");
    } finally {
      setSignInPending(false);
    }
  }

  const handleAuthorizationExpired = useCallback((message: string) => {
    if (!user || !githubToken || auth?.currentUser?.uid !== user.uid ||
        store.getState().auth.githubToken !== githubToken) return;
    dispatch(clearGithubToken());
    dispatch(githubApi.util.resetApiState());
    setAuthError(`${message} Reconnect GitHub to continue.`);
  }, [dispatch, githubToken, store, user]);

  async function handleSignIn() {
    setSignInPending(true);
    setAuthError("");
    try {
      const session = await signInWithGithub();
      if (auth?.currentUser?.uid !== session.userId) {
        throw new Error("The signed-in account changed. Please sign in again.");
      }
      previousUserId.current = session.userId;
      setUser(auth.currentUser);
      dispatch(setGithubToken(session.token));
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : "Could not sign in with GitHub.",
      );
    } finally {
      setSignInPending(false);
    }
  }

  async function handleSignOut() {
    setAuthError("");
    try {
      await signOutFromFirebase();
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : "Could not sign out.",
      );
    }
  }

  function handleGuestEntry() {
    setAuthError("");
    setShowAuthScreen(false);
  }

  function handleGuestExit() {
    setAuthError("");
    setShowAuthScreen(true);
  }

  if (authLoading || signInPending) {
    return (
      <main className="auth-screen" aria-busy="true">
        <p className="auth-loading">
          <span className="loading-spinner" aria-hidden="true" />
          {signInPending ? "Connecting to GitHub…" : "Checking your sign-in…"}
        </p>
      </main>
    );
  }

  if (!user && showAuthScreen) {
    return (
      <AuthScreen
        setupRequired={!isFirebaseConfigured}
        pending={signInPending}
        error={authError}
        onSignIn={handleSignIn}
        onGuestEntry={handleGuestEntry}
      />
    );
  }

  return (
    <WorkspaceApp
      key={user ? `user:${user.uid}` : "guest"}
      user={user}
      githubToken={githubToken}
      authError={authError}
      onReconnect={() => { if (user) void handleReconnect(user); }}
      onAuthorizationExpired={handleAuthorizationExpired}
      onSignOut={user ? handleSignOut : handleGuestExit}
    />
  );
}

type AuthScreenProps = {
  setupRequired: boolean;
  pending: boolean;
  error: string;
  onSignIn: () => void;
  onGuestEntry: () => void;
};

function AuthScreen({ setupRequired, pending, error, onSignIn, onGuestEntry }: AuthScreenProps) {
  return (
    <main className="auth-screen">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">
            <Sparkles size={16} strokeWidth={2.2} />
          </div>
          <span className="brand-name">locusmind</span>
        </div>
        <h1 id="auth-title">A space to think, connected to you.</h1>
        <p className="auth-description">
          Sign in with GitHub or continue as a guest to open your workspace.
        </p>
        <p className="auth-permission">
          GitHub sign-in requests repository access, including private repositories.
        </p>
        {setupRequired ? (
          <p className="auth-setup-message" role="status">
            Configure Firebase Auth and its GitHub provider before enabling GitHub sign-in.
          </p>
        ) : (
          <button
            className="github-sign-in"
            onClick={onSignIn}
            disabled={pending}
          >
            <Github size={18} />
            {pending ? "Connecting to GitHub…" : "Continue with GitHub"}
          </button>
        )}
        <button className="guest-sign-in" onClick={onGuestEntry} disabled={pending}>
          Continue as guest
        </button>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <p className="auth-footnote">
          Your notes are stored in this browser. Guest and GitHub workspaces
          are separate; signing in does not merge or sync them.
        </p>
      </section>
    </main>
  );
}

type WorkspaceAppProps = {
  user: User | null;
  githubToken: string | null;
  authError: string;
  onReconnect: () => void;
  onAuthorizationExpired: (message: string) => void;
  onSignOut: () => void;
};

function WorkspaceApp({ user, githubToken, authError, onReconnect, onAuthorizationExpired, onSignOut }: WorkspaceAppProps) {
  const dispatch = useAppDispatch();
  const { sidebarOpen, sidebarWidth, splitPosition, viewMode } = useAppSelector((state) => state.ui);
  const editorTabs = useAppSelector((state) => state.editor.tabs);
  const activeTabId = useAppSelector((state) => state.editor.activeFileId);
  const userId = user?.uid ?? null;
  const githubRepositories = useGithubRepositories(githubToken);
  const [initialState] = useState(() => loadWorkspace(userId));
  const [workspace, setWorkspace] = useState(initialState.workspace);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const importRequest = useRef<ReturnType<typeof loadRepositoryTree> | null>(null);
  const importController = useRef<AbortController | null>(null);
  const syncController = useRef<AbortController | null>(null);
  const [storageError, setStorageError] = useState(initialState.error);
  const [canPersist, setCanPersist] = useState(initialState.error === null);
  const [search, setSearch] = useState("");
  const documentRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialog, setDialog] = useState<WorkspaceDialog | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [repositoryPickerOpen, setRepositoryPickerOpen] = useState(false);
  const [importingRepository, setImportingRepository] = useState(false);
  const [creatingRepository, setCreatingRepository] = useState(false);
  const [branchActionPending, setBranchActionPending] = useState(false);
  const [repositoryState] = useState(() => {
    try {
      return { repository: initialState.workspace.githubBase?.repository ?? (userId ? loadSelectedRepository(userId) : null), error: "" };
    } catch {
      return { repository: null, error: "Could not read the selected GitHub repository from browser storage." };
    }
  });
  const [repository, setRepository] = useState(repositoryState.repository);
  const [urlRepository, setUrlRepository] = useState(() => repositoryNameFromUrl(new URL(window.location.href)));
  const repositoryRef = useRef(repository);
  repositoryRef.current = repository;
  const [repositoryError, setRepositoryError] = useState(repositoryState.error);
  const [branch, setBranch] = useState(initialState.workspace.githubBase?.branch ?? "");
  const branchesQuery = useGetGithubBranchesQuery(repository ?? skipToken, { skip: Boolean(user && !githubToken) });
  const [loadRepositoryTree] = useLazyGetGithubRepositoryTreeQuery();

  const expireAuthorization = useCallback((message: string) => {
    if (canPersist) {
      try {
        persistWorkspace(userId, workspaceRef.current);
      } catch {
        message += " Could not save the latest workspace changes in browser storage.";
      }
    } else {
      message += " The workspace could not be saved because of a storage error.";
    }
    onAuthorizationExpired(message);
  }, [canPersist, onAuthorizationExpired, userId]);

  useEffect(() => {
    if (githubRepositories.authorizationFailed) expireAuthorization(githubRepositories.error);
  }, [githubRepositories.authorizationFailed, githubRepositories.error, expireAuthorization]);

  useEffect(() => {
    if (branchesQuery.error && getQueryError(branchesQuery.error) instanceof GithubAuthorizationError) {
      expireAuthorization(getQueryError(branchesQuery.error).message);
    }
  }, [branchesQuery.error, expireAuthorization]);

  useEffect(() => {
    const branchData = branchesQuery.currentData;
    if (!repository || !branchData) return;
    const existing = workspaceRef.current.githubBase?.repository.id === repository.id
      ? workspaceRef.current.githubBase.branch
      : "";
    setBranch(existing && branchData.branches.includes(existing) ? existing : branchData.defaultBranch);
  }, [branchesQuery.currentData, repository?.id]);

  useEffect(() => () => {
    importRequest.current?.abort();
    importController.current?.abort();
    syncController.current?.abort();
  }, []);

  const collapse = useCollapsedFolders(initialState.workspace);
  const { selection, locationError, activeFile, navigate } = useWorkspaceSelection(
    workspace,
    collapse.reveal,
  );
  const [liveDocuments, setLiveDocuments] = useState<Map<string, LiveFileDocument>>(() => new Map());
  const [liveDocumentError, setLiveDocumentError] = useState("");
  const [peerActive, setPeerActive] = useState(false);
  const [peerVisible, setPeerVisible] = useState(false);
  const peerStructure = useRef("");
  const liveDocumentsRef = useRef(liveDocuments);
  liveDocumentsRef.current = liveDocuments;
  const updateFileRef = useRef<(fileId: string, changes: Partial<WorkspaceFile>) => void>(() => {});

  const workspaceStructure = JSON.stringify(workspace.files.map(({ id, path, type }) => [id, path, type]));
  const openFileIds = (peerActive ? workspace.files.map((file) => file.id) : editorTabs.map((tab) => tab.fileId)).join(",");
  useEffect(() => {
    if (peerActive && peerStructure.current !== workspaceStructure) {
      setPeerActive(false);
      setPeerVisible(false);
      setNotice({ message: "Peer sync disconnected because the workspace file list changed." });
    }
  }, [peerActive, workspaceStructure]);

  useEffect(() => {
    let active = true;
    const sessions = new Map<string, LiveFileDocument>();
    const observers = new Map<string, () => void>();
    setLiveDocuments(new Map());
    liveDocumentsRef.current = new Map();
    setLiveDocumentError("");

    const files = openFileIds
      .split(",")
      .filter(Boolean)
      .map((fileId) => workspaceRef.current.files.find((file) => file.id === fileId))
      .filter((file): file is WorkspaceFile => Boolean(file));

    void Promise.all(files.map(async (file) => {
      try {
        const session = await openLiveDocument({
          workspaceId: workspace.id,
          fileId: file.id,
          initialContent: file.content,
        });
        if (!active) {
          void session.destroy();
          return;
        }
        const observer = () => updateFileRef.current(file.id, { content: session.text.toString() });
        session.text.observe(observer);
        sessions.set(file.id, session);
        observers.set(file.id, observer);
        const next = new Map(sessions);
        liveDocumentsRef.current = next;
        setLiveDocuments(next);
        observer();
      } catch (error) {
        if (active) {
          setLiveDocumentError(error instanceof Error ? error.message : "Could not open a live document.");
        }
      }
    }));

    return () => {
      active = false;
      for (const [fileId, session] of sessions) {
        const observer = observers.get(fileId);
        if (observer) session.text.unobserve(observer);
        void session.destroy();
      }
      sessions.clear();
      liveDocumentsRef.current = new Map();
    };
  }, [openFileIds, userId, workspace.id]);

  useEffect(() => {
    if (!activeFile) {
      dispatch(setActiveEditorTab(null));
      return;
    }
    const githubBase = workspace.githubBase;
    const baseFile = githubBase && repository && githubBase.repository.id === repository.id
      ? githubBase.files.find((file) => file.path === activeFile.path)
      : undefined;
    dispatch(openEditorTab({
      fileId: activeFile.id,
      path: activeFile.path,
      isDirty: githubBase
        ? !baseFile || baseFile.content !== activeFile.content
        : undefined,
    }));
  }, [activeFile?.content, activeFile?.id, activeFile?.path, dispatch, repository?.id, workspace.githubBase]);
  const explorer = useExplorerActions({
    workspace,
    setWorkspace,
    selection,
    activeFile,
    navigate,
    collapse,
    notify: setNotice,
    undoEnabled: dialog === null && !repositoryPickerOpen,
  });

  useEffect(() => {
    if (!canPersist) return;
    const timeout = window.setTimeout(() => {
      try {
        persistWorkspace(userId, workspace);
        setStorageError(null);
      } catch {
        setStorageError("Could not save this workspace in browser storage.");
      }
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [workspace, canPersist, userId]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 2800);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    const base = workspace.githubBase;
    const baseFiles = base && repository && base.repository.id === repository.id
      ? new Map(base.files.map((file) => [file.path, file.content]))
      : null;
    dispatch(updateEditorTabs(workspace.files.map((file) => ({
      fileId: file.id,
      path: file.path,
      isDirty: baseFiles ? !baseFiles.has(file.path) || baseFiles.get(file.path) !== file.content : undefined,
    }))));
  }, [dispatch, repository?.id, workspace.files, workspace.githubBase]);

  function activateTab(fileId: string) {
    const file = workspace.files.find((candidate) => candidate.id === fileId);
    if (!file) return;
    dispatch(setActiveEditorTab(fileId));
    navigate({ type: "file", id: file.id }, file.path);
  }

  function closeTab(fileId: string) {
    const tabIndex = editorTabs.findIndex((tab) => tab.fileId === fileId);
    const remaining = editorTabs.filter((tab) => tab.fileId !== fileId);
    dispatch(closeEditorTab(fileId));
    if (activeTabId === fileId) {
      const next = remaining[Math.max(0, tabIndex - 1)];
      const file = next && workspace.files.find((candidate) => candidate.id === next.fileId);
      if (file) navigate({ type: "file", id: file.id }, file.path);
      else navigate(null, "");
    }
  }

  function updateFile(fileId: string, changes: Partial<WorkspaceFile>) {
    if (changes.content !== undefined && workspaceRef.current.files.find((file) => file.id === fileId)?.content === changes.content) return;
    if (changes.content !== undefined) {
      const liveDocument = liveDocumentsRef.current.get(fileId);
      if (liveDocument && liveDocument.text.toString() !== changes.content) {
        liveDocument.document.transact(() => {
          liveDocument.text.delete(0, liveDocument.text.length);
          if (changes.content) liveDocument.text.insert(0, changes.content);
        });
      }
    }
    dispatch(pinEditorTab(fileId));
    dispatch(setEditorTabDirty({ fileId, isDirty: true }));
    setWorkspace((current) => ({
      ...current,
      files: current.files.map((file) =>
        file.id === fileId
          ? { ...file, ...changes, updatedAt: new Date().toISOString() }
          : file,
      ),
    }));
  }
  updateFileRef.current = updateFile;

  function resizeSplit(clientX: number) {
    const bounds = documentRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 12) return;
    const position = ((clientX - bounds.left - 6) / (bounds.width - 12)) * 100;
    dispatch(setSplitPosition(position));
  }

  function addFile(type: WorkspaceFile["type"]) {
    explorer.createFile(type);
    setSearch("");
    dispatch(setSidebarOpen(true));
    dispatch(setViewMode("edit"));
  }

  function addFolder() {
    explorer.createFolder();
    setSearch("");
    dispatch(setSidebarOpen(true));
  }

  function resetWorkspace() {
    setDialog({ type: "reset" });
  }

  async function importBranch(next: SelectedRepository, nextBranch?: string, signal?: AbortSignal) {
    if (user && !githubToken) throw new GithubAuthorizationError("Reconnect GitHub to import a repository.");
    const request = loadRepositoryTree({ repository: next, branch: nextBranch }, true);
    const controller = new AbortController();
    const abort = () => { request.abort(); controller.abort(); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    importRequest.current = request;
    importController.current = controller;
    try {
      const tree = await request.unwrap();
      return await importGithubRepository(next, githubToken, controller.signal, nextBranch, tree);
    } finally {
      signal?.removeEventListener("abort", abort);
      if (importRequest.current === request) importRequest.current = null;
      if (importController.current === controller) importController.current = null;
    }
  }

  async function submitDialog(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialog) return;

    if (dialog.type === "sync") {
      if (!githubToken || syncController.current) return;
      const controller = new AbortController();
      syncController.current = controller;
      setSyncing(true);
      setSyncError("");
      let filesAtCommit: WorkspaceFile[] = [];
      try {
        filesAtCommit = workspaceRef.current.files.map((file) => {
          const liveDocument = liveDocumentsRef.current.get(file.id);
          return liveDocument
            ? { ...file, content: liveDocument.text.toString() }
            : file;
        });
        const commit = await syncGithubWorkspace(dialog.base, filesAtCommit, githubToken, controller.signal, dialog.message);
        if (controller.signal.aborted) return;
        dispatch(githubApi.util.invalidateTags([{ type: "GithubTree", id: dialog.base.repository.id }]));
        const currentBase = workspaceRef.current.githubBase;
        if (currentBase?.repository.id !== dialog.base.repository.id || currentBase.commit !== dialog.base.commit) {
          throw new Error("Changes were committed, but the workspace changed during sync. Reselect the repository to refresh its baseline.");
        }
        setWorkspace((current) => ({
          ...current,
          githubBase: { ...dialog.base, commit, files: filesAtCommit },
        }));
        workspaceRef.current = {
          ...workspaceRef.current,
          githubBase: { ...dialog.base, commit, files: filesAtCommit },
        };
        for (const file of filesAtCommit) {
          const currentFile = workspaceRef.current.files.find(({ id }) => id === file.id);
          const liveDocument = liveDocumentsRef.current.get(file.id);
          dispatch(setEditorTabDirty({
            fileId: file.id,
            isDirty: currentFile?.content !== file.content ||
              (liveDocument !== undefined && liveDocument.text.toString() !== file.content),
          }));
        }
        setDialog(null);
        setNotice({ message: `Synced workspace to ${dialog.base.repository.full_name}.` });
      } catch (error) {
        if (!controller.signal.aborted) {
          if (error instanceof GithubBranchChangedError) {
            const localFiles = workspaceRef.current.files.map((file) => {
              const liveDocument = liveDocumentsRef.current.get(file.id);
              return liveDocument
                ? { ...file, content: liveDocument.text.toString() }
                : file;
            });
            setDialog({
              type: "merge",
              base: dialog.base,
              localFiles,
              remoteBase: error.remoteBase,
              choices: {},
            });
          } else if (error instanceof GithubAuthorizationError) expireAuthorization(error.message);
          else setSyncError(error instanceof Error ? error.message : "Could not sync the workspace to GitHub.");
        }
      } finally {
        syncController.current = null;
        setSyncing(false);
      }
      return;
    }

    if (dialog.type === "merge") {
      let merged: ReturnType<typeof mergeGithubBranch>;
      try {
        merged = mergeGithubBranch(
          dialog.base.files,
          dialog.localFiles,
          dialog.remoteBase.files,
          dialog.choices,
          workspaceRef.current.folders,
        );
      } catch (error) {
        setDialog({
          ...dialog,
          error: error instanceof Error ? error.message : "The branch merge could not be applied.",
        });
        return;
      }
      if (merged.conflicts.some((path) => !dialog.choices[path])) return;

      const nextWorkspace = {
        ...workspaceRef.current,
        files: merged.files,
        githubBase: dialog.remoteBase,
      };
      for (const liveDocument of liveDocumentsRef.current.values()) {
        const file = merged.files.find(({ id }) => id === liveDocument.fileId);
        if (!file || liveDocument.text.toString() === file.content) continue;
        liveDocument.document.transact(() => {
          liveDocument.text.delete(0, liveDocument.text.length);
          if (file.content) liveDocument.text.insert(0, file.content);
        });
      }
      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
      setDialog(null);
      setNotice({ message: "Merged the latest GitHub branch. Review the changes before syncing." });
      return;
    }

    const freshWorkspace = createStarterWorkspace();
    try {
      persistWorkspace(userId, freshWorkspace);
      setWorkspace(freshWorkspace);
      explorer.resetHistory();
      dispatch(clearEditorTabs());
      const first = freshWorkspace.files[0];
      navigate(first ? { type: "file", id: first.id } : null, first?.path ?? "", true);
      setStorageError(null);
      setCanPersist(true);
      setDialog(null);
    } catch {
      setStorageError("Could not reset the workspace in browser storage.");
    }
  }

  function leaveWorkspace() {
    if (!user && canPersist) {
      try {
        persistWorkspace(userId, workspace);
      } catch {
        setStorageError("Could not save this workspace in browser storage.");
        return;
      }
    }
    onSignOut();
  }

  function reconnectWorkspace() {
    if (!canPersist) {
      setStorageError("Resolve the workspace storage error before reconnecting GitHub.");
      setRepositoryPickerOpen(false);
      return;
    }
    try {
      persistWorkspace(userId, workspace);
    } catch {
      setStorageError("Could not save this workspace before reconnecting GitHub.");
      setRepositoryPickerOpen(false);
      return;
    }
    onReconnect();
  }

  async function selectRepository(next: SelectedRepository, options?: { signal?: AbortSignal; fromUrl?: boolean; branch?: string; peerImport?: boolean }) {
    if (user && !githubToken) throw new Error("Reconnect GitHub to import a repository.");
    if (!githubToken && next.private) throw new Error("Sign in to open a private repository.");
    if (!canPersist) throw new Error("Resolve the workspace storage error before importing.");
    if (importRequest.current) throw new Error("A repository import is already in progress.");
    const requestedBranch = options?.branch ?? (next.id === repository?.id ? branch || undefined : undefined);
    setImportingRepository(true);
    try {
      const result = await importBranch(next, requestedBranch, options?.signal);
      if (options?.signal?.aborted) return;
      const currentBase = workspaceRef.current.githubBase;
      if (options?.peerImport && currentBase?.repository.id === next.id && currentBase.branch !== result.branch) {
        const changes = getGithubSyncChanges(currentBase, workspaceRef.current.files);
        if (changes.added.length || changes.modified.length || changes.deleted.length) {
          throw new Error("Commit or discard uncommitted changes before switching to the host's branch.");
        }
      }
      const merged = mergeGithubFiles(workspaceRef.current, next, result.branch, result.commit, result.files);
      persistWorkspace(userId, merged);
      if (userId) saveSelectedRepository(userId, next);
      collapse.collapseAll(workspaceFolders(merged));
      if (options?.peerImport) {
        peerStructure.current = JSON.stringify(merged.files.map(({ id, path, type }) => [id, path, type]));
      }
      workspaceRef.current = merged;
      setWorkspace(merged);
      setRepository(next);
      if (!options?.fromUrl) {
        const url = new URL(window.location.href);
        const currentName = repositoryNameFromUrl(url);
        if (currentName?.toLowerCase() !== next.full_name.toLowerCase()) {
          window.history[currentName ? "pushState" : "replaceState"](null, "", urlWithRepository(url, next.full_name));
        }
        setUrlRepository(next.full_name);
      }
      setBranch(result.branch);
      setRepositoryError("");
      setRepositoryPickerOpen(false);
      setNotice({ message: `Imported ${result.files.length} files from ${next.full_name}.` });
    } catch (error) {
      const normalized = getQueryError(error);
      if (normalized instanceof GithubAuthorizationError) {
        expireAuthorization(normalized.message);
      }
      throw normalized;
    } finally {
      setImportingRepository(false);
    }
  }

  async function preparePeerRepository(host: PeerRepository, signal: AbortSignal) {
    if (host.private) throw new Error("Sign in to open the host's private repository.");
    const base = workspaceRef.current.githubBase;
    if (base?.repository.full_name.toLowerCase() === host.name.toLowerCase() && base.branch === host.branch) return;
    const next = await resolveGithubRepository(host.name, githubToken, signal);
    if (signal.aborted) return;
    await selectRepository(next, { signal, branch: host.branch, peerImport: true });
  }

  async function switchRepositoryBranch(nextBranch: string) {
    if (!repository || (user && !githubToken) || !canPersist || importRequest.current) return;
    const base = workspaceRef.current.githubBase;
    if (!base || base.repository.id !== repository.id) {
      setRepositoryError("Import the repository before switching branches.");
      return;
    }
    const changes = getGithubSyncChanges(base, workspaceRef.current.files);
    if (changes.added.length || changes.modified.length || changes.deleted.length) {
      setRepositoryError("Commit or discard uncommitted changes before switching branches.");
      return;
    }
    if (nextBranch === base.branch) return;
    setImportingRepository(true);
    setRepositoryError("");
    try {
      const result = await importBranch(repository, nextBranch);
      const merged = mergeGithubFiles(workspaceRef.current, repository, result.branch, result.commit, result.files);
      persistWorkspace(userId, merged);
      workspaceRef.current = merged;
      setWorkspace(merged);
      setBranch(result.branch);
      dispatch(clearEditorTabs());
      setNotice({ message: `Switched to ${result.branch}.` });
    } catch (error) {
      const normalized = getQueryError(error);
      if (normalized instanceof GithubAuthorizationError) expireAuthorization(normalized.message);
      setRepositoryError(normalized.message);
    } finally {
      setImportingRepository(false);
    }
  }

  const selectRepositoryRef = useRef(selectRepository);
  selectRepositoryRef.current = selectRepository;
  useEffect(() => {
    const syncUrl = () => setUrlRepository(repositoryNameFromUrl(new URL(window.location.href)));
    window.addEventListener("popstate", syncUrl);
    return () => window.removeEventListener("popstate", syncUrl);
  }, []);

  useEffect(() => {
    if (!urlRepository) {
      if (repositoryRef.current) {
        const name = repositoryRef.current.full_name;
        window.history.replaceState(null, "", urlWithRepository(new URL(window.location.href), name));
        setUrlRepository(name);
      }
      return;
    }
    if (repositoryRef.current?.full_name.toLowerCase() === urlRepository.toLowerCase()) return;
    if ((userId && !githubToken) || !canPersist) return;
    const controller = new AbortController();
    async function openFromUrl() {
      try {
        const next = await resolveGithubRepository(urlRepository!, githubToken, controller.signal);
        if (controller.signal.aborted) return;
        await selectRepositoryRef.current(next, { signal: controller.signal, fromUrl: true });
      } catch (error) {
        if (!controller.signal.aborted) {
          const normalized = getQueryError(error);
          if (normalized instanceof GithubAuthorizationError) expireAuthorization(normalized.message);
          setRepositoryError(normalized.message);
        }
      }
    }
    void openFromUrl();
    return () => controller.abort();
  }, [urlRepository, githubToken, userId, canPersist, expireAuthorization]);

  async function addBranch(name: string) {
    const base = workspaceRef.current.githubBase;
    if (!repository || !githubToken || !base?.commit || !userId || branchActionPending) return;
    setBranchActionPending(true);
    setRepositoryError("");
    try {
      await createGithubBranch(repository, name, base.commit, githubToken, new AbortController().signal);
      dispatch(githubApi.util.invalidateTags([{ type: "GithubBranches", id: repository.id }]));
      await switchRepositoryBranch(name);
    } catch (error) {
      const normalized = error instanceof Error ? error : getQueryError(error);
      if (normalized instanceof GithubAuthorizationError) expireAuthorization(normalized.message);
      setRepositoryError(normalized.message);
    } finally {
      setBranchActionPending(false);
    }
  }

  const syncDisabledReason = !repository
    ? "Select a GitHub repository to sync."
    : !githubToken
      ? user ? "Reconnect GitHub to sync." : "Sign in to sync to GitHub."
      : !canPersist
        ? "Resolve the workspace storage error before syncing."
        : !workspace.githubBase || workspace.githubBase.repository.id !== repository.id
          ? "Reselect the repository to import it before syncing."
          : importingRepository ? "Wait for the repository import to finish." : "";
  const branchChanges = workspace.githubBase ? getGithubSyncChanges(workspace.githubBase, workspace.files) : null;
  const branchDisabledReason = !repository
    ? ""
    : user && !githubToken
      ? "Reconnect GitHub to switch branches."
      : !workspace.githubBase || workspace.githubBase.repository.id !== repository.id
        ? "Import the repository before switching branches."
        : branchChanges && (branchChanges.added.length || branchChanges.modified.length || branchChanges.deleted.length)
          ? "Commit or discard uncommitted changes before switching branches."
          : importingRepository || branchActionPending
            ? "Wait for the current repository operation to finish."
            : "";
  const branchQueryError = branchesQuery.error ? getQueryError(branchesQuery.error).message : "";
  const syncChanges = dialog?.type === "sync" ? getGithubSyncChanges(dialog.base, dialog.files) : null;
  const mergeConflicts = dialog?.type === "merge"
    ? mergeGithubBranch(dialog.base.files, dialog.localFiles, dialog.remoteBase.files, dialog.choices).conflicts
    : [];
  const activeLiveDocument = activeFile ? liveDocuments.get(activeFile.id) ?? null : null;

  return (
    <div className={`app-shell${sidebarOpen ? "" : " sidebar-closed"}`}>
      {sidebarOpen && (
        <Sidebar
          user={user}
          repositoryName={repository?.full_name ?? null}
          repositoryPickerOpen={repositoryPickerOpen}
          importing={importingRepository || creatingRepository}
          width={sidebarWidth}
          onWidthChange={(width) => dispatch(setSidebarWidth(width))}
          onRepositoryPickerOpenChange={setRepositoryPickerOpen}
          onClose={() => { setRepositoryPickerOpen(false); dispatch(setSidebarOpen(false)); }}
          repositoryPicker={
            <RepositoryPicker
              token={githubToken}
              guest={!user}
              repositories={githubRepositories.repositories}
              pending={githubRepositories.pending}
              loadError={githubRepositories.error}
              authorizationFailed={githubRepositories.authorizationFailed}
              onRetry={githubRepositories.retry}
              onReconnect={reconnectWorkspace}
              onAuthorizationExpired={expireAuthorization}
              selected={repository}
              importing={importingRepository}
              creating={creatingRepository}
              onCreatingChange={setCreatingRepository}
              onSelect={selectRepository}
            />
          }
          onLeaveWorkspace={leaveWorkspace}
        >
          <ExplorerPanel
            workspace={workspace}
            rootName={repository ? getFileName(repository.full_name) : workspace.name}
            selection={selection}
            navigate={navigate}
            actions={explorer}
            collapse={collapse}
            search={search}
            onSearchChange={setSearch}
            onCreateFile={addFile}
            onCreateFolder={addFolder}
            editorTabs={editorTabs}
            activeTabId={activeTabId}
            onActivateTab={activateTab}
            onCloseTab={closeTab}
            onPinTab={(fileId) => dispatch(pinEditorTab(fileId))}
            onOpenPinnedFile={(file) => {
              dispatch(openEditorTab({ fileId: file.id, path: file.path }));
              dispatch(pinEditorTab(file.id));
            }}
            branch={repository ? branch : undefined}
            branches={branchesQuery.currentData?.branches ?? []}
            branchesLoading={branchesQuery.isLoading}
            branchError={branchQueryError}
            branchDisabledReason={branchDisabledReason}
            onBranchChange={(nextBranch) => { void switchRepositoryBranch(nextBranch); }}
            onCreateBranch={githubToken ? (name) => { void addBranch(name); } : undefined}
            onRetryBranches={() => { void branchesQuery.refetch(); }}
            onSync={() => {
              if (syncDisabledReason || !workspace.githubBase) return;
              setSyncError("");
              setDialog({
                type: "sync",
                base: workspace.githubBase,
                files: [...workspace.files],
                message: "Update workspace from locusmind",
              });
            }}
            syncDisabled={Boolean(syncDisabledReason)}
            syncDisabledReason={syncDisabledReason}
          />
        </Sidebar>
      )}

      <main className={`main-panel${activeFile?.type === "markdown" && viewMode === "split" ? " main-panel-split" : ""}`}>
        <header className="topbar">
          <div className="breadcrumbs">
            {!sidebarOpen && (
              <button
                className="icon-button open-sidebar"
                onClick={() => dispatch(setSidebarOpen(true))}
                aria-label="Open sidebar"
                title="Open sidebar"
              >
                <PanelLeftOpen size={17} />
              </button>
            )}
            <Breadcrumbs
              workspace={workspace}
              rootName={repository?.full_name ?? workspace.name}
              folders={explorer.allFolders}
              selection={selection}
              activeFile={activeFile}
              navigate={navigate}
              reveal={collapse.reveal}
            />
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                if (!peerActive) {
                  peerStructure.current = workspaceStructure;
                  setPeerActive(true);
                }
                setPeerVisible(true);
              }}
            >
              {peerActive ? "Peer sync" : "Connect peer"}
            </button>
            {activeFile?.type === "markdown" && (
              <div className="view-switch" role="group" aria-label="View">
                <button
                  className={viewMode === "edit" ? "selected" : ""}
                  aria-pressed={viewMode === "edit"}
                  onClick={() => dispatch(setViewMode("edit"))}
                >
                  Edit
                </button>
                <button
                  className={viewMode === "preview" ? "selected" : ""}
                  aria-pressed={viewMode === "preview"}
                  onClick={() => dispatch(setViewMode("preview"))}
                >
                  Preview
                </button>
                <button
                  className={viewMode === "split" ? "selected" : ""}
                  aria-pressed={viewMode === "split"}
                  onClick={() => dispatch(setViewMode("split"))}
                >
                  Split
                </button>
              </div>
            )}
          </div>
        </header>

        {editorTabs.length > 0 && (
          <div className="editor-tabs" role="tablist" aria-label="Open files">
            {editorTabs.map((tab) => (
              <div className={`editor-tab${activeTabId === tab.fileId ? " active" : ""}${tab.isPreview ? " preview" : ""}`} key={tab.fileId}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTabId === tab.fileId}
                  onClick={() => activateTab(tab.fileId)}
                  onDoubleClick={() => dispatch(pinEditorTab(tab.fileId))}
                  title={tab.path}
                >
                  {tab.isDirty && <Circle size={8} className="editor-tab-dirty" aria-label="Unsaved changes" />}
                  <span>{getFileName(tab.path)}</span>
                </button>
                <button
                  type="button"
                  className="editor-tab-close"
                  aria-label={`Close ${getFileName(tab.path)}`}
                  onClick={() => closeTab(tab.fileId)}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        )}

        {authError && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>Authentication error: {authError}</span>
          </div>
        )}

        {user && !githubToken && (
          <div className="storage-alert" role="status">
            <span>Reconnect GitHub to load your repositories.</span>
            <button onClick={reconnectWorkspace}>Reconnect GitHub</button>
          </div>
        )}

        {githubRepositories.error && !repositoryPickerOpen && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>{githubRepositories.error}</span>
            {!githubRepositories.authorizationFailed && <button onClick={githubRepositories.retry}>Retry</button>}
          </div>
        )}

        {repositoryError && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>{repositoryError} Choose a repository again to replace it.</span>
          </div>
        )}

        {storageError && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>{storageError} Your changes are not being saved.</span>
            {initialState.error && (
              <button onClick={resetWorkspace}>Start fresh</button>
            )}
          </div>
        )}

        {locationError && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>{locationError}</span>
          </div>
        )}

        {liveDocumentError && (
          <div className="storage-alert" role="alert">
            <AlertCircle size={17} />
            <span>Live document error: {liveDocumentError}</span>
          </div>
        )}

        {activeFile ? (
          <article
            ref={documentRef}
            className={`document-shell${activeFile.type === "excalidraw" ? " document-shell-drawing" : activeFile.type === "code" ? " document-shell-code" : viewMode === "split" ? " document-shell-split" : ""}`}
          >
            {!activeLiveDocument ? (
              <p className="repository-loading" role={liveDocumentError ? "alert" : "status"}>
                {liveDocumentError || "Loading live document…"}
              </p>
            ) : activeFile.type !== "excalidraw" ? (
              <>
                {activeFile.type === "code" ? (
                  <CodeEditor
                    path={activeFile.path}
                    value={activeLiveDocument.text.toString()}
                    onChange={(content) => updateFile(activeFile.id, { content })}
                    collaborativeText={activeLiveDocument.text}
                    awareness={activeLiveDocument.awareness}
                  />
                ) : viewMode !== "preview" && (
                  <CodeEditor
                    className="markdown-code-editor"
                    id="markdown-editor"
                    path={activeFile.path}
                    style={viewMode === "split" ? { flex: `0 0 calc((100% - 12px) * ${splitPosition / 100})` } : undefined}
                    value={activeLiveDocument.text.toString()}
                    onChange={(content) => updateFile(activeFile.id, { content })}
                    collaborativeText={activeLiveDocument.text}
                    awareness={activeLiveDocument.awareness}
                  />
                )}
                {activeFile.type === "markdown" && viewMode === "split" && (
                  <div
                    className="split-divider"
                    role="separator"
                    tabIndex={0}
                    aria-label="Resize editor and preview"
                    aria-orientation="vertical"
                    aria-controls="markdown-editor"
                    aria-valuemin={20}
                    aria-valuemax={80}
                    aria-valuenow={Math.round(splitPosition)}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) resizeSplit(event.clientX);
                    }}
                    onDoubleClick={() => dispatch(setSplitPosition(50))}
                    onKeyDown={(event) => {
                      const step = event.shiftKey ? 10 : 5;
                      if (event.key === "ArrowLeft") dispatch(setSplitPosition(splitPosition - step));
                      else if (event.key === "ArrowRight") dispatch(setSplitPosition(splitPosition + step));
                      else if (event.key === "Home") dispatch(setSplitPosition(20));
                      else if (event.key === "End") dispatch(setSplitPosition(80));
                      else return;
                      event.preventDefault();
                    }}
                  />
                )}
                {activeFile.type === "markdown" && viewMode !== "edit" && (
                  <div className="markdown-preview">
                    <div className="markdown-preview-content">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {activeFile.content || "*Nothing to preview yet.*"}
                      </ReactMarkdown>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <Suspense fallback={<div className="drawing-editor-wrap">Loading drawing…</div>}>
                <DrawingEditor
                  key={activeFile.id}
                  content={activeLiveDocument.text.toString()}
                  text={activeLiveDocument.text}
                  onChange={(content) => updateFile(activeFile.id, { content })}
                />
              </Suspense>
            )}

          </article>
        ) : (
          <div className="empty-workspace">
            <div className="empty-icon">
              <Sparkles size={22} />
            </div>
            <h1>{selection?.type === "folder" ? getFileName(selection.path) || "Workspace" : "Your next thought starts here."}</h1>
            <p>{selection?.type === "folder" ? "Select a file in this folder to open it." : "Create a note or sketch an idea to get your workspace going."}</p>
            <div className="empty-actions">
              <button
                className="save-version-button"
                onClick={() => addFile("markdown")}
              >
                <Plus size={16} />
                New note
              </button>
              <button
                className="secondary-button"
                onClick={() => addFile("excalidraw")}
              >
                <Plus size={16} />
                New drawing
              </button>
            </div>
          </div>
        )}

        {notice && (
          <div className="toast" role="status">
            <Check size={15} />
            {notice.message}
            {notice.undo && <button className="toast-undo" onClick={explorer.undoDelete}>Undo</button>}
            <button
              className="toast-close"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </main>
      {peerActive && (
        <PeerConnection
          files={workspace.files}
          documents={liveDocuments}
          repository={workspace.githubBase && repository?.id === workspace.githubBase.repository.id
            ? { name: repository.full_name, branch: workspace.githubBase.branch, private: repository.private }
            : null}
          prepareRepository={!user ? preparePeerRepository : undefined}
          loadingError={liveDocumentError}
          visible={peerVisible}
          onHide={() => setPeerVisible(false)}
          onClose={() => { setPeerActive(false); setPeerVisible(false); }}
        />
      )}
      {dialog && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (!syncing && event.target === event.currentTarget) setDialog(null);
          }}
        >
          <form
            className="dialog-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialog-title"
            aria-busy={syncing}
            onSubmit={submitDialog}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !syncing) {
                event.preventDefault();
                setDialog(null);
              } else if (event.key === "Tab") {
                const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not(:disabled), input:not(:disabled)"));
                if (!controls.length) {
                  event.preventDefault();
                } else if (event.shiftKey && document.activeElement === controls[0]) {
                  event.preventDefault();
                  controls[controls.length - 1].focus();
                } else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) {
                  event.preventDefault();
                  controls[0].focus();
                }
              }
            }}
          >
            <button
              type="button"
              className="icon-button dialog-close"
              aria-label="Close dialog"
              onClick={() => setDialog(null)}
              disabled={syncing}
            >
              <X size={17} />
            </button>
            <div className="dialog-eyebrow">LOCUSMIND</div>
            {dialog.type === "sync" && syncChanges ? (
              <>
                <h2 id="dialog-title">Sync to GitHub?</h2>
                <p className="dialog-description">
                  Commit these changes to {dialog.base.repository.full_name} on {dialog.base.branch}.
                  Deleted files will also be deleted from GitHub.
                  {!dialog.base.commit && " All files will be included in the repository's initial commit."}
                </p>
                <label className="commit-message">
                  Commit message
                  <input
                    value={dialog.message}
                    maxLength={200}
                    onChange={(event) => setDialog((current) =>
                      current?.type === "sync" ? { ...current, message: event.target.value } : current,
                    )}
                    required
                  />
                </label>
                <div className="sync-changes" aria-label="Changes to sync">
                  {syncChanges.added.map((file) => <div key={file.path}>Add: {file.path}</div>)}
                  {syncChanges.modified.map((file) => <div key={file.path}>Modify: {file.path}</div>)}
                  {syncChanges.deleted.map((file) => <div key={file.path}>Delete: {file.path}</div>)}
                  {!syncChanges.added.length && !syncChanges.modified.length && !syncChanges.deleted.length && "No changes to sync."}
                </div>
                {syncError && <p className="auth-error" role="alert">{syncError}</p>}
              </>
            ) : dialog.type === "merge" ? (
              <>
                <h2 id="dialog-title">GitHub branch moved</h2>
                <p className="dialog-description">
                  The branch has newer changes. Unchanged files and one-sided edits will be combined;
                  choose which version to keep for each file changed on both sides.
                </p>
                <div className="branch-merge-conflicts" aria-label="Files with conflicting changes">
                  {mergeConflicts.length ? mergeConflicts.map((path) => {
                    const localFile = dialog.localFiles.find((file) => file.path === path);
                    const remoteFile = dialog.remoteBase.files.find((file) => file.path === path);
                    return (
                      <fieldset className="branch-merge-file" key={path}>
                        <legend>{path}</legend>
                        <div className="branch-merge-previews">
                          <div>
                            <strong>Local</strong>
                            <pre>{mergePreview(localFile, "Deleted locally")}</pre>
                          </div>
                          <div>
                            <strong>GitHub</strong>
                            <pre>{mergePreview(remoteFile, "Deleted on GitHub")}</pre>
                          </div>
                        </div>
                        <label>
                          <input
                            type="radio"
                            name={`merge-${path}`}
                            checked={dialog.choices[path] === "local"}
                            onChange={() => setDialog((current) =>
                              current?.type === "merge"
                                ? { ...current, error: undefined, choices: { ...current.choices, [path]: "local" } }
                                : current,
                            )}
                          />
                          Keep my version
                        </label>
                        <label>
                          <input
                            type="radio"
                            name={`merge-${path}`}
                            checked={dialog.choices[path] === "remote"}
                            onChange={() => setDialog((current) =>
                              current?.type === "merge"
                                ? { ...current, error: undefined, choices: { ...current.choices, [path]: "remote" } }
                                : current,
                            )}
                          />
                          Use GitHub version
                        </label>
                      </fieldset>
                    );
                  }) : <p>No file-level conflicts. The remote changes can be merged automatically.</p>}
                </div>
                {dialog.error && <p className="auth-error" role="alert">{dialog.error}</p>}
              </>
            ) : (
              <>
                <h2 id="dialog-title">Start fresh?</h2>
                <p className="dialog-description">
                  Replace the unreadable saved workspace with a fresh workspace in this browser.
                </p>
              </>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setDialog(null)}
                disabled={syncing}
                autoFocus
              >
                Cancel
              </button>
              <button
                type="submit"
                className={dialog.type === "reset" ? "dialog-danger-button" : "save-version-button"}
                disabled={syncing ||
                  (dialog.type === "sync" && (!dialog.message.trim() || Boolean(syncChanges && !syncChanges.added.length && !syncChanges.modified.length && !syncChanges.deleted.length))) ||
                  (dialog.type === "merge" && mergeConflicts.some((path) => !dialog.choices[path]))}
              >
                {dialog.type === "sync"
                  ? syncing ? "Syncing…" : "Commit changes"
                  : dialog.type === "merge" ? "Apply merge" : "Start fresh"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
