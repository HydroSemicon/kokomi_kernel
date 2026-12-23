import { randomBytes, randomUUID } from "node:crypto";
import { LiveSessionService, LiveError } from "./session-service.js";
import { ELEVEN_VOICE_INSTRUCTIONS, KERNEL_TOOL_NAME, validateElevenAgent } from "./eleven-agent.js";
import { textCost } from "./text-budget.js";

export function isUnclearTranscript(text) {
    const value = text.normalize("NFKC").replace(/[\s\p{P}]/gu, "");
    return !value || /^(?:聞き取り不能|聞取不能|聞き取れず|音声不明瞭|無音|inaudible|unintelligible|unhearable|silence)+$/iu.test(value);
}

// Preserve PCM timing for provider turn detection. Keep 250 ms of quiet
// consonants after speech, and retain short peaks even in quiet chunks.
export function gateQuietPcm(session, base64, db) {
    if (!Number.isFinite(db) || db >= 0 || !session.inputRate) return base64;
    const pcm = Buffer.from(base64, "base64");
    if (!pcm.length || pcm.length % 2) return base64;
    const floor = 32768 * 10 ** (db / 20);
    let power = 0, peak = 0;
    for (let i = 0; i < pcm.length; i += 2) {
        const sample = pcm.readInt16LE(i);
        power += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
    }
    if (power >= floor * floor * pcm.length / 2 || peak >= floor * 5) {
        session.tailSamples = session.inputRate / 4;
    } else if (session.tailSamples > 0) {
        session.tailSamples -= pcm.length / 2;
    } else return pcm.fill(0).toString("base64");
    return base64;
}

// The Kernel owns the provider connection. The browser can send microphone samples,
// but cannot forge provider transcripts, tool calls, tool results or startup context.
const COUGH_CUE = "【カーネル通知】会話相手のユーザーが咳をしました。";

export class ElevenSessionService extends LiveSessionService {
    constructor(options) {
        super(options);
        this.eleven = options.config.eleven;
        this.trace = options.onTrace ?? (() => {});
        this.onDiagnostic = options.onDiagnostic ?? (() => {});
        if (!Number.isInteger(this.eleven.maxSessionSeconds) || this.eleven.maxSessionSeconds < 10
            || this.eleven.maxSessionSeconds > 3600) throw new TypeError("Invalid live.eleven.maxSessionSeconds");
        if (!Number.isInteger(this.eleven.toolTimeoutSeconds) || this.eleven.toolTimeoutSeconds < 10
            || this.eleven.toolTimeoutSeconds > 120) throw new TypeError("Invalid live.eleven.toolTimeoutSeconds");
        if (!["eleven_realtime_v1_mini", "eleven_realtime_v1_max"].includes(this.eleven.model)) throw new TypeError("Invalid live.eleven.model");
    }

    snapshot() {
        return { ...super.snapshot(), provider: "elevenlabs", providerSessionId: this.session?.providerId ?? null };
    }

    async api(route, { method = "GET", body } = {}) {
        const startedAt = this.clock();
        const response = await this.fetchImpl(`${this.eleven.apiBaseUrl}${route}`, {
            method, headers: { "xi-api-key": this.apiKey, "Content-Type": "application/json" },
            signal: AbortSignal.timeout(this.config.requestTimeoutMs),
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        this.onDiagnostic("eleven.api.response", { method, endpoint: route.split("?")[0],
            status: response.status, durationMs: this.clock() - startedAt,
            requestId: response.headers?.get("request-id") ?? response.headers?.get("x-request-id") ?? null });
        if (!response.ok) {
            // Do not reflect upstream bodies: they can contain credentials or signed URLs.
            const permission = response.status === 401 || response.status === 403
                ? " Check ELEVENLABS_API_KEY and ElevenAgents Read/Write (convai_read/convai_write)." : "";
            throw new LiveError(502, `ElevenAgents HTTP ${response.status}.${permission}`);
        }
        return response.json();
    }

    async start() {
        if (!this.config.enabled || !this.apiKey) throw new LiveError(503, "ELEVENLABS_API_KEY is required for conversation");
        if (this.creating || (this.session && (!this.session.closeConfirmed || this.session.stopping || !this.session.finished))) {
            throw new LiveError(409, "A conversation already exists or is still closing; stop it first");
        }
        if (!/^agent_[\w-]+$/u.test(this.eleven.agentId ?? "")) throw new LiveError(503, "Set live.eleven.agentId");
        this.creating = true;
        this.setStatus("connecting");
        try {
            const context = this.getContext();
            const prompt = `${await this.bootstrap()}\n\n${ELEVEN_VOICE_INSTRUCTIONS}\n${context.style}`;
            const budget = Math.min(this.config.initialContextBudgetTokens, 24000 - textCost(prompt));
            const input = this.startupInput(budget).flatMap((item) => item.content.map((part) => part.text)).join("\n\n");
            if (textCost(prompt) + textCost(input) > 24000) throw new LiveError(503, "Eleven startup context exceeds the conservative budget");
            const agent = await this.api(`/agents/${this.eleven.agentId}`);
            try { validateElevenAgent(agent, this.config); }
            catch (error) { throw new LiveError(503, error.message); }
            this.session = {
                id: `eleven_${randomUUID()}`, token: randomBytes(32).toString("hex"), revision: 0,
                lastHeartbeat: this.clock(), createdAt: this.clock(), startedAt: null,
                seen: new Set(), tools: new Map(), pendingAppends: new Set(), pendingResults: [],
                sentMemories: new Set(this.startupMemoryIds ?? []), style: context.style,
                stateSignature: context.facts, closing: false, finished: false, closeConfirmed: false,
                initiation: { type: "conversation_initiation_client_data", conversation_config_override: {
                    agent: { prompt: { prompt: `${prompt}\n\n${input}` } },
                } },
            };
            return { session_id: this.session.id, control_token: this.session.token,
                media_path: "/api/live/media", heartbeat_interval_ms: this.config.heartbeatIntervalMs };
        } catch (error) {
            this.setStatus("error", error instanceof LiveError ? error.message : "Eleven preflight failed");
            throw error instanceof LiveError ? error : new LiveError(502, "Eleven preflight failed");
        } finally { this.creating = false; }
    }

    acceptClient(socket, token) {
        this.authorize(token);
        const session = this.session;
        if (session.client || session.closing || session.finished) throw new LiveError(409, "Conversation media already attached or closed");
        session.client = socket;
        socket.on("error", () => this.stop(session.token).catch(() => {}));
        socket.on("close", () => { if (!session.closing && !session.finished) this.stop(session.token).catch(() => {}); });
        socket.on("message", (bytes, binary) => {
            if (session.closing || session.finished) return;
            let event;
            try { if (binary) throw new Error(); event = JSON.parse(bytes.toString()); }
            catch { socket.close(1008, "Invalid audio event"); return; }
            if (event.type === "conversation_initiation_client_data" && !session.connecting) {
                session.connecting = true;
                // Discard browser overrides. Only the server constructs trusted initialization.
                this.connect(session).catch(() => this.fail(session, "Eleven connection failed; check agent configuration and API permissions"));
            } else if (typeof event.user_audio_chunk === "string" && session.started) {
                if (event.user_audio_chunk.length > 65536 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(event.user_audio_chunk)) {
                    socket.close(1008, "Invalid audio chunk"); return;
                }
                const audio = gateQuietPcm(session, event.user_audio_chunk, this.eleven.noiseFloorDb);
                if (!this.send(session, { user_audio_chunk: audio })) this.fail(session, "Audio connection is congested");
            }
            // Browser tool results, contextual updates, text and provider events are never relayed.
        });
    }

    async connect(session) {
        const { signed_url: signedUrl } = await this.api(`/conversation/get-signed-url?agent_id=${encodeURIComponent(this.eleven.agentId)}`);
        if (session.closing || session.finished) return;
        const url = new URL(signedUrl);
        const expected = new URL(this.eleven.apiBaseUrl);
        if (url.host !== expected.host || !["wss:", ...(expected.protocol === "http:" ? ["ws:"] : [])].includes(url.protocol)) {
            throw new Error("Unexpected provider URL");
        }
        const socket = this.socketFactory(url.href, { maxPayload: this.config.maxEventBytes });
        session.socket = socket;
        session.connectTimer = setTimeout(() => this.fail(session, "Eleven audio startup timed out"), this.config.requestTimeoutMs);
        socket.on("open", () => {
            if (session.closing || session.finished) { socket.close(); return; }
            const sent = this.send(session, session.initiation);
            this.trace("eleven.initiation", { sessionId:session.id, sent,
                override:session.initiation.conversation_config_override });
            delete session.initiation;
        });
        socket.on("message", (bytes) => {
            let event;
            try { event = JSON.parse(bytes.toString()); } catch { return; }
            if (session.finished) return;
            // Ping/audio stay independent of journal writes and slow Responses operations.
            if (event.type === "ping") {
                this.send(session, { type: "pong", event_id: event.ping_event?.event_id });
                return;
            }
            if (event.type === "conversation_initiation_metadata") {
                // SDK requires metadata as its very first message, before any queued audio.
                this.handle(session, event).catch(() => this.fail(session, "Invalid Eleven startup metadata"));
                return;
            }
            if (event.type === "audio") { this.toClient(session, event); return; }
            this.events = this.events.catch(() => {}).then(() => this.handle(session, event))
                .catch(() => this.fail(session, "Eleven event processing failed"));
        });
        socket.on("error", () => this.fail(session, "Eleven transport error"));
        socket.on("close", (code, reason) => {
            clearTimeout(session.connectTimer);
            session.transportClosed = true;
            const rejected = code === 4300 && !session.providerId && !session.started;
            if (rejected) session.failure = /daily limit/i.test(String(reason))
                ? "Eleven の日次通話上限に達しました。Agent の Limits を確認してください。"
                : "Eleven が通話開始を拒否しました（4300）。通話上限と同時接続数を確認してください。";
            session.closeConfirmed = rejected || code === 1000 || code === 1001;
            session.client?.close(1000, "Conversation ended");
            this.onDiagnostic("eleven.closed", { sessionId: session.id, providerSessionId: session.providerId,
                code, closeConfirmed: session.closeConfirmed });
            session.onClosed?.();
            this.events.finally(() => {
                session.finished = true;
                if (this.session === session && !session.closing) this.setStatus(session.closeConfirmed && !session.failure ? "idle" : "error",
                    session.failure ?? (session.closeConfirmed ? null : "Eleven closed without a normal close handshake; final usage is unavailable"));
                this.onFlush();
            }).catch(() => {});
        });
    }

    toClient(session, event) {
        if (session.client?.readyState !== 1 || session.closing) return false;
        if (session.client.bufferedAmount > this.config.maxEventBytes * 2) {
            this.fail(session, "Browser audio connection is congested");
            return false;
        }
        session.client.send(JSON.stringify(event));
        return true;
    }

    send(session, event) {
        if (session.socket?.readyState !== 1 || session.socket.bufferedAmount > this.config.maxEventBytes * 2) return false;
        session.socket.send(JSON.stringify(event));
        return true;
    }

    fail(session, message) {
        if (session.finished || session.closing) return;
        session.failure = message;
        this.setStatus("error", message);
        this.stop(session.token).catch(() => {});
    }

    async handle(session, event) {
        if (session !== this.session || session.finished) return;
        if (event.type === "conversation_initiation_metadata") {
            if (session.closing) return;
            const metadata = event.conversation_initiation_metadata_event;
            if (session.started || !metadata?.conversation_id || !/^pcm_(8000|16000|22050|24000|44100|48000)$/u.test(metadata.agent_output_audio_format)
                || !/^pcm_(8000|16000|22050|24000|44100|48000)$/u.test(metadata.user_input_audio_format)) {
                this.fail(session, "Eleven returned unsupported audio metadata"); return;
            }
            clearTimeout(session.connectTimer);
            session.providerId = metadata.conversation_id;
            session.inputRate = Number(metadata.user_input_audio_format.slice(4));
            session.started = true;
            session.startedAt = this.clock();
            this.toClient(session, event);
            this.setStatus("active");
            this.onDiagnostic("eleven.started", { sessionId: session.id, providerSessionId: session.providerId,
                inputFormat: metadata.user_input_audio_format, outputFormat: metadata.agent_output_audio_format });
            return;
        }
        if (session.closing && !["user_transcript", "agent_response"].includes(event.type)) return;
        if (["user_transcript", "agent_response"].includes(event.type)) {
            const user = event.type === "user_transcript";
            const data = user ? event.user_transcription_event : event.agent_response_event;
            const text = user ? data?.user_transcript : data?.agent_response;
            if (typeof text !== "string" || text.length > 16000) return;
            // Neither an echoed sensor cue nor an ASR placeholder is user evidence.
            if (user && (text.trim() === COUGH_CUE || text.trim().startsWith("【カーネル通知】") || isUnclearTranscript(text))) {
                session.nonSpeech = true;
                return;
            }
            const id = `${event.type}:${data.event_id ?? randomUUID()}`;
            if (session.seen.has(id)) return;
            session.seen.add(id);
            session.lastSpeechAt = this.clock();
            const pending = session.pendingRemark;
            session.pendingRemark = null;
            this.trace("eleven.transcript", { sessionId: session.id, providerEventId: data.event_id,
                role: user ? "user" : "assistant", text,
                precedingRemarkTurnId: !user && pending && this.clock()-pending.at < 15000 ? pending.id : null });
            if (user && text.trim()) session.nonSpeech = false;
            if (session.seen.size > 10000) session.seen.delete(session.seen.values().next().value);
            const offset = Math.max(0, this.clock() - session.startedAt);
            const entry = await this.conversations.append({ sessionId: session.id, role: user ? "user" : "assistant",
                text, startMs: offset, endMs: offset, eventId: id, complete: true });
            if (user && /やめて|取り消|キャンセル|中止|やっぱり|じゃなく|ではなく|\bcancel\b|\binstead\b/iu.test(text)) {
                session.revision++;
                this.cancelSuperseded(session);
            }
            if (entry) await this.onTranscript(entry);
            if (entry) this.onDiagnostic("eleven.transcript.received", { sessionId: session.id,
                providerEventId: data.event_id ?? null, entryId: entry.id, seq: entry.seq,
                role: entry.role, offsetMs: offset, bytes: Buffer.byteLength(text) });
            this.toClient(session, event);
        } else if (event.type === "client_tool_call") {
            this.handleTool(session, event.client_tool_call);
        } else if (event.type === "error") {
            // Avoid logging upstream error bodies, which may echo session data.
            this.fail(session, "Eleven rejected a conversation event; check agent settings");
        } else if (["interruption", "vad_score", "agent_response_correction", "agent_response_metadata", "agent_speaker"].includes(event.type)) {
            if (event.type === "agent_response_correction" || event.type === "interruption") {
                this.trace("eleven." + event.type, { sessionId:session.id, data:event });
            }
            this.toClient(session, event);
        }
    }

    canRemark() {
        const s = this.session;
        if (!s) return false;
        return this.status === "active" && !s.closing && !s.finished
            && this.clock() - Math.max(s.lastSpeechAt ?? s.startedAt, s.lastCueAt ?? 0)
                >= (this.eleven.remarkGapMs ?? 8000);
    }

    requestRemark(result, context) {
        const session = this.session;
        if (!session?.started || session.finished || session.closing || this.status !== "active") return false;
        if (!this.canRemark()) return false;
        const body = context.behavior_proposals?.some(p => p.kind === "body.consider_stability");
        const cue = body ? "あなた自身の機体の観測です。先輩の姿勢や体調には言及せず、私の体を主語にしてください。"
            + JSON.stringify(context.self?.body) : "";
        session.remarkCue = "【カーネル通知】自発発話。操作は禁止。" + cue + " 発話案：" + result;
        const sent = this.send(session, { type: "user_message", text: session.remarkCue });
        if (sent) {
            session.nonSpeech = true;
            session.lastCueAt = this.clock();
            session.pendingRemark = { id:context.turn_id, at:session.lastCueAt };
        }
        this.trace("eleven.remark", { sessionId:session.id, turnId:context.turn_id, sent, text:session.remarkCue });
        return sent;
    }

    requestCoughCheckIn() {
        const session = this.session;
        if (!session?.started || session.finished || session.closing || this.status !== "active") return false;
        const sent = this.send(session, { type: "user_message", text: COUGH_CUE });
        if (sent) {
            session.nonSpeech = true;
            session.lastCueAt = this.clock();
            session.pendingRemark = null;
        }
        this.onDiagnostic("eleven.cough.submitted", { sessionId: session.id, sent });
        return sent;
    }

    handleTool(session, call) {
        if (!call || typeof call.tool_call_id !== "string" || call.tool_call_id.length > 200) return;
        if (session.tools.has(call.tool_call_id)) return;
        if (session.nonSpeech) {
            this.send(session, { type: "client_tool_result", tool_call_id: call.tool_call_id,
                result: "音声以外の通知から操作はできません。", is_error: true });
            return;
        }
        const task = { sessionId: session.id, revision: session.revision, createdAt: this.clock(),
            delegationId: call.tool_call_id, offsetMs: this.clock() - session.startedAt,
            userEntryId: this.conversations.recent(session.id, this.config.backendHistoryMessages)
                .findLast((group) => group.role === "user")?.evidence_event_ids.at(-1) ?? null };
        session.tools.set(call.tool_call_id, { task, replied: false });
        if (call.tool_name !== KERNEL_TOOL_NAME || call.expects_response !== true
            || !call.parameters || Object.keys(call.parameters).length || session.tools.size > 128) {
            this.replyTool(session, call.tool_call_id, "未対応または不正な処理要求です。操作は行っていません。", true); return;
        }
        this.onDiagnostic("eleven.tool.requested", { sessionId: session.id, toolCallId: call.tool_call_id, revision: task.revision });
        Promise.resolve().then(() => this.onDelegation(task)).catch(() => {
            this.replyTool(session, call.tool_call_id, "カーネルの処理に失敗しました。成功したとは確認できません。", true);
        }).finally(() => {
            if (!session.tools.get(call.tool_call_id)?.replied) this.replyTool(session, call.tool_call_id,
                "依頼が変更されたか、結果を確定できませんでした。必要なら聞き直してください。", true);
        });
    }

    replyTool(session, id, result, isError = false) {
        const tool = session.tools.get(id);
        if (!tool || tool.replied || session.closing || session.finished) return false;
        const sent = this.send(session, { type: "client_tool_result", tool_call_id: id, result, is_error: isError });
        if (sent) {
            tool.replied = true;
            this.onDiagnostic("eleven.tool.result", { sessionId: session.id, toolCallId: id, isError, bytes: Buffer.byteLength(result) });
        }
        return sent;
    }

    cancelSuperseded(session) {
        for (const [id, tool] of session.tools) if (!tool.replied && tool.task.revision !== session.revision) {
            this.replyTool(session, id, "ユーザーが依頼を訂正または中止しました。以前の結果を採用しないでください。", true);
        }
    }

    append(kind, content, delegationId = null) {
        const session = this.session;
        if (!session || this.status !== "active" || session.closing || session.finished || typeof content !== "string") return false;
        if (delegationId && kind === "commentary") return this.replyTool(session, delegationId, content);
        if (!content) return true;
        if (!["thinking", "commentary", "instructions"].includes(kind)) throw new TypeError("Invalid context kind");
        // Contextual updates have no provider acknowledgement. Report only local submission,
        // never claim that the model consumed them. They are not user messages.
        const sent = this.send(session, { type: "contextual_update", text: `Kernel ${kind}: ${content}`,
            ...(kind === "thinking" && content === this.getContext().facts ? { context_id: "kernel_body" } : {}) });
        this.trace("eleven.context", { sessionId:session.id, kind, sent, content });
        this.onDiagnostic("eleven.context.submitted", { sessionId: session.id, kind, sent, bytes: Buffer.byteLength(content) });
        return sent;
    }

    heartbeat(token) {
        this.authorize(token);
        this.session.lastHeartbeat = this.clock();
        return this.snapshot(); // Browser heartbeat cannot mark the provider ready.
    }

    isCurrent(task, options) {
        return super.isCurrent(task, options)
            && this.clock() - task.createdAt < (this.eleven.toolTimeoutSeconds - 5) * 1000;
    }

    async stop(token) {
        this.authorize(token);
        const session = this.session;
        if (session.closeConfirmed) return this.snapshot();
        if (session.stopping) return session.stopping;
        session.closing = true;
        clearTimeout(session.connectTimer);
        this.setStatus("closing");
        session.stopping = (async () => {
            if (!session.socket) {
                session.finished = session.closeConfirmed = true; // No paid provider socket existed.
            } else if (session.socket.readyState !== 3) {
                const closed = new Promise((resolve) => { session.onClosed = resolve; });
                session.socket.close(1000, "User ended conversation");
                let timer;
                await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(resolve, this.config.closeTimeoutMs); })]);
                clearTimeout(timer);
                if (!session.closeConfirmed) session.socket.terminate?.();
            }
            session.client?.close(1000, "Conversation ended");
            if (!session.closeConfirmed && session.providerId) {
                try {
                    const record = await this.api(`/conversations/${encodeURIComponent(session.providerId)}`);
                    session.closeConfirmed = ["done", "failed"].includes(record.status);
                } catch { /* Keep closure uncertain; never start a second billable session. */ }
            }
            await this.events;
            session.finished = true;
            this.setStatus(session.closeConfirmed && !session.failure ? "idle" : "error", session.failure
                ?? (session.closeConfirmed ? null : "Eleven closure is unconfirmed. Check the conversation in ElevenLabs before retrying."));
            this.onFlush();
            return this.snapshot();
        })().finally(() => { session.stopping = null; });
        return session.stopping;
    }

    async tick() {
        const session = this.session;
        if (session && !session.finished && !session.closing
            && (this.clock() - session.lastHeartbeat > this.config.heartbeatTimeoutMs
                || this.clock() - session.createdAt > this.eleven.maxSessionSeconds * 1000)) {
            await this.stop(session.token);
        } else {
            if (session) for (const [id, tool] of session.tools) if (!tool.replied && !this.isCurrent(tool.task)) {
                this.replyTool(session, id, "処理の有効期限が切れました。結果は未確定です。", true);
            }
            this.sync();
        }
    }
}
