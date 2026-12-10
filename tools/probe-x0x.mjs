// Checks the x0x behaviour the Vault design depends on, using three throwaway local daemons
// (Alice, Bob, Carol) on a private test network. Needs x0xd on PATH. Touches no real x0x data:
// each daemon gets its own temporary data and home directory, deleted at the end.
//
//   node tools/probe-x0x.mjs [base-port]     (default 31000; uses base+1..3 and base+101..103)
//
// Prints one line per check. Results for x0x 0.62.1 are in docs/technical-assessment.md.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn } from "node:child_process"; import crypto from "node:crypto";
const base = Number(process.argv[2] || 31000);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "x0x-vault-probe-")); const procs = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function raw(port, token, method, route, body = null) { const h = token ? { Authorization: `Bearer ${token}` } : {}; if (body !== null) h["Content-Type"] = "application/json"; const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: h, body: body !== null ? JSON.stringify(body) : undefined }); const t = await r.text(); let j; try { j = t ? JSON.parse(t) : {}; } catch { j = { text: t }; } return { status: r.status, body: j }; }
async function api(port, token, method, route, body = null) { const r = await raw(port, token, method, route, body); if (r.status >= 300) throw new Error(`${method} ${route} ${r.status} ${JSON.stringify(r.body)}`); return r.body; }
async function waitFor(fn, label, ms = 30000) { const s = Date.now(); let e; while (Date.now() - s < ms) { try { const v = await fn(); if (v) return v; } catch (x) { e = x; } await sleep(300); } throw new Error("timeout: " + label + (e ? " " + e.message : "")); }
async function startNode(name, a, q, boot) { const nd = path.join(TMP, name); fs.mkdirSync(path.join(nd, "data"), { recursive: true }); fs.mkdirSync(path.join(nd, "home"), { recursive: true });
  fs.writeFileSync(path.join(nd, "c.toml"), `instance_name="${name}"\nnetwork_id="x0x.testnet"\ndata_dir="${path.join(nd, "data")}"\nbind_address="127.0.0.1:${q}"\napi_address="127.0.0.1:${a}"\nbootstrap_peers=${JSON.stringify(boot)}\n`);
  procs.push(spawn("x0xd", ["--config", path.join(nd, "c.toml"), "--no-hard-coded-bootstrap", "--disable-peer-cache", "--skip-update-check"], { env: { ...process.env, HOME: path.join(nd, "home") }, stdio: "ignore" }));
  await waitFor(() => api(a, null, "GET", "/health"), name); const token = fs.readFileSync(path.join(nd, "data", "api-token"), "utf8").trim();
  return { name, port: a, token, agentId: (await api(a, token, "GET", "/agent")).agent_id, dataDir: path.join(nd, "data"), dir: nd }; }
const log = (k, v) => console.log(k, JSON.stringify(v).slice(0, 600));
const enc = s => encodeURIComponent(s);
try {
  const A = await startNode("alice", base + 1, base + 101, []);
  const B = await startNode("bob", base + 2, base + 102, [`127.0.0.1:${base + 101}`]);
  const C = await startNode("carol", base + 3, base + 103, [`127.0.0.1:${base + 101}`]);
  await waitFor(async () => (await api(A.port, A.token, "GET", "/peers")).peers?.length >= 2, "peers");

  // 1. Session tokens
  const sess = await api(A.port, A.token, "POST", "/auth/session"); log("session", { keys: Object.keys(sess), expires_in: sess.expires_in });
  log("session_can_list_groups", (await raw(A.port, sess.session_token, "GET", "/groups")).status);
  log("session_refresh", await raw(A.port, sess.session_token, "POST", "/auth/session/refresh"));

  // 2. private_secure group + vault-v1 store
  const g = await api(A.port, A.token, "POST", "/groups", { name: "Vault probe", preset: "private_secure", display_name: "Alice" }); const gid = g.group_id; log("group_create", g);
  const st = await raw(A.port, A.token, "POST", `/groups/${gid}/stores`, { name: "vault-v1" }); log("store_open_alice", st);
  const sess2 = (await api(A.port, A.token, "POST", "/auth/session")).session_token;
  log("store_open_with_session", (await raw(A.port, sess2, "POST", `/groups/${gid}/stores`, { name: "vault-v1" })).status);
  const sid = st.body.id;
  const inv = await api(A.port, A.token, "POST", `/groups/${gid}/invite`, { expiry_secs: 3600 }); log("invite", { keys: Object.keys(inv) });
  await api(B.port, B.token, "POST", "/groups/join", { invite: inv.invite_link, display_name: "Bob" });
  await waitFor(async () => (await api(B.port, B.token, "GET", `/groups/${gid}/members`)).members?.some(m => m.agent_id === B.agentId && m.state === "active"), "bob active", 60000);
  const inv2 = await api(A.port, A.token, "POST", `/groups/${gid}/invite`, { expiry_secs: 3600 });
  await api(C.port, C.token, "POST", "/groups/join", { invite: inv2.invite_link, display_name: "Carol" });
  await waitFor(async () => (await api(C.port, C.token, "GET", `/groups/${gid}/members`)).members?.some(m => m.agent_id === C.agentId && m.state === "active"), "carol active", 60000);
  log("members", (await api(A.port, A.token, "GET", `/groups/${gid}/members`)).members.map(m => ({ role: m.role, state: m.state, name: m.display_name })));
  const stB = await api(B.port, B.token, "POST", `/groups/${gid}/stores`, { name: "vault-v1" }); log("store_open_bob_same_id", stB.id === sid);
  await api(C.port, C.token, "POST", `/groups/${gid}/stores`, { name: "vault-v1" });

  const val = Buffer.from(JSON.stringify({ hello: "vault", t: Date.now() })).toString("base64");
  const put = await raw(A.port, A.token, "PUT", `/stores/${enc(sid)}/file:abc`, { value: val, content_type: "application/json" }); log("store_put", put);
  const gotB = await waitFor(async () => { const r = await raw(B.port, B.token, "GET", `/stores/${enc(sid)}/file:abc`); return r.status === 200 ? r.body : null; }, "bob reads store", 45000).catch(e => ({ error: e.message })); log("store_get_bob", gotB);
  log("store_keys_bob", await raw(B.port, B.token, "GET", `/stores/${enc(sid)}/keys`));
  // Bob writes (member role)
  log("store_put_bob", await raw(B.port, B.token, "PUT", `/stores/${enc(sid)}/file:fromBob`, { value: val, content_type: "application/json" }));

  // 3. secure encrypt/decrypt across members
  const ct = await api(A.port, A.token, "POST", `/groups/${gid}/secure/encrypt`, { payload_b64: Buffer.from("file-key-wrap-test").toString("base64") }); log("secure_encrypt", { keys: Object.keys(ct), secret_epoch: ct.secret_epoch });
  const dec = await raw(B.port, B.token, "POST", `/groups/${gid}/secure/decrypt`, { ciphertext_b64: ct.ciphertext_b64, nonce_b64: ct.nonce_b64, secret_epoch: ct.secret_epoch });
  log("secure_decrypt_bob", { status: dec.status, plain: dec.body.payload_b64 ? Buffer.from(dec.body.payload_b64, "base64").toString() : dec.body });
  log("secure_encrypt_session", (await raw(A.port, sess2, "POST", `/groups/${gid}/secure/encrypt`, { payload_b64: "aGk=" })).status);

  // 4. File transfer A -> B via path
  const fileBytes = crypto.randomBytes(200 * 1024); const fp = path.join(A.dir, "blob.bin"); fs.writeFileSync(fp, fileBytes);
  const sha = crypto.createHash("sha256").update(fileBytes).digest("hex");
  const send = await raw(A.port, A.token, "POST", "/files/send", { agent_id: B.agentId, filename: "blob.bin", size: fileBytes.length, sha256: sha, path: fp }); log("files_send", send);
  const tid = send.body.transfer_id;
  const offer = await waitFor(async () => (await api(B.port, B.token, "GET", "/files/transfers")).transfers?.find(t => t.transfer_id === tid), "offer at bob", 30000).catch(e => ({ error: e.message })); log("bob_sees_offer", offer);
  log("files_accept", await raw(B.port, B.token, "POST", `/files/accept/${tid}`));
  const done = await waitFor(async () => { const t = (await api(B.port, B.token, "GET", `/files/transfers/${tid}`)); const s = t.transfer || t; return /Complete|Failed|Rejected/.test(String(s.status)) ? s : null; }, "complete", 60000).catch(e => ({ error: e.message })); log("bob_transfer_final", done);
  if (done.output_path) log("bob_file_sha_ok", crypto.createHash("sha256").update(fs.readFileSync(done.output_path)).digest("hex") === sha);
  log("alice_transfer_final", await raw(A.port, A.token, "GET", `/files/transfers/${tid}`));
  // session token on files
  log("files_list_session", (await raw(A.port, sess2, "GET", "/files/transfers")).status);
  // inline data_b64
  const small = crypto.randomBytes(1000); const s2 = crypto.createHash("sha256").update(small).digest("hex");
  log("files_send_inline", await raw(A.port, A.token, "POST", "/files/send", { agent_id: B.agentId, filename: "small.bin", size: small.length, sha256: s2, data_b64: small.toString("base64") }));

  // 5. Remove Carol; does epoch change, can Carol decrypt new, can carol read store?
  log("remove_carol", await raw(A.port, A.token, "DELETE", `/groups/${gid}/members/${C.agentId}`));
  await sleep(8000);
  const ct2 = await api(A.port, A.token, "POST", `/groups/${gid}/secure/encrypt`, { payload_b64: Buffer.from("after-removal").toString("base64") }); log("epoch_after_removal", ct2.secret_epoch);
  log("old_ct_decrypt_bob_after_rotation", (await raw(B.port, B.token, "POST", `/groups/${gid}/secure/decrypt`, { ciphertext_b64: ct.ciphertext_b64, nonce_b64: ct.nonce_b64, secret_epoch: ct.secret_epoch })).status);
  log("new_ct_decrypt_bob", await waitFor(async () => (await raw(B.port, B.token, "POST", `/groups/${gid}/secure/decrypt`, { ciphertext_b64: ct2.ciphertext_b64, nonce_b64: ct2.nonce_b64, secret_epoch: ct2.secret_epoch })).status === 200, "bob new epoch", 30000).catch(e => e.message));
  log("new_ct_decrypt_carol", (await raw(C.port, C.token, "POST", `/groups/${gid}/secure/decrypt`, { ciphertext_b64: ct2.ciphertext_b64, nonce_b64: ct2.nonce_b64, secret_epoch: ct2.secret_epoch })).status);
  await raw(A.port, A.token, "PUT", `/stores/${enc(sid)}/file:afterRemoval`, { value: val, content_type: "application/json" });
  await sleep(6000);
  log("bob_reads_after_removal", (await raw(B.port, B.token, "GET", `/stores/${enc(sid)}/file:afterRemoval`)).status);
  log("carol_reads_after_removal", (await raw(C.port, C.token, "GET", `/stores/${enc(sid)}/file:afterRemoval`)));
  log("store_list_bob", await raw(B.port, B.token, "GET", `/stores`));
} catch (e) { log("ERROR", e.message); process.exitCode = 1; }
finally {
  for (const p of procs) try { p.kill("SIGTERM"); } catch {}
  await sleep(1500);
  fs.rmSync(TMP, { recursive: true, force: true });
}
