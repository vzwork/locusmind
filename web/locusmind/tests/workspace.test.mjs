import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

test("branch merge keeps one-sided edits and reports concurrent file changes", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { mergeGithubBranch } = await server.ssrLoadModule("/src/workspace.ts");
    const base = [
      { id: "00000000-0000-4000-8000-000000000001", path: "remote.md", type: "markdown", content: "base", updatedAt: "2026-01-01T00:00:00.000Z" },
      { id: "00000000-0000-4000-8000-000000000002", path: "conflict.md", type: "markdown", content: "base", updatedAt: "2026-01-01T00:00:00.000Z" },
    ];
    const local = [
      { ...base[0], content: "base" },
      { ...base[1], content: "local" },
      { id: "00000000-0000-4000-8000-000000000003", path: "local-only.md", type: "markdown", content: "local", updatedAt: "2026-01-01T00:00:00.000Z" },
    ];
    const remote = [
      { ...base[0], content: "remote" },
      { ...base[1], id: "00000000-0000-4000-8000-000000000004", content: "remote" },
      { id: "00000000-0000-4000-8000-000000000005", path: "remote-only.md", type: "markdown", content: "remote", updatedAt: "2026-01-01T00:00:00.000Z" },
    ];

    const merged = mergeGithubBranch(base, local, remote);
    assert.deepEqual(merged.conflicts, ["conflict.md"]);
    assert.deepEqual(
      Object.fromEntries(merged.files.map(({ path, content }) => [path, content])),
      {
        "conflict.md": "local",
        "local-only.md": "local",
        "remote-only.md": "remote",
        "remote.md": "remote",
      },
    );
    assert.equal(merged.files.find(({ path }) => path === "conflict.md")?.id, local[1].id);

    const resolved = mergeGithubBranch(base, local, remote, { "conflict.md": "remote" });
    assert.equal(resolved.files.find(({ path }) => path === "conflict.md")?.content, "remote");
    assert.throws(
      () => mergeGithubBranch([], [], [remote[0]], {}, ["remote.md"]),
      /both a file and a folder/,
    );
  } finally {
    await server.close();
  }
});

test("generic files are created without an automatic extension", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { createFile, getUniquePath } = await server.ssrLoadModule("/src/workspace.ts");
    const path = getUniquePath([], "code");
    assert.equal(path, "Untitled");
    assert.equal(createFile("code", path).path, "Untitled");
    assert.equal(getUniquePath([{ id: "file", path, type: "code" }], "code"), "Untitled 2");
    assert.equal(createFile("markdown", "notes/Untitled").path, "notes/Untitled.md");
  } finally {
    await server.close();
  }
});
