#!/usr/bin/env node
/* Stands in for llama.cpp's llama-server in tests: same flags, same /health and /v1/chat/completions shape, scripted words. */
import http from "node:http";
const a = process.argv.slice(2), val = k => a[a.indexOf(k) + 1];
if (a.includes("--list-devices")){ console.log("Available devices:\n  Vulkan0: Test GPU 9000 (12288 MiB, 11000 MiB free)"); process.exit(0); }
if (String(val("-m")).includes("broken")){ console.error("error: failed to load model"); process.exit(3); }
let ready = false; setTimeout(() => { ready = true; }, 150);
http.createServer(async (req, res) => {
  if (req.url === "/health"){ res.writeHead(ready ? 200 : 503, {"content-type": "application/json"}); return res.end(JSON.stringify({status: ready ? "ok" : "loading model"})); }
  if (process.env.LLAMA_API_KEY && req.headers.authorization !== "Bearer " + process.env.LLAMA_API_KEY){ res.writeHead(401, {"content-type": "application/json"}); return res.end(JSON.stringify({error: {message: "Invalid API Key"}})); }
  let body = ""; for await (const c of req) body += c;
  const b = JSON.parse(body || "{}"), schema = b.response_format?.json_schema?.schema;
  const text = schema ? JSON.stringify(Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, v.enum ? v.enum[0] : "x"]))) : "Spoken by the fake llama server.";
  const echo = {model: b.model, kwargs: b.chat_template_kwargs || null, format: b.response_format?.type || null, extra_body: "extra_body" in b, keys: Object.keys(b).sort(), max_tokens: b.max_tokens, cors: val("--cors-origins"), keyed: !!process.env.LLAMA_API_KEY, keyOnArgv: a.includes("--api-key")};
  if (!b.stream){ res.writeHead(200, {"content-type": "application/json"}); return res.end(JSON.stringify({choices: [{index: 0, message: {role: "assistant", content: text}, finish_reason: "stop"}], usage: {completion_tokens: 6}, timings: {predicted_per_second: 33}, echo})); }
  res.writeHead(200, {"content-type": "text/event-stream"});
  for (const w of text.split(/(?<=\s)/)){ res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {content: w}, finish_reason: null}]}) + "\n\n"); await new Promise(r => setTimeout(r, +(process.env.FAKE_DELAY || 5))); }
  res.write("data: " + JSON.stringify({choices: [], usage: {completion_tokens: 6}, timings: {predicted_per_second: 33}, echo}) + "\n\ndata: [DONE]\n\n"); res.end();
}).listen(+val("--port"), val("--host"));
