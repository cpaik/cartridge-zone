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
  /* "[think:N]" in the last message makes this a model with no off switch: N tokens of thinking come first, out of the
     same limit as the answer, the way llama.cpp reports them (reasoning_content). */
  /* A request that ends with an assistant turn holding a thought and no answer is continued from that thought, as
     llama.cpp does: no thinking of its own comes first. "[nocontinue]" makes this an engine that can't do that. */
  const end = b.messages?.at(-1), begun = end?.role === "assistant" && !!end.reasoning_content && !end.content, asked = (begun ? b.messages.at(-2)?.content : end?.content) || "";
  if (begun && /\[nocontinue\]/.test(asked)){ res.writeHead(500, {"content-type": "application/json"}); return res.end(JSON.stringify({error: {message: "The model produced output that does not match the expected peg-native format"}})); }
  const think = begun ? 0 : +(/\[think:(\d+)\]/.exec(asked)?.[1] || 0), max = b.max_tokens ?? Infinity, starved = think > 0 && max <= think;
  if (b.reasoning_effort !== undefined && /\[strict\]/.test(asked)){ res.writeHead(400, {"content-type": "application/json"}); return res.end(JSON.stringify({error: {message: 'reasoning_effort is not supported by the chat template'}})); }
  const echo = {begun, effortAsked: b.reasoning_effort ?? null, model: b.model, kwargs: b.chat_template_kwargs || null, format: b.response_format?.type || null, extra_body: "extra_body" in b, keys: Object.keys(b).sort(), max_tokens: b.max_tokens, cors: val("--cors-origins"), effort: a.includes("--reasoning-effort") ? val("--reasoning-effort") : null, keyed: !!process.env.LLAMA_API_KEY, keyOnArgv: a.includes("--api-key")};
  if (!b.stream){ res.writeHead(200, {"content-type": "application/json"}); return res.end(JSON.stringify({choices: [{index: 0, message: {role: "assistant", content: starved ? "" : text, ...(think ? {reasoning_content: "hm ".repeat(Math.min(think, max)).trim()} : {})}, finish_reason: starved ? "length" : "stop"}], usage: {completion_tokens: starved ? max : think + 6}, timings: {predicted_per_second: 33}, echo})); }
  res.writeHead(200, {"content-type": "text/event-stream"});
  if (think){
    res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {role: "assistant", content: null}, finish_reason: null}]}) + "\n\n");
    for (let i = 0; i < Math.min(think, max, 12); i++) res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {reasoning_content: "hm "}, finish_reason: null}]}) + "\n\n");
    if (starved){ res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: "length"}]}) + "\n\n"); res.write("data: " + JSON.stringify({choices: [], usage: {completion_tokens: max}, timings: {predicted_per_second: 33}, echo}) + "\n\ndata: [DONE]\n\n"); return res.end(); }
  }
  for (const w of text.split(/(?<=\s)/)){ res.write("data: " + JSON.stringify({choices: [{index: 0, delta: {content: w}, finish_reason: null}]}) + "\n\n"); await new Promise(r => setTimeout(r, +(process.env.FAKE_DELAY || 5))); }
  res.write("data: " + JSON.stringify({choices: [], usage: {completion_tokens: 6}, timings: {predicted_per_second: 33}, echo}) + "\n\ndata: [DONE]\n\n"); res.end();
}).listen(+val("--port"), val("--host"));
