import { LiveAudioMonitor } from "./live-audio-monitor.js";

export class ElevenBrowserClient {
    constructor({ fetchImpl = (...args) => fetch(...args),
        startSession = (options) => globalThis.ElevenLabsClient.Conversation.startSession(options),
        onStatus = () => {}, onTranscript = () => {}, onSilenceWarning = () => {}, config = {}, audioMonitor = null,
        location = globalThis.location } = {}) {
        Object.assign(this, { fetchImpl, startSession, onStatus, onTranscript, config, location });
        this.generation = 0;
        this.active = this.starting = false;
        this.audioMonitor = audioMonitor ?? new LiveAudioMonitor({ config, onWarning: onSilenceWarning,
            playbackState: () => ({ provider: "elevenlabs", mode: this.mode ?? "listening" }) });
    }

    async request(route, body) {
        const response = await this.fetchImpl(route, { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Eleven conversation request failed");
        return result;
    }

    async start() {
        if (this.pendingStart || this.starting || this.active || this.closing || this.owner) return;
        const generation = ++this.generation;
        this.starting = true;
        this.pendingStart = true;
        this.audioMonitor.config = this.config;
        this.audioMonitor.prepare();
        this.onStatus("connecting", "Eleven へ接続中");
        let owner;
        try {
            owner = await this.request("/api/live/session", {});
            if (generation !== this.generation) { await this.closeOwner(owner); return; }
            this.owner = owner;
            this.heartbeatTimer = setInterval(() => this.sendHeartbeat(generation, owner), owner.heartbeat_interval_ms);
            const media = new URL(owner.media_path, this.location.href);
            media.protocol = media.protocol === "https:" ? "wss:" : "ws:";
            const conversation = await this.startSession({ signedUrl: media.href, authorization: owner.control_token,
                connectionType: "websocket", textOnly: false,
                workletPaths: { rawAudioProcessor: "/vendor/eleven/rawAudioProcessor.js",
                    audioConcatProcessor: "/vendor/eleven/audioConcatProcessor.js" },
                libsampleratePath: "/vendor/eleven/libsamplerate.worklet.js",
                onConversationCreated: (value) => {
                    if (generation === this.generation) this.conversation = value;
                    else value.endSession().catch(() => {});
                },
                onMessage: ({ role, message }) => {
                    if (generation !== this.generation) return;
                    this.audioMonitor.noteActivity();
                    this.onTranscript(role === "user" ? "user" : "assistant", message + "\n");
                },
                onModeChange: ({ mode }) => { if (generation === this.generation) this.mode = mode; },
                onDisconnect: () => {
                    if (generation === this.generation) this.stop().finally(() => this.onStatus("idle", "Eleven の会話が終了しました"));
                },
                onError: () => {
                    if (generation === this.generation) this.stop().finally(() => this.onStatus("error", "Eleven 音声接続に失敗しました。イベント履歴を確認してください。"));
                },
            });
            if (generation !== this.generation) { await conversation.endSession(); return; }
            this.conversation = conversation;
            this.active = true;
            // Reuse the silence monitor with SDK microphone/playback levels.
            this.audioMonitor.start({ getStats: async () => new Map([
                ["mic", { id: "mic", type: "media-source", kind: "audio", audioLevel: conversation.getInputVolume() }],
                ["speaker", { id: "speaker", type: "inbound-rtp", kind: "audio", audioLevel: conversation.getOutputVolume() }],
            ]) });
            this.onStatus("active", "Eleven と会話中 — 終了ボタンで切断できます");
        } catch (error) {
            if (generation !== this.generation) return;
            await this.stop();
            this.onStatus("error", error.message);
            throw error;
        } finally {
            this.pendingStart = false;
            if (generation === this.generation) this.starting = false;
        }
    }

    async closeOwner(owner) {
        const status = await this.request("/api/live/stop", { token: owner.control_token });
        if (!status.closeConfirmed) {
            this.owner = owner;
            throw new Error("Eleven の終了確認が未取得です。再度「会話終了」を押してください。");
        }
        return status;
    }

    async sendHeartbeat(generation, owner) {
        try {
            const status = await this.request("/api/live/heartbeat", { token: owner.control_token });
            if (generation === this.generation && ["idle", "error"].includes(status.status)) throw new Error();
        } catch {
            if (generation === this.generation) {
                await this.stop();
                this.onStatus("error", "Eleven 接続を確認できません。終了状態を確認して再接続してください。");
            }
        }
    }

    release() {
        this.audioMonitor.stop();
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        const conversation = this.conversation;
        this.conversation = null;
        // Mute immediately, before asynchronous SDK and server cleanup.
        conversation?.setMicMuted(true);
        conversation?.setVolume({ volume: 0 });
        return conversation?.endSession().catch(() => {});
    }

    async stop() {
        if (this.closing) return;
        this.closing = true;
        ++this.generation;
        this.active = this.starting = false;
        const owner = this.owner;
        this.owner = null;
        const released = this.release();
        this.onStatus("closing", "Eleven の会話を終了中");
        try {
            const [, status] = await Promise.all([released, owner ? this.closeOwner(owner) : null]);
            if (status?.lastError) this.onStatus("error", status.lastError);
            else this.onStatus("idle", "会話は停止しています");
        } catch (error) {
            this.owner = owner;
            this.onStatus("error", error.message);
        } finally { this.closing = false; }
    }

    async resumeAudio() {
        this.audioMonitor.prepare();
        // SDK owns its AudioContexts. Reopening a session is required if browser
        // permissions prevent its worklets from starting; never claim playback resumed.
        if (this.active) this.onStatus("active", "Eleven と会話中 — 終了ボタンで切断できます");
    }

    diagnostics() { return { provider: "elevenlabs", ...this.audioMonitor.snapshot() }; }

    pageHide(navigatorObject = globalThis.navigator) {
        const token = this.owner?.control_token;
        ++this.generation;
        this.release();
        if (token) navigatorObject.sendBeacon("/api/live/stop", new Blob([JSON.stringify({ token })], { type: "application/json" }));
    }
}
