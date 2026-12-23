import test from "node:test";
import assert from "node:assert/strict";
import { ElevenBrowserClient } from "../dashboard/eleven-client.js";

function fixture({ fetchImpl, startSession } = {}) {
    const events = [];
    const statuses = [];
    const options = [];
    const requests = [];
    const conversation = { setMicMuted: (value) => events.push(["mute", value]),
        setVolume: (value) => events.push(["volume", value.volume]), endSession: async () => events.push(["end"]),
        getInputVolume: () => 0.1, getOutputVolume: () => 0.2 };
    const client = new ElevenBrowserClient({ location: { href: "http://localhost:3000/dashboard/" },
        fetchImpl: async (route, init) => {
            requests.push({ route, body: JSON.parse(init.body) });
            if (fetchImpl) return fetchImpl(route, init);
            return { ok: true, json: async () => route === "/api/live/session"
                ? { control_token: "owner", media_path: "/api/live/media", heartbeat_interval_ms: 60000 }
                : route === "/api/live/stop" ? { closeConfirmed: true } : { status: "active" } };
        },
        startSession: async (value) => { options.push(value); return startSession ? startSession(value) : conversation; },
        audioMonitor: { config: {}, prepare() {}, start(peer) { events.push(["monitor", peer]); }, stop() {}, snapshot: () => ({}), noteActivity() {} },
        onStatus: (...value) => statuses.push(value) });
    return { client, conversation, events, requests, options, statuses };
}

test("Eleven browser uses the official SDK through the local authenticated relay and mutes before network stop", async () => {
    const f = fixture();
    await f.client.start();
    assert.equal(f.options[0].signedUrl, "ws://localhost:3000/api/live/media");
    assert.equal(f.options[0].authorization, "owner");
    assert.equal(f.options[0].connectionType, "websocket");
    assert.deepEqual(f.options[0].workletPaths, {
        rawAudioProcessor: "/vendor/eleven/rawAudioProcessor.js",
        audioConcatProcessor: "/vendor/eleven/audioConcatProcessor.js",
    });
    assert.equal(f.options[0].libsampleratePath, "/vendor/eleven/libsamplerate.worklet.js");
    assert.equal(f.client.active, true);
    await f.client.stop();
    assert.ok(f.events.findIndex(([type]) => type === "mute") < f.events.findIndex(([type]) => type === "end"));
    assert.deepEqual(f.requests.map(({ route }) => route), ["/api/live/session", "/api/live/stop"]);
    assert.equal(f.client.heartbeatTimer, null);
    assert.equal(f.client.owner, null);
});

test("stopping during preflight closes a late owner and keeps duplicate clicks from allocating another session", async () => {
    let finish;
    const f = fixture({ fetchImpl: async (route) => route === "/api/live/session"
        ? new Promise((resolve) => { finish = resolve; }) : { ok: true, json: async () => ({ closeConfirmed: true }) } });
    const pending = f.client.start();
    await f.client.stop();
    await f.client.start();
    finish({ ok: true, json: async () => ({ control_token: "late", media_path: "/api/live/media" }) });
    await pending;
    assert.equal(f.options.length, 0);
    assert.equal(f.requests.filter(({ route }) => route === "/api/live/session").length, 1);
    assert.equal(f.requests.at(-1).body.token, "late");
});

test("late SDK completion after stop releases its microphone and never starts monitoring", async () => {
    let finish;
    let initializing;
    const started = new Promise((resolve) => { initializing = resolve; });
    const f = fixture({ startSession: () => new Promise((resolve) => { finish = resolve; initializing(); }) });
    const pending = f.client.start();
    await started;
    await f.client.stop();
    finish(f.conversation);
    await pending;
    assert.equal(f.client.active, false);
    assert.ok(f.events.some(([type]) => type === "end"));
    assert.ok(!f.events.some(([type]) => type === "monitor"));
});

test("an unconfirmed provider close keeps the owner token and blocks a new paid conversation", async () => {
    const f = fixture({ fetchImpl: async (route) => ({ ok: true, json: async () => route === "/api/live/session"
        ? { control_token: "owner", media_path: "/api/live/media", heartbeat_interval_ms: 60000 } : { closeConfirmed: false } }) });
    await f.client.start();
    await f.client.stop();
    assert.equal(f.client.owner.control_token, "owner");
    await f.client.start();
    assert.equal(f.requests.filter(({ route }) => route === "/api/live/session").length, 1);
    assert.equal(f.statuses.at(-1)[0], "error");
});
