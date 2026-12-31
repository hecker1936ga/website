const http = require("http");
const WebSocket = require("ws");
const { v4: uuidv4 } = require("uuid");

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("OK");
});

const wss = new WebSocket.Server({ server });

function sendJson(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function subscribeEvent(ws, eventName) {
  sendJson(ws, {
    header: {
      version: 1,
      requestId: uuidv4(),
      messagePurpose: "subscribe",
      messageType: "commandRequest",
    },
    body: {
      eventName,
    },
  });
}

function runCommand(ws, commandLine) {
  sendJson(ws, {
    header: {
      version: 1,
      requestId: uuidv4(),
      messagePurpose: "commandRequest",
      messageType: "commandRequest",
    },
    body: {
      version: 1,
      commandLine,
      origin: {
        type: "player",
      },
    },
  });
}

function cleanCommandArg(text) {
  return String(text)
    .replace(/["\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

wss.on("connection", (ws, req) => {
  console.log("Client connected from:", req.socket.remoteAddress);
  subscribeEvent(ws, "PlayerMessage");

  ws.on("message", async (raw) => {
    const text = raw.toString();
    console.log("Incoming:", text);

    let packet;
    try {
      packet = JSON.parse(text);
    } catch {
      return;
    }

    const eventName = packet?.body?.eventName || packet?.header?.eventName;
    if (eventName !== "PlayerMessage") return;

    const props = packet?.body?.properties || {};
    const sender = props.Sender ?? packet?.body?.sender ?? "";
    const msgType = props.Type ?? packet?.body?.type ?? "";
    const bodyText = props.Message ?? packet?.body?.message ?? "";

    if (sender === "External" || msgType === "say") return;
    if (typeof bodyText !== "string") return;

    const trimmed = bodyText.trim();
    if (!trimmed) return;

    if (trimmed.toLowerCase() === "!ping") {
      runCommand(ws, "say Pong!");
      return;
    }

    if (trimmed.toLowerCase().startsWith("!lookup ")) {
      const word = cleanCommandArg(trimmed.slice(8));
      if (!word) return;

      try {
        const res = await fetch(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`
        );
        if (!res.ok) {
          runCommand(ws, `say No definition found for ${word}`);
          return;
        }
        const data = await res.json();
        const def =
          data?.[0]?.meanings?.[0]?.definitions?.[0]?.definition ||
          "No definition found.";
        runCommand(ws, `say ${word}: ${cleanCommandArg(def)}`);
      } catch {
        runCommand(ws, "say Dictionary request failed.");
      }
    }
  });

  ws.on("close", (code, reason) => {
    console.log("Client disconnected:", code, reason.toString());
  });

  ws.on("error", (err) => {
    console.log("Socket error:", err.message);
  });
});

server.listen(PORT, () => {
  console.log(`Listening on ${PORT}`);
});
