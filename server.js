const http = require("http");
const crypto = require("crypto");
const WebSocket = require("ws");

const PORT = process.env.PORT || 10000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Minecraft Bedrock WebSocket bridge is running.");
});

const wss = new WebSocket.Server({ server, path: "/ws" });

function sendCommand(socket, commandLine) {
  const packet = {
    header: {
      version: 1,
      requestId: crypto.randomUUID(),
      messagePurpose: "commandRequest",
      messageType: "commandRequest",
    },
    body: {
      origin: { type: "player" },
      commandLine,
      version: 1,
    },
  };
  socket.send(JSON.stringify(packet));
}

wss.on("connection", (socket) => {
  console.log("Bedrock client connected");

  // Subscribe to player chat messages
  socket.send(
    JSON.stringify({
      header: {
        version: 1,
        requestId: crypto.randomUUID(),
        messagePurpose: "subscribe",
        messageType: "commandRequest",
      },
      body: { eventName: "PlayerMessage" },
    })
  );

  sendCommand(socket, 'tellraw @a {"rawtext":[{"text":"§aConnected to Render Web bridge! Type !fetch <url>"}]}');

  socket.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg?.body?.eventName === "PlayerMessage") {
      const text = (msg.body.properties?.Message || "").trim();
      if (text.startsWith("!fetch ")) {
        const url = text.slice(7).trim();
        try {
          const res = await fetch(url);
          const html = await res.text();
          const plain = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          const snippet = plain.slice(0, 220).replace(/"/g, '\\"');
          sendCommand(socket, `tellraw @a {"rawtext":[{"text":"§eWeb: §f${snippet || "No text found."}"}]}`);
        } catch (err) {
          sendCommand(socket, `tellraw @a {"rawtext":[{"text":"§cFetch failed: ${err.message}"}]}`);
        }
      }
    }
  });
});

server.listen(PORT, () => {
  console.log(`Listening on port ${PORT}`);
});
