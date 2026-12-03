import { z } from "zod";
import { getWorkspaceFileType, type GithubBase, type WorkspaceFile } from "./workspace.ts";
import { githubFetch } from "./services/githubClient.ts";

export const githubRepositorySchema = z.object({
  id: z.number().int().positive(),
  full_name: z.string().min(1),
  private: z.boolean(),
  archived: z.boolean(),
  permissions: z.object({ push: z.boolean() }),
});

export type GithubRepository = z.infer<typeof githubRepositorySchema>;

export class GithubAuthorizationError extends Error {}

export class GithubBranchChangedError extends Error {
  readonly remoteBase: GithubBase;

  constructor(remoteBase: GithubBase) {
    super("The GitHub branch moved while you had uncommitted changes. Review the merge before syncing.");
    this.remoteBase = remoteBase;
  }
}

const textFileExtensions = new Set([
  ".md", ".markdown", ".txt", ".json", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
  ".py", ".html", ".htm", ".css", ".scss", ".sass", ".less", ".yaml", ".yml", ".toml",
  ".xml", ".ini", ".conf", ".properties", ".sh", ".bash", ".zsh", ".bat", ".ps1", ".go",
  ".rs", ".java", ".kt", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".php", ".rb", ".sql",
  ".vue", ".svelte", ".excalidraw", ".json5", ".dockerignore", ".gitattributes",
  ".gitignore", ".editorconfig", ".npmrc", ".nvmrc", ".prettierrc",
]);
const textFileNames = new Set(["makefile", "dockerfile", "gemfile", "rakefile", "procfile", "justfile"]);

function githubFailure(response: Response, action: string, authenticated = true): Error {
  if (response.status === 401) {
    return authenticated
      ? new GithubAuthorizationError("GitHub authorization expired. Sign in again to continue.")
      : new Error("GitHub rejected the unauthenticated request. Sign in to continue.");
  }
  const retryAfter = response.headers.get("retry-after");
  if (response.status === 429 || retryAfter !== null ||
      (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retrySeconds = Number(retryAfter);
    const retryMessage = retryAfter !== null && Number.isFinite(retrySeconds)
      ? ` Try again in ${retrySeconds} seconds.`
      : Number.isFinite(reset) && reset > 0
        ? ` Try again after ${new Date(reset * 1000).toLocaleTimeString()}.`
        : " Try again later.";
    return new Error(`GitHub rate limit reached. ${action} could not continue.${retryMessage}`);
  }
  if (response.status === 403) return new Error(`GitHub denied permission to ${action}. Check your repository access.`);
  return new Error(`${action} failed (GitHub HTTP ${response.status}).`);
}

const selectedRepositorySchema = githubRepositorySchema.pick({
  id: true,
  full_name: true,
  private: true,
});
export type SelectedRepository = z.infer<typeof selectedRepositorySchema>;

function storageKey(userId: string): string {
  return `locusmind.github-repository.v1.${encodeURIComponent(userId)}`;
}

export function loadSelectedRepository(userId: string): SelectedRepository | null {
  const value = localStorage.getItem(storageKey(userId));
  return value === null ? null : selectedRepositorySchema.parse(JSON.parse(value));
}

export function saveSelectedRepository(userId: string, repository: SelectedRepository): void {
  localStorage.setItem(storageKey(userId), JSON.stringify(selectedRepositorySchema.parse(repository)));
}

export async function createGithubRepository(
  token: string,
  name: string,
  isPrivate: boolean,
  signal: AbortSignal,
): Promise<SelectedRepository> {
  const response = await githubFetch(token, "/user/repos", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name, private: isPrivate, auto_init: false }),
    signal,
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      throw githubFailure(response, "create the repository");
    }
    if (response.status >= 500) throw new Error(`GitHub returned HTTP ${response.status}. The repository may have been created; check GitHub before retrying.`);
    throw new Error(`Could not create the GitHub repository (HTTP ${response.status}). Check the name and your GitHub permissions.`);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error("GitHub may have created the repository, but its response was invalid. Check GitHub before retrying.");
  }
  const result = selectedRepositorySchema.safeParse(data);
  if (!result.success) throw new Error("GitHub may have created the repository, but its response was invalid. Check GitHub before retrying.");
  return result.data;
}

const treeEntrySchema = z.object({
  path: z.string().min(1),
  type: z.string(),
  mode: z.string(),
  sha: z.string().min(1),
  size: z.number().optional(),
});

class EmptyGithubRepositoryError extends Error {}

export type GithubTreeSnapshot = {
  branch: string;
  commit: string | null;
  entries: z.infer<typeof treeEntrySchema>[];
};

async function getRepositoryJson(
  token: string | null,
  base: string,
  signal: AbortSignal,
  path: string,
): Promise<unknown> {
  const response = await githubFetch(token, `${base}${path}`, { signal });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      throw githubFailure(response, "read the repository", Boolean(token));
    }
    if (response.status === 409 && path.startsWith("/git/ref/heads/")) {
      const error = z.object({ message: z.string() }).safeParse(await response.json());
      if (error.success && error.data.message === "Git Repository is empty.") {
        throw new EmptyGithubRepositoryError();
      }
    }
    throw new Error(`Could not import the GitHub repository (HTTP ${response.status}).`);
  }
  return response.json();
}

export function parseGithubRepositoryName(value: string): string {
  const name = value.trim();
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})\/[a-zA-Z0-9_.-]+$/.test(name) ||
      name.endsWith("/.") || name.endsWith("/..")) {
    throw new Error("Enter a GitHub repository as owner/repository.");
  }
  return name;
}

export function repositoryNameFromUrl(url: URL): string | null {
  return url.searchParams.get("repo");
}

export function urlWithRepository(url: URL, name: string | null): string {
  if (name) url.searchParams.set("repo", parseGithubRepositoryName(name));
  else url.searchParams.delete("repo");
  return `${url.pathname}${url.search.replace(/%2F/gi, "/")}${url.hash}`;
}

export async function resolveGithubRepository(
  name: string,
  token: string | null,
  signal: AbortSignal,
): Promise<SelectedRepository> {
  const fullName = parseGithubRepositoryName(name);
  const path = `/repos/${fullName.split("/").map(encodeURIComponent).join("/")}`;
  const response = await githubFetch(token, path, { signal });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      throw githubFailure(response, "read the repository", Boolean(token));
    }
    if (response.status === 404) throw new Error("Repository not found or not accessible on GitHub.");
    throw new Error(`Could not load the GitHub repository (HTTP ${response.status}).`);
  }
  const parsed = selectedRepositorySchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("GitHub returned invalid repository details.");
  if (!token && parsed.data.private) throw new Error("Sign in to open a private repository.");
  return parsed.data;
}

function repositoryApiBase(repository: SelectedRepository): string {
  const parts = repository.full_name.split("/");
  if (parts.length !== 2 || parts.some((part) => !part)) throw new Error("Invalid GitHub repository name.");
  return `/repos/${parts.map(encodeURIComponent).join("/")}`;
}

export async function loadGithubTree(
  repository: SelectedRepository,
  token: string | null,
  signal: AbortSignal,
  requestedBranch?: string,
): Promise<GithubTreeSnapshot> {
  if (!token && repository.private) throw new Error("Sign in to open a private repository.");
  const base = repositoryApiBase(repository);
  const metadata = z.object({ id: z.number(), default_branch: z.string().min(1) }).parse(
    await getRepositoryJson(token, base, signal, ""),
  );
  if (metadata.id !== repository.id) throw new Error("The selected repository no longer matches GitHub.");
  const branch = requestedBranch ?? metadata.default_branch;
  let ref: { object: { sha: string } };
  try {
    ref = z.object({ object: z.object({ sha: z.string().min(1) }) }).parse(
      await getRepositoryJson(token, base, signal, `/git/ref/heads/${encodeURIComponent(branch)}`),
    );
  } catch (error) {
    if (error instanceof EmptyGithubRepositoryError) return { branch, commit: null, entries: [] };
    throw error;
  }
  const commit = ref.object.sha;
  const commitData = z.object({ tree: z.object({ sha: z.string().min(1) }) }).parse(
    await getRepositoryJson(token, base, signal, `/git/commits/${encodeURIComponent(commit)}`),
  );
  const tree = z.object({ truncated: z.boolean(), tree: z.array(treeEntrySchema) }).parse(
    await getRepositoryJson(token, base, signal, `/git/trees/${encodeURIComponent(commitData.tree.sha)}?recursive=1`),
  );
  if (tree.truncated) throw new Error("The GitHub repository tree is too large to import completely.");
  return { branch, commit, entries: tree.tree };
}

export async function importGithubRepository(
  repository: SelectedRepository,
  token: string | null,
  signal: AbortSignal,
  requestedBranch?: string,
  cachedTree?: GithubTreeSnapshot,
): Promise<{ branch: string; commit: string | null; files: WorkspaceFile[] }> {
  if (!token && repository.private) throw new Error("Sign in to open a private repository.");
  const tree = cachedTree ?? await loadGithubTree(repository, token, signal, requestedBranch);
  if (requestedBranch && tree.branch !== requestedBranch) {
    throw new Error("The cached GitHub tree does not match the selected branch.");
  }
  if (!tree.commit) return { branch: tree.branch, commit: null, files: [] };
  const base = repositoryApiBase(repository);

  const files: WorkspaceFile[] = [];
  for (const entry of tree.entries) {
    const path = entry.path;
    const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode) ||
        (!textFileExtensions.has(extension) && !textFileNames.has(path.split("/").at(-1)?.toLowerCase() ?? "")) ||
        (entry.size !== undefined && entry.size > 2_000_000)) continue;
    const blob = z.object({ encoding: z.literal("base64"), content: z.string() }).parse(
      await getRepositoryJson(token, base, signal, `/git/blobs/${encodeURIComponent(entry.sha)}`),
    );
    const binary = atob(blob.content.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      continue;
    }
    files.push({
      id: crypto.randomUUID(),
      path,
      type: getWorkspaceFileType(path),
      content,
      updatedAt: new Date().toISOString(),
    });
  }
  return { branch: tree.branch, commit: tree.commit, files };
}

export function getGithubSyncChanges(base: GithubBase, files: WorkspaceFile[]) {
  const previous = new Map(base.files.map((file) => [file.path, file]));
  const current = new Map(files.map((file) => [file.path, file]));
  return {
    added: files.filter((file) => !previous.has(file.path)),
    modified: files.filter((file) => previous.has(file.path) && previous.get(file.path)?.content !== file.content),
    deleted: base.files.filter((file) => !current.has(file.path)),
  };
}

export async function listGithubBranches(
  repository: SelectedRepository,
  token: string | null,
  signal: AbortSignal,
): Promise<{ branches: string[]; defaultBranch: string }> {
  if (!token && repository.private) throw new Error("Sign in to open a private repository.");
  const parts = repository.full_name.split("/");
  if (parts.length !== 2 || parts.some((part) => !part)) throw new Error("Invalid GitHub repository name.");
  const base = `/repos/${parts.map(encodeURIComponent).join("/")}`;
  const metadataResponse = await githubFetch(token, base, { signal });
  if (!metadataResponse.ok) throw githubFailure(metadataResponse, "load branches", Boolean(token));
  const metadata = z.object({ id: z.number(), default_branch: z.string().min(1) }).parse(await metadataResponse.json());
  if (metadata.id !== repository.id) throw new Error("The selected repository no longer matches GitHub.");
  const branches: string[] = [];
  for (let page = 1; ; page += 1) {
    const response = await githubFetch(token, `${base}/branches?per_page=100&page=${page}`, { signal });
    if (!response.ok) throw githubFailure(response, "load branches", Boolean(token));
    const parsed = z.array(z.object({ name: z.string().min(1) })).safeParse(await response.json());
    if (!parsed.success) throw new Error("GitHub returned an invalid branch list.");
    branches.push(...parsed.data.map(({ name }) => name));
    if (parsed.data.length < 100) return { branches, defaultBranch: metadata.default_branch };
  }
}

export async function createGithubBranch(
  repository: SelectedRepository,
  branch: string,
  fromCommit: string,
  token: string,
  signal: AbortSignal,
): Promise<void> {
  const name = branch.trim();
  const segments = name.split("/");
  if (!name || segments.some((segment) => !segment) || name.startsWith("/") || name.endsWith("/") ||
      name.includes("..") || name.includes("@{") ||
      name.endsWith(".") || name === "@" || /[\u0000-\u0020\u007f~^:?*\\[\]]/.test(name) ||
      segments.some((segment) => segment.startsWith(".") || segment.endsWith(".lock"))) {
    throw new Error("Enter a valid Git branch name.");
  }
  const parts = repository.full_name.split("/");
  if (parts.length !== 2 || parts.some((part) => !part)) throw new Error("Invalid GitHub repository name.");
  const response = await githubFetch(token, `/repos/${parts.map(encodeURIComponent).join("/")}/git/refs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: `refs/heads/${name}`, sha: fromCommit }),
    signal,
  });
  if (!response.ok) {
    if (response.status === 422) throw new Error("Could not create the branch. It may already exist or the name may be invalid.");
    throw githubFailure(response, "create the branch");
  }
}

export async function syncGithubWorkspace(
  base: GithubBase,
  files: WorkspaceFile[],
  token: string,
  signal: AbortSignal,
  message = "Sync workspace from locusmind",
): Promise<string> {
  const parts = base.repository.full_name.split("/");
  if (parts.length !== 2 || parts.some((part) => !part)) throw new Error("Invalid GitHub repository name.");
  const url = `/repos/${parts.map(encodeURIComponent).join("/")}`;
  async function request(path: string, method = "GET", body?: unknown): Promise<unknown> {
    const response = await githubFetch(token, `${url}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        throw githubFailure(response, "sync the repository");
      }
      if (response.status === 409 && method === "GET" && path.startsWith("/git/ref/heads/")) {
        const error = z.object({ message: z.string() }).safeParse(await response.json());
        if (error.success && error.data.message === "Git Repository is empty.") throw new EmptyGithubRepositoryError();
      }
      if (path.startsWith("/git/refs/heads/") && (response.status === 409 || response.status === 422)) {
        throw new Error("Could not update the GitHub branch. It may have changed or be protected; reselect the repository and review its branch rules.");
      }
      if (path === "/git/refs" && response.status === 422) {
        throw new Error("The branch was created by another update while syncing. Refresh the repository and review its contents.");
      }
      throw new Error(`Could not sync with GitHub (HTTP ${response.status}).`);
    }
    return response.json();
  }
  async function loadRemoteBase(): Promise<GithubBase> {
    const remote = await importGithubRepository(base.repository, token, signal, base.branch);
    return { ...base, commit: remote.commit, files: remote.files };
  }
  async function getHead(): Promise<string | null> {
    try {
      return z.object({ object: z.object({ sha: z.string().min(1) }) })
        .parse(await request(`/git/ref/heads/${encodeURIComponent(base.branch)}`))
        .object.sha;
    } catch (error) {
      if (error instanceof EmptyGithubRepositoryError) return null;
      throw error;
    }
  }

  const changes = getGithubSyncChanges(base, files);
  if (!changes.added.length && !changes.modified.length && !changes.deleted.length) {
    throw new Error("There are no workspace changes to sync.");
  }
  const commitMessage = message.trim();
  if (!commitMessage) throw new Error("Enter a commit message before syncing.");
  const metadata = z.object({ id: z.number(), default_branch: z.string().min(1) }).parse(await request(""));
  if (metadata.id !== base.repository.id) {
    throw new Error("The selected repository changed. Reselect the repository before syncing.");
  }
  const head = await getHead();
  if (head !== base.commit) {
    throw new GithubBranchChangedError(await loadRemoteBase());
  }
  if (!base.commit) {
    if (base.files.length || changes.added.length !== files.length || !files.length ||
        changes.modified.length || changes.deleted.length) {
      throw new Error("The empty repository baseline is invalid. Reselect the repository before syncing.");
    }
    const newTree = z.object({ sha: z.string().min(1) }).parse(
      await request("/git/trees", "POST", {
        tree: changes.added.map((file) => ({
          path: file.path,
          mode: "100644",
          type: "blob",
          content: file.content,
        })),
      }),
    );
    const commit = z.object({ sha: z.string().min(1) }).parse(
      await request("/git/commits", "POST", {
        message: commitMessage,
        tree: newTree.sha,
        parents: [],
      }),
    );
    try {
      await request("/git/refs", "POST", { ref: `refs/heads/${base.branch}`, sha: commit.sha });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not initialize the GitHub branch.";
      if (error instanceof GithubBranchChangedError) throw error;
      if (error instanceof GithubAuthorizationError) {
        throw new GithubAuthorizationError(`The commit was created, but the branch was not initialized. ${message} Refresh the repository before retrying.`);
      }
      let currentHead: string | null;
      try {
        currentHead = await getHead();
      } catch (verificationError) {
        const verificationMessage = verificationError instanceof Error
          ? verificationError.message
          : "GitHub returned an unknown error.";
        throw new Error(`${message} Could not verify whether the branch was initialized: ${verificationMessage}`);
      }
      if (currentHead !== null) {
        throw new GithubBranchChangedError(await loadRemoteBase());
      }
      throw new Error(`The commit was created, but the branch was not initialized. ${message} Refresh the repository before retrying.`);
    }
    return commit.sha;
  }
  const commitData = z.object({ tree: z.object({ sha: z.string().min(1) }) }).parse(
    await request(`/git/commits/${encodeURIComponent(base.commit)}`),
  );
  const tree = z.object({ truncated: z.boolean(), tree: z.array(treeEntrySchema) }).parse(
    await request(`/git/trees/${encodeURIComponent(commitData.tree.sha)}?recursive=1`),
  );
  if (tree.truncated) throw new Error("The GitHub repository tree is too large to sync safely.");
  const remote = new Map(tree.tree.map((entry) => [entry.path, entry]));
  for (const file of changes.added) {
    if (remote.has(file.path)) throw new Error(`Cannot sync "${file.path}" because it already exists on GitHub.`);
  }
  for (const file of [...changes.modified, ...changes.deleted]) {
    if (!remote.has(file.path)) throw new Error(`Cannot sync "${file.path}" because it is missing from the imported GitHub commit.`);
  }
  for (const file of [...changes.added, ...changes.modified, ...changes.deleted]) {
    const entry = remote.get(file.path);
    if (entry && (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode))) {
      throw new Error(`Cannot sync "${file.path}" because it conflicts with a non-regular GitHub file.`);
    }
    const segments = file.path.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const parent = segments.slice(0, index).join("/");
      const remoteEntry = remote.get(parent);
      if (remoteEntry && remoteEntry.type !== "tree") {
        throw new Error(`Cannot sync "${file.path}" because "${parent}" is not a directory on GitHub.`);
      }
    }
  }
  const entries = [
    ...[...changes.added, ...changes.modified].map((file) => ({
      path: file.path,
      mode: remote.get(file.path)?.mode ?? "100644",
      type: "blob",
      content: file.content,
    })),
    ...changes.deleted.map((file) => ({
      path: file.path,
      mode: remote.get(file.path)?.mode ?? "100644",
      type: "blob",
      sha: null,
    })),
  ];
  const newTree = z.object({ sha: z.string().min(1) }).parse(
    await request("/git/trees", "POST", { base_tree: commitData.tree.sha, tree: entries }),
  );
  const commit = z.object({ sha: z.string().min(1) }).parse(
    await request("/git/commits", "POST", {
      message: commitMessage,
      tree: newTree.sha,
      parents: [base.commit],
    }),
  );
  if (await getHead() !== base.commit) {
    throw new GithubBranchChangedError(await loadRemoteBase());
  }
  try {
    await request(`/git/refs/heads/${encodeURIComponent(base.branch)}`, "PATCH", { sha: commit.sha, force: false });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not update the GitHub branch.";
    if (error instanceof GithubBranchChangedError) throw error;
    if (error instanceof GithubAuthorizationError) {
      throw new GithubAuthorizationError(`${message} Check GitHub before retrying; the update may have completed.`);
    }
    let currentHead: string | null;
    try {
      currentHead = await getHead();
    } catch (verificationError) {
      const verificationMessage = verificationError instanceof Error
        ? verificationError.message
        : "GitHub returned an unknown error.";
      throw new Error(
        `${message} The branch may have changed or be protected. Check GitHub before retrying. ` +
        `Could not verify whether the branch moved: ${verificationMessage}`,
      );
    }
    if (currentHead !== base.commit) {
      throw new GithubBranchChangedError(await loadRemoteBase());
    }
    throw new Error(`${message} Check GitHub before retrying; the update may have completed.`);
  }
  return commit.sha;
}
