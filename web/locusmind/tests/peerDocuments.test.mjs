import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import * as Y from "yjs";

class Channel extends EventTarget {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  send(data) {
    queueMicrotask(() => this.other.dispatchEvent(new MessageEvent("message", { data })));
  }
}

function document(content) {
  const doc = new Y.Doc();
  const text = doc.getText("content");
  if (content) text.insert(0, content);
  return { document: doc, text };
}

async function waitFor(condition) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Peer synchronization timed out.");
}

test("offers carry the host repository and remain compatible with older offers", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { offerRepository, offerWithRepository } = await server.ssrLoadModule("/src/components/PeerConnection.tsx");
    const offer = JSON.stringify({ type: "offer", sdp: "test-sdp" });
    const repository = { name: "owner/repo", branch: "feature/branch", private: false };
    const code = offerWithRepository(offer, repository);
    assert.deepEqual(offerRepository(code), repository);
    assert.equal(JSON.parse(code).sdp, "test-sdp");
    assert.equal(offerRepository(offer), null);
    assert.equal(offerWithRepository(offer, null), offer);
    assert.throws(() => offerRepository(JSON.stringify({ type: "offer", sdp: "test-sdp", repository: { name: "owner/repo" } })), /invalid repository/);
    assert.throws(() => offerRepository(JSON.stringify({ type: "answer", sdp: "test-sdp" })), /valid offer/);
  } finally {
    await server.close();
  }
});

test("peers replace independently initialized conflicts, then merge concurrent edits", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  let host;
  let join;
  const hostDoc = document("Host");
  const joinDoc = document("Local");
  const untouched = document("Do not replace");
  try {
    const { PeerDocuments } = await server.ssrLoadModule("/src/peerDocuments.ts");
    const hostChannel = new Channel();
    const joinChannel = new Channel();
    hostChannel.other = joinChannel;
    joinChannel.other = hostChannel;
    const file = (id, path) => ({ id, path, type: "code", content: "", updatedAt: new Date().toISOString() });
    const hostFiles = [file("host-id", "src/a.ts")];
    const joinFiles = [file("join-id", "src/a.ts"), file("extra-id", "extra.ts")];
    const errors = [];
    let conflicts;
    let reviews = 0;
    let hostConnected = false;
    let joinConnected = false;
    host = new PeerDocuments(hostChannel, "host", hostFiles, new Map([["host-id", hostDoc]]), () => {}, () => { hostConnected = true; }, (error) => errors.push(error));
    join = new PeerDocuments(joinChannel, "join", joinFiles, new Map([["join-id", joinDoc], ["extra-id", untouched]]), (value) => { conflicts = value; reviews++; }, () => { joinConnected = true; }, (error) => errors.push(error));
    await waitFor(() => conflicts);
    assert.deepEqual(conflicts, ["src/a.ts"]);
    assert.equal(joinDoc.text.toString(), "Local");

    hostDoc.text.insert(4, " update");
    await waitFor(() => reviews >= 2);
    join.acceptHostFiles();
    await waitFor(() => hostConnected && joinConnected);
    await waitFor(() => joinDoc.text.toString() === "Host update");
    assert.equal(untouched.text.toString(), "Do not replace");

    hostDoc.text.insert(0, "A");
    joinDoc.text.insert(0, "B");
    await waitFor(() => hostDoc.text.toString() === joinDoc.text.toString());
    assert.equal(hostDoc.text.length, "ABHost update".length);
    assert.match(hostDoc.text.toString(), /^(AB|BA)Host update$/);

    hostDoc.document.transact(() => {
      hostDoc.text.delete(0, hostDoc.text.length);
      hostDoc.text.insert(0, "host edit");
    });
    await waitFor(() => joinDoc.text.toString() === "host edit");
    joinDoc.document.transact(() => {
      joinDoc.text.delete(0, joinDoc.text.length);
      joinDoc.text.insert(0, "guest edit");
    });
    await waitFor(() => hostDoc.text.toString() === "guest edit");
    assert.deepEqual(errors, []);
  } finally {
    host?.destroy();
    join?.destroy();
    hostDoc.document.destroy();
    joinDoc.document.destroy();
    untouched.document.destroy();
    await server.close();
  }
});

test("drawing peers merge different shapes and converge on concurrent same-shape changes", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  let host;
  let join;
  const scene = (elements) => JSON.stringify({ type: "excalidraw", version: 2, elements, appState: {}, files: {} });
  const hostDoc = document(scene([{ id: "base", x: 0 }]));
  const joinDoc = document(scene([{ id: "other", x: 9 }]));
  function replace(doc, value) {
    doc.document.transact(() => {
      doc.text.delete(0, doc.text.length);
      doc.text.insert(0, value);
    });
  }
  const converged = () => isDeepStrictEqual(
    JSON.parse(hostDoc.text.toString()),
    JSON.parse(joinDoc.text.toString()),
  );
  try {
    const { PeerDocuments } = await server.ssrLoadModule("/src/peerDocuments.ts");
    const hostChannel = new Channel();
    const joinChannel = new Channel();
    hostChannel.other = joinChannel;
    joinChannel.other = hostChannel;
    const hostFile = { id: "h", path: "drawing.excalidraw", type: "excalidraw", content: "", updatedAt: new Date().toISOString() };
    const joinFile = { ...hostFile, id: "j" };
    const errors = [];
    let review = false;
    let connected = 0;
    host = new PeerDocuments(hostChannel, "host", [hostFile], new Map([["h", hostDoc]]), () => {}, () => { connected++; }, (error) => errors.push(error));
    join = new PeerDocuments(joinChannel, "join", [joinFile], new Map([["j", joinDoc]]), () => { review = true; }, () => { connected++; }, (error) => errors.push(error));
    await waitFor(() => review);
    join.acceptHostFiles();
    await waitFor(() => connected === 2);
    replace(hostDoc, scene([{ id: "host", x: 1 }, { id: "base", x: 0 }]));
    replace(joinDoc, scene([{ id: "base", x: 3 }, { id: "join", x: 2 }]));
    await waitFor(converged);
    assert.deepEqual(JSON.parse(hostDoc.text.toString()).elements.map(({ id }) => id).sort(), ["base", "host", "join"]);
    assert.equal(JSON.parse(hostDoc.text.toString()).elements.find(({ id }) => id === "base").x, 3);

    const base = JSON.parse(hostDoc.text.toString());
    const hostScene = structuredClone(base);
    const joinScene = structuredClone(base);
    hostScene.elements.find(({ id }) => id === "base").x = 10;
    joinScene.elements.find(({ id }) => id === "base").x = 20;
    replace(hostDoc, JSON.stringify(hostScene));
    replace(joinDoc, JSON.stringify(joinScene));
    await waitFor(converged);
    assert.ok([10, 20].includes(JSON.parse(hostDoc.text.toString()).elements.find(({ id }) => id === "base").x));
    const hostDelete = JSON.parse(hostDoc.text.toString());
    const joinEdit = structuredClone(hostDelete);
    hostDelete.elements = hostDelete.elements.filter(({ id }) => id !== "base");
    joinEdit.elements.find(({ id }) => id === "base").x = 30;
    replace(hostDoc, JSON.stringify(hostDelete));
    replace(joinDoc, JSON.stringify(joinEdit));
    await waitFor(converged);
    assert.ok(Array.isArray(JSON.parse(hostDoc.text.toString()).elements));
    assert.deepEqual(errors, []);
  } finally {
    host?.destroy();
    join?.destroy();
    hostDoc.document.destroy();
    joinDoc.document.destroy();
    await server.close();
  }
});

test("accepting identical drawings does not rewrite the joining file", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  let host;
  let join;
  const value = { type: "excalidraw", elements: [], appState: {}, files: {} };
  const hostDoc = document(JSON.stringify(value, null, 2));
  const joinDoc = document(JSON.stringify(value));
  try {
    const { PeerDocuments } = await server.ssrLoadModule("/src/peerDocuments.ts");
    const hostChannel = new Channel();
    const joinChannel = new Channel();
    hostChannel.other = joinChannel;
    joinChannel.other = hostChannel;
    const file = { id: "h", path: "drawing.excalidraw", type: "excalidraw", content: "", updatedAt: new Date().toISOString() };
    let conflicts;
    const errors = [];
    host = new PeerDocuments(hostChannel, "host", [file], new Map([["h", hostDoc]]), () => {}, () => {}, (error) => errors.push(error));
    join = new PeerDocuments(joinChannel, "join", [{ ...file, id: "j" }], new Map([["j", joinDoc]]), (value) => { conflicts = value; }, () => {}, (error) => errors.push(error));
    await waitFor(() => conflicts);
    assert.deepEqual(conflicts, []);
    join.acceptHostFiles();
    assert.equal(joinDoc.text.toString(), JSON.stringify(value));
    assert.deepEqual(errors, []);
  } finally {
    host?.destroy();
    join?.destroy();
    hostDoc.document.destroy();
    joinDoc.document.destroy();
    await server.close();
  }
});

test("peer transport fragments large messages without changing their content", async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL("..", import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { PeerTransport } = await server.ssrLoadModule("/src/peerTransport.ts");
    const first = new Channel();
    const second = new Channel();
    first.other = second;
    second.other = first;
    const errors = [];
    let received;
    const sender = new PeerTransport(first, () => {}, (error) => errors.push(error));
    const receiver = new PeerTransport(second, (message) => { received = message; }, (error) => errors.push(error));
    const message = { text: "🌍".repeat(25_000) };
    sender.send(message);
    await waitFor(() => received);
    assert.deepEqual(received, message);
    assert.deepEqual(errors, []);
    sender.destroy();
    receiver.destroy();
  } finally {
    await server.close();
  }
});
