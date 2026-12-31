const http = require("http");
const WebSocket = require("ws");
const { v4: uuidv4 } = require("uuid");

const PORT = process.env.PORT || 3000;
const HOST = "0.0.0.0";

const server = http.createServer((req, res) => {
  console.log("HTTP request:", req.method, req.url);

  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }

  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("OK");
});

const wss = new WebSocket.Server({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  console.log("WS upgrade attempt:", {
    url: req.url,
    protocol: req.headers["sec-websocket-protocol"] || "(none)",
    ip: req.socket.remoteAddress,
  });

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function subscribePlayerMessage(ws) {
  sendJson(ws, {
    header: {
      version: 1,
      requestId: uuidv4(),
      messagePurpose: "subscribe",
      messageType: "commandRequest",
    },
    body: {
      eventName: "PlayerMessage",
    },
  });
}

function runMinecraftCommand(ws, commandLine) {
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

function sanitizeText(input) {
  return String(input || "")
    .replace(/["\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function extractChatMessage(rawData) {
  let parsed;
  try {
    parsed = JSON.parse(rawData.toString());
  } catch {
    return null;
  }

  const eventName = parsed?.body?.eventName || parsed?.header?.eventName;
  if (eventName !== "PlayerMessage") return null;

  const props = parsed?.body?.properties || {};
  const sender = props.Sender ?? parsed?.body?.sender ?? "";
  const msgType = props.Type ?? parsed?.body?.type ?? "";
  const message = props.Message ?? parsed?.body?.message ?? "";

  if (sender === "External" || msgType === "say") return null;
  if (typeof message !== "string") return null;

  return message.trim();
}

async function lookupWord(ws, rawWord) {
  const word = sanitizeText(rawWord);
  if (!word) return;

  try {
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
    const response = await fetch(url);

    if (!response.ok) {
      runMinecraftCommand(ws, `say No definition found for ${word}`);
      return;
    }

    const entries = await response.json();
    const firstMeaning = entries?.[0]?.meanings?.[0];
    const partOfSpeech = sanitizeText(firstMeaning?.partOfSpeech || "");
    const definition = sanitizeText(
      firstMeaning?.definitions?.[0]?.definition || "No definition found."
    );

    const tag = partOfSpeech ? `[${word} - ${partOfSpeech}]` : `[${word}]`;
    runMinecraftCommand(ws, `say ${tag} ${definition}`);
  } catch {
    runMinecraftCommand(ws, "say Dictionary lookup failed.");
  }
}

wss.on("connection", (ws, req) => {
  console.log("WS connected:", req.socket.remoteAddress, req.url);
  subscribePlayerMessage(ws);

  ws.on("message", async (rawData) => {
    const rawStr = rawData.toString();
    console.log("WS packet:", rawStr);

    const chatText = extractChatMessage(rawStr);
    if (!chatText) return;

    const lower = chatText.toLowerCase();

    if (lower === "!ping") {
      runMinecraftCommand(ws, "say Pong!");
      return;
    }

    if (lower.startsWith("!lookup ") || lower.startsWith("!define ")) {
      await lookupWord(ws, chatText.slice(8));
    }
  });

  ws.on("close", (code, reason) => {
    console.log("WS closed:", code, reason.toString());
  });

  ws.on("error", (err) => {
    console.error("WS error:", err.message);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
