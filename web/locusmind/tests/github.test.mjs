import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  createGithubRepository,
  createGithubBranch,
  GithubAuthorizationError,
  GithubBranchChangedError,
  importGithubRepository,
  listGithubBranches,
  loadGithubTree,
  loadSelectedRepository,
  parseGithubRepositoryName,
  repositoryNameFromUrl,
  resolveGithubRepository,
  saveSelectedRepository,
  syncGithubWorkspace,
  urlWithRepository,
} from "../src/github.ts";
import { store } from "../src/app/store.ts";
import { clearGithubToken, setGithubToken } from "../src/app/authSlice.ts";
import { githubApi } from "../src/services/githubApi.ts";
import { githubFetch } from "../src/services/githubClient.ts";
import { removeLegacyGithubTokens } from "../src/legacyGithubTokens.ts";
import { getGithubChanges, mergeGithubFiles, saveSnapshot, workspaceSchema } from "../src/workspace.ts";

const originalFetch = globalThis.fetch;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else delete globalThis.localStorage;
  store.dispatch(clearGithubToken());
  store.dispatch(githubApi.util.resetApiState());
});

function repository(id) {
  return {
    id,
    full_name: `owner/repo-${id}`,
    private: true,
    archived: false,
    permissions: { push: true },
  };
}

test("removes old stored GitHub tokens without deleting workspace data", () => {
  const values = new Map([
    ["locusmind.github-token.v1.first", "old-token"],
    ["locusmind.github-repository.v1.first", "repository"],
    ["locusmind.github-token.v1.second", "other-token"],
  ]);
  const storage = {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    removeItem(key) { values.delete(key); },
  };
  removeLegacyGithubTokens(storage);
  assert.deepEqual([...values], [["locusmind.github-repository.v1.first", "repository"]]);
});

test("GitHub client never sends its token to another origin", () => {
  for (const path of ["https://example.com/", "//example.com/", "/\\example.com/"]) {
    assert.throws(() => githubFetch("test-token", path), /Invalid GitHub API path/);
  }
});

test("repository URLs preserve the selected file and other parameters", () => {
  const url = new URL("https://example.test/?view=split#/src/app.ts");
  const next = urlWithRepository(url, "Owner/my.repo");
  assert.equal(next, "/?view=split&repo=Owner/my.repo#/src/app.ts");
  assert.equal(repositoryNameFromUrl(new URL(next, url)), "Owner/my.repo");
  assert.equal(urlWithRepository(new URL(next, url), null), "/?view=split#/src/app.ts");
  for (const invalid of ["owner", "../repo", "owner/..", "owner/repo/extra", "https://github.com/owner/repo"]) {
    assert.throws(() => parseGithubRepositoryName(invalid), /owner\/repository/);
  }
});

test("guests can resolve and import public repositories without authorization headers", async () => {
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1")
      ? { ...repository(1), private: false, default_branch: "main" }
      : url.endsWith("/git/ref/heads/main") ? { object: { sha: "commit1" } }
      : url.endsWith("/git/commits/commit1") ? { tree: { sha: "tree1" } }
      : url.endsWith("/git/trees/tree1?recursive=1") ? { truncated: false, tree: [
        { path: "README.md", type: "blob", mode: "100644", sha: "blob1" },
      ] }
      : url.endsWith("/git/blobs/blob1") ? { encoding: "base64", content: btoa("public content") }
      : url.includes("/branches?") ? [{ name: "main" }]
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    return new Response(JSON.stringify(data));
  };
  const signal = new AbortController().signal;
  const selected = await resolveGithubRepository("owner/repo-1", null, signal);
  assert.deepEqual(selected, { id: 1, full_name: "owner/repo-1", private: false });
  const result = await importGithubRepository(selected, null, signal);
  assert.equal(result.files[0].content, "public content");
  assert.deepEqual(await listGithubBranches(selected, null, signal), { branches: ["main"], defaultBranch: "main" });
  const cachedTree = await store.dispatch(githubApi.endpoints.getGithubRepositoryTree.initiate({ repository: selected })).unwrap();
  assert.equal(cachedTree.entries[0].path, "README.md");
  assert.deepEqual(
    await store.dispatch(githubApi.endpoints.getGithubBranches.initiate(selected)).unwrap(),
    { branches: ["main"], defaultBranch: "main" },
  );
  assert.ok(requests.every(({ options }) => !options.headers.has("Authorization")));
  await assert.rejects(importGithubRepository(repository(1), null, signal), /private repository/);
});

test("guest repository lookup reports inaccessible and invalid responses", async () => {
  const signal = new AbortController().signal;
  globalThis.fetch = async () => new Response(null, { status: 404 });
  await assert.rejects(resolveGithubRepository("owner/missing", null, signal), /not found or not accessible/);
  globalThis.fetch = async () => new Response(null, { status: 401 });
  await assert.rejects(resolveGithubRepository("owner/repo-1", null, signal), /unauthenticated request/);
  globalThis.fetch = async () => new Response(JSON.stringify(repository(1)));
  await assert.rejects(resolveGithubRepository("owner/repo-1", null, signal), /private repository/);
  globalThis.fetch = async () => new Response("{}");
  await assert.rejects(resolveGithubRepository("owner/repo-1", null, signal), /invalid repository details/);
});

test("Firebase GitHub sign-in and reconnect request repo scope and require the same account", async () => {
  const { createServer } = await import("vite");
  const user = { uid: "user-1" };
  globalThis.githubAuthTest = {
    auth: { currentUser: user, authStateReady: async () => {} },
    result: { user, accessToken: "test-token" },
    redirectResult: null,
    scopes: [],
  };
  const sessionValues = new Map();
  const originalSessionStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { protocol: "http:", host: "localhost:5173" } },
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => sessionValues.get(key) ?? null,
      setItem: (key, value) => sessionValues.set(key, value),
      removeItem: (key) => sessionValues.delete(key),
    },
  });
  const server = await createServer({
    configFile: false,
    define: {
      "import.meta.env.VITE_FIREBASE_API_KEY": '"test-key"',
      "import.meta.env.VITE_FIREBASE_AUTH_DOMAIN": '"example.test"',
      "import.meta.env.VITE_FIREBASE_PROJECT_ID": '"test-project"',
      "import.meta.env.VITE_FIREBASE_APP_ID": '"test-app"',
    },
    server: { middlewareMode: true },
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    ssr: { noExternal: ["firebase"] },
    plugins: [{
      name: "mock-firebase-auth",
      enforce: "pre",
      resolveId(id) {
        if (id === "firebase/app" || id === "firebase/auth") return `\0mock:${id}`;
      },
      load(id) {
        if (id === "\0mock:firebase/app") return `
          export const getApps = () => [];
          export const initializeApp = () => ({});
          export const getApp = () => ({});
        `;
        if (id === "\0mock:firebase/auth") return `
          export class GithubAuthProvider {
            addScope(scope) { globalThis.githubAuthTest.scopes.push(scope); }
            static credentialFromResult(result) {
              return result.accessToken ? { accessToken: result.accessToken } : null;
            }
          }
          export const getAuth = () => globalThis.githubAuthTest.auth;
          export const signInWithPopup = async () => globalThis.githubAuthTest.result;
          export const reauthenticateWithPopup = async (user) => {
            globalThis.githubAuthTest.popupUser = user;
            if (globalThis.githubAuthTest.popupError) throw globalThis.githubAuthTest.popupError;
            return globalThis.githubAuthTest.result;
          };
          export const getRedirectResult = async () => {
            if (globalThis.githubAuthTest.redirectError) throw globalThis.githubAuthTest.redirectError;
            return globalThis.githubAuthTest.redirectResult;
          };
          export const reauthenticateWithRedirect = async (user) => {
            globalThis.githubAuthTest.redirectUser = user;
            if (globalThis.githubAuthTest.redirectStartError) throw globalThis.githubAuthTest.redirectStartError;
            globalThis.githubAuthTest.redirectStarted();
            return new Promise(() => {});
          };
          export const signOut = async () => {};
        `;
      },
    }],
  });
  try {
    const firebase = await server.ssrLoadModule("/src/firebase.ts");
    assert.deepEqual(await firebase.signInWithGithub(), { userId: "user-1", token: "test-token" });
    assert.deepEqual(await firebase.reconnectGithub(user), { userId: "user-1", token: "test-token" });
    assert.deepEqual(globalThis.githubAuthTest.scopes, ["repo", "repo"]);
    globalThis.githubAuthTest.result = { user, accessToken: null };
    await assert.rejects(firebase.signInWithGithub(), /did not provide an access token/);
    globalThis.githubAuthTest.result = { user: { uid: "other" }, accessToken: "test-token" };
    await assert.rejects(firebase.reconnectGithub(user), /signed-in account/);
    globalThis.githubAuthTest.auth.currentUser = { uid: "other" };
    await assert.rejects(firebase.reconnectGithub(user), /account changed/);

    globalThis.githubAuthTest.auth.currentUser = user;
    globalThis.githubAuthTest.result = { user, accessToken: "restored-token" };
    assert.deepEqual(await firebase.restoreGithubSession(), { userId: user.uid, token: "restored-token" });
    assert.equal(globalThis.githubAuthTest.popupUser, user);
    assert.equal(sessionValues.size, 0);
    assert.equal(globalThis.githubAuthTest.scopes.at(-1), "repo");
    assert.equal(firebase.restoreGithubSession(), firebase.restoreGithubSession());

    globalThis.window.location = { protocol: "https:", host: "example.test" };
    const redirectStarted = new Promise((resolve) => { globalThis.githubAuthTest.redirectStarted = resolve; });
    const redirect = await server.ssrLoadModule("/src/firebase.ts?redirect");
    const redirectPromise = redirect.restoreGithubSession();
    await redirectStarted;
    assert.equal(globalThis.githubAuthTest.redirectUser, user);
    assert.equal(sessionValues.get("locusmind.github-reconnect-redirect"), user.uid);
    assert.equal(globalThis.githubAuthTest.scopes.at(-1), "repo");
    assert.equal(redirectPromise, redirect.restoreGithubSession());

    globalThis.githubAuthTest.redirectResult = { user, accessToken: "restored-token" };
    const restored = await server.ssrLoadModule("/src/firebase.ts?restored");
    assert.deepEqual(await restored.restoreGithubSession(), { userId: user.uid, token: "restored-token" });
    assert.equal(sessionValues.size, 0);

    sessionValues.set("locusmind.github-reconnect-redirect", user.uid);
    globalThis.githubAuthTest.redirectResult = { user: { uid: "other" }, accessToken: "wrong-token" };
    const wrongAccount = await server.ssrLoadModule("/src/firebase.ts?wrong-account");
    await assert.rejects(wrongAccount.restoreGithubSession(), /signed-in account/);
    assert.equal(sessionValues.size, 0);

    sessionValues.set("locusmind.github-reconnect-redirect", user.uid);
    globalThis.githubAuthTest.redirectResult = null;
    const interrupted = await server.ssrLoadModule("/src/firebase.ts?interrupted");
    await assert.rejects(interrupted.restoreGithubSession(), /authorization did not complete/);
    assert.equal(sessionValues.size, 0);

    globalThis.githubAuthTest.redirectStartError = new Error("Cannot start redirect");
    const startFailed = await server.ssrLoadModule("/src/firebase.ts?start-failed");
    await assert.rejects(startFailed.restoreGithubSession(), /Cannot start redirect/);
    assert.equal(sessionValues.size, 0);
    globalThis.githubAuthTest.redirectStartError = null;

    sessionValues.set("locusmind.github-reconnect-redirect", user.uid);
    globalThis.githubAuthTest.auth.currentUser = { uid: "other" };
    const changedAccount = await server.ssrLoadModule("/src/firebase.ts?changed-account");
    await assert.rejects(changedAccount.restoreGithubSession(), /account changed/);
    assert.equal(sessionValues.size, 0);
    globalThis.githubAuthTest.auth.currentUser = user;

    sessionValues.set("locusmind.github-reconnect-redirect", user.uid);
    globalThis.githubAuthTest.redirectError = new Error("Redirect unavailable");
    const failed = await server.ssrLoadModule("/src/firebase.ts?failed");
    await assert.rejects(failed.restoreGithubSession(), /Redirect unavailable/);
    assert.equal(sessionValues.size, 0);
    globalThis.githubAuthTest.redirectError = null;

    globalThis.window.location = { protocol: "http:", host: "localhost:5173" };
    sessionValues.set("locusmind.github-reconnect-redirect", user.uid);
    const legacyInterrupted = await server.ssrLoadModule("/src/firebase.ts?legacy-interrupted");
    assert.deepEqual(await legacyInterrupted.restoreGithubSession(), { userId: user.uid, token: "restored-token" });
    assert.equal(sessionValues.size, 0);

    globalThis.githubAuthTest.popupError = Object.assign(new Error("Popup blocked"), { code: "auth/popup-blocked" });
    const blocked = await server.ssrLoadModule("/src/firebase.ts?blocked");
    await assert.rejects(blocked.restoreGithubSession(), /popup was blocked.*Reconnect GitHub/);
    globalThis.githubAuthTest.popupError = null;

    globalThis.githubAuthTest.result = { user, accessToken: null };
    const noToken = await server.ssrLoadModule("/src/firebase.ts?no-token");
    await assert.rejects(noToken.restoreGithubSession(), /did not provide an access token/);

    globalThis.githubAuthTest.auth.currentUser = null;
    globalThis.githubAuthTest.popupUser = null;
    const guest = await server.ssrLoadModule("/src/firebase.ts?guest");
    assert.equal(await guest.restoreGithubSession(), null);
    assert.equal(globalThis.githubAuthTest.popupUser, null);
  } finally {
    await server.close();
    delete globalThis.githubAuthTest;
    if (originalSessionStorage) Object.defineProperty(globalThis, "sessionStorage", originalSessionStorage);
    else delete globalThis.sessionStorage;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else delete globalThis.window;
  }
});

test("RTK Query lists all repository pages using the in-memory GitHub token", async () => {
  const requests = [];
  globalThis.fetch = async (request) => {
    requests.push(request);
    const data = requests.length === 1
      ? Array.from({ length: 100 }, (_, index) => repository(index + 1))
      : [repository(101)];
    return new Response(JSON.stringify(data));
  };
  store.dispatch(setGithubToken("test-token"));
  const result = await store.dispatch(githubApi.endpoints.getGithubRepositories.initiate()).unwrap();
  assert.equal(result.length, 101);
  assert.match(requests[1].url, /page=2/);
  assert.equal(requests[0].headers.get("Authorization"), "Bearer test-token");
});

test("RTK Query surfaces authorization and invalid-response errors", async () => {
  globalThis.fetch = async () => new Response(null, { status: 401 });
  store.dispatch(setGithubToken("expired"));
  await assert.rejects(
    store.dispatch(githubApi.endpoints.getGithubRepositories.initiate()).unwrap(),
    (error) => error.status === 401,
  );
  store.dispatch(githubApi.util.resetApiState());
  globalThis.fetch = async () => new Response(JSON.stringify([{ id: 1 }]));
  await assert.rejects(
    store.dispatch(githubApi.endpoints.getGithubRepositories.initiate()).unwrap(),
    (error) => error.status === "CUSTOM_ERROR",
  );
});

test("RTK Query caches branch tree metadata without placing file contents in Redux", async () => {
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/ref/heads/feature%2Fphase1") ? { object: { sha: "commit1" } }
      : url.endsWith("/git/commits/commit1") ? { tree: { sha: "tree1" } }
      : url.endsWith("/git/trees/tree1?recursive=1") ? { truncated: false, tree: [
        { path: "src/app.ts", type: "blob", mode: "100644", sha: "blob1", size: 12 },
      ] }
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    return new Response(JSON.stringify(data));
  };
  store.dispatch(setGithubToken("test-token"));
  const arg = { repository: repository(1), branch: "feature/phase1" };
  const first = await store.dispatch(githubApi.endpoints.getGithubRepositoryTree.initiate(arg)).unwrap();
  const second = await store.dispatch(githubApi.endpoints.getGithubRepositoryTree.initiate(arg, { subscribe: false })).unwrap();
  assert.deepEqual(first, second);
  assert.equal(first.entries[0].path, "src/app.ts");
  assert.equal(requests.length, 4);
  assert.ok(requests.every((url) => !url.includes("/git/blobs/")));
});

test("creates an empty repository with the requested visibility", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify(repository(1)), { status: 201 });
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await createGithubRepository("token", "repo-1", true, signal), {
    id: 1, full_name: "owner/repo-1", private: true,
  });
  assert.equal(request.url, "https://api.github.com/user/repos");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.get("Authorization"), "Bearer token");
  assert.deepEqual(JSON.parse(request.options.body), { name: "repo-1", private: true, auto_init: false });
  assert.equal(request.options.signal, signal);
});

test("lists repository branches and identifies the default branch", async () => {
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/repos/owner/repo-1")) {
      return new Response(JSON.stringify({ id: 1, default_branch: "main" }));
    }
    return new Response(JSON.stringify([{ name: "feature/editor" }, { name: "main" }]));
  };
  assert.deepEqual(await listGithubBranches(repository(1), "token", new AbortController().signal), {
    branches: ["feature/editor", "main"],
    defaultBranch: "main",
  });
  assert.equal(requests.length, 2);
  assert.match(requests[1], /branches\?per_page=100&page=1/);
});

test("creates a branch from the selected commit and rejects invalid branch names", async () => {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ ref: "refs/heads/feature/editor" }), { status: 201 });
  };
  await createGithubBranch(repository(1), "feature/editor", "commit1", "token", new AbortController().signal);
  assert.equal(request.url, "https://api.github.com/repos/owner/repo-1/git/refs");
  assert.deepEqual(JSON.parse(request.options.body), { ref: "refs/heads/feature/editor", sha: "commit1" });
  await assert.rejects(
    createGithubBranch(repository(1), "feature//editor", "commit1", "token", new AbortController().signal),
    /valid Git branch name/,
  );
});

test("reports primary and secondary GitHub rate limits distinctly from permission errors", async () => {
  const reset = String(Math.floor(Date.now() / 1000) + 60);
  globalThis.fetch = async () => new Response(null, {
    status: 403,
    headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset },
  });
  await assert.rejects(
    importGithubRepository(repository(1), "token", new AbortController().signal),
    /GitHub rate limit reached.*Try again after/i,
  );
  globalThis.fetch = async () => new Response(null, {
    status: 403,
    headers: { "retry-after": "30" },
  });
  await assert.rejects(
    importGithubRepository(repository(1), "token", new AbortController().signal),
    /GitHub rate limit reached.*30 seconds/i,
  );
  globalThis.fetch = async () => new Response(null, { status: 403 });
  await assert.rejects(
    importGithubRepository(repository(1), "token", new AbortController().signal),
    /denied permission/i,
  );
});

test("reports repository creation errors and uncertain responses", async () => {
  globalThis.fetch = async () => new Response(null, { status: 401 });
  await assert.rejects(createGithubRepository("token", "repo", false, new AbortController().signal), GithubAuthorizationError);
  globalThis.fetch = async () => new Response(null, { status: 422 });
  await assert.rejects(createGithubRepository("token", "repo", false, new AbortController().signal), /HTTP 422/);
  globalThis.fetch = async () => new Response(JSON.stringify({ id: 1 }), { status: 201 });
  await assert.rejects(createGithubRepository("token", "repo", false, new AbortController().signal), /check GitHub before retrying/i);
  globalThis.fetch = async () => new Response("not json", { status: 201 });
  await assert.rejects(createGithubRepository("token", "repo", false, new AbortController().signal), /check GitHub before retrying/i);
  globalThis.fetch = async () => new Response(null, { status: 500 });
  await assert.rejects(createGithubRepository("token", "repo", false, new AbortController().signal), /check GitHub before retrying/i);
});

test("stores selected repository per user without extra API data", () => {
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
  });
  saveSelectedRepository("user/1", repository(1));
  assert.deepEqual(loadSelectedRepository("user/1"), {
    id: 1,
    full_name: "owner/repo-1",
    private: true,
  });
  assert.equal(loadSelectedRepository("user/2"), null);
});

test("imports supported regular files from a pinned default-branch commit", async () => {
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/ref/heads/main") ? { object: { sha: "commit1" } }
      : url.endsWith("/git/commits/commit1") ? { tree: { sha: "tree1" } }
      : url.endsWith("/git/trees/tree1?recursive=1") ? { truncated: false, tree: [
        { path: "notes/idea.md", type: "blob", mode: "100644", sha: "blob1" },
        { path: "notes/readme.markdown", type: "blob", mode: "100644", sha: "blob2" },
        { path: "link.md", type: "blob", mode: "120000", sha: "link" },
        { path: "image.png", type: "blob", mode: "100644", sha: "image" },
      ] }
      : url.endsWith("/git/blobs/blob1") ? { encoding: "base64", content: Buffer.from("Hello 🌍").toString("base64") }
      : url.endsWith("/git/blobs/blob2") ? { encoding: "base64", content: Buffer.from("# docs").toString("base64") }
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    return new Response(JSON.stringify(data));
  };
  const result = await importGithubRepository(repository(1), "token", new AbortController().signal);
  assert.equal(result.commit, "commit1");
  assert.equal(result.branch, "main");
  assert.deepEqual(result.files.map(({ path, content }) => ({ path, content })), [
    { path: "notes/idea.md", content: "Hello 🌍" },
    { path: "notes/readme.markdown", content: "# docs" },
  ]);
  assert.equal(requests.length, 6);
  assert.ok(requests.every(({ options }) => options.headers.get("Authorization") === "Bearer token"));
});

test("imports code from an RTK-cached non-default branch tree", async () => {
  const tree = {
    branch: "feature/editor",
    commit: "commit2",
    entries: [
      { path: "src/app.ts", type: "blob", mode: "100644", sha: "blob2", size: 12 },
      { path: "assets/logo.png", type: "blob", mode: "100644", sha: "image", size: 200 },
    ],
  };
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/git/blobs/blob2")) {
      return new Response(JSON.stringify({
        encoding: "base64",
        content: Buffer.from("export {};", "utf8").toString("base64"),
      }));
    }
    throw new Error(`Unexpected request ${url}`);
  };
  const result = await importGithubRepository(
    repository(1),
    "token",
    new AbortController().signal,
    "feature/editor",
    tree,
  );
  assert.equal(result.branch, "feature/editor");
  assert.deepEqual(result.files.map(({ path, type, content }) => ({ path, type, content })), [
    { path: "src/app.ts", type: "code", content: "export {};" },
  ]);
  assert.equal(requests.length, 1);
});

test("rejects a truncated GitHub tree without importing partial data", async () => {
  let call = 0;
  const responses = [
    { id: 1, default_branch: "main" },
    { object: { sha: "commit1" } },
    { tree: { sha: "tree1" } },
    { truncated: true, tree: [] },
  ];
  globalThis.fetch = async () => new Response(JSON.stringify(responses[call++]));
  await assert.rejects(importGithubRepository(repository(1), "token", new AbortController().signal), /too large/);
});

test("imports an empty repository without inventing a commit", async () => {
  let call = 0;
  globalThis.fetch = async () => ++call === 1
    ? new Response(JSON.stringify({ id: 1, default_branch: "main" }))
    : new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
  assert.deepEqual(await importGithubRepository(repository(1), "token", new AbortController().signal), {
    branch: "main", commit: null, files: [],
  });
});

function file(path, content) {
  const type = path.endsWith(".md") ? "markdown" : path.endsWith(".excalidraw") ? "excalidraw" : "code";
  return { id: crypto.randomUUID(), path, type, content, updatedAt: new Date().toISOString() };
}

test("import and sync distinguish expired authorization from other GitHub failures", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  for (const status of [401, 403]) {
    globalThis.fetch = async () => new Response(null, { status });
    for (const operation of [
      () => importGithubRepository(repository(1), "token", new AbortController().signal),
      () => syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal),
    ]) {
      await assert.rejects(operation(), (error) => {
        assert.equal(error instanceof GithubAuthorizationError, status === 401);
        return true;
      });
    }
  }
});

test("sync commits reviewed additions, edits and deletions without replacing unrelated files", async () => {
  const base = {
    repository: repository(1), branch: "main", commit: "commit1",
    files: [file("edit.md", "old"), file("delete.md", "delete"), file("same.md", "same")],
  };
  const files = [file("edit.md", "new 🌍"), file("added.md", "added"), base.files[2]];
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/ref/heads/main") ? { object: { sha: "commit1" } }
      : url.endsWith("/git/commits/commit1") ? { tree: { sha: "tree1" } }
      : url.endsWith("/git/trees/tree1?recursive=1") ? { truncated: false, tree: [
        { path: "edit.md", type: "blob", mode: "100755", sha: "a" },
        { path: "delete.md", type: "blob", mode: "100644", sha: "b" },
        { path: "same.md", type: "blob", mode: "100644", sha: "c" },
        { path: "image.png", type: "blob", mode: "100644", sha: "d" },
      ] }
      : url.endsWith("/git/trees") ? { sha: "tree2" }
      : url.endsWith("/git/commits") ? { sha: "commit2" }
      : url.endsWith("/git/refs/heads/main") ? { object: { sha: "commit2" } }
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    return new Response(JSON.stringify(data));
  };
  assert.equal(await syncGithubWorkspace(base, files, "token", new AbortController().signal), "commit2");
  const tree = JSON.parse(requests.find(({ url }) => url.endsWith("/git/trees")).options.body);
  assert.equal(tree.base_tree, "tree1");
  assert.deepEqual(tree.tree, [
    { path: "added.md", mode: "100644", type: "blob", content: "added" },
    { path: "edit.md", mode: "100755", type: "blob", content: "new 🌍" },
    { path: "delete.md", mode: "100644", type: "blob", sha: null },
  ]);
  const update = requests.at(-1);
  assert.equal(update.options.method, "PATCH");
  assert.deepEqual(JSON.parse(update.options.body), { sha: "commit2", force: false });
  assert.ok(requests.every(({ options }) => options.headers.get("Authorization") === "Bearer token"));
});

test("sync targets the selected non-default branch", async () => {
  const base = { repository: repository(1), branch: "feature/editor", commit: "commit1", files: [] };
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/ref/heads/feature%2Feditor") ? { object: { sha: "commit1" } }
      : url.endsWith("/git/refs/heads/feature%2Feditor") ? { object: { sha: "commit2" } }
      : url.endsWith("/git/commits/commit1") ? { tree: { sha: "tree1" } }
      : url.endsWith("/git/trees/tree1?recursive=1") ? { truncated: false, tree: [] }
      : url.endsWith("/git/trees") ? { sha: "tree2" }
      : url.endsWith("/git/commits") ? { sha: "commit2" }
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    return new Response(JSON.stringify(data));
  };
  assert.equal(await syncGithubWorkspace(base, [file("src/new.ts", "new")], "token", new AbortController().signal), "commit2");
  assert.equal(requests.at(-1).url, "https://api.github.com/repos/owner/repo-1/git/refs/heads/feature%2Feditor");
});

test("sync refuses a changed branch before writing anything", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/commits/commit2") ? { tree: { sha: "tree2" } }
      : url.endsWith("/git/trees/tree2?recursive=1") ? { truncated: false, tree: [] }
      : { object: { sha: "commit2" } };
    return new Response(JSON.stringify(data));
  };
  await assert.rejects(
    syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal),
    (error) => error instanceof GithubBranchChangedError && error.remoteBase.commit === "commit2",
  );
  assert.ok(requests.every(({ options }) => options.method === undefined || options.method === "GET"));
});

test("sync refuses to overwrite a non-regular remote file", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  const responses = [
    { id: 1, default_branch: "main" },
    { object: { sha: "commit1" } },
    { tree: { sha: "tree1" } },
    { truncated: false, tree: [{ path: "link.md", type: "blob", mode: "120000", sha: "a" }] },
  ];
  let call = 0;
  globalThis.fetch = async () => new Response(JSON.stringify(responses[call++]));
  await assert.rejects(syncGithubWorkspace(base, [file("link.md", "new")], "token", new AbortController().signal), /already exists/);
  assert.equal(call, 4);
});

test("sync stops if the branch changes while the commit is being prepared", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  const responses = [
    { id: 1, default_branch: "main" },
    { object: { sha: "commit1" } },
    { tree: { sha: "tree1" } },
    { truncated: false, tree: [] },
    { sha: "tree2" },
    { sha: "commit2" },
    { object: { sha: "commit3" } },
    { id: 1, default_branch: "main" },
    { object: { sha: "commit3" } },
    { tree: { sha: "tree3" } },
    { truncated: false, tree: [] },
  ];
  let call = 0;
  globalThis.fetch = async () => new Response(JSON.stringify(responses[call++]));
  await assert.rejects(
    syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal),
    (error) => error instanceof GithubBranchChangedError && error.remoteBase.commit === "commit3",
  );
  assert.equal(call, 11);
});

test("sync reports a rejected branch update without claiming success", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  const responses = [
    { id: 1, default_branch: "main" },
    { object: { sha: "commit1" } },
    { tree: { sha: "tree1" } },
    { truncated: false, tree: [] },
    { sha: "tree2" },
    { sha: "commit2" },
    { object: { sha: "commit1" } },
  ];
  let call = 0;
  globalThis.fetch = async () => call < responses.length
    ? new Response(JSON.stringify(responses[call++]))
    : new Response(null, { status: 422 });
  await assert.rejects(syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal), /protected.*check GitHub/i);
});

test("sync commits all files in one Git Data commit when initializing an empty repository", async () => {
  const base = { repository: repository(1), branch: "main", commit: null, files: [] };
  const files = [file("notes/hello.md", "Hello 🌍"), file("src/main.ts", "export const answer = 42;")];
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/ref/heads/main") ? { message: "Git Repository is empty." }
      : url.endsWith("/git/trees") ? { sha: "tree2" }
      : url.endsWith("/git/commits") ? { sha: "commit2" }
      : url.endsWith("/git/refs") ? { ref: "refs/heads/main" }
      : null;
    assert.ok(data, `Unexpected request ${url}`);
    const status = url.endsWith("/git/refs") ? 201
      : url.endsWith("/git/ref/heads/main") ? 409 : 200;
    return new Response(JSON.stringify(data), { status });
  };
  assert.equal(
    await syncGithubWorkspace(base, files, "token", new AbortController().signal, "Add starter files"),
    "commit2",
  );
  const treeRequest = requests.find(({ url }) => url.endsWith("/git/trees"));
  const commitRequest = requests.find(({ url }) => url.endsWith("/git/commits"));
  assert.deepEqual(JSON.parse(treeRequest.options.body).tree.map(({ path, content }) => ({ path, content })), [
    { path: "notes/hello.md", content: "Hello 🌍" },
    { path: "src/main.ts", content: "export const answer = 42;" },
  ]);
  assert.equal(JSON.parse(commitRequest.options.body).message, "Add starter files");
  assert.deepEqual(JSON.parse(commitRequest.options.body).parents, []);
  assert.equal(requests.filter(({ url }) => url.endsWith("/git/commits")).length, 1);
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), {
    ref: "refs/heads/main",
    sha: "commit2",
  });
});

test("sync explains when an empty-repository commit was created but the branch could not be initialized", async () => {
  const base = { repository: repository(1), branch: "main", commit: null, files: [] };
  let call = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith("/repos/owner/repo-1")) return new Response(JSON.stringify({ id: 1, default_branch: "main" }));
    if (url.endsWith("/git/ref/heads/main")) return new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
    if (url.endsWith("/git/trees")) return new Response(JSON.stringify({ sha: "tree" }));
    if (url.endsWith("/git/commits")) return new Response(JSON.stringify({ sha: "commit" }));
    if (url.endsWith("/git/refs")) {
      call += 1;
      return new Response(null, { status: 401 });
    }
    throw new Error(`Unexpected request ${url}`);
  };
  await assert.rejects(
    syncGithubWorkspace(base, [file("one.md", "one")], "token", new AbortController().signal),
    (error) => error instanceof GithubAuthorizationError && /commit was created.*branch was not initialized/i.test(error.message),
  );
  assert.equal(call, 1);
});

test("sync reports authorization failures without masking them during branch updates", async () => {
  const base = { repository: repository(1), branch: "main", commit: "commit1", files: [] };
  const responses = [
    { id: 1, default_branch: "main" },
    { object: { sha: "commit1" } },
    { tree: { sha: "tree1" } },
    { truncated: false, tree: [] },
    { sha: "tree2" },
    { sha: "commit2" },
    { object: { sha: "commit1" } },
  ];
  let call = 0;
  globalThis.fetch = async () => call < responses.length
    ? new Response(JSON.stringify(responses[call++]))
    : new Response(null, { status: 401 });
  await assert.rejects(
    syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal),
    (error) => error instanceof GithubAuthorizationError && /authorization expired.*may have completed/i.test(error.message),
  );
});

test("sync detects if an empty repository was initialized elsewhere", async () => {
  const base = { repository: repository(1), branch: "main", commit: null, files: [] };
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    const data = url.endsWith("/repos/owner/repo-1") ? { id: 1, default_branch: "main" }
      : url.endsWith("/git/commits/other") ? { tree: { sha: "tree-other" } }
      : url.endsWith("/git/trees/tree-other?recursive=1") ? { truncated: false, tree: [] }
      : { object: { sha: "other" } };
    return new Response(JSON.stringify(data));
  };
  await assert.rejects(
    syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal),
    (error) => error instanceof GithubBranchChangedError && error.remoteBase.commit === "other",
  );
  assert.ok(requests.every(({ options }) => options.method === undefined || options.method === "GET"));
});

test("sync detects a race when creating an empty repository branch", async () => {
  const base = { repository: repository(1), branch: "main", commit: null, files: [] };
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    if (url.endsWith("/repos/owner/repo-1")) return new Response(JSON.stringify({ id: 1, default_branch: "main" }));
    if (url.endsWith("/git/ref/heads/main")) return new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
    if (url.endsWith("/git/trees")) return new Response(JSON.stringify({ sha: "tree" }));
    if (url.endsWith("/git/commits")) return new Response(JSON.stringify({ sha: "commit" }));
    if (url.endsWith("/git/refs")) return new Response(null, { status: 422 });
    throw new Error(`Unexpected request ${url}`);
  };
  await assert.rejects(syncGithubWorkspace(base, [file("new.md", "new")], "token", new AbortController().signal), /branch was created by another update/i);
  assert.equal(requests.filter((url) => url.endsWith("/git/commits")).length, 1);
});

test("merges without overwriting local files and tracks changes against GitHub across local snapshots", () => {
  const local = file("notes/overlap.md", "local");
  const localOnly = file("local.md", "local only");
  const remote = [file("notes/overlap.md", "remote"), file("notes/new.md", "new")];
  const initial = { id: crypto.randomUUID(), name: "test", files: [local, localOnly], folders: [], snapshots: [] };
  const merged = mergeGithubFiles(initial, repository(1), "main", "commit1", remote);
  assert.equal(merged.files.find((item) => item.path === local.path).content, "local");
  assert.equal(merged.files.find((item) => item.path === "notes/new.md").content, "new");
  const changes = getGithubChanges(merged);
  assert.equal(changes.baseByPath.get(local.path).content, "remote");
  assert.equal(changes.baseByPath.has(localOnly.path), false);
  const deleted = { ...merged, files: merged.files.filter((item) => item.path !== "notes/new.md") };
  const saved = saveSnapshot(deleted, "local checkpoint");
  assert.deepEqual(getGithubChanges(saved).deleted, ["notes/new.md"]);
  const refreshed = mergeGithubFiles(saved, repository(1), "main", "commit2", [...remote, file("added.md", "added")]);
  assert.equal(refreshed.files.some((item) => item.path === "notes/new.md"), false);
  assert.equal(refreshed.files.some((item) => item.path === "added.md"), true);
  assert.deepEqual(getGithubChanges(workspaceSchema.parse(JSON.parse(JSON.stringify(refreshed)))).deleted, ["notes/new.md"]);
});

test("switches clean repositories to the selected branch without retaining stale tracked files", () => {
  const firstBranchFile = file("src/old.ts", "old branch");
  const localFile = file("scratch.md", "local only");
  const initial = {
    id: crypto.randomUUID(),
    name: "test",
    files: [firstBranchFile, localFile],
    folders: [],
    snapshots: [],
  };
  const onMain = mergeGithubFiles(initial, repository(1), "main", "commit1", [firstBranchFile]);
  const onFeature = mergeGithubFiles(onMain, repository(1), "feature/editor", "commit2", [
    file("src/new.ts", "feature branch"),
  ]);
  assert.deepEqual(onFeature.files.map(({ path }) => path).sort(), ["scratch.md", "src/new.ts"]);
  assert.equal(onFeature.githubBase.branch, "feature/editor");
});

test("refuses an import that conflicts with an existing folder", () => {
  const workspace = { id: crypto.randomUUID(), name: "test", files: [], folders: ["notes.md/nested"], snapshots: [] };
  assert.throws(() => mergeGithubFiles(workspace, repository(1), "main", "commit1", [file("notes.md", "remote")]), /existing folder/);
  assert.equal(workspace.files.length, 0);
});

test("the explorer shows creation controls below search without a section title", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom", optimizeDeps: { noDiscovery: true } });
  try {
    const { ExplorerPanel } = await server.ssrLoadModule("/src/explorer/ExplorerPanel.tsx");
    const html = renderToStaticMarkup(createElement(ExplorerPanel, {
      rootName: "workspace",
      workspace: { files: [], folders: [], snapshots: [] },
      selection: null, navigate() {}, actions: { allFolders: [], pendingRename: null, error: null, clearError() {} },
      collapse: { collapsed: new Set() }, search: "", onSearchChange() {},
      onCreateFile() {}, onCreateFolder() {}, onSync() {}, syncDisabled: false, syncDisabledReason: "",
      editorTabs: [], activeTabId: null, onActivateTab() {}, onCloseTab() {}, onPinTab() {}, onOpenPinnedFile() {},
    }));
    const searchIndex = html.indexOf('aria-label="Search files"');
    assert.ok(searchIndex >= 0);
    assert.ok(html.indexOf("Sync to GitHub") < searchIndex);
    for (const label of ["Create note", "Create drawing", "Create folder"]) {
      assert.ok(html.indexOf(`aria-label="${label}"`) > searchIndex);
    }
    assert.doesNotMatch(html, /your space/i);
  } finally {
    await server.close();
  }
});

test("the open repository dropdown lists available repositories and their selection state", async () => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom", optimizeDeps: { noDiscovery: true } });
  try {
    const { Sidebar } = await server.ssrLoadModule("/src/components/Sidebar.tsx");
    const { RepositoryPicker } = await server.ssrLoadModule("/src/components/RepositoryPicker.tsx");
    const first = repository(1);
    const second = repository(2);
    const archived = { ...repository(3), archived: true };
    const picker = createElement(RepositoryPicker, {
      token: "token", repositories: [first, second, archived], pending: false, loadError: "",
      authorizationFailed: false, onRetry() {}, onReconnect() {}, selected: first,
      importing: false, async onSelect() {},
    });
    const html = renderToStaticMarkup(createElement(Sidebar, {
      user: { displayName: "User" }, repositoryName: first.full_name,
      repositoryPickerOpen: true, importing: false, repositoryPicker: picker,
      onClose() {}, onRepositoryPickerOpenChange() {}, onLeaveWorkspace() {},
    }));
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, /owner\/repo-1/);
    assert.match(html, /owner\/repo-2/);
    assert.match(html, /aria-label="Selected"/);
    assert.match(html, /disabled=""><span class="repository-option-copy"><span class="repository-option-name">owner\/repo-3/);
    assert.doesNotMatch(html, /role="dialog"/);
    assert.doesNotMatch(html, /Save version/);
    const guestHtml = renderToStaticMarkup(createElement(Sidebar, {
      user: null, repositoryName: null,
      repositoryPickerOpen: true, importing: false,
      repositoryPicker: createElement(RepositoryPicker, {
        guest: true, token: null, repositories: null, pending: false, loadError: "",
        authorizationFailed: false, onRetry() {}, onReconnect() {}, selected: null,
        importing: false, creating: false, onCreatingChange() {}, async onSelect() {},
      }),
      onClose() {}, onRepositoryPickerOpenChange() {}, onLeaveWorkspace() {},
    }));
    assert.match(guestHtml, /Open a public repository/);
    assert.match(guestHtml, /owner\/repository/);
  } finally {
    await server.close();
  }
});
