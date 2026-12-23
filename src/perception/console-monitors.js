import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream";

export function consoleMonitorCapabilities({ vision, dashboard, route }) {
    const pose = URL.parse(dashboard?.poseMonitorUrl ?? "http://192.168.0.118:5002/");
    return {
        cameraStreamEndpoint: `${route}/stream`,
        faceEventsEndpoint: `${route}/face-events`,
        visionConsoleUrl: new URL("/", vision.snapshotUrl).href,
        poseStreamEndpoint: "/api/perception/pose/stream",
        poseMonitorUrl: pose && ["http:", "https:"].includes(pose.protocol) ? pose.href : null,
    };
}

function localControl(req) {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(req.hostname)
        || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return false;
    if (req.get("Sec-Fetch-Site") === "cross-site") return false;
    return !req.get("Origin") || req.get("Origin") === `${req.protocol}://${req.get("host")}`;
}

// Pass both continuous feeds through with backpressure and no frame timer.
// The timeout covers the initial response only, not the stream lifetime.
function relayStream(streamUrl, contentType, name, requestTimeoutMs) {
    return (_req, res) => {
        const error = `${name} stream is unavailable`;
        if (!streamUrl) return res.status(503).json({ error });
        const transport = streamUrl.protocol === "https:" ? https : http;
        const upstream = transport.get(streamUrl, (source) => {
            clearTimeout(headerTimer);
            const mime = source.headers["content-type"]?.split(";")[0].trim().toLowerCase();
            if (source.statusCode !== 200 || mime !== contentType) {
                source.destroy();
                return res.status(502).json({ error });
            }
            res.set({ "Content-Type": source.headers["content-type"],
                "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
            res.flushHeaders();
            pipeline(source, res, () => upstream.destroy());
        });
        const headerTimer = setTimeout(() => upstream.destroy(new Error(`${name} stream connection timed out`)), requestTimeoutMs);
        upstream.on("error", () => {
            clearTimeout(headerTimer);
            if (!res.headersSent && !res.destroyed) res.status(503).json({ error });
            else res.destroy();
        });
        res.on("close", () => { clearTimeout(headerTimer); upstream.destroy(); });
    };
}

export function mountConsoleMonitorRoutes(app, { vision, capabilities, requestTimeoutMs = 5000 }) {
    const streamUrl = new URL(vision.streamUrl ?? "/stream/annotated", vision.snapshotUrl);
    const faceEventsUrl = new URL("/face-events", vision.snapshotUrl);
    const poseUrl = URL.parse("api/stream", capabilities.poseMonitorUrl);
    app.get(capabilities.cameraStreamEndpoint, relayStream(streamUrl, "multipart/x-mixed-replace", "Vision camera", requestTimeoutMs));
    app.get(capabilities.poseStreamEndpoint, relayStream(poseUrl, "application/x-ndjson", "BNO055 pose", requestTimeoutMs));

    const faceEvents = async (req, res) => {
        if (req.method === "POST") {
            if (!localControl(req)) return res.status(403).json({ error: "Face events can only be controlled from the local Kernel console" });
            if (!req.body || Object.keys(req.body).length !== 1 || typeof req.body.enabled !== "boolean") {
                return res.status(400).json({ error: "body must contain exactly one boolean enabled" });
            }
        }
        try {
            const response = await fetch(faceEventsUrl, {
                method: req.method, redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs),
                ...(req.method === "POST" ? { headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ enabled: req.body.enabled }) } : {}),
            });
            if (!response.ok) throw new Error("Vision rejected face event control");
            const state = await response.json();
            if (["enabled", "effective_enabled", "master_event_delivery_enabled"].some((key) => typeof state[key] !== "boolean")) {
                throw new Error("Invalid Vision face event state");
            }
            res.set("Cache-Control", "no-store").json({ enabled: state.enabled,
                effective_enabled: state.effective_enabled, master_event_delivery_enabled: state.master_event_delivery_enabled });
        } catch {
            res.status(503).json({ error: "Vision face event control is unavailable" });
        }
    };
    app.get(capabilities.faceEventsEndpoint, faceEvents);
    app.post(capabilities.faceEventsEndpoint, faceEvents);
}
