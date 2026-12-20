#!/usr/bin/env node
/* Stands in for wireproxy in tests. It reads the same config file and refuses what the real one refuses, then plays the
   part of the tunnel with no cryptography: a TCP port on loopback (FAKE_TUNNEL_PORT) is "the tunnel's address, port 80",
   and whatever connects there is forwarded to [TCPServerTunnel] Target. It also holds the UDP ListenPort, as the real one would. */
import fs from "node:fs";
import net from "node:net";
import dgram from "node:dgram";
const a = process.argv.slice(2), file = a[a.indexOf("-c") + 1];
const die = m => { console.error(m); process.exit(1); };
const sections = []; let cur = null;
for (const line of fs.readFileSync(file, "utf8").split("\n")){
  const h = /^\[(\w+)\]$/.exec(line.trim()), kv = /^(\w+)\s*=\s*(.+)$/.exec(line.trim());
  if (h) sections.push(cur = {name: h[1], v: {}}); else if (kv && cur) cur.v[kv[1]] = kv[2].trim();
}
const of = n => sections.filter(s => s.name === n), key = s => typeof s === "string" && Buffer.from(s, "base64").length === 32 && /=$/.test(s);
const [iface] = of("Interface"), peers = of("Peer"), [srv] = of("TCPServerTunnel");
if (of("Interface").length !== 1) die("one and only one [Interface] is expected");
if (!key(iface.v.PrivateKey) || !/^\d+\.\d+\.\d+\.\d+\/32$/.test(iface.v.Address) || !(+iface.v.ListenPort > 0)) die("bad [Interface]");
if (!peers.length) die("at least one [Peer] is expected");
for (const p of peers) if (!key(p.v.PublicKey) || !key(p.v.PresharedKey) || !/^\d+\.\d+\.\d+\.\d+\/32$/.test(p.v.AllowedIPs)) die("bad [Peer]");
if (!srv || srv.v.ListenPort !== "80" || !/^127\.0\.0\.1:\d+$/.test(srv.v.Target)) die("bad [TCPServerTunnel]");
const udp = dgram.createSocket("udp4"); udp.on("error", e => die("listen udp: " + e.message)); udp.bind(+iface.v.ListenPort, "127.0.0.1");
const [host, port] = srv.v.Target.split(":");
net.createServer(c => { const t = net.connect(+port, host); c.pipe(t); t.pipe(c); c.on("error", () => t.destroy()); t.on("error", () => c.destroy()); })
  .listen(+process.env.FAKE_TUNNEL_PORT, "127.0.0.1", () => fs.writeFileSync(file + ".seen", JSON.stringify({pid: process.pid, address: iface.v.Address, port: +iface.v.ListenPort, peers: peers.map(p => ({publicKey: p.v.PublicKey, allowed: p.v.AllowedIPs}))})));
