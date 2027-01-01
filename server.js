// npm i ws   (needs Node 18+ for built-in fetch)
const http = require("http");
const dns = require("dns").promises;
const net = require("net");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200);
  res.end("MC bridge running");
});

const wss = new WebSocketServer({ server });
const rooms = new Map(); // roomId -> Set of {ws}

const header = (purpose) => ({
  version: 1,
  requestId: randomUUID(),
  messageType: "commandRequest",
  messagePurpose: purpose,
});

/* ---------------- Web browsing helpers ---------------- */

const LINES_PER_PAGE = 6;
const MAX_LINES = 300;
const MAX_BYTES = 500000;

// Block private/internal addresses so players can't make your server
// fetch things like localhost or cloud metadata endpoints.
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const l = ip.toLowerCase();
  if (l.startsWith("::ffff:")) {
    const rest = l.slice(7);
    return net.isIPv4(rest) ? isPrivateIp(rest) : true;
  }
  return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80");
}

async function safeFetch(rawUrl) {
  let url = new URL(rawUrl);
  for (let i = 0; i < 4; i++) {
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only http/https links work");
    if (url.port && !["80", "443"].includes(url.port)) throw new Error("Only normal web ports are allowed");
    const addrs = await dns.lookup(url.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error("That address is blocked");

    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: { "User-Agent": "MCBridge/1.0", Accept: "text/html,text/plain,application/json" },
    });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url);
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects");
}

async function readLimited(res) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= MAX_BYTES) { await reader.cancel(); break; }
  }
  return Buffer.concat(chunks).toString("utf8");
}

function htmlToText(html) {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
  const body = html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return (title ? title.trim() + "\n" : "") + body;
}

function wrapLines(text, width = 100) {
  const out = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > width) { out.push(line); line = word; }
      else line = (line + " " + word).trim();
    }
    if (line) out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out.slice(0, MAX_LINES);
}

async function fetchPageLines(input) {
  const url = /^https?:\/\//i.test(input) ? input : "https://" + input;
  const res = await safeFetch(url);
  if (!res.ok) throw new Error(`Site returned ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (!/text\/html|text\/plain|application\/json/i.test(type)) throw new Error("Not a text page");
  const raw = await readLimited(res);
  const text = /html/i.test(type) ? htmlToText(raw) : raw;
  return wrapLines(text);
}

async function wikiLines(topic) {
  const headers = { "User-Agent": "MCBridge/1.0" };
  const s = await fetch(
    "https://en.wikipedia.org/w/api.php?action=opensearch&limit=1&format=json&search=" + encodeURIComponent(topic),
    { headers, signal: AbortSignal.timeout(8000) }
  ).then((r) => r.json());
  const title = s?.[1]?.[0];
  if (!title) throw new Error("No Wikipedia article found");
  const sum = await fetch(
    "https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(title.replace(/ /g, "_")),
    { headers, signal: AbortSignal.timeout(8000) }
  ).then((r) => r.json());
  return wrapLines(`${sum.title}\n${sum.extract || "No summary available."}`);
}

const clean = (s) => String(s).replace(/[\u00a7\u0000-\u0008\u000b-\u001f]/g, "");

/* ---------------- WebSocket server ---------------- */

wss.on("connection", (ws, req) => {
  const room = (req.url || "/").split("/").filter(Boolean).pop() || "lobby";
  if (!rooms.has(room)) rooms.set(room, new Set());
  const client = { ws };
  rooms.get(room).add(client);

  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.on("error", (e) => console.log("ERR", e.message));

  const run = (target, cmd) =>
    target.send(JSON.stringify({
      header: header("commandRequest"),
      body: { version: 1, commandLine: cmd },
    }));

  // Send text to this player's game as chat
  const say = (text, color = "\u00a7f") =>
    run(ws, `tellraw @a ${JSON.stringify({ rawtext: [{ text: color + clean(text) }] })}`);

  // Browsing state for this connection
  const session = { lines: [], pos: 0, last: 0, busy: false };

  const showPage = () => {
    const chunk = session.lines.slice(session.pos, session.pos + LINES_PER_PAGE);
    if (!chunk.length) return say("No more. Try another command.", "\u00a77");
    session.pos += chunk.length;
    const more = session.pos < session.lines.length;
    say(chunk.join("\n"));
    say(more ? "-- !next for more --" : "-- end --", "\u00a77");
  };

  async function handleCommand(text) {
    const [cmd, ...rest] = text.trim().split(/\s+/);
    const arg = rest.join(" ").trim();

    if (cmd === "!help") {
      return say("!web <url>  !wiki <topic>  !next", "\u00a7e");
    }
    if (cmd === "!next") return showPage();
    if (cmd !== "!web" && cmd !== "!wiki") return;
    if (!arg) return say(`Usage: ${cmd} <${cmd === "!web" ? "url" : "topic"}>`, "\u00a7e");

    if (session.busy) return say("Still loading...", "\u00a77");
    if (Date.now() - session.last < 3000) return say("Slow down a little.", "\u00a77");
    session.busy = true;
    session.last = Date.now();
    try {
      say("Loading...", "\u00a77");
      session.lines = cmd === "!web" ? await fetchPageLines(arg) : await wikiLines(arg);
      session.pos = 0;
      showPage();
    } catch (e) {
      say("Error: " + (e.message || "failed"), "\u00a7c");
    } finally {
      session.busy = false;
    }
  }

  // Subscribe to chat, then greet.
  ws.send(JSON.stringify({
    header: header("subscribe"),
    body: { eventName: "PlayerMessage" },
  }));
  setTimeout(() => {
    if (ws.readyState === 1) say("Bridge connected! Try !help", "\u00a7a");
  }, 1000);

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.header?.eventName !== "PlayerMessage") return;

    const { sender, message, type } = msg.body;
    if (type !== "chat") return; // ignore command/say echoes (prevents loops)

    // Browsing commands
    if (typeof message === "string" && message.trim().startsWith("!")) {
      handleCommand(message);
      return;
    }

    // Relay chat to everyone else in the room
    for (const other of rooms.get(room)) {
      if (other !== client && other.ws.readyState === 1) {
        const text = JSON.stringify({ rawtext: [{ text: `\u00a7b[${room}] ${clean(sender)}: \u00a7f${clean(message)}` }] });
        run(other.ws, `tellraw @a ${text}`);
      }
    }
  });

  ws.on("close", () => {
    rooms.get(room).delete(client);
    if (!rooms.get(room).size) rooms.delete(room);
  });
});

// Heartbeat so Render's proxy doesn't kill idle sockets
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

server.on("upgrade", (req) => console.log("UPGRADE", req.url));
server.listen(PORT, () => console.log("Listening on", PORT));
