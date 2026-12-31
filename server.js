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

wss.on("connection", (ws) => {
  subscribe(ws, "PlayerMessage");
  sendCommand(ws, "say WebSocket connected! Try !lookup ocean");

  ws.on("message", async (raw) => {
    let payload;
    try {
      payload = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const eventName = payload?.body?.eventName;
    const props = payload?.body?.properties;
    if (eventName !== "PlayerMessage" || !props) return;
    if (props.Sender === "External") return;

    const text = typeof props.Message === "string" ? props.Message.trim() : "";
    if (!text.toLowerCase().startsWith("!lookup ")) return;

    const query = text.slice(8).trim();
    if (!query) return;

    try {
      const response = await fetch(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(query)}`
      );
      if (!response.ok) {
        sendCommand(ws, `say No definition found for "${cleanText(query)}".`);
        return;
      }

      const data = await response.json();
      const definition =
        data?.[0]?.meanings?.[0]?.definitions?.[0]?.definition || "No definition available.";
      sendCommand(ws, `say [Web] ${cleanText(definition)}`);
    } catch {
      sendCommand(ws, "say Error reaching the internet service.");
    }
  });
});

server.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
