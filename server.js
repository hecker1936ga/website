const http = require("http");
const WebSocket = require("ws");
const { v4: uuidv4 } = require("uuid");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("OK");
});

const wss = new WebSocket.Server({ server });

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

function cleanText(value) {
  return String(value).replace(/["\\\r\n]/g, " ").trim().slice(0, 180);
}

function extractChat(payload) {
  const eventName = payload?.body?.eventName || payload?.header?.eventName;
  if (eventName !== "PlayerMessage") return null;

  const props = payload?.body?.properties;
  const sender = props?.Sender ?? payload?.body?.sender ?? "";
  const message = props?.Message ?? payload?.body?.message ?? "";
  const msgType = props?.Type ?? payload?.body?.type ?? "chat";

  return { sender, message, msgType };
}

wss.on("connection", (ws) => {
  console.log("WS client connected");
  subscribe(ws, "PlayerMessage");
  sendCommand(ws, "say Connected! Type !ping or !lookup ocean");

  ws.on("message", async (raw) => {
    const rawStr = raw.toString();
    console.log("RECEIVED:", rawStr);

    let payload;
    try {
      payload = JSON.parse(rawStr);
    } catch {
      return;
    }

    const chat = extractChat(payload);
    if (!chat) return;
    if (chat.sender === "External" || chat.msgType === "say") return;

    const text = typeof chat.message === "string" ? chat.message.trim() : "";
    if (!text) return;

    if (text.toLowerCase() === "!ping") {
      sendCommand(ws, "say Pong from Render!");
      return;
    }

    if (text.toLowerCase().startsWith("!lookup ")) {
      const query = text.slice(8).trim();
      if (!query) return;

      try {
        const res = await fetch(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(query)}`
        );
        if (!res.ok) {
          sendCommand(ws, `say No definition found for "${cleanText(query)}".`);
          return;
        }
        const data = await res.json();
        const definition =
          data?.[0]?.meanings?.[0]?.definitions?.[0]?.definition || "No definition found.";
        sendCommand(ws, `say [Web] ${cleanText(definition)}`);
      } catch {
        sendCommand(ws, "say Error reaching the internet service.");
      }
    }
  });

  ws.on("close", (code, reason) => {
    console.log("WS closed:", code, reason.toString());
  });
});

server.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
