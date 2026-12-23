import test from "node:test";
import assert from "node:assert/strict";
import { PerceptionMonitors } from "../dashboard/perception-monitors.js";

const enabled = { enabled: true, effective_enabled: true, master_event_delivery_enabled: true };
const disabled = { enabled: false, effective_enabled: false, master_event_delivery_enabled: true };
const config = { cameraStreamEndpoint: "/vision/stream", faceEventsEndpoint: "/vision/face-events",
    poseMonitorUrl: "http://pose.test/", poseStreamEndpoint: "/pose/stream", visionConsoleUrl: "http://127.0.0.1:5000/" };

function fixture(fetchImpl, local = true) {
    const elements = new Map();
    const timers = new Map();
    let timerId = 0;
    const root = { querySelector(id) {
        if (!elements.has(id)) {
            const listeners = {};
            elements.set(id, { listeners, disabled: true, checked: false, hidden: false, srcWrites: [],
                addEventListener(name, callback) { listeners[name] = callback; },
                set src(value) { this.srcWrites.push(value); },
                removeAttribute() {} });
        }
        return elements.get(id);
    } };
    const pose = { connections: [], connect(url) { this.connections.push(url); }, close() { this.closed = true; } };
    const client = new PerceptionMonitors({ root, fetchImpl, local, pose,
        schedule: (callback) => { const id = ++timerId; timers.set(id, callback); return id; },
        cancel: (id) => timers.delete(id) });
    return { client, element: (id) => root.querySelector(`#${id}`), timers, pose };
}

const response = (state, ok = true) => ({ ok, json: async () => state });
const flush = async () => { await new Promise((resolve) => setImmediate(resolve)); };

test("dashboard snapshots keep camera and pose streams alive and reconnect them independently", async () => {
    const f = fixture(async () => response(enabled));
    f.client.update(config);
    await flush();
    for (let i = 0; i < 20; i++) f.client.update({ ...config });
    assert.deepEqual(f.element("vision-camera").srcWrites, [config.cameraStreamEndpoint]);
    assert.deepEqual(f.pose.connections, [config.poseStreamEndpoint]);
    assert.equal(f.element("pose-monitor-link").href, config.poseMonitorUrl);
    f.element("pose-reconnect").listeners.click();
    assert.deepEqual(f.pose.connections, [config.poseStreamEndpoint, config.poseStreamEndpoint]);
    assert.equal(f.element("vision-camera").srcWrites.length, 1);
    assert.equal(f.element("face-events-enabled").disabled, false);
    f.element("vision-camera").listeners.error();
    const retry = f.timers.get(f.client.cameraRetry);
    retry();
    assert.equal(f.element("vision-camera").srcWrites.length, 2);
    f.element("vision-camera").listeners.load();
    assert.equal(f.element("vision-camera-status").hidden, true);
    f.client.close();
    assert.equal(f.pose.closed, true);
    assert.equal(f.timers.size, 0);
});

test("late reads cannot undo the confirmed result of the face event command", async () => {
    let finishRead;
    const requests = [];
    const f = fixture(async (_url, options) => {
        requests.push(options);
        return requests.length === 1 ? response(enabled) : requests.length === 2
            ? await new Promise((resolve) => { finishRead = resolve; }) : response(disabled);
    });
    f.client.update(config);
    await flush();
    const reading = f.client.refreshFaceEvents();
    await f.client.setFaceEvents(false);
    finishRead(response(enabled));
    await reading;
    assert.equal(f.element("face-events-enabled").checked, false);
    assert.equal(f.element("face-events-label").textContent, "OFF");
    assert.deepEqual(JSON.parse(requests[2].body), { enabled: false });
    assert.deepEqual(f.element("vision-camera").srcWrites, [config.cameraStreamEndpoint]);
    f.client.close();
});

test("failed commands show an unknown state and are reconciled by a read without replaying the write", async () => {
    const requests = [];
    const f = fixture(async (_url, options) => {
        requests.push(options.method ?? "GET");
        if (options.method === "POST") throw new Error("Connection lost after delivery");
        return response(requests.length === 1 ? enabled : disabled);
    });
    f.client.update(config);
    await flush();
    await f.client.setFaceEvents(false);
    assert.equal(f.element("face-events-label").textContent, "不明");
    assert.equal(f.element("face-events-enabled").disabled, true);
    await f.client.refreshFaceEvents();
    assert.equal(f.element("face-events-label").textContent, "OFF");
    assert.deepEqual(requests, ["GET", "POST", "GET"]);
    f.client.close();
});

test("the E shortcut is scoped to the camera panel and ignores typing and repeated keys", async () => {
    const requests = [];
    const f = fixture(async (_url, options) => {
        requests.push(options.method ?? "GET");
        return response(options.method === "POST" ? disabled : enabled);
    });
    f.client.update(config);
    await flush();
    const key = f.element("vision-monitor-panel").listeners.keydown;
    for (const event of [{ target: { tagName: "INPUT" } }, { repeat: true }, { ctrlKey: true }, { target: { isContentEditable: true } }]) {
        key({ key: "e", target: { tagName: "ARTICLE" }, ...event, preventDefault() {} });
    }
    assert.deepEqual(requests, ["GET"]);
    key({ key: "E", target: { tagName: "ARTICLE" }, preventDefault() {} });
    await flush();
    assert.deepEqual(requests, ["GET", "POST"]);
    f.client.close();
});

test("remote consoles and master-disabled event delivery cannot issue writes", async () => {
    for (const [local, state] of [[false, enabled], [true, { ...enabled, master_event_delivery_enabled: false, effective_enabled: false }]]) {
        const requests = [];
        const f = fixture(async (_url, options) => { requests.push(options); return response(state); }, local);
        f.client.update(config);
        await flush();
        assert.equal(f.element("face-events-enabled").disabled, true);
        await f.client.setFaceEvents(false);
        assert.equal(requests.length, 1);
        f.client.close();
    }
});
