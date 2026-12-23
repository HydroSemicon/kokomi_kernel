import test from "node:test";
import assert from "node:assert/strict";
import { decodePose, readPoseStream } from "../dashboard/pose-worker.js";
import { interpolate, rotate } from "../dashboard/pose-model.js";
import { PoseMonitor } from "../dashboard/pose-monitor.js";

const packet = {
    type: "pose", seq: 43,
    quaternion_abs_wxyz: [1, 0, 0, 0],
    quaternion_rel_wxyz: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
    rpy_rel_deg: { roll: 0, pitch: 0, yaw: 90 },
    sample_hz: 99.9, spikes_suppressed_total: 2,
    diagnostics: { calibration: { system: 3, gyro: 2, accel: 1, mag: 0 } },
};

function near(actual, expected) {
    assert.equal(actual.length, expected.length);
    actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-8, `${v} != ${expected[i]}`));
}

test("relative WXYZ attitude maps positive 90 degree rotations onto the HAL axes", () => {
    const { rotation } = decodePose(JSON.stringify(packet));
    near(rotate(rotation, [1, 0, 0]), [0, 1, 0]);
    near(rotate([Math.SQRT1_2, Math.SQRT1_2, 0, 0], [0, 1, 0]), [0, 0, 1]);
    near(rotate([Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 0, 1]), [1, 0, 0]);
    const opposite = rotation.map((v) => -v);
    near(interpolate(rotation, opposite, .5), rotation);
    const halfway = interpolate([1, 0, 0, 0], opposite, .5);
    near(rotate(halfway, [1, 0, 0]), [Math.SQRT1_2, Math.SQRT1_2, 0]);
});

test("NDJSON preserves split and batched samples and ignores heartbeats", async () => {
    const line = JSON.stringify(packet);
    const chunks = [line.slice(0, 15), line.slice(15) + '\r\n{"type":"heartbeat"}\n' + line + "\n"];
    const received = [];
    await readPoseStream(chunks.map((chunk) => Buffer.from(chunk)), (pose) => received.push(pose));
    assert.equal(received.length, 2);
    assert.deepEqual(received[0].angles, packet.rpy_rel_deg);
    assert.equal(received[0].sampleHz, 99.9);
    assert.deepEqual(received[1].calibration, packet.diagnostics.calibration);
});

test("a failed or malformed observation cannot fabricate an identity orientation", async () => {
    assert.throws(() => decodePose('{"type":"error","message":"sensor offline"}'));
    for (const q of [undefined, [0, 0, 0, 0], [1, 0], [null, 0, 0, 1], ["1", 0, 0, 0]]) {
        assert.throws(() => decodePose(JSON.stringify({ ...packet, quaternion_rel_wxyz: q })));
    }
    await assert.rejects(readPoseStream([Buffer.alloc(65537)], () => assert.fail()), /Unterminated/u);
    const pose = decodePose(JSON.stringify({ ...packet, diagnostics: { ...packet.diagnostics, error: "failed" } }));
    assert.equal(pose.calibration, null);
});

test("pose panel clears stale readings, ignores replaced workers and cancels drawing on close", () => {
    const elements = {};
    const root = { querySelector: (id) => elements[id] ??= { addEventListener() {} } };
    const workers = [];
    const frames = new Set();
    const draws = [];
    const monitor = new PoseMonitor(root, {
        createWorker() {
            const worker = { postMessage(url) { this.endpoint = url; }, terminate() { this.stopped = true; } };
            workers.push(worker);
            return worker;
        },
        requestFrame(cb) { frames.add(cb); return cb; },
        cancelFrame(cb) { frames.delete(cb); },
        draw: (_canvas, orientation) => draws.push(orientation),
    });
    const pose = decodePose(JSON.stringify(packet));
    const send = (worker, extra = {}) => worker.onmessage({ data: { ...pose, receivedAt: Date.now(), ...extra } });
    monitor.connect("/pose");
    assert.equal(workers[0].endpoint, "/pose");
    send(workers[0]);
    send(workers[0], { seq: packet.seq + 3 });
    assert.equal(frames.size, 1);
    monitor.render(performance.now() + 1010);
    near(draws[0], pose.rotation);
    assert.equal(elements["#pose-yaw"].textContent, "90.0°");
    assert.equal(elements["#pose-sample-hz"].textContent, "100");
    assert.equal(elements["#pose-dropped"].textContent, "2");
    assert.equal(elements["#pose-spikes"].textContent, "2");
    assert.match(elements["#pose-calibration"].textContent, /磁気 0/u);
    assert.equal(elements["#pose-message"].hidden, true);

    send(workers[0], { receivedAt: Date.now() - 3000 });
    assert.equal(frames.size, 0);
    assert.equal(elements["#pose-yaw"].textContent, "—");
    assert.equal(elements["#pose-message"].hidden, false);
    monitor.connect("/pose");
    assert.equal(workers[0].stopped, true);
    send(workers[0]);
    assert.equal(frames.size, 0);
    send(workers[1]);
    assert.equal(frames.size, 1);
    workers[1].onmessage({ data: null });
    assert.equal(frames.size, 0);
    send(workers[1]);
    monitor.close();
    assert.equal(frames.size, 0);
    assert.equal(workers[1].stopped, true);
});
