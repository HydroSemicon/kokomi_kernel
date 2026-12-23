import { drawPose, interpolate } from "./pose-model.js";

const unknown = "—";
const angle = (value) => Number.isFinite(value) ? `${value.toFixed(1)}°` : unknown;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? String(value) : unknown;

function calibrationText(values) {
    if (!values) return unknown;
    const names = { system: "全体", gyro: "ジャイロ", accel: "加速度", mag: "磁気" };
    return Object.entries(names).map(([key, label]) =>
        `${label} ${values[key] <= 3 ? count(values[key]) : unknown}`).join(" ／ ");
}

export class PoseMonitor {
    constructor(root, { createWorker = () => new Worker(new URL("./pose-worker.js", import.meta.url), { type: "module" }),
        requestFrame = (callback) => requestAnimationFrame(callback), cancelFrame = (id) => cancelAnimationFrame(id),
        draw = drawPose } = {}) {
        Object.assign(this, { createWorker, requestFrame, cancelFrame, draw });
        const find = (id) => root.querySelector(`#pose-${id}`);
        this.canvas = find("monitor");
        this.message = find("message");
        this.status = find("status");
        this.dot = find("dot");
        this.fields = {};
        for (const id of ["roll", "pitch", "yaw", "sample-hz", "render-hz", "receive-hz", "dropped", "spikes", "calibration"]) {
            this.fields[id] = find(id);
        }
        const details = find("details"), toggle = find("details-toggle");
        toggle.addEventListener("click", () => {
            details.hidden = !details.hidden;
            toggle.setAttribute("aria-expanded", String(!details.hidden));
        });
    }

    connect(endpoint) {
        this.close();
        if (!endpoint) return this.clearPose("未接続", "カーネルを再起動して画面を更新してください。");
        this.clearPose("接続中", "姿勢データを待っています");
        let worker;
        try {
            worker = this.createWorker();
        } catch {
            this.clearPose("切断", "このブラウザでは姿勢表示を開始できません。");
            return;
        }
        this.worker = worker;
        worker.onmessage = ({ data }) => {
            if (this.worker !== worker) return;
            if (!data || Date.now() - data.receivedAt > 2500) {
                this.clearPose("再接続中", "姿勢データを取得できません。自動で再接続します。");
                return;
            }
            if (!this.latest) {
                this.status.textContent = "受信中";
                this.dot.className = "status-dot online";
                this.message.hidden = true;
                this.rotation = data.rotation;
                this.lastFrame = this.rateStart = performance.now();
                this.lastReadout = -Infinity;
                this.received = this.rendered = this.dropped = 0;
                this.frame = this.requestFrame(this.render);
            }
            const last = this.latest?.seq;
            if (Number.isSafeInteger(last) && Number.isSafeInteger(data.seq) && data.seq > last + 1) {
                this.dropped += data.seq - last - 1;
            }
            this.latest = data;
            this.received++;
        };
        worker.onerror = () => {
            if (this.worker !== worker) return;
            this.close();
            this.clearPose("切断", "姿勢表示を開始できません。再接続してください。");
        };
        worker.postMessage(endpoint);
    }

    clearPose(status, message) {
        if (this.frame != null) this.cancelFrame(this.frame);
        this.frame = null;
        this.latest = null;
        // Reset the drawing buffer so a disconnected sensor leaves no stale model.
        this.canvas.width = this.canvas.width;
        this.dot.className = `status-dot ${status === "接続中" ? "checking" : "offline"}`;
        this.status.textContent = status;
        this.message.hidden = false;
        this.message.textContent = message;
        for (const field of Object.values(this.fields)) field.textContent = unknown;
    }

    render = (now) => {
        const pose = this.latest;
        if (!pose) return;
        if (Date.now() - pose.receivedAt > 2500) {
            this.clearPose("再接続中", "新しい姿勢データを待っています。");
            return;
        }
        const elapsed = Math.max(0, now - this.lastFrame);
        this.lastFrame = now;
        this.rotation = interpolate(this.rotation, pose.rotation, 1 - Math.exp(-.034 * elapsed));
        this.draw(this.canvas, this.rotation);
        this.rendered++;

        // Numeric readouts change less often than the display-synchronized model.
        const fields = this.fields;
        if (now - this.lastReadout >= 100) {
            this.lastReadout = now;
            for (const axis of ["roll", "pitch", "yaw"]) fields[axis].textContent = angle(pose.angles?.[axis]);
            fields["sample-hz"].textContent = Number.isFinite(pose.sampleHz) && pose.sampleHz >= 0 ? pose.sampleHz.toFixed(0) : unknown;
            fields.dropped.textContent = Number.isSafeInteger(pose.seq) ? count(this.dropped) : unknown;
            fields.spikes.textContent = count(pose.spikes);
            fields.calibration.textContent = calibrationText(pose.calibration);
        }
        const seconds = (now - this.rateStart) / 1000;
        if (seconds >= 1) {
            fields["render-hz"].textContent = (this.rendered / seconds).toFixed(0);
            fields["receive-hz"].textContent = `${(this.received / seconds).toFixed(0)} Hz`;
            this.received = this.rendered = 0;
            this.rateStart = now;
        }
        this.frame = this.requestFrame(this.render);
    };

    close() {
        this.worker?.terminate();
        this.worker = null;
        if (this.frame != null) this.cancelFrame(this.frame);
        this.frame = null;
        this.latest = null;
    }
}
