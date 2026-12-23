import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import { consoleMonitorCapabilities, mountConsoleMonitorRoutes } from "../src/perception/console-monitors.js";

async function listen(t, handler) {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return `http://127.0.0.1:${server.address().port}`;
}

async function fixture(t, handler, requestTimeoutMs, usePose = false) {
    const upstream = await listen(t, handler);
    const vision = { snapshotUrl: `${upstream}/snapshot` };
    const dashboard = { poseMonitorUrl: usePose ? upstream + "/" : "http://pose.test/" };
    const capabilities = consoleMonitorCapabilities({ vision, dashboard, route: "/vision" });
    const app = express();
    app.use(express.json());
    mountConsoleMonitorRoutes(app, { vision, capabilities, requestTimeoutMs });
    return { base: await listen(t, app), upstream, capabilities };
}

test("pose relay opens only the configured HAL NDJSON stream and releases it on disconnect", { timeout: 5000 }, async (t) => {
    let closed;
    const disconnected = new Promise((resolve) => { closed = resolve; });
    const line = '{"type":"pose","quaternion_rel_wxyz":[1,0,0,0]}\n';
    const { base, capabilities } = await fixture(t, (req, res) => {
        assert.equal(req.url, "/api/stream");
        assert.equal(req.method, "GET");
        res.on("close", closed);
        res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
        res.write(line);
    }, 1000, true);
    const url = base + capabilities.poseStreamEndpoint;
    const controller = new AbortController();
    const response = await fetch(url + "?ignored=true", { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store, no-transform/u);
    assert.equal(new TextDecoder().decode((await response.body.getReader().read()).value), line);
    controller.abort();
    await disconnected;
    assert.equal((await fetch(url, { method: "POST" })).status, 404);
});

test("pose relay refuses HTML from HAL and cannot prevent startup with a malformed monitor URL", async (t) => {
    const { base, capabilities } = await fixture(t, (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end("<html></html>");
    }, 1000, true);
    assert.equal((await fetch(base + capabilities.poseStreamEndpoint)).status, 502);
    const app = express();
    const vision = { snapshotUrl: "http://127.0.0.1:1/snapshot" };
    const invalid = consoleMonitorCapabilities({ vision, dashboard: { poseMonitorUrl: "invalid" }, route: "/vision" });
    mountConsoleMonitorRoutes(app, { vision, capabilities: invalid });
    assert.equal((await fetch((await listen(t, app)) + invalid.poseStreamEndpoint)).status, 503);
});

test("camera relays original MJPEG chunks immediately and keeps streaming beyond the connection timeout", { timeout: 10000 }, async (t) => {
    let source;
    const first = Buffer.from("--frame\r\nContent-Type: image/jpeg\r\n\r\n", "ascii");
    const second = Buffer.from([0xff, 0xd8, 0x80, 0x00, 0xff, 0xd9]);
    const { base, capabilities } = await fixture(t, (_req, res) => {
        source = res;
        res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=frame" });
        res.write(first);
    }, 1000);
    const response = await fetch(base + capabilities.cameraStreamEndpoint);
    assert.equal(response.headers.get("content-type"), "multipart/x-mixed-replace; boundary=frame");
    assert.match(response.headers.get("cache-control"), /no-transform/u);
    const reader = response.body.getReader();
    assert.deepEqual(Buffer.from((await reader.read()).value), first);
    await delay(1100);
    source.end(second);
    const remaining = [];
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        remaining.push(Buffer.from(value));
    }
    assert.deepEqual(Buffer.concat(remaining), second);
});

test("closing the browser camera connection releases the upstream stream", { timeout: 5000 }, async (t) => {
    let closed;
    const disconnected = new Promise((resolve) => { closed = resolve; });
    const { base, capabilities } = await fixture(t, (_req, res) => {
        res.on("close", closed);
        res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=frame" });
        res.write("--frame\r\n");
    });
    const controller = new AbortController();
    const response = await fetch(base + capabilities.cameraStreamEndpoint, { signal: controller.signal });
    await response.body.getReader().read();
    controller.abort();
    await disconnected;
});

test("camera rejects upstream errors and times out a service that never sends headers", { timeout: 5000 }, async (t) => {
    let respond = true;
    const { base, capabilities } = await fixture(t, (_req, res) => {
        if (respond) res.end("not a camera stream");
    }, 100);
    assert.equal((await fetch(base + capabilities.cameraStreamEndpoint)).status, 502);
    respond = false;
    assert.equal((await fetch(base + capabilities.cameraStreamEndpoint)).status, 503);
});

test("face event control uses the existing Vision contract and reports effective master-disabled state", async (t) => {
    let enabled = true;
    let master = true;
    const writes = [];
    const { base, capabilities, upstream } = await fixture(t, async (req, res) => {
        assert.equal(req.url, "/face-events");
        if (req.method === "POST") {
            let body = "";
            for await (const chunk of req) body += chunk;
            const parsed = JSON.parse(body);
            writes.push(parsed);
            enabled = parsed.enabled;
        }
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ enabled, effective_enabled: master && enabled, master_event_delivery_enabled: master }));
    });
    assert.equal(capabilities.visionConsoleUrl, `${upstream}/`);
    assert.equal(capabilities.poseMonitorUrl, "http://pose.test/");
    const endpoint = base + capabilities.faceEventsEndpoint;
    assert.deepEqual(await (await fetch(endpoint)).json(), { enabled: true, effective_enabled: true, master_event_delivery_enabled: true });
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ enabled: false }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).effective_enabled, false);
    assert.deepEqual(writes, [{ enabled: false }]);
    master = false;
    enabled = true;
    assert.deepEqual(await (await fetch(endpoint)).json(), { enabled: true, effective_enabled: false, master_event_delivery_enabled: false });
});

test("face event writes reject invalid bodies and cross-origin or nonlocal console requests before reaching Vision", async (t) => {
    let calls = 0;
    const { base, capabilities } = await fixture(t, (_req, res) => { calls++; res.end("{}"); });
    const endpoint = base + capabilities.faceEventsEndpoint;
    const post = (body, headers = {}) => fetch(endpoint, { method: "POST",
        headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    for (const body of [{}, { enabled: "true" }, { enabled: true, extra: 1 }, [true]]) {
        assert.equal((await post(body)).status, 400);
    }
    assert.equal((await post({ enabled: true }, { Origin: "https://other.test" })).status, 403);
    assert.equal((await post({ enabled: true }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
    const denied = await new Promise((resolve, reject) => {
        const req = request(endpoint, { method: "POST", headers: { Host: "other.test", "Content-Type": "application/json" } },
            (res) => { res.resume(); resolve(res.statusCode); });
        req.on("error", reject);
        req.end('{"enabled":true}');
    });
    assert.equal(denied, 403);
    assert.equal(calls, 0);
});

test("invalid, failed, and unreachable Vision responses never become a confirmed face event switch state", async (t) => {
    let status = 200;
    const { base, capabilities } = await fixture(t, (_req, res) => { res.statusCode = status; res.end('{"enabled":true}'); });
    const endpoint = base + capabilities.faceEventsEndpoint;
    assert.equal((await fetch(endpoint)).status, 503);
    status = 500;
    assert.equal((await fetch(endpoint)).status, 503);
    const app = express();
    mountConsoleMonitorRoutes(app, { vision: { snapshotUrl: "http://127.0.0.1:1/snapshot" }, capabilities });
    const offline = await listen(t, app);
    assert.equal((await fetch(offline + capabilities.faceEventsEndpoint)).status, 503);
    assert.equal((await fetch(offline + capabilities.cameraStreamEndpoint)).status, 503);
});
