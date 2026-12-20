/* The phone's link to this computer is a WireGuard tunnel.
   WireGuard gives the two things a plain http link on Wi-Fi lacks: everything is encrypted, and a device is let in by its
   key, not by being on the same network. The phone uses the ordinary WireGuard app. This computer's end runs entirely in
   user space (wireproxy: wireguard-go with its own small network stack), so there is no driver to install, no
   administrator prompt and no new network adapter: one program listens on one UDP port, and whatever arrives for the
   tunnel's own address is handed to the station on this computer and nowhere else.
   Like the model engine it is one pinned release, checked against the sha256 written here. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {fetchRelease} from "./engine.mjs";

export const TUNNEL = {
  tag: "v1.1.3",
  base: "https://github.com/whyvl/wireproxy/releases/download",
  builds: {
    "darwin-arm64": {file: "wireproxy_darwin_arm64.tar.gz", sha256: "28d34342c48c309b628d9c06ab4efc05b82fba49821f360605c02139c02547a5"},
    "linux-x64": {file: "wireproxy_linux_amd64.tar.gz", sha256: "e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c"},
    "linux-arm64": {file: "wireproxy_linux_arm64.tar.gz", sha256: "370e00bd2167960d1ecd1c3c1439715bbaa94a0a110a2040468670c9af6021b6"},
    "win32-x64": {file: "wireproxy_windows_amd64.tar.gz", sha256: "bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f"}
  }
};
export const tunnelName = (platform = process.platform) => platform === "win32" ? "wireproxy.exe" : "wireproxy";
export function findTunnel(dirs, platform = process.platform){
  for (const dir of dirs.filter(Boolean)){ const bin = path.join(dir, tunnelName(platform)); if (fs.existsSync(bin)) return {bin, dir}; }
  return null;
}
export async function fetchTunnel(dest, {platform = process.platform, arch = process.arch, base = process.env.IGLOO_TUNNEL_BASE || TUNNEL.base, pin = TUNNEL, onProgress, signal} = {}){
  const b = pin.builds[`${platform}-${arch}`];
  if (!b) throw new Error(`There is no ready-made WireGuard helper for ${platform} ${arch}. Install wireproxy yourself and set IGLOO_WIREPROXY to its path.`);
  return fetchRelease(dest, {url: `${base}/${pin.tag}/${b.file}`, file: b.file, sha256: b.sha256, keep: name => name === tunnelName(platform) || /^LICENSE/i.test(name), must: tunnelName(platform),
    what: `the WireGuard helper (wireproxy ${pin.tag})`, meta: {tag: pin.tag}, onProgress, signal});
}

/* ---------- keys ---------- */
/* A WireGuard key is 32 bytes, written in base64. The public key is the private one multiplied by Curve25519's base point. */
const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex"), BASE = Buffer.alloc(32); BASE[0] = 9;
const KEY = /^[A-Za-z0-9+/]{43}=$/;
export const isKey = s => typeof s === "string" && KEY.test(s) && Buffer.from(s, "base64").length === 32;
export function wgPublic(privateKey){
  if (!isKey(privateKey)) throw new Error("Not a WireGuard key.");
  const priv = crypto.createPrivateKey({key: Buffer.concat([PKCS8, Buffer.from(privateKey, "base64")]), format: "der", type: "pkcs8"});
  const base = crypto.createPublicKey({key: {kty: "OKP", crv: "X25519", x: BASE.toString("base64url")}, format: "jwk"});
  return crypto.diffieHellman({privateKey: priv, publicKey: base}).toString("base64");
}
export function wgKeys(){
  const privateKey = crypto.randomBytes(32).toString("base64");
  return {privateKey, publicKey: wgPublic(privateKey)};
}
export const wgPreshared = () => crypto.randomBytes(32).toString("base64");

/* ---------- addresses ---------- */
/* A corner of private address space unlikely to collide with a home network. This computer is .1; phones are .2 upward. */
export const SUBNET = "10.177.17";
export const HOST = `${SUBNET}.1`;
export const TUNNEL_URL = `http://${HOST}`;       // what the phone opens once the tunnel is up (port 80, inside the tunnel only)
export const peerAddress = n => `${SUBNET}.${n}`;
export const freeAddress = peers => { for (let n = 2; n < 255; n++) if (!peers.some(p => p.n === n)) return n; return 0; };
/* 1280 is the smallest packet size every network must carry, so the tunnel also works over mobile data. */
const MTU = 1280;

/* ---------- configuration files ---------- */
/* This computer's end. Each phone is a peer that may use exactly one address. The only thing reachable through the
   tunnel is port 80 on this computer's tunnel address, which goes to `target`: the station's own tunnel-only listener. */
export function serverConf({privateKey, port, peers, target}){
  const out = ["[Interface]", `PrivateKey = ${privateKey}`, `Address = ${HOST}/32`, `ListenPort = ${port}`, `MTU = ${MTU}`, ""];
  for (const p of peers) out.push("[Peer]", `PublicKey = ${p.publicKey}`, `PresharedKey = ${p.psk}`, `AllowedIPs = ${peerAddress(p.n)}/32`, "");
  out.push("[TCPServerTunnel]", "ListenPort = 80", `Target = ${target}`, "");
  return out.join("\n");
}
/* The phone's end, in the form the WireGuard app reads from a QR code. AllowedIPs names only this computer, so the
   rest of the phone's traffic keeps going wherever it went before. */
export function phoneConf({privateKey, n, psk, serverPublic, endpoint}){
  return ["[Interface]", `PrivateKey = ${privateKey}`, `Address = ${peerAddress(n)}/32`, `MTU = ${MTU}`, "",
    "[Peer]", `PublicKey = ${serverPublic}`, `PresharedKey = ${psk}`, `AllowedIPs = ${HOST}/32`, `Endpoint = ${endpoint}`, "PersistentKeepalive = 25", ""].join("\n");
}
/* "host" or "host:port" as typed by a person (a public address or a dynamic-DNS name); "" if it isn't one. */
export function cleanEndpoint(s, port){
  const m = /^(\[[0-9a-f:]+\]|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/i.exec(String(s || "").trim());
  if (!m) return "";
  const p = m[3] ? +m[3] : port;
  return p > 0 && p < 65536 ? `${m[1].toLowerCase()}:${p}` : "";
}
