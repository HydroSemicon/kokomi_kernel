import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import WebSocket, { WebSocketServer } from "ws";
import { elevenAgentUpdate } from "../src/live/eleven-agent.js";

async function startKernel(t, { key = "", route = null, configure = () => {}, onLiveEvent = () => {}, provider = "openai" } = {}) {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "alice-live-runtime-"));
    const device = createServer(async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (route && await route(req, res)) return;
        if (req.url === "/environment") res.end(JSON.stringify({ temperature: 25, humidity: 50, pressure: 1013 }));
        else if (req.url === "/brightness") res.end(JSON.stringify({ brightness: 50 }));
        else { res.statusCode = 404; res.end("{}"); }
    });
    const liveSockets = new WebSocketServer({ server: device });
    liveSockets.on("connection", (socket) => {
        if (provider === "openai") socket.send(JSON.stringify({ type: "session.started", event_id: "started" }));
        socket.on("message", (bytes) => {
            const event = JSON.parse(bytes.toString());
            onLiveEvent(event, socket);
            if (provider === "openai") socket.send(JSON.stringify(event.type === "session.close"
                ? { type: "session.closed", event_id: `closed_${event.event_id}`, usage: { duration_seconds: 0 } }
                : { type: "session.updated", client_event_id: event.event_id }));
        });
    });
    device.listen(0, "127.0.0.1");
    await new Promise((resolve) => device.once("listening", resolve));
    const deviceUrl = `http://127.0.0.1:${device.address().port}`;
    const config = JSON.parse(await fs.readFile(new URL("../config.json", import.meta.url), "utf8"));
    config.server.port = 0;
    config.memory.storagePath = path.join(folder, "memory.json");
    config.social.storagePath = path.join(folder, "social.json");
    config.persistence.eventLogPath = path.join(folder, "observations.jsonl");
    config.coughDetection.storagePath = path.join(folder, "cough-settings.json");
    config.coughDetection.managedProcess = false;
    config.live.conversationPath = path.join(folder, "conversation.jsonl");
    config.live.provider = provider;
    config.live.checkpointPath = path.join(folder, "checkpoint.json");
    config.imu.enabled = false;
    config.sensors.bme280Url = `${deviceUrl}/environment`;
    config.sensors.brightnessUrl = `${deviceUrl}/brightness`;
    config.responses.url = `${deviceUrl}/responses`;
    config.live.apiBaseUrl = deviceUrl;
    config.live.eleven.apiBaseUrl = deviceUrl;
    config.live.socketBaseUrl = deviceUrl.replace("http:", "ws:");
    config.vision.snapshotUrl = `${deviceUrl}/snapshot`;
    config.actions.ledChange.endpointUrl = `${deviceUrl}/led`;
    const hour = new Date().getUTCHours();
    const at = offset => String((hour + offset + 24) % 24).padStart(2, "0") + ":00";
    config.behavior.sleep = { timeZone: "UTC", bedtime: at(8), wakeTime: at(-8) };
    await configure(config, folder);
    const configPath = path.join(folder, "config.json");
    await fs.writeFile(configPath, JSON.stringify(config));
    const root = fileURLToPath(new URL("../", import.meta.url));
    const environment = { ...process.env, ALICE_CONFIG_PATH: configPath, OPENAI_API_KEY: key, ELEVENLABS_API_KEY: key,
        ALICE_PERSONA_PATH: path.join(folder, "unused-env-persona.md") };
    delete environment.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, ["alice.js"], { cwd: root, windowsHide: true,
        env: environment,
        stdio: ["ignore", "pipe", "pipe"] });
    t.after(async () => {
        if (child.exitCode === null) {
            const ended = new Promise((resolve) => child.once("exit", resolve));
            child.kill();
            await ended;
        }
        for (const socket of liveSockets.clients) socket.terminate();
        liveSockets.close();
        device.closeAllConnections();
        device.close();
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    let output = "";
    let errors = "";
    child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
    const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Kernel startup timed out. stdout=${output.slice(-2000)} stderr=${errors.slice(-2000)}`)), 20000);
        child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Kernel exited during startup: ${code}`)); });
        child.stdout.on("data", (chunk) => {
            output += chunk.toString();
            const match = output.match(/Kernel HTTP port: (\d+)/u);
            if (match) { clearTimeout(timer); resolve(Number(match[1])); }
        });
    });
    return `http://127.0.0.1:${port}`;
}

test("isolated Kernel starts without an API key, serves Live controls, and reports missing Responses credentials", async (t) => {
    const base = await startKernel(t);
    const status = await (await fetch(`${base}/api/dashboard/status`)).json();
    assert.equal(status.capabilities.live.enabled, true);
    assert.equal(status.capabilities.live.ready, false);
    assert.equal(status.services.find((item) => item.id === "responses").status, "offline");
    const dashboard = await fetch(`${base}/dashboard/`);
    assert.match(dashboard.headers.get("cache-control"), /max-age=0/u);
    const page = await dashboard.text();
    const ids = Array.from(page.matchAll(/\bid="([^"]+)"/gu), (match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, "dashboard controls have unique IDs");
    for (const [, anchor] of page.matchAll(/href="#([^"]+)"/gu)) {
        assert.ok(ids.includes(anchor), `missing dashboard section #${anchor}`);
    }
    for (const file of ["app.js", "styles.css"]) {
        const asset = await fetch(`${base}/dashboard/${file}`);
        assert.equal(asset.status, 200);
        assert.match(asset.headers.get("cache-control"), /max-age=0/u);
        // Explicit revalidation avoids fetch adding Cache-Control: no-cache for a manual validator.
        const cached = await fetch(`${base}/dashboard/${file}`, {
            cache: "no-cache", headers: { "If-None-Match": asset.headers.get("etag") },
        });
        assert.equal(cached.status, 304);
    }
    assert.match(page, /id="live-start"/u);
    assert.match(page, /id="live-stop"/u);
    assert.equal((await fetch(`${base}/dashboard/live-client.js`)).status, 200);
    assert.equal((await fetch(`${base}/dashboard/live-audio-monitor.js`)).status, 200);
    assert.match(page, /id="memory-records"/u);
    assert.match(page, /id="vision-camera"/u);
    assert.match(page, /<canvas id="pose-monitor"/u);
    assert.doesNotMatch(page, /<iframe\b/iu);
    for (const script of ["pose-monitor.js", "pose-worker.js", "pose-model.js"]) {
        assert.equal((await fetch(`${base}/dashboard/${script}`)).status, 200);
    }
    assert.match(page, /id="face-events-enabled"/u);
    assert.equal((await fetch(`${base}/dashboard/perception-monitors.js`)).status, 200);
    assert.equal(status.capabilities.monitors.cameraStreamEndpoint, "/api/perception/vision/deepsort/stream");
    assert.equal(status.capabilities.monitors.poseStreamEndpoint, "/api/perception/pose/stream");
    assert.equal(status.capabilities.monitors.poseMonitorUrl, "http://192.168.0.118:5002/");
    const create = await fetch(`${base}/api/live/session`, { method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify({ sdp: "v=0 offer" }) });
    assert.equal(create.status, 503);
    assert.match((await create.json()).error, /OPENAI_API_KEY/u);
});

test("Live startup sends the entire shared control prompt without using any persona file", async (t) => {
    const controlPrompt = await fs.readFile(new URL("../control_prompt.md", import.meta.url), "utf8");
    for (const webSearchEnabled of [true, false]) await t.test(`web search ${webSearchEnabled}`, async (t) => {
        const created = [];
        const liveEvents = [];
        const base = await startKernel(t, { key: "test-key", onLiveEvent: (event) => liveEvents.push(event),
            configure: (config, folder) => {
                config.responses.webSearchEnabled = webSearchEnabled;
                // Legacy settings and environment variables must never load these absent files.
                config.live.personaPath = path.join(folder, "unused-config-persona.md");
                config.live.instructionsPath = path.join(folder, "unused-old-live-prompt.md");
                config.behavior.persona = { id: "unused-legacy-persona", version: "unused-version" };
                config.live.stateSyncIntervalMs = 25;
            }, route: async (req, res) => {
                if (req.url !== "/sessions") return false;
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                created.push(JSON.parse(Buffer.concat(chunks)));
                res.end(JSON.stringify({ session: { id: "live_prompt_test" }, transport: { sdp: "v=0 answer" } }));
                return true;
            } });
        const post = (endpoint, body) => fetch(`${base}/api/live/${endpoint}`, { method: "POST",
            headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body) });
        const response = await post("session", { sdp: "v=0 offer" });
        assert.equal(response.status, 201);
        const owner = await response.json();
        const { instructions } = created[0].session;
        assert.ok(instructions.startsWith("Execution role: Live voice frontend."));
        assert.ok(instructions.includes(controlPrompt)); // No capability or restriction may be silently dropped.
        assert.ok(Buffer.byteLength(instructions, "utf8") <= 16384);
        assert.equal(instructions.includes("このセッションでは公開 Web 検索は利用できません。"), !webSearchEnabled);
        assert.ok(!JSON.stringify(created).includes("unused-legacy-persona"));
        assert.ok(!instructions.includes("人格設定:"));
        const deadline = Date.now() + 3000;
        while (!liveEvents.some((event) => event.type === "session.thinking.append") && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.ok(liveEvents.some((event) => event.type === "session.thinking.append"));
        assert.ok(!JSON.stringify(liveEvents).includes("unused-legacy-persona"));
        assert.equal(liveEvents.filter((event) => event.type === "session.instructions.append").length, 0);
        assert.equal((await post("stop", { token: owner.control_token })).status, 200);
        assert.equal(created.length, 1); // The control prompt is sent only during session creation.
    });
});

test("Eleven SDK files share one rate limit without throttling dashboard requests", async (t) => {
    const base = await startKernel(t);
    const files = ["client.js", "rawAudioProcessor.js", "audioConcatProcessor.js", "libsamplerate.worklet.js"];
    for (let i = 0; i < 60; i++) {
        const response = await fetch(base + "/vendor/eleven/" + files[i % files.length], { method: "HEAD" });
        assert.equal(response.status, 200);
    }
    const blocked = await fetch(base + "/vendor/eleven/client.js");
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal((await fetch(base + "/api/dashboard/status")).status, 200);
});

test("Eleven voice reaches Responses vision and the action gate through server-owned asynchronous tools", async (t) => {
    const control = await fs.readFile(new URL("../control_prompt.md", import.meta.url), "utf8");
    let agent;
    let upstream;
    let ledCalls = 0;
    const events = [];
    const contexts = [];
    const base = await startKernel(t, { provider: "elevenlabs", key: "test-key",
        configure: (config) => {
            config.live.delegationQuietMs = 10;
            config.memory.extraction.enabled = false;
            agent = elevenAgentUpdate({ conversation_config: { realtime_model: "eleven_realtime_v1_mini",
                agent: { prompt: {} }, tts: { voice_id: "mock_voice" } }, platform_settings: {} }, config.live, control);
        },
        onLiveEvent: (event, socket) => {
            events.push(event);
            if (event.type === "conversation_initiation_client_data") {
                upstream = socket;
                socket.send(JSON.stringify({ type: "conversation_initiation_metadata", conversation_initiation_metadata_event: {
                    conversation_id: "conv_kernel", user_input_audio_format: "pcm_16000", agent_output_audio_format: "pcm_24000",
                } }));
            }
        },
        route: async (req, res) => {
            if (req.url.startsWith("/agents/")) { res.end(JSON.stringify(agent)); return true; }
            if (req.url.startsWith("/conversation/get-signed-url")) {
                res.end(JSON.stringify({ signed_url: `ws://${req.headers.host}/conversation?token=mock` })); return true;
            }
            if (req.url === "/led") { ledCalls++; res.end("{}"); return true; }
            if (req.url === "/snapshot") { res.setHeader("Content-Type", "image/jpeg"); res.end(Buffer.from([255, 216, 255, 217])); return true; }
            if (req.url !== "/responses") return false;
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks));
            const context = JSON.parse(body.input[0].content[0].text);
            contexts.push({ context, content: body.input[0].content });
            const payload = { turn_id: context.turn_id, result: context.task === "live_vision" ? "赤いマグです。" : null,
                ...(context.task === "live_vision" ? {} : { actions: [{ type: "led_change", params: { color: "#FFFFFF" } }], requests: [] }) };
            res.end(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
                content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }));
            return true;
        } });
    const post = (endpoint, body) => fetch(base + endpoint, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body) });
    const snapshot = await (await fetch(base + "/api/dashboard/status")).json();
    assert.equal(snapshot.capabilities.live.provider, "elevenlabs");
    assert.equal((await fetch(base + "/vendor/eleven/client.js")).status, 200);
    for (const name of ["rawAudioProcessor.js", "audioConcatProcessor.js", "libsamplerate.worklet.js"]) {
        assert.equal((await fetch(base + "/vendor/eleven/" + name)).status, 200);
    }
    const owner = await (await post("/api/live/session", {})).json();
    assert.ok(owner.control_token);
    const browser = new WebSocket(base.replace("http:", "ws:") + owner.media_path, ["convai", `bearer.${owner.control_token}`],
        { headers: { Origin: "http://localhost:3000" } });
    t.after(() => browser.terminate());
    await new Promise((resolve, reject) => { browser.once("open", resolve); browser.once("error", reject); });
    browser.send(JSON.stringify({ type: "conversation_initiation_client_data" }));
    const waitFor = async (condition) => {
        const deadline = Date.now() + 5000;
        while (!condition() && Date.now() < deadline) await delay(20);
        assert.ok(condition());
    };
    await waitFor(() => Boolean(upstream));
    const send = (value) => upstream.send(JSON.stringify(value));
    const ask = (text, id) => {
        send({ type: "user_transcript", user_transcription_event: { user_transcript: text, event_id: id } });
        send({ type: "client_tool_call", client_tool_call: { tool_name: "ask_kernel", tool_call_id: `call_${id}`,
            expects_response: true, parameters: {}, event_id: id + 1 } });
    };
    ask("LEDを白にして", 1);
    send({ type: "user_transcript", user_transcription_event: { user_transcript: "待っている間に別の話をしよう", event_id: 10 } });
    await waitFor(() => events.some((event) => event.type === "client_tool_result" && event.tool_call_id === "call_1"));
    assert.equal(ledCalls, 1);
    assert.equal(contexts[0].context.trigger.payload.text, "LEDを白にして");
    assert.match(events.find((event) => event.tool_call_id === "call_1").result, /succeeded/);
    send({ type: "agent_response", agent_response_event: { agent_response: "LEDを白にしたよ。", event_id: 3 } });
    ask("これ何？", 4);
    await waitFor(() => events.some((event) => event.tool_call_id === "call_4"));
    assert.equal(contexts.at(-1).context.task, "live_vision");
    assert.equal(contexts.at(-1).content[1].type, "input_image");
    assert.equal(events.find((event) => event.tool_call_id === "call_4").result, "赤いマグです。");
    assert.ok(events[0].conversation_config_override.agent.prompt.prompt.includes(control));
    assert.equal((await (await post("/api/live/stop", { token: owner.control_token })).json()).closeConfirmed, true);
});

test("typed control uses Responses, attaches a snapshot, rejects mismatched turns and publishes search citations", async (t) => {
    const sent = [];
    const jpeg = Buffer.from([255, 216, 255, 217]);
    let actionCalls = 0;
    const base = await startKernel(t, { key: "test-key", configure: config => {
        const schedule = config.behavior.sleep;
        [schedule.bedtime, schedule.wakeTime] = [schedule.wakeTime, schedule.bedtime];
    }, route: async (req, res) => {
        if (req.url === "/snapshot") {
            res.setHeader("Content-Type", "image/jpeg");
            res.end(jpeg);
            return true;
        }
        if (req.url === "/led") { actionCalls++; res.end("{}"); return true; }
        if (req.url !== "/responses") return false;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        sent.push({ body, authorization: req.headers.authorization });
        const content = body.input[0]?.content;
        const ctx = content && JSON.parse(content[0].text);
        let text;
        const output = [];
        const annotations = [];
        if (body.tools) {
            text = "公開資料で確認できました。";
            output.push({ type: "web_search_call", status: "completed" });
            annotations.push({ type: "url_citation", url: "https://example.com/result", title: "公開資料" });
        } else {
            const payload = { turn_id: ctx.turn_id, result: null, actions: [], requests: [] };
            if (ctx.trigger.payload.text === "机を見て") {
                if (content.length === 1) payload.requests.push({ type: "vision", params: { task: "describe_scene" } });
                else payload.result = "赤いマグがあります。";
            } else if (ctx.trigger.payload.text === "公開情報を調べて") {
                payload.requests.push({ type: "web_search", params: { query: "公開情報" } });
            } else if (ctx.trigger.payload.text === "室温を確認して") {
                if (!ctx.request_results) payload.requests.push("temperature", { type: "kernel_query", params: { resource: "state", query: null } });
                else payload.result = "室内は快適です。";
            } else {
                if (ctx.trigger.payload.text !== "LEDを白にして") payload.turn_id = "unrelated_turn";
                payload.actions.push({ type: "led_change", params: { color: "#FFFFFF" } });
            }
            text = JSON.stringify(payload);
        }
        output.push({ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations }] });
        res.end(JSON.stringify({ status: "completed", output }));
        return true;
    } });
    const send = (text) => fetch(`${base}/user_input`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }) });
    const vision = await send("机を見て");
    assert.equal(vision.status, 200);
    assert.equal((await vision.json()).result, "赤いマグがあります。");
    assert.equal(sent[0].authorization, "Bearer test-key");
    assert.equal(sent[0].body.store, false);
    assert.match(sent[0].body.instructions, /眠そう/);
    assert.equal(JSON.parse(sent[0].body.input[0].content[0].text).state.sleep, "sleeping");
    assert.match(sent[0].body.instructions, /physical embodied AI/);
    assert.ok(sent[0].body.instructions.startsWith("Execution role: Responses backend."));
    assert.ok(sent.every(({ body }) => !Object.hasOwn(JSON.parse(body.input[0].content[0].text), "persona")));
    assert.equal(sent[0].body.text.format.strict, true);
    assert.equal(sent[1].body.input[0].content[1].image_url, `data:image/jpeg;base64,${jpeg.toString("base64")}`);
    assert.equal((await send("LEDを変更して")).status, 503);
    assert.equal(actionCalls, 0);
    const led = await send("LEDを白にして");
    assert.equal(led.status, 200);
    assert.match((await led.json()).result, /succeeded/u);
    assert.equal(actionCalls, 1);
    assert.equal((await (await send("公開情報を調べて")).json()).result, "公開資料で確認できました。");
    assert.equal(sent.at(-1).body.input, "公開情報");
    assert.equal((await send("室温を確認して")).status, 200);
    const followup = JSON.parse(sent.at(-1).body.input[0].content[0].text);
    assert.equal(followup.state.environment, undefined);
    assert.ok(!Object.hasOwn(followup.request_results[0], "unit"));
    assert.ok([null, "comfortable"].includes(followup.request_results[0].result));
    assert.ok(!Object.hasOwn(followup.request_results[1].result.environment, "temperature"));
    const status = await (await fetch(`${base}/api/dashboard/status`)).json();
    assert.deepEqual(status.activity.find((entry) => entry.title === "Web search result").sources,
        [{ url: "https://example.com/result", title: "公開資料" }]);
});

test("arrival and touch request one immediate read-only review per stimulus", async t => {
    const calls = [];
    const base = await startKernel(t, { key:"test-key", configure(config) {
        config.behavior.spontaneous.interval_ms = 60000;
    }, route:async (req,res) => {
        if (req.url !== "/responses") return false;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const context = JSON.parse(JSON.parse(Buffer.concat(chunks)).input[0].content[0].text);
        calls.push(context);
        const text = JSON.stringify({turn_id:context.turn_id,result:null,actions:[],requests:[]});
        res.end(JSON.stringify({status:"completed",output:[{type:"message",role:"assistant",status:"completed",
            content:[{type:"output_text",text}]}]}));
        return true;
    }});
    const post = async (path,event) => {
        const response = await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({event:{...event,timestamp:new Date().toISOString()}})});
        assert.equal(response.status,200);
    };
    const wait = async count => {
        const deadline = Date.now()+900;
        while (calls.length < count && Date.now()<deadline) await new Promise(r=>setTimeout(r,10));
        assert.equal(calls.length,count);
    };
    await post("/yolo_event",{event_id:"arrival",source:"deepsort",type:"person_unknown",
        track_id:"1",message:"arrival",identity:{status:"unknown",person_id:null,name:null,distance:null,threshold:0.6}});
    await wait(1);
    const touch = {source:"touch",sensor_id:"touch_01",type:"touch_started"};
    await post("/touch_sensor_input",touch);
    await wait(2);
    await post("/touch_sensor_input",touch);
    await new Promise(r=>setTimeout(r,1100));
    assert.deepEqual(calls.map(c=>[c.trigger.type,c.behavior_proposals?.[0]?.kind]),[
        ["system.spontaneous_tick","social.greet_arrival"],["system.spontaneous_tick","social.respond_to_touch"]]);
});

test("HAL motion reaches the console without a browser and expires after disconnect", async t => {
    let streamFinished = false;
    const base = await startKernel(t, {
        configure(config) {
            config.imu.enabled = true;
            config.dashboard.poseMonitorUrl = config.live.apiBaseUrl + "/";
        },
        async route(req, res) {
            if (req.url === "/api/status") {
                res.end(JSON.stringify({status:"ok", age_s:0, latest:{boot_id:"sim", monotonic_s:0}}));
                return true;
            }
            if (req.url !== "/api/stream") return false;
            const now = Date.now();
            for (let i = 0; i <= 35; i++) {
                const sample = { type:"pose", boot_id:"sim", seq:i, monotonic_s:i/50,
                    unix_s:(now + i*20)/1000, sample_hz:50,
                    motion:{ gravity_m_s2:[0,0,9.81], gyro_rad_s:[0,0,0],
                        acceleration_m_s2:[0,0,9.81], linear_acceleration_m_s2:[4*Math.sin(i/2),0,0] } };
                res.write(JSON.stringify(sample) + "\n");
                if (i < 35) await delay(20);
            }
            res.end();
            streamFinished = true;
            return true;
        },
    });
    const read = async () => (await (await fetch(base + "/api/dashboard/status")).json()).behavior;
    let snapshot;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        snapshot = await read();
        if (streamFinished && snapshot.world.body?.motion === "shaking") break;
        await delay(20);
    }
    assert.equal(snapshot.drives.needs.physical_stability_need, 1);
    await delay(1100);
    assert.equal((await read()).state.imu.status, "stale");
});

test("BEATs HTTP cough notifications reach Responses and active Live once, with console OFF suppressing input", async (t) => {
    const contexts = [];
    const liveEvents = [];
    const base = await startKernel(t, { key: "test-key", onLiveEvent: (event) => liveEvents.push(event),
        configure: (config) => {
            config.live.stateSyncIntervalMs = 25;
            const schedule = config.behavior.sleep;
            [schedule.bedtime, schedule.wakeTime] = [schedule.wakeTime, schedule.bedtime];
        },
        route: async (req, res) => {
            if (req.url === "/sessions") {
                res.end(JSON.stringify({ session: { id: "live_cough_test" }, transport: { sdp: "v=0 answer" } }));
                return true;
            }
            if (req.url !== "/responses") return false;
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks));
            const context = JSON.parse(body.input[0].content[0].text);
            contexts.push(context);
            res.end(JSON.stringify({ status: "completed", output: [{ type: "message", role: "assistant", status: "completed",
                content: [{ type: "output_text", text: JSON.stringify({ turn_id: context.turn_id,
                    result: "大丈夫？ 少し休む？", actions: [], requests: [] }) }] }] }));
            return true;
        } });
    const post = (route, body) => fetch(base + route, { method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body) });
    const owner = await (await post("/api/live/session", { sdp: "v=0 offer" })).json();
    assert.equal((await post("/api/live/heartbeat", { token: owner.control_token, started: true })).status, 200);
    const settings = "/api/perception/beats/cough-detection";
    const events = "/api/perception/beats/cough";
    const now = Date.now();
    const event = { schema_version: "1.0", event_id: "evt_runtime_cough", label: "cough", source: "microphone", confidence: 0.995,
        started_at: new Date(now - 500).toISOString(), ended_at: new Date(now).toISOString(), duration_ms: 500,
        model: { architecture: "beats_cough_transfer", checkpoint: "local.pt", classifier_version: "hash" },
        decision: { start_threshold: 0.99, peak_score: 0.995, frames_above_threshold: 1 } };
    assert.equal((await (await post(events, event)).json()).status, "disabled_ignored");
    await post(settings, { enabled: true });
    const night = await (await fetch(base + "/api/dashboard/status")).json();
    assert.equal(night.behavior.sleep.state, "sleeping");
    const silent = await (await post(events, { ...event, event_id: "evt_night" })).json();
    assert.equal(silent.forwarded_to_llm, false);
    assert.equal(silent.status, "sleep_recorded");
    assert.equal(contexts.length, 0);
    const awake = await (await post("/api/behavior/wake", {})).json();
    assert.equal(awake.state, "awake");
    assert.ok(awake.until > Date.now());
    assert.equal((await (await post(events, event)).json()).status, "accepted");
    const deadline = Date.now() + 3000;
    while (!liveEvents.some((item) => item.type === "session.commentary.append" && item.content.includes("大丈夫"))
        && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(contexts.length, 1);
    assert.equal(contexts[0].trigger.type, "audio.cough_detected");
    assert.equal(contexts[0].trigger.payload.subject, "unidentified_nearby_person");
    assert.ok(liveEvents.some((item) => item.type === "session.commentary.append" && item.content.includes("大丈夫")));
    assert.equal((await (await post(events, event)).json()).status, "duplicate_ignored");
    assert.equal((await (await post(events, { ...event, event_id: "evt_runtime_burst" })).json()).status, "cooldown_recorded");
    await post(settings, { enabled: false });
    assert.equal((await (await post(events, { ...event, event_id: "evt_runtime_off" })).json()).status, "disabled_ignored");
    const snapshot = await (await fetch(`${base}/api/dashboard/status`)).json();
    assert.equal(snapshot.coughDetection.enabled, false);
    assert.equal(snapshot.coughDetection.acceptedCount, 3);
    const updated = () => liveEvents.some(item => item.type === "session.instructions.append" && item.content.includes("覚醒中"));
    while (!updated() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(updated());
    assert.equal(contexts.length, 1);
    assert.equal(new Set(snapshot.endpoints.map((item) => item.route)).size, snapshot.endpoints.length);
    assert.equal(snapshot.behavior.state.perception.last_cough.status, "known");
    assert.match(await (await fetch(`${base}/dashboard/`)).text(), /id="cough-enabled"/u);
    await post("/api/live/stop", { token: owner.control_token });
});

test("Kernel starts its BEATs supervisor automatically and restores saved ON without a bridge command", async (t) => {
    for (const savedOn of [false, true]) await t.test(`saved ON ${savedOn}`, async (t) => {
        const base = await startKernel(t, { configure: async (config, folder) => {
            config.coughDetection.managedProcess = true;
            config.coughDetection.detector.directory = path.join(folder, "absent-detector");
            config.live.enabled = false;
            if (savedOn) await fs.writeFile(config.coughDetection.storagePath, JSON.stringify({ enabled: true }));
        } });
        const settings = `${base}/api/perception/beats/cough-detection`;
        const waitFor = async (status) => {
            const deadline = Date.now() + 4000;
            let snapshot;
            do {
                snapshot = await (await fetch(settings)).json();
                if (snapshot.bridge.status === status) return snapshot;
                await new Promise((resolve) => setTimeout(resolve, 30));
            } while (Date.now() < deadline);
            assert.fail(`BEATs did not report ${status}: ${JSON.stringify(snapshot)}`);
        };
        const post = (enabled) => fetch(settings, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled }) });
        if (!savedOn) {
            const initial = await waitFor("stopped");
            assert.equal(initial.managedProcess, true);
            assert.equal(initial.enabled, false); // No model lookup is required while OFF.
            await post(true);
        }
        const attempted = await waitFor("error");
        assert.equal(attempted.enabled, true);
        assert.match(attempted.bridge.error, /Missing detector file/u); // Automatic startup reached artifact resolution.
        await post(false);
        assert.equal((await waitFor("stopped")).enabled, false);
        const dashboard = await (await fetch(`${base}/api/dashboard/status`)).json();
        assert.equal(dashboard.services.find((service) => service.id === "beats").status, "disabled");
    });
});

test("local DeepSORT switch starts one managed process and stops its Windows launcher tree", async (t) => {
    const occupied = createServer((_req, res) => res.end("external"));
    occupied.listen(0, "127.0.0.1");
    await new Promise((resolve) => occupied.once("listening", resolve));
    t.after(() => occupied.close());
    const visionUrl = `http://127.0.0.1:${occupied.address().port}`;
    let settingsPath;
    const listener = `
        const { createServer } = require("node:http");
        createServer((_req, res) => res.end(JSON.stringify({
            camera: _req.url === "/status" ? "ready" : undefined,
            pid: process.pid, eventUrl: process.env.VISION_EVENT_URL, cwd: process.cwd(), display: process.env.VISION_DISPLAY_ENABLED
        }))).listen(Number(process.env.VISION_HTTP_PORT), process.env.VISION_HTTP_HOST);
        setTimeout(() => process.exit(0), 30000).unref();
    `;
    // On Windows, use a second process to model the Python venv redirector.
    const fakeScript = process.platform === "win32"
        ? `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(listener)}], { windowsHide: true });`
        : listener;
    let visionDirectory;
    const base = await startKernel(t, { configure: async (config, folder) => {
        visionDirectory = path.join(folder, "vision fixture");
        await fs.mkdir(visionDirectory);
        await fs.writeFile(path.join(visionDirectory, "deepsort.py"), fakeScript);
        settingsPath = path.join(folder, "deepsort-settings.json");
        config.vision.snapshotUrl = `${visionUrl}/snapshot`;
        config.vision.deepSort = { directory: visionDirectory, python: process.execPath };
        config.routes.yoloEvent = "/test_vision_event";
    } });
    const statusUrl = `${base}/api/dashboard/status`;
    const dashboard = await (await fetch(statusUrl)).json();
    assert.deepEqual(dashboard.deepSort, { enabled: false, status: "stopped", error: null });
    assert.match(await (await fetch(`${base}/dashboard/`)).text(), /id="deepsort-enabled"/u);
    const endpoint = base + dashboard.capabilities.deepSortEndpoint;
    const post = (enabled) => fetch(endpoint, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) });
    assert.equal((await post("true")).status, 400);
    const denied = await new Promise((resolve, reject) => {
        const req = request(endpoint, { method: "POST", headers: { Host: "other.test", "Content-Type": "application/json" } },
            (res) => { res.resume(); resolve(res.statusCode); });
        req.once("error", reject);
        req.end(JSON.stringify({ enabled: true }));
    });
    assert.equal(denied, 403);
    const conflict = await (await post(true)).json();
    assert.equal(conflict.status, "error");
    assert.match(conflict.error, /port is already in use/u);
    assert.equal(await (await fetch(visionUrl)).text(), "external");
    occupied.closeAllConnections();
    await new Promise((resolve) => occupied.close(resolve));

    let processInfo;
    try {
        const launch = await post(true);
        assert.equal(launch.status, 200);
        assert.ok(!(await launch.json()).ready);
        const deadline = Date.now() + 5000;
        while (!processInfo && Date.now() < deadline) {
            processInfo = await fetch(visionUrl).then((response) => response.json()).catch(() => null);
            if (!processInfo) await delay(30);
        }
        assert.ok(processInfo, "The managed process did not start listening");
        assert.equal(processInfo.eventUrl, `${base}/test_vision_event`);
        assert.equal(processInfo.display, "false");
        assert.equal(processInfo.cwd, visionDirectory);
        assert.equal((await (await post(true)).json()).status, "running");
        assert.equal((await (await fetch(visionUrl)).json()).pid, processInfo.pid);
        assert.deepEqual(JSON.parse(await fs.readFile(settingsPath, "utf8")), { enabled: true });
        assert.equal((await (await fetch(statusUrl)).json()).deepSort.status, "running");
        while (!(await (await fetch(statusUrl)).json()).deepSort.ready && Date.now() < deadline) await delay(50);
        assert.equal((await (await fetch(statusUrl)).json()).deepSort.ready, true);
    } finally {
        assert.deepEqual(await (await post(false)).json(), { enabled: false, status: "stopped", error: null });
    }
    assert.deepEqual(JSON.parse(await fs.readFile(settingsPath, "utf8")), { enabled: false });
    await assert.rejects(fetch(visionUrl));
});

test("Kernel restores a saved DeepSORT ON setting and reports missing Python", async (t) => {
    const base = await startKernel(t, { configure: async (config, folder) => {
        config.vision.deepSort = { enabled: false, directory: path.join(folder, "absent-vision") };
        await fs.writeFile(path.join(folder, "deepsort-settings.json"), JSON.stringify({ enabled: true }));
    } });
    const state = await (await fetch(`${base}/api/perception/vision/deepsort`)).json();
    assert.equal(state.enabled, true);
    assert.equal(state.status, "error");
    assert.match(state.error, /DeepSORT Python was not found/u);
});
