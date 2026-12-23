import { WebSocketServer } from "ws";
import { isLoopbackAddress } from "./http-routes.js";

export function mountElevenMedia(server, { service, config }) {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 70000,
        handleProtocols: (protocols) => protocols.has("convai") ? "convai" : false });
    server.on("upgrade", (req, socket, head) => {
        const deny = (code) => { socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`); };
        const url = new URL(req.url, "http://localhost");
        if (url.pathname !== "/api/live/media") { deny("404 Not Found"); return; }
        if (!isLoopbackAddress(req.socket.remoteAddress) || !config.allowedOrigins.includes(req.headers.origin)) {
            deny("403 Forbidden"); return;
        }
        const protocols = (req.headers["sec-websocket-protocol"] ?? "").split(",").map((value) => value.trim());
        const token = protocols.find((value) => value.startsWith("bearer."))?.slice(7);
        try {
            service.authorize(token);
            if (service.session.client || service.session.finished || service.session.closing) throw new Error();
        } catch { deny("403 Forbidden"); return; }
        sockets.handleUpgrade(req, socket, head, (client) => {
            try { service.acceptClient(client, token); }
            catch { client.close(1008, "Media attachment refused"); }
        });
    });
    return sockets;
}
