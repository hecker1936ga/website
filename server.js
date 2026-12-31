// npm i ws
const http = require("http");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200);
  res.end("MC bridge running");
});

const wss = new WebSocketServer({ server });
const rooms = new Map(); // roomId -> Set of {ws, name}

const header = (purpose) => ({
  version: 1,
  requestId: randomUUID(),
  messageType: "commandRequest",
  messagePurpose: purpose,
});

wss.on("connection", (ws, req) => {
  const room = (req.url || "/").split("/").filter(Boolean).pop() || "lobby";
  if (!rooms.has(room)) rooms.set(room, new Set());
  const client = { ws };
  rooms.get(room).add(client);

  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  const run = (target, cmd) =>
    target.send(JSON.stringify({
      header: header("commandRequest"),
      body: { version: 1, commandLine: cmd },
    }));

  ws.send(JSON.stringify({
    header: header("subscribe"),
    body: { eventName: "PlayerMessage" },
  }));
  run(ws, "say Connected to the bridge!");

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.header?.eventName !== "PlayerMessage") return;

    const { sender, message, type } = msg.body;
    if (type !== "chat") return; // ignore command/say echoes (prevents loops)

    // Relay chat to everyone else in the room
    for (const other of rooms.get(room)) {
      if (other !== client && other.ws.readyState === 1) {
        const text = JSON.stringify({ rawtext: [{ text: `§b[${room}] ${sender}: §f${message}` }] });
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

// ---- Debug logging (remove once /connect works) ----
server.on("upgrade", (req) => {
  console.log("UPGRADE", req.url, req.headers["user-agent"], req.headers["sec-websocket-version"]);
});
wss.on("wsClientError", (err) => console.log("WS CLIENT ERROR", err.message));
wss.on("connection", () => console.log("CONNECTED"));
// ----------------------------------------------------

server.listen(PORT, () => console.log("Listening on", PORT));
