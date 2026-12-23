// HAL streams newline-delimited JSON. Heartbeats indicate an open transport,
// but only a valid relative quaternion can refresh the displayed pose.
export function decodePose(line) {
    const packet = JSON.parse(line);
    if (packet?.type === "heartbeat") return null;
    if (packet?.type === "error") throw new Error("Sensor error");
    const q = packet?.quaternion_rel_wxyz;
    if (packet?.type !== "pose" || !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) {
        throw new Error("Invalid pose");
    }
    const length = Math.hypot(...q);
    if (!Number.isFinite(length) || length < 1e-8) throw new Error("Invalid rotation");
    return {
        rotation: q.map((v) => v / length),
        angles: packet.rpy_rel_deg,
        sampleHz: packet.sample_hz,
        seq: packet.seq,
        spikes: packet.spikes_suppressed_total,
        calibration: packet.diagnostics?.error ? null : packet.diagnostics?.calibration,
    };
}

export async function readPoseStream(body, onPose) {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of body) {
        const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
        buffer = lines.pop();
        if (buffer.length > 65536) throw new Error("Unterminated HAL packet");
        for (const line of lines) {
            if (!line.trim()) continue;
            const pose = decodePose(line);
            if (pose) onPose(pose);
        }
    }
}

async function monitor(endpoint) {
    let lastSeq;
    while (true) {
        const controller = new AbortController();
        const abort = () => controller.abort();
        let timeout = setTimeout(abort, 7000);
        try {
            const response = await fetch(endpoint, { signal: controller.signal, cache: "no-store" });
            if (!response.ok || !response.body) throw new Error("Stream unavailable");
            clearTimeout(timeout);
            timeout = setTimeout(abort, 2500);
            await readPoseStream(response.body, (pose) => {
                // A reconnect can return HAL's last buffered sample again.
                if (Number.isSafeInteger(pose.seq) && pose.seq === lastSeq) return;
                lastSeq = pose.seq;
                clearTimeout(timeout);
                timeout = setTimeout(abort, 2500);
                postMessage({ ...pose, receivedAt: Date.now() });
            });
        } catch {
            // Treat network, sensor and decoding errors as an unknown pose.
        } finally {
            clearTimeout(timeout);
            controller.abort();
        }
        postMessage(null);
        await new Promise((resolve) => setTimeout(resolve, 2000));
    }
}

if (typeof WorkerGlobalScope !== "undefined") {
    self.addEventListener("message", ({ data }) => monitor(data), { once: true });
}
