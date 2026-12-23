import { LiveBrowserClient } from "/dashboard/live-client.js";
import { ElevenBrowserClient } from "/dashboard/eleven-client.js";
import { PerceptionMonitors } from "/dashboard/perception-monitors.js";

const perceptionMonitors = new PerceptionMonitors();
window.addEventListener("pagehide", () => perceptionMonitors.close());
window.addEventListener("pageshow", () => perceptionMonitors.update(state.snapshot?.capabilities?.monitors));

const state = {
    snapshot: null,
    filter: "all",
    streamConnected: false,
};
let liveClient = null;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const serviceNames = {
    kernel: "Kernel API",
    live: "Live 会話",
    responses: "Responses API",
    bme280: "環境センサー",
    brightness: "照度センサー",
    beats: "BEATs 咳検出",
    actuators: "アクチュエーター",
    vision: "ビジョン",
    faceMemory: "顔記憶",
};

const statusLabels = {
    online: "正常",
    degraded: "要確認",
    offline: "切断",
    checking: "確認中",
    busy: "処理中",
    idle: "待機",
    disabled: "無効",
    error: "エラー",
    success: "成功",
};

const sensorDefinitions = [
    { key: "temperature", label: "気温", unit: "°C", digits: 1 },
    { key: "humidity", label: "湿度", unit: "%", digits: 1 },
    { key: "pressure", label: "気圧", unit: "hPa", digits: 0 },
    { key: "brightness", label: "明るさ", unit: "raw", digits: 0 },
];

function escapeHtml(value) {
    return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function formatClock(iso) {
    if (!iso) return "--:--:--";
    return new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(iso));
}

function formatRelative(iso) {
    if (!iso) return "未実行";
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (seconds < 5) return "たった今";
    if (seconds < 60) return `${seconds}秒前`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分前`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}時間前`;
    return new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function formatUptime(seconds) {
    if (!Number.isFinite(seconds)) return "--";
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const dayPart = days ? `${days}日 ` : "";
    const hourPart = days || hours ? `${hours}時間 ` : "";
    return `${dayPart}${hourPart}${minutes}分 ${seconds % 60}秒`;
}

function calculateSuccess(endpoints) {
    const calls = endpoints.reduce((sum, endpoint) => sum + endpoint.calls, 0);
    const errors = endpoints.reduce((sum, endpoint) => sum + endpoint.errors, 0);
    return calls === 0 ? "未集計" : `${Math.round(((calls - errors) / calls) * 100)}%`;
}

function renderSystemStatus(snapshot) {
    const unhealthy = snapshot.services.filter((service) => ["offline", "degraded", "error"].includes(service.status));
    const checking = snapshot.services.some((service) => service.status === "checking");
    const kernelStatus = unhealthy.length ? "degraded" : checking ? "checking" : "online";
    const responses = snapshot.services.find((service) => service.id === "responses");
    const dot = $("#kernel-dot");
    dot.className = `status-dot ${kernelStatus}`;
    $("#kernel-label").textContent = unhealthy.length ? `要確認 ${unhealthy.length}件` : statusLabels[kernelStatus];
    $("#uptime").textContent = formatUptime(snapshot.kernel.uptimeSeconds);
    $("#responses-summary").textContent = statusLabels[responses?.status] || "不明";
    $("#api-success").textContent = calculateSuccess(snapshot.endpoints);
    $("#last-update").textContent = formatClock(snapshot.generatedAt);
    $("#footer-version").textContent = `v${snapshot.kernel.version} · localhost:${snapshot.kernel.port}`;

    const banner = $("#alert-banner");
    if (unhealthy.length) {
        banner.hidden = false;
        const names = unhealthy.map((item) => serviceNames[item.id] || item.label).join("、");
        $("#alert-services").textContent = `${names}の接続を確認してください。`;
    } else {
        banner.hidden = true;
    }
}

function renderSensors(snapshot) {
    const sensors = snapshot.sensors;
    $("#sensor-grid").innerHTML = sensorDefinitions.map((sensor) => {
        const value = sensors[sensor.key];
        const available = typeof value === "number" && Number.isFinite(value);
        const formatted = available ? value.toFixed(sensor.digits) : "--";
        return `<article class="sensor-card">
            <span>${sensor.label}</span>
            <div class="sensor-value"><strong>${formatted}</strong><span>${sensor.unit}</span></div>
            <span class="sensor-state">${available ? "リアルタイム取得中" : "データ待機中"}</span>
        </article>`;
    }).join("");
    $("#sensor-updated").textContent = sensors.updatedAt ? `更新 ${formatRelative(sensors.updatedAt)}` : "サンプルを待っています";
}

function renderServices(snapshot) {
    const ordered = ["kernel", "responses", "live", "bme280", "brightness", "imu", "beats", "actuators", "vision", "faceMemory"];
    const services = ordered.map((id) => snapshot.services.find((item) => item.id === id)).filter(Boolean);
    $("#service-count").textContent = `${services.length}件`;
    $("#service-list").innerHTML = services.map((service) => `<div class="service-row">
        <i class="status-dot ${escapeHtml(service.status)}"></i>
        <div class="service-name"><strong>${escapeHtml(serviceNames[service.id] || service.label)}</strong><span>${escapeHtml(statusLabels[service.status] || service.status)}</span></div>
        <span class="service-detail" title="${escapeHtml(service.detail)}">${escapeHtml(service.detail)}</span>
        <span class="latency">${Number.isFinite(service.latencyMs) ? `${service.latencyMs} ms` : "—"}</span>
    </div>`).join("");
}

function activityHtml(item, compact = false) {
    const payload = item.payload == null ? "" : `<details class="json-details"><summary>JSONペイロードを表示</summary><pre>${escapeHtml(JSON.stringify(item.payload, null, 2))}</pre></details>`;
    const direction = item.direction === "inbound" ? "受信" : item.direction === "outbound" ? "送信" : "";
    const issue = ["error", "offline", "degraded"].includes(item.status) ? `<span class="error">${statusLabels[item.status]}</span>` : "";
    const sourceLinks = (item.sources || []).map(({ url, title }) => {
        if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return "";
        return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>`;
    }).filter(Boolean).join(" · ");
    const citations = sourceLinks ? `<p class="activity-summary">${sourceLinks}</p>` : "";
    const meta = compact ? "" : `<div class="activity-meta">
        ${item.endpoint ? `<span>${escapeHtml(item.endpoint)}</span>` : ""}
        ${item.service ? `<span>${escapeHtml(serviceNames[item.service] || item.service)}</span>` : ""}
        ${Number.isFinite(item.durationMs) ? `<span>${item.durationMs} ms</span>` : ""}
    </div>`;
    return `<article class="activity-item ${escapeHtml(item.status)}" data-direction="${escapeHtml(item.direction || "")}" data-status="${escapeHtml(item.status)}">
        <div class="activity-main"><div class="activity-title">${issue}<strong>${escapeHtml(item.title)}</strong>${direction ? `<span class="direction">${direction}</span>` : ""}</div><p class="activity-summary">${escapeHtml(item.summary || "詳細情報なし")}</p>${citations}${meta}</div>
        <time class="activity-time" datetime="${escapeHtml(item.timestamp)}">${formatRelative(item.timestamp)}</time>
        ${compact ? "" : payload}
    </article>`;
}

function filteredActivity(activity) {
    if (state.filter === "all") return activity;
    if (state.filter === "error") return activity.filter((item) => ["error", "offline", "degraded"].includes(item.status));
    return activity.filter((item) => item.direction === state.filter);
}

function renderActivity(snapshot) {
    const activity = snapshot.activity || [];
    const preview = activity.slice(0, 5);
    $("#activity-preview").innerHTML = preview.length ? preview.map((item) => activityHtml(item, true)).join("") : '<div class="empty-state">まだイベントはありません</div>';
    const filtered = filteredActivity(activity);
    $("#activity-log").innerHTML = filtered.length ? filtered.map((item) => activityHtml(item)).join("") : '<div class="empty-state">条件に一致するイベントはありません</div>';
    $("#log-count").textContent = `${filtered.length}件`;

    $("#inbound-count").textContent = activity.filter((item) => item.direction === "inbound").length;
    $("#outbound-count").textContent = activity.filter((item) => item.direction === "outbound").length;
    $("#error-count").textContent = activity.filter((item) => ["error", "offline", "degraded"].includes(item.status)).length;

    if ($("#json-toggle").checked) {
        $$(".json-details").forEach((details) => { details.open = true; });
    }
}

function renderEndpoints(snapshot) {
    $("#endpoint-table").innerHTML = snapshot.endpoints.map((endpoint) => {
        const status = endpoint.health || "online";
        const lastResponse = endpoint.lastCalledAt
            ? `${endpoint.lastStatusCode} · ${endpoint.lastDurationMs} ms · ${formatRelative(endpoint.lastCalledAt)}`
            : "待機中";
        return `<tr>
            <td><span class="endpoint-status"><i class="status-dot ${escapeHtml(status)}"></i>${escapeHtml(statusLabels[status] || status)}</span></td>
            <td><span class="method">${escapeHtml(endpoint.method)}</span><code>${escapeHtml(endpoint.route)}</code></td>
            <td>${escapeHtml(endpoint.label)}</td>
            <td>${endpoint.calls}</td><td>${endpoint.errors}</td><td>${escapeHtml(lastResponse)}</td>
        </tr>`;
    }).join("");
}

function factValue(fact, labels = {}) {
    if (!fact || fact.status !== "known") return "不明";
    if (typeof fact.value === "boolean") return fact.value ? "はい" : "いいえ";
    return labels[fact.value] || String(fact.value ?? "不明");
}

function meter(level) {
    if (typeof level !== "number") return '<span class="unknown-value">データなし</span>';
    const percent = Math.round(Math.max(0, Math.min(1, level)) * 100);
    return `<span class="drive-meter"><i style="width:${percent}%"></i></span><strong>${percent}%</strong>`;
}

function renderCognition(snapshot) {
    const behavior = snapshot.behavior || {};
    const world = behavior.world || {};
    const drives = behavior.drives || {};
    const needs = drives.needs || {};
    const imu = behavior.state?.imu;
    const sample = imu?.status === "known" ? imu.value : null;
    const missing = imu?.status === "stale" ? "期限切れ" : "未取得";
    const number = (v, digits, unit) => Number.isFinite(v) ? v.toFixed(digits) + unit : "—";
    const xyz = (v, unit) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
        ? v.map(x => x.toFixed(2)).join(" / ") + unit : "—";
    $("#body-measures").innerHTML = sample ? `
        <div><dt>傾斜角 / 取得周波数</dt><dd>${sample.confirmed ? number(sample.tilt_deg,0,"°") : "基準未確認"} / ${number(sample.hz,0," Hz")}</dd></div>
        <div><dt>重力 XYZ</dt><dd>${xyz(sample.gravity," m/s²")}</dd></div>
        <div><dt>線形加速度 XYZ</dt><dd>${xyz(sample.linear_acceleration," m/s²")}</dd></div>
        <div><dt>角速度 XYZ</dt><dd>${xyz(sample.angular_velocity," rad/s")}</dd></div>
        <div><dt>角速度実効値</dt><dd>${number(sample.angular_rms,3," rad/s")}</dd></div>
        <div><dt>校正（0〜3）</dt><dd>加速度 ${number(sample.calibration?.accel,0,"")} ／ ジャイロ ${number(sample.calibration?.gyro,0,"")}</dd></div>
        <div><dt>加速度実効値（全件）</dt><dd>${number(sample.acceleration_rms,3," m/s²")}</dd></div>
        <div><dt>加速度実効値（整合分）</dt><dd>${number(sample.consistent_rms,3," m/s²")}</dd></div>
        <div><dt>加速度の整合率（約0.5秒）</dt><dd>${Number.isFinite(sample.consistent_ratio) ? number(100*sample.consistent_ratio,1,"%") : "—"}</dd></div>`
        : `<div><dt>IMU</dt><dd>${missing}</dd></div>`;
    const poses = { upright:"通常", tilted:"傾斜", severe:"大きな傾斜", inverted:"倒立" };
    const motions = { quiet:"静穏", moving:"運動中", shaking:"強い揺れ" };
    const social = snapshot.social || {};
    const gate = snapshot.actionGate || {};
    const persistence = snapshot.persistence || {};
    const outcomes = gate.recent_outcomes || [];
    const latestOutcome = outcomes[0];
    const pendingIntentions = gate.pending_intentions || [];
    const visiblePeople = social.visible_people || [];
    const stateRevision = behavior.state?.revision;

    $("#cognition-revision").textContent = Number.isFinite(stateRevision) ? `revision ${stateRevision}` : "revision --";
    $("#cognition-grid").innerHTML = `
        <article class="panel cognition-card">
            <div class="panel-head"><h3>世界モデル</h3></div>
            <dl class="fact-list">
                <div><dt>在室</dt><dd>${escapeHtml(factValue(world.room?.is_occupied))}</dd></div>
                <div><dt>温熱環境</dt><dd>${escapeHtml(factValue(world.environment?.thermal_condition, { comfortable: "快適", warm: "暖かい", hot: "暑い", cold: "寒い" }))}</dd></div>
                <div><dt>照明環境</dt><dd>${escapeHtml(factValue(world.environment?.lighting_condition, { dark: "暗い", normal: "標準", bright: "明るい" }))}</dd></div>
                <div><dt>自己身体の姿勢・動き</dt><dd>${sample && world.body ? escapeHtml((sample.confirmed ? poses[world.body.posture] || "判定中" : "基準未確認") + " / " + (motions[world.body.motion] || "判定中")) : missing}</dd></div>
                <div><dt>会話音声</dt><dd>${escapeHtml(factValue(world.activity?.someone_is_talking))}</dd></div>
            </dl>
        </article>
        <article class="panel cognition-card">
            <div class="panel-head"><h3>人工生理・欲求</h3></div>
            <div class="drive-list">
                <div><span>温熱快適性</span>${meter(needs.thermal_comfort)}</div>
                <div><span>社会的接触</span>${meter(needs.social_contact)}</div>
                <div><span>安定化欲求</span>${meter(needs.physical_stability_need)}</div>
                <div><span>動揺負荷</span>${meter(needs.motion_load)}</div>
                <div><span>感覚休息</span>${meter(needs.sensory_rest)}</div>
            </div>
            <p class="card-note">外部入力による人工生理状態 ${Object.keys(drives.external || {}).length}件 · 高優先欲求 ${(drives.dominant || []).length}件</p>
            <div class="drive-list">${Object.entries(drives.external || {}).map(([name, signal]) =>
                `<div><span>${escapeHtml(name)}</span>${meter(signal.level)}</div>`).join("")}</div>
        </article>
        <article class="panel cognition-card">
            <div class="panel-head"><h3>社会状態</h3></div>
            <dl class="fact-list">
                <div><dt>現在見えている人</dt><dd>${visiblePeople.length}人</dd></div>
                <div><dt>関係</dt><dd>${(social.relationships || []).length}件</dd></div>
                <div><dt>境界</dt><dd>${(social.boundaries || []).length}件</dd></div>
                <div><dt>未完了の約束</dt><dd>${(social.open_commitments || []).length}件</dd></div>
                <div><dt>承認待ち提案</dt><dd>${social.pendingProposalCount || 0}件</dd></div>
            </dl>
        </article>
        <article class="panel cognition-card">
            <div class="panel-head"><h3>行動選択・実行</h3><span class="status-pill ${gate.enabled === false ? "disabled" : "online"}">行動ゲート ${gate.enabled === false ? "無効" : "有効"}</span></div>
            <dl class="fact-list">
                <div><dt>判断待ちの提案</dt><dd>${(behavior.pending_proposals || []).length}件</dd></div>
                ${(behavior.pending_proposals || []).map(p => `<div><dt>${escapeHtml(p.reason)}</dt><dd>優先度 ${escapeHtml(p.priority)}</dd></div>`).join("")}
                <div><dt>実行待ち意図</dt><dd>${pendingIntentions.length}件</dd></div>
                <div><dt>直近の結果</dt><dd>${escapeHtml(latestOutcome ? `${latestOutcome.action_type}: ${latestOutcome.status}` : "未実行")}</dd></div>
                <div><dt>復元イベント</dt><dd>${persistence.loaded || 0}件</dd></div>
                <div><dt>間引き済み観測</dt><dd>${persistence.skippedCheckpoints || 0}件</dd></div>
            </dl>
        </article>`;
}

function renderSleep(sleep) {
    if (!sleep) return;
    const asleep = sleep.state === "sleeping";
    const live = state.snapshot?.capabilities?.live;
    if (live) live.sleeping = asleep;
    if (liveClient) liveClient.config.sleeping = asleep;
    $("#wake-button").hidden = !asleep;
    let label = asleep ? "睡眠中 · 起床 " + sleep.wakeTime : "覚醒中 · 入眠 " + sleep.bedtime;
    if (sleep.until) {
        const time = new Date(sleep.until).toLocaleTimeString("ja-JP", {
            timeZone: sleep.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
        });
        label = "一時覚醒中 · " + time + "まで（残り" + Math.max(0, Math.ceil((sleep.until - Date.now()) / 60000)) + "分）";
    }
    $("#sleep-status").textContent = label + " · 固定時刻";
}

$("#wake-button").addEventListener("click", async (event) => {
    try { renderSleep(await postJson("/api/behavior/wake", {}, event.currentTarget)); }
    catch (error) { showToast("一時覚醒に失敗しました", error.message, true); }
});

function render(snapshot) {
    state.snapshot = snapshot;
    renderSleep(snapshot.behavior?.sleep);
    renderSystemStatus(snapshot);
    renderSensors(snapshot);
    renderCoughDetection(snapshot);
    renderDeepSort(snapshot);
    perceptionMonitors.update(snapshot.capabilities?.monitors);
    renderServices(snapshot);
    renderActivity(snapshot);
    renderEndpoints(snapshot);
    renderCognition(snapshot);
    renderLiveAvailability(snapshot);
}

let coughSaving = false;
function renderCoughDetection(snapshot) {
    const cough = snapshot.coughDetection;
    const toggle = $("#cough-enabled");
    toggle.disabled = !cough || coughSaving;
    toggle.checked = cough?.enabled === true;
    const bridge = cough?.bridge;
    $("#cough-switch-label").textContent = !cough ? "不明" : !cough.enabled ? "OFF"
        : bridge?.status === "error" ? "エラー" : bridge?.status === "running" ? "稼働中" : "起動中";
    $("#cough-status").textContent = !cough ? "状態を取得しています"
        : !cough.enabled ? "停止中 · マイクを使用しません"
        : bridge?.status === "error" ? `検出プロセスのエラー: ${bridge.error || "起動を確認してください"}`
        : bridge?.status === "running" ? "起動完了 · マイク入力と初回の推論を確認しました"
        : bridge?.status === "starting" ? "起動中 · モデルを読み込み、初回の音声推論を待っています"
        : cough?.managedProcess ? "咳検出を起動しています"
        : "外部の咳検出プロセスを待っています";
    $("#cough-last-detected").textContent = cough?.lastDetectedAt
        ? `最終検出 ${formatRelative(cough.lastDetectedAt)} · 今回の起動で ${cough.acceptedCount} 件`
        : "検出記録はありません";
}

function bindCoughDetection() {
    $("#cough-enabled").addEventListener("change", async (event) => {
        const enabled = event.target.checked;
        coughSaving = true;
        const previous = state.snapshot.coughDetection;
        $("#cough-switch-label").textContent = enabled ? "起動中" : "停止中";
        event.target.disabled = true;
        try {
            const response = await fetch(state.snapshot.capabilities.coughDetectionEndpoint, { method: "POST",
                headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            if (state.snapshot.coughDetection === previous) state.snapshot.coughDetection = result;
            showToast(enabled ? "咳検出をONにしました" : "咳検出をOFFにしました",
                enabled ? "咳検出を開始します" : "咳検出を停止します");
        } catch (error) {
            showToast("咳検出の切り替えに失敗しました", error.message, true);
        } finally {
            coughSaving = false;
            renderCoughDetection(state.snapshot);
        }
    });
}

let deepSortSaving = false;
const localConsole = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
const deepSortStatusLabels = {
    stopped: "停止中",
    starting: "DeepSORT を起動しています",
    running: "起動中 · カメラの初回フレーム処理を待っています",
    stopping: "DeepSORT を停止しています",
};

function renderDeepSort(snapshot) {
    const deepSort = snapshot.deepSort;
    const toggle = $("#deepsort-enabled");
    toggle.disabled = !deepSort || deepSortSaving || !localConsole;
    toggle.checked = deepSort?.enabled === true;
    $("#deepsort-switch-label").textContent = !deepSort ? "不明" : deepSort.error ? "エラー"
        : !deepSort.enabled ? "OFF" : deepSort.ready ? "稼働中" : "起動中";
    $("#deepsort-status").textContent = !localConsole ? "起動・停止はカーネルと同じPCのコンソールで行ってください"
        : deepSort?.ready ? "起動完了 · カメラの初回フレーム処理を確認しました"
        : deepSort?.error ?? deepSortStatusLabels[deepSort?.status] ?? "状態を取得しています";
}

function bindDeepSort() {
    const toggle = $("#deepsort-enabled");
    toggle.addEventListener("change", async () => {
        const previous = state.snapshot.deepSort;
        deepSortSaving = true;
        $("#deepsort-switch-label").textContent = toggle.checked ? "起動中" : "停止中";
        toggle.disabled = true;
        try {
            const response = await fetch(state.snapshot.capabilities.deepSortEndpoint, { method: "POST",
                headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: toggle.checked }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            if (state.snapshot.deepSort === previous) state.snapshot.deepSort = result;
        } catch (error) {
            showToast("DeepSORT の切り替えに失敗しました", error.message, true);
        } finally {
            deepSortSaving = false;
            renderDeepSort(state.snapshot);
        }
    });
}

async function fetchSnapshot({ quiet = false } = {}) {
    const button = $("#refresh-button");
    if (!quiet) button.setAttribute("aria-busy", "true");
    try {
        const response = await fetch("/api/dashboard/status", { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        render(await response.json());
    } catch (error) {
        if (!quiet) showToast("更新できませんでした", error.message, true);
    } finally {
        if (!quiet) button.removeAttribute("aria-busy");
    }
}

function connectEventStream() {
    const stream = new EventSource("/api/dashboard/events");
    const streamLabel = $("#stream-status");
    const liveDot = $(".live-dot");

    stream.addEventListener("open", () => {
        state.streamConnected = true;
        streamLabel.textContent = "接続済み";
        liveDot.className = "live-dot online";
    });
    stream.addEventListener("snapshot", (event) => render(JSON.parse(event.data)));
    stream.addEventListener("sleep", (event) => renderSleep(JSON.parse(event.data)));
    stream.addEventListener("activity", (event) => {
        if (!state.snapshot) return;
        state.snapshot.activity.unshift(JSON.parse(event.data));
        state.snapshot.activity = state.snapshot.activity.slice(0, 60);
        renderActivity(state.snapshot);
    });
    stream.addEventListener("service", (event) => {
        if (!state.snapshot) return;
        const service = JSON.parse(event.data);
        const index = state.snapshot.services.findIndex((item) => item.id === service.id);
        if (index >= 0) state.snapshot.services[index] = service;
        state.snapshot.generatedAt = new Date().toISOString();
        renderSystemStatus(state.snapshot);
        renderServices(state.snapshot);
    });
    stream.addEventListener("behavior", (event) => {
        if (!state.snapshot) return;
        state.snapshot.behavior = JSON.parse(event.data);
        renderCognition(state.snapshot);
    });
    stream.addEventListener("sensors", (event) => {
        if (!state.snapshot) return;
        state.snapshot.sensors = JSON.parse(event.data);
        renderSensors(state.snapshot);
    });
    stream.addEventListener("cough_detection", (event) => {
        if (!state.snapshot) return;
        const next = JSON.parse(event.data);
        if (liveClient?.active && next.acceptedCount > (state.snapshot.coughDetection?.acceptedCount ?? next.acceptedCount)) {
            const transcript = $("#live-transcript");
            transcript.dataset.role = "sensor";
            transcript.textContent = (transcript.textContent + "\nBEATs: あなたの咳を検出\n").slice(-6000);
            transcript.scrollTop = transcript.scrollHeight;
        }
        state.snapshot.coughDetection = next;
        renderCoughDetection(state.snapshot);
    });
    stream.addEventListener("deepsort", (event) => {
        if (!state.snapshot) return;
        state.snapshot.deepSort = JSON.parse(event.data);
        renderDeepSort(state.snapshot);
    });
    stream.onerror = () => {
        state.streamConnected = false;
        streamLabel.textContent = "再接続中";
        liveDot.className = "live-dot offline";
    };
}

async function postJson(url, payload, button) {
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "送信中…";
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
        return body;
    } finally {
        button.disabled = false;
        button.textContent = originalText;
    }
}

function showToast(title, message, isError = false) {
    const toast = document.createElement("div");
    toast.className = `toast${isError ? " error" : ""}`;
    toast.innerHTML = `<span aria-hidden="true">${isError ? "!" : "✓"}</span><div><strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span></div>`;
    $("#toast-region").append(toast);
    setTimeout(() => toast.remove(), 3800);
}

function renderLiveAvailability(snapshot) {
    const live = snapshot.capabilities?.live;
    $("#live-controls").hidden = !live?.enabled;
    if (!live?.enabled) return;
    if (liveClient) Object.assign(liveClient.config, live);
    $("#live-start").disabled = !live.ready || Boolean(liveClient?.active || liveClient?.starting || liveClient?.closing || liveClient?.owner);
    if (!live.ready) $("#live-status").textContent = `サーバーに ${live.keyName ?? "OPENAI_API_KEY"} を設定してください`;
}

function bindLive() {
    const options = {
        config: { iceTimeoutMs: state.snapshot?.capabilities?.live?.iceTimeoutMs ?? 10000 },
        onSilenceWarning: ({ silentSeconds, soundPlayed }) => {
            const message = `${silentSeconds}秒間音声がありません。Live は接続中です。使い終わったら「会話終了」を押してください。`;
            showToast("Live の切断し忘れ確認", message, true);
            $("#live-status").textContent = message;
            console.warn("[Live silence]", message, { soundPlayed });
            if (!soundPlayed && !liveClient?.config.sleeping) {
                $("#live-audio-resume").hidden = false;
                $("#live-status").textContent += " 警告音を有効にするには「音声再生を許可」を押してください。";
            }
        },
        onStatus: (status, message) => {
            $("#live-status").textContent = message;
            $("#live-start").disabled = ["connecting", "active", "closing", "playback_blocked", "warning"].includes(status);
            $("#live-stop").disabled = status === "idle";
            $("#live-audio-resume").hidden = status !== "playback_blocked";
        },
        onTranscript: (role, delta) => {
            const transcript = $("#live-transcript");
            const prefix = transcript.dataset.role === role ? "" : `\n${role === "user" ? "あなた" : "ことね"}: `;
            transcript.dataset.role = role;
            transcript.textContent = (transcript.textContent + prefix + delta).slice(-6000);
            transcript.scrollTop = transcript.scrollHeight;
        },
    };
    $("#live-start").addEventListener("click", () => {
        const live = state.snapshot?.capabilities?.live;
        if (!live?.ready) return;
        const Client = live.provider === "elevenlabs" ? ElevenBrowserClient : LiveBrowserClient;
        if (!(liveClient instanceof Client)) {
            if (liveClient?.active || liveClient?.starting || liveClient?.owner) return;
            liveClient = new Client({ ...options, config: { ...live } });
        }
        liveClient.start().catch((error) => showToast("会話を開始できません", error.message, true));
    });
    $("#live-stop").addEventListener("click", () => liveClient?.stop());
    $("#live-audio-resume").addEventListener("click", () => liveClient?.resumeAudio());
    window.addEventListener("pagehide", () => liveClient?.pageHide());
}

function bindForms() {
    $("#message-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const text = $("#message-input").value.trim();
        if (!text) return showToast("入力が必要です", "メッセージを入力してください", true);
        try {
            const response = await postJson("/user_input", { text }, event.submitter || $('#message-form button[type="submit"]'));
            $("#message-input").value = "";
            showToast("処理が完了しました", response?.result || "Responses が依頼を処理しました");
        } catch (error) {
            showToast("送信に失敗しました", error.message, true);
        }
    });
    $("#message-input").addEventListener("keydown", (event) => {
        if (event.ctrlKey && event.key === "Enter") $("#message-form").requestSubmit();
    });

    const colorInput = $("#led-color");
    const hexInput = $("#led-hex");
    colorInput.addEventListener("input", () => { hexInput.value = colorInput.value.toUpperCase(); });
    hexInput.addEventListener("input", () => {
        if (/^#[0-9a-f]{6}$/i.test(hexInput.value)) colorInput.value = hexInput.value;
    });
    $$("[data-color]").forEach((button) => button.addEventListener("click", () => {
        colorInput.value = button.dataset.color;
        hexInput.value = button.dataset.color;
    }));
    $("#led-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const color = hexInput.value.toUpperCase();
        if (!/^#[0-9A-F]{6}$/.test(color)) return showToast("カラーを確認してください", "#RRGGBB形式で入力してください", true);
        try {
            await postJson("/api/dashboard/actions", { type: "led_change", params: { color } }, event.submitter);
            showToast("LEDを更新しました", color);
        } catch (error) {
            showToast("LED操作に失敗しました", error.message, true);
        }
    });

    const speed = $("#tear-speed");
    const duration = $("#tear-duration");
    speed.addEventListener("input", () => { $("#speed-value").textContent = speed.value; });
    duration.addEventListener("input", () => { $("#duration-value").textContent = duration.value; });
    $("#tear-form").addEventListener("submit", async (event) => {
        event.preventDefault();
        const params = { speed: Number(speed.value), duration: Number(duration.value) };
        try {
            await postJson("/api/dashboard/actions", { type: "tear", params }, event.submitter);
            showToast("涙機構を実行しました", `速度 ${params.speed} / 時間 ${params.duration}`);
        } catch (error) {
            showToast("機構操作に失敗しました", error.message, true);
        }
    });
}

function bindNavigation() {
    const links = $$(".nav-link");
    const sections = links.map((link) => $(link.getAttribute("href")));
    const nav = $(".navigation");
    function updateCurrentSection() {
        const top = Math.max(0, nav.getBoundingClientRect().bottom) + 48;
        const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
        const index = atEnd ? links.length - 1 : sections.findLastIndex((section) => section.getBoundingClientRect().top <= top);
        const current = links[Math.max(0, index)];
        if (current.hasAttribute("aria-current")) return;
        links.forEach((link) => link.removeAttribute("aria-current"));
        current.setAttribute("aria-current", "location");
    }
    window.addEventListener("scroll", updateCurrentSection, { passive: true });
    new ResizeObserver(updateCurrentSection).observe($("main"));

    $$(".filter").forEach((button) => button.addEventListener("click", () => {
        $$(".filter").forEach((item) => item.setAttribute("aria-pressed", String(item === button)));
        state.filter = button.dataset.filter;
        if (state.snapshot) renderActivity(state.snapshot);
    }));

    $("#json-toggle").addEventListener("change", (event) => {
        $$(".json-details").forEach((details) => { details.open = event.target.checked; });
    });
    $("#refresh-button").addEventListener("click", () => fetchSnapshot());
}

function updateClock() {
    const now = new Date();
    $("#clock-time").textContent = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(now);
    $("#clock-date").textContent = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    if (state.snapshot) {
        state.snapshot.kernel.uptimeSeconds = Math.floor((Date.now() - new Date(state.snapshot.kernel.startedAt).getTime()) / 1000);
        $("#uptime").textContent = formatUptime(state.snapshot.kernel.uptimeSeconds);
        $$(".activity-time").forEach((node) => { node.textContent = formatRelative(node.dateTime); });
    }
}

async function listLongTermMemory({ status = "accepted" } = {}) {
    const query = status === "all" ? "" : `?status=${encodeURIComponent(status)}`;
    const response = await fetch((state.snapshot?.capabilities?.memoryEndpoint ?? "/api/memory/proposals") + query,
        { cache: "no-store" });
    if (!response.ok) throw new Error(`Memory HTTP ${response.status}`);
    return (await response.json()).records.filter((record) => record.retention === "long");
}

async function refreshMemory() {
    const target = $("#memory-records");
    try {
        const records = await listLongTermMemory({ status: $("#memory-status").value });
        target.replaceChildren();
        if (!records.length) { target.textContent = "該当する長期記憶はありません。採用待ちは表示を切り替えて確認できます。"; return; }
        for (const record of records) {
            const item = document.createElement("div");
            item.className = "memory-record";
            const body = document.createElement("p");
            body.textContent = record.content;
            const metadata = document.createElement("small");
            metadata.textContent = `${record.status} / ${record.kind} / ${record.subject} / ${record.created_at} / ${record.id}`;
            item.append(body, metadata);
            target.append(item);
        }
    } catch (error) { target.textContent = `記憶を取得できません: ${error.message}`; }
}

window.alice = {
    memory: async (options) => { const records = await listLongTermMemory(options); console.table(records); return records; },
    liveDiagnostics: () => liveClient?.diagnostics(),
};
$("#memory-refresh").addEventListener("click", refreshMemory);
$("#memory-status").addEventListener("change", refreshMemory);
refreshMemory();
setInterval(refreshMemory, 15000);

bindLive();
bindCoughDetection();
bindDeepSort();
bindForms();
bindNavigation();
updateClock();
setInterval(updateClock, 1000);
fetchSnapshot();
connectEventStream();
setInterval(() => fetchSnapshot({ quiet: true }), 10000);
