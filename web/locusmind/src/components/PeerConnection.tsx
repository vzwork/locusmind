import { useEffect, useRef, useState } from "react";
import { PeerDocuments } from "../peerDocuments";
import type { LiveFileDocument } from "../liveDocuments";
import type { WorkspaceFile } from "../workspace";

type Props = {
  files: WorkspaceFile[];
  documents: Map<string, LiveFileDocument>;
  repository: PeerRepository | null;
  prepareRepository?: (repository: PeerRepository, signal: AbortSignal) => Promise<void>;
  loadingError: string;
  visible: boolean;
  onHide: () => void;
  onClose: () => void;
};

export type PeerRepository = { name: string; branch: string; private: boolean };

function description(code: string, type: "offer" | "answer"): RTCSessionDescriptionInit {
  if (code.length > 1_000_000) throw new Error("The connection code is too large.");
  let value: unknown;
  try {
    value = JSON.parse(code);
  } catch {
    throw new Error("The connection code is not valid JSON.");
  }
  if (!value || typeof value !== "object" || !("type" in value) || !("sdp" in value) ||
      value.type !== type || typeof value.sdp !== "string" || !value.sdp) {
    throw new Error(`Paste a valid ${type} code.`);
  }
  return { type, sdp: value.sdp };
}

export function offerRepository(code: string): PeerRepository | null {
  description(code, "offer");
  const value: unknown = JSON.parse(code);
  if (!value || typeof value !== "object" || !("repository" in value) || value.repository === null) return null;
  const repository = value.repository;
  if (!repository || typeof repository !== "object" || !("name" in repository) || !("branch" in repository) ||
      !("private" in repository) || typeof repository.name !== "string" || !repository.name ||
      typeof repository.branch !== "string" || !repository.branch || typeof repository.private !== "boolean") {
    throw new Error("The offer contains invalid repository information.");
  }
  return { name: repository.name, branch: repository.branch, private: repository.private };
}

export function offerWithRepository(code: string, repository: PeerRepository | null): string {
  const offer = description(code, "offer");
  return repository ? JSON.stringify({ ...offer, repository }) : code;
}

async function gather(connection: RTCPeerConnection): Promise<string> {
  if (connection.iceGatheringState !== "complete") {
    await new Promise<void>((resolve, reject) => {
      function cleanup() {
        window.clearTimeout(timeout);
        connection.removeEventListener("icegatheringstatechange", changed);
        connection.removeEventListener("connectionstatechange", closed);
      }
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error("Timed out gathering connection candidates. Check your STUN/TURN settings."));
      }, 20_000);
      function changed() {
        if (connection.iceGatheringState === "complete") {
          cleanup();
          resolve();
        }
      }
      function closed() {
        if (connection.connectionState === "closed" || connection.connectionState === "failed") {
          cleanup();
          reject(new Error("The connection closed while gathering candidates."));
        }
      }
      connection.addEventListener("icegatheringstatechange", changed);
      connection.addEventListener("connectionstatechange", closed);
      changed();
    });
  }
  if (!connection.localDescription) throw new Error("Could not create a connection code.");
  return JSON.stringify(connection.localDescription.toJSON());
}

export function PeerConnection({ files, documents, repository, prepareRepository, loadingError, visible, onHide, onClose }: Props) {
  const connection = useRef<RTCPeerConnection | null>(null);
  const shared = useRef<PeerDocuments | null>(null);
  const mounted = useRef(true);
  const connectTimer = useRef<number | null>(null);
  const channelOpen = useRef(false);
  const preparation = useRef<AbortController | null>(null);
  const [role, setRole] = useState<"host" | "join">("host");
  const [stun, setStun] = useState("");
  const [turn, setTurn] = useState("");
  const [username, setUsername] = useState("");
  const [credential, setCredential] = useState("");
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<string[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [answerApplied, setAnswerApplied] = useState(false);
  const [preparedOffer, setPreparedOffer] = useState<string | null>(null);
  const ready = documents.size === files.length && files.every((file) => documents.has(file.id));

  function closeConnection() {
    preparation.current?.abort();
    preparation.current = null;
    if (connectTimer.current !== null) window.clearTimeout(connectTimer.current);
    connectTimer.current = null;
    channelOpen.current = false;
    shared.current?.destroy();
    shared.current = null;
    connection.current?.close();
    connection.current = null;
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      closeConnection();
    };
  }, []);

  function fail(message: string) {
    if (!mounted.current) return;
    closeConnection();
    setConnected(false);
    setReview(null);
    setError(message);
    setStatus("");
    setOutput("");
    setAnswerApplied(false);
    setPreparedOffer(null);
  }

  function waitForConnection(peer: RTCPeerConnection) {
    if (channelOpen.current) return;
    connectTimer.current = window.setTimeout(() => {
      if (connection.current === peer && !channelOpen.current) fail("Could not connect to the peer. Check your network and STUN/TURN settings, then exchange new codes.");
    }, 45_000);
  }

  function createConnection() {
    if (!ready) throw new Error("Wait for all workspace files to load.");
    if (stun && !/^stuns?:/i.test(stun.trim())) throw new Error("Enter a valid STUN URL.");
    if (turn && !/^turns?:/i.test(turn.trim())) throw new Error("Enter a valid TURN URL.");
    if (turn && (!username || !credential)) throw new Error("Enter the TURN username and password.");
    const iceServers: RTCIceServer[] = [];
    if (stun.trim()) iceServers.push({ urls: stun.trim() });
    if (turn.trim()) iceServers.push({ urls: turn.trim(), username, credential });
    const peer = new RTCPeerConnection({ iceServers });
    connection.current = peer;
    peer.addEventListener("connectionstatechange", () => {
      if (connection.current !== peer) return;
      if (peer.connectionState === "failed" || peer.connectionState === "disconnected") {
        fail("The peer connection was lost. Exchange new connection codes to reconnect.");
      }
    });
    const attach = (channel: RTCDataChannel) => {
      channel.addEventListener("open", () => {
        if (connection.current !== peer) return;
        channelOpen.current = true;
        if (connectTimer.current !== null) window.clearTimeout(connectTimer.current);
        connectTimer.current = null;
        try {
          shared.current = new PeerDocuments(
            channel,
            role,
            files,
            documents,
            (conflicts) => { setReview(conflicts); setStatus("Review the host's files before joining."); },
            (count) => { setReview(null); setConnected(true); setStatus(`Connected: ${count} matching file${count === 1 ? "" : "s"}.`); },
            fail,
          );
          if (role === "host") setStatus("Connected. Waiting for the other person to accept your files.");
        } catch (caught) {
          fail(caught instanceof Error ? caught.message : "Could not start peer sync.");
        }
      }, { once: true });
      channel.addEventListener("close", () => {
        if (connection.current === peer) fail("The peer disconnected. Exchange new connection codes to reconnect.");
      });
    };
    if (role === "host") attach(peer.createDataChannel("locusmind"));
    else peer.addEventListener("datachannel", (event) => attach(event.channel), { once: true });
    return peer;
  }

  async function startConnection(offer: string) {
    try {
      const peer = createConnection();
      if (role === "host") {
        await peer.setLocalDescription(await peer.createOffer());
      } else {
        await peer.setRemoteDescription(description(offer, "offer"));
        await peer.setLocalDescription(await peer.createAnswer());
      }
      const code = await gather(peer);
      if (!mounted.current || connection.current !== peer) return;
      setOutput(role === "host" ? offerWithRepository(code, repository) : code);
      setStatus(role === "host" ? "Send the offer to the other person, then paste their answer below." : "Send the answer to the host.");
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Could not create a peer connection.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function start() {
    setBusy(true);
    setError("");
    try {
      if (role === "join" && prepareRepository) {
        const hostRepository = offerRepository(input);
        if (hostRepository) {
          const controller = new AbortController();
          preparation.current = controller;
          setStatus(`Opening ${hostRepository.name} on ${hostRepository.branch}…`);
          await prepareRepository(hostRepository, controller.signal);
          if (!mounted.current || controller.signal.aborted) return;
          preparation.current = null;
          setPreparedOffer(input);
          return;
        }
      }
      await startConnection(input);
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Could not open the host's repository.");
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => {
    if (!preparedOffer) return;
    if (loadingError) {
      fail(loadingError);
      setBusy(false);
    } else if (ready) {
      setPreparedOffer(null);
      void startConnection(preparedOffer);
    }
  }, [preparedOffer, ready, loadingError]);

  async function acceptAnswer() {
    setBusy(true);
    setError("");
    try {
      if (!connection.current) throw new Error("Create an offer first.");
      const peer = connection.current;
      await peer.setRemoteDescription(description(input, "answer"));
      if (!mounted.current || connection.current !== peer) return;
      setAnswerApplied(true);
      setStatus("Connecting to the peer…");
      waitForConnection(peer);
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Could not use the answer.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function acceptFiles() {
    try {
      if (!shared.current) throw new Error("The peer connection is no longer available.");
      shared.current.acceptHostFiles();
    } catch (caught) {
      fail(caught instanceof Error ? caught.message : "Could not accept the host's files.");
    }
  }

  return (
    <div className="peer-panel" hidden={!visible}>
      <section className="dialog-card peer-dialog" role="dialog" aria-labelledby="peer-title">
        <h2 id="peer-title">Peer-to-peer sync</h2>
        <p className="dialog-description">
          Exchange codes privately with someone you trust. They can edit files with matching paths and types,
          even across different repositories. Codes expose network addresses; GitHub access is not checked.
          Offers include the selected repository and branch; guests import public repositories before joining.
          File creation, deletion and renaming are not shared.
        </p>
        {!connection.current && (
          <>
            <label className="dialog-label">Role
              <select value={role} disabled={busy} onChange={(event) => setRole(event.target.value === "join" ? "join" : "host")}>
                <option value="host">Host workspace</option>
                <option value="join">Join workspace</option>
              </select>
            </label>
            <details>
              <summary>STUN/TURN settings (optional)</summary>
              <p className="dialog-description">Without these services, connections may only work on a local network. Credentials stay in this browser session.</p>
              <label className="dialog-label">STUN URL<input value={stun} onChange={(event) => setStun(event.target.value)} placeholder="stun:example.com:3478" /></label>
              <label className="dialog-label">TURN URL<input value={turn} onChange={(event) => setTurn(event.target.value)} placeholder="turn:example.com:3478" /></label>
              <label className="dialog-label">TURN username<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" /></label>
              <label className="dialog-label">TURN password<input type="password" value={credential} onChange={(event) => setCredential(event.target.value)} autoComplete="off" /></label>
            </details>
          </>
        )}
        {role === "join" && !output && (
          <label className="dialog-label">Host offer<textarea value={input} disabled={busy} onChange={(event) => setInput(event.target.value)} /></label>
        )}
        {output && (
          <label className="dialog-label">{role === "host" ? "Your offer" : "Your answer"}
            <textarea readOnly value={output} onFocus={(event) => event.currentTarget.select()} />
          </label>
        )}
        {role === "host" && output && !connected && !review && (
          <label className="dialog-label">Peer answer<textarea value={input} onChange={(event) => setInput(event.target.value)} /></label>
        )}
        {review && (
          <div className="peer-review">
            <strong>Accept the host’s matching files?</strong>
            <p>This replaces your current contents for {review.length} differing file{review.length === 1 ? "" : "s"}. Other files are untouched.</p>
            {review.length > 0 && <ul>{review.map((path) => <li key={path}>{path}</li>)}</ul>}
            <button type="button" className="save-version-button" onClick={acceptFiles}>Accept host files and join</button>
          </div>
        )}
        {!ready && !loadingError && <p role="status">Loading workspace documents…</p>}
        {status && <p role="status">{status}</p>}
        {(error || loadingError) && <p className="auth-error" role="alert">{error || loadingError}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Close and disconnect</button>
          <button type="button" className="secondary-button" onClick={onHide}>Hide</button>
          {!output && <button type="button" className="save-version-button" disabled={busy || !ready || Boolean(loadingError) || (role === "join" && !input.trim())} onClick={() => { void start(); }}>{busy ? "Creating…" : role === "host" ? "Create offer" : "Create answer"}</button>}
          {role === "host" && output && !connected && !review && !answerApplied && <button type="button" className="save-version-button" disabled={busy || !input.trim()} onClick={() => { void acceptAnswer(); }}>Connect</button>}
        </div>
      </section>
    </div>
  );
}
