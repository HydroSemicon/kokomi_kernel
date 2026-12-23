import { PoseMonitor } from "./pose-monitor.js";

export class PerceptionMonitors {
    constructor({ root = document, fetchImpl = (...args) => fetch(...args), local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname),
        pose = new PoseMonitor(root), schedule = (...args) => setTimeout(...args), cancel = (timer) => clearTimeout(timer) } = {}) {
        Object.assign(this, { fetchImpl, local, pose, schedule, cancel });
        const find = (id) => root.querySelector(`#${id}`);
        this.camera = find("vision-camera");
        this.cameraStatus = find("vision-camera-status");
        this.toggle = find("face-events-enabled");
        this.label = find("face-events-label");
        this.status = find("face-events-status");
        this.visionLink = find("vision-console-link");
        this.poseLink = find("pose-monitor-link");
        this.generation = 0;
        this.toggle.addEventListener("change", () => this.setFaceEvents(this.toggle.checked));
        find("vision-monitor-panel").addEventListener("keydown", (event) => {
            if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.target.isContentEditable
                || ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A"].includes(event.target.tagName)) return;
            if (event.key?.toLowerCase() === "e" && !this.toggle.disabled) {
                event.preventDefault();
                this.setFaceEvents(!this.toggle.checked);
            }
        });
        this.camera.addEventListener("load", () => { this.cameraStatus.hidden = true; });
        this.camera.addEventListener("error", () => {
            this.cameraStatus.hidden = false;
            this.cameraStatus.textContent = "映像に接続できません。DeepSORT の起動後、自動的に再接続します。";
            this.cancel(this.cameraRetry);
            if (this.config?.cameraStreamEndpoint) this.cameraRetry = this.schedule(() => this.connectCamera(), 2000);
        });
        find("camera-reconnect").addEventListener("click", () => this.connectCamera());
        find("pose-reconnect").addEventListener("click", () => this.pose.connect(this.config?.poseStreamEndpoint));
    }

    update(config) {
        if (!config) return;
        const previous = this.config;
        this.config = config;
        if (previous?.cameraStreamEndpoint !== config.cameraStreamEndpoint) this.connectCamera();
        if (!previous || previous.poseStreamEndpoint !== config.poseStreamEndpoint) this.pose.connect(config.poseStreamEndpoint);
        this.visionLink.href = config.visionConsoleUrl;
        this.poseLink.hidden = !config.poseMonitorUrl;
        if (config.poseMonitorUrl) this.poseLink.href = config.poseMonitorUrl;
        if (previous?.faceEventsEndpoint !== config.faceEventsEndpoint) {
            this.generation++;
            this.faceState = null;
            this.cancel(this.pollTimer);
            this.renderFaceEvents();
            this.refreshFaceEvents();
        }
    }

    connectCamera() {
        this.cancel(this.cameraRetry);
        if (!this.config?.cameraStreamEndpoint) return;
        this.cameraStatus.hidden = false;
        this.cameraStatus.textContent = "映像に接続しています";
        this.camera.src = this.config.cameraStreamEndpoint;
    }

    renderFaceEvents(error = "") {
        const state = this.faceState;
        this.toggle.checked = state?.enabled === true;
        this.toggle.disabled = !this.local || this.saving || !state || !state.master_event_delivery_enabled;
        this.label.textContent = state ? (state.effective_enabled ? "ON" : "OFF") : "不明";
        this.status.textContent = error || (!state ? "顔認識イベントの状態を取得しています"
            : !state.master_event_delivery_enabled ? "Vision のイベント送信が環境設定で無効になっています"
            : state.effective_enabled ? "顔・人物イベントをカーネルへ送信しています" : "顔・人物イベントの送信を停止しています");
        if (!this.local) this.status.textContent += " · 切替はカーネルと同じPCで行ってください";
    }

    async requestFaceEvents(options = {}) {
        const response = await this.fetchImpl(this.config.faceEventsEndpoint, {
            cache: "no-store", signal: AbortSignal.timeout(7000), ...options,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        return result;
    }

    async refreshFaceEvents() {
        if (!this.config) return;
        this.cancel(this.pollTimer);
        const generation = this.generation;
        try {
            const state = await this.requestFaceEvents();
            if (generation !== this.generation) return;
            this.faceState = state;
            this.renderFaceEvents();
        } catch {
            if (generation !== this.generation) return;
            this.faceState = null;
            this.renderFaceEvents("顔認識イベントの状態は不明です。Vision に再接続しています。");
        } finally {
            if (generation === this.generation) this.pollTimer = this.schedule(() => this.refreshFaceEvents(), 2000);
        }
    }

    async setFaceEvents(enabled) {
        if (this.toggle.disabled || this.saving) return;
        this.saving = true;
        const generation = ++this.generation; // Ignore a read started before this command.
        this.cancel(this.pollTimer);
        this.renderFaceEvents();
        try {
            const state = await this.requestFaceEvents({ method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ enabled }) });
            if (generation !== this.generation) return;
            this.faceState = state;
            this.renderFaceEvents();
        } catch {
            if (generation !== this.generation) return;
            this.faceState = null;
            this.renderFaceEvents("切替結果を確認できません。Vision の状態を再取得します。");
        } finally {
            this.saving = false;
            if (generation === this.generation) {
                this.renderFaceEvents(this.faceState ? "" : this.status.textContent);
                this.pollTimer = this.schedule(() => this.refreshFaceEvents(), 2000);
            }
        }
    }

    close() {
        this.generation++;
        this.cancel(this.pollTimer);
        this.cancel(this.cameraRetry);
        this.config = null;
        this.camera.removeAttribute("src");
        this.pose.close();
    }
}
