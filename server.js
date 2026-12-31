const http = require("http");
const WebSocket = require("ws");
const { v4: uuidv4 } = require("uuid");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("OK");
});

const wss = new WebSocket.Server({
  server,
  handleProtocols: (protocols) => {
    // Echo back whatever subprotocol Minecraft requests, if any
    for (const p of protocols) {
      return p;
    }
    return false;
  },
});

function subscribe(ws, eventName) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      header: {
        version: 1,
        requestId: uuidv4(),
        messagePurpose: "subscribe",
        messageType: "commandRequest",
      },
      body: { eventName },
    })
  );
}

function sendCommand(ws, commandLine) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(
    JSON.stringify({
      header: {
        version: 1,
        requestId: uuidv4(),
        messagePurpose: "commandRequest",
        messageType: "commandRequest",
      },
      body: {
        version: 1,
        commandLine,
        origin: { type: "player" },
      },
    })
  );
}

wss.on("connection", (ws, req) => {
  console.log("WS connected from:", req.socket.remoteAddress);
  subscribe(ws, "PlayerMessage");

  ws.on("message", (raw) => {
    console.log("WS message:", raw.toString());
    try {
      const data = JSON.parse(raw.toString());
      const msg = data?.body?.properties?.Message;
      const sender = data?.body?.properties?.Sender;
      if (typeof msg === "string" && sender !== "External" && msg.trim() === "!ping") {
        sendCommand(ws, "say Pong from Render!");
      }
    } catch (e) {
      console.log("Parse error:", e.message);
    }
  });

  ws.on("close", (code, reason) => {
    console.log("WS closed:", code, reason.toString());
  });

  ws.on("error", (err) => {
    console.log("WS error:", err.message);
  });
});

server.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
