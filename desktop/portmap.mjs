/* Play away from home: ask the home router to send one UDP port to this computer, the way game consoles do.
   Two protocols cover most home routers: UPnP (found by a multicast search) and NAT-PMP (asked of the gateway directly).
   Only the WireGuard port is ever opened. WireGuard does not answer packets that aren't signed by a paired phone,
   so to anyone else on the internet the open port looks the same as a closed one. No dependencies. */
import dgram from "node:dgram";
import os from "node:os";

const PRIVATE = /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/* An address the internet can reach. 100.64.0.0/10 is what providers hand out when many customers share one address. */
export const isPublicIp = ip => IPV4.test(String(ip)) && String(ip).split(".").every(n => +n < 256) && !PRIVATE.test(ip);
const ownAddresses = () => Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === "IPv4" && !i.internal).map(i => i.address);
/* The address this computer uses to reach `host`: what the router should forward to. */
const localAddressFor = (host, port) => new Promise(res => {
  const s = dgram.createSocket("udp4"); s.once("error", () => { s.close(); res(""); });
  s.connect(port, host, () => { const a = s.address().address; s.close(); res(a); });
});
function udpAsk(host, port, msg, timeout, accept){
  return new Promise((res, rej) => {
    const s = dgram.createSocket("udp4"); let tries = 0, t;
    const done = (e, v) => { clearTimeout(t); try { s.close(); } catch {} e ? rej(e) : res(v); };
    const send = () => { if (tries++ >= 3) return done(new Error("no answer")); s.send(msg, port, host, e => { if (e) done(e); }); t = setTimeout(send, timeout / 3); };
    s.on("message", (m, from) => { let v; try { v = accept(m, from); } catch (e) { return done(e); } if (v !== undefined) done(null, v); });
    s.once("error", e => done(e)); send();
  });
}

/* ---------- NAT-PMP (RFC 6886) ---------- */
export async function natpmp(port, {gateway, gatewayPort = 5351, lifetime = 3600, timeout = 1500} = {}){
  const fail = code => new Error(`the router refused (NAT-PMP result ${code})`);
  const address = await udpAsk(gateway, gatewayPort, Buffer.from([0, 0]), timeout, m => {
    if (m.length < 12 || m[0] !== 0 || m[1] !== 128) return undefined;
    if (m.readUInt16BE(2)) throw fail(m.readUInt16BE(2));
    return [...m.subarray(8, 12)].join(".");
  });
  const map = life => { const b = Buffer.alloc(12); b[1] = 1; b.writeUInt16BE(port, 4); b.writeUInt16BE(life ? port : 0, 6); b.writeUInt32BE(life, 8);
    return udpAsk(gateway, gatewayPort, b, timeout, m => {
      if (m.length < 16 || m[0] !== 0 || m[1] !== 129 || m.readUInt16BE(8) !== port) return undefined;
      if (m.readUInt16BE(2)) throw fail(m.readUInt16BE(2));
      return {port: m.readUInt16BE(10), lifetime: m.readUInt32BE(12)};
    }); };
  const got = await map(lifetime);
  return {via: "natpmp", address, port: got.port, lifetime: got.lifetime, close: () => map(0).then(() => {}, () => {})};
}

/* ---------- UPnP ---------- */
const SERVICES = /urn:schemas-upnp-org:service:WAN(?:IP|PPP)Connection:[12]/;
const esc = s => String(s).replace(/[<>&"']/g, c => `&#${c.charCodeAt(0)};`);
async function soap(control, service, action, args){
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${service}">${Object.entries(args).map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join("")}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(control, {method: "POST", headers: {"content-type": 'text/xml; charset="utf-8"', soapaction: `"${service}#${action}"`}, body, signal: AbortSignal.timeout(5000)});
  const text = await r.text();
  if (!r.ok){ const code = /<errorCode>(\d+)<\/errorCode>/.exec(text)?.[1]; const e = new Error(`the router refused (UPnP error ${code || r.status})`); e.upnp = +code || 0; throw e; }
  return text;
}
export async function upnp(port, {name = "Cartridge Zone", lifetime = 3600, timeout = 2500, ssdp = {address: "239.255.255.250", port: 1900}} = {}){
  const search = ["M-SEARCH * HTTP/1.1", `HOST: ${ssdp.address}:${ssdp.port}`, 'MAN: "ssdp:discover"', "MX: 2", "ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1", "", ""].join("\r\n");
  const found = await udpAsk(ssdp.address, ssdp.port, Buffer.from(search), timeout, (m, from) => {
    const loc = /^location:\s*(\S+)/im.exec(m.toString("latin1"))?.[1]; if (!loc) return undefined;
    let u; try { u = new URL(loc); } catch { return undefined; }
    // the description must live on the device that answered: an answer can't point this computer somewhere else
    return u.protocol === "http:" && u.hostname === from.address ? {url: u, host: from.address} : undefined;
  });
  const xml = await (await fetch(found.url, {signal: AbortSignal.timeout(5000)})).text();
  let service = "", control = "";
  for (const s of xml.split(/<service>/i).slice(1)){
    const type = /<serviceType>\s*([^<\s]+)\s*<\/serviceType>/i.exec(s)?.[1], ctl = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(s)?.[1];
    if (type && ctl && SERVICES.test(type)){ service = type; control = new URL(ctl, found.url); break; }
  }
  if (!service || control.hostname !== found.host) throw new Error("the router doesn't offer port forwarding over UPnP");
  const client = await localAddressFor(found.host, +found.url.port || 80);
  const add = life => soap(control, service, "AddPortMapping", {NewRemoteHost: "", NewExternalPort: port, NewProtocol: "UDP", NewInternalPort: port, NewInternalClient: client, NewEnabled: 1, NewPortMappingDescription: name, NewLeaseDuration: life});
  let life = lifetime;
  try { await add(life); } catch (e) { if (e.upnp !== 725) throw e; life = 0; await add(0); }   // 725: this router only makes mappings that don't expire
  const address = /<NewExternalIPAddress>\s*([^<\s]*)\s*<\/NewExternalIPAddress>/i.exec(await soap(control, service, "GetExternalIPAddress", {}))?.[1] || "";
  return {via: "upnp", address, port, lifetime: life, close: () => soap(control, service, "DeletePortMapping", {NewRemoteHost: "", NewExternalPort: port, NewProtocol: "UDP"}).then(() => {}, () => {})};
}

/* Try UPnP, then NAT-PMP on the usual gateway addresses. Resolves {via, address, port, lifetime, close()}. */
export async function openPort(port, opts = {}){
  const why = [];
  if (opts.upnp !== false){ try { return await upnp(port, opts); } catch (e) { why.push("UPnP: " + e.message); } }
  const gateways = opts.gateways || [...new Set(ownAddresses().flatMap(a => { const p = a.split(".").slice(0, 3).join("."); return [`${p}.1`, `${p}.254`]; }))];
  for (const gateway of gateways){ try { return await natpmp(port, {...opts, gateway}); } catch (e) { why.push(`NAT-PMP ${gateway}: ${e.message}`); } }
  const e = new Error("Your router didn't open the port by itself. Either switch on UPnP in the router's settings, or forward the UDP port to this computer by hand and enter your home's address below.");
  e.detail = why.join("; "); throw e;
}
