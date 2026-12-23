import { setTimeout as delay } from "node:timers/promises";

const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const norm = v => Math.hypot(...v);
const rms = values => Math.sqrt(values.reduce((sum, x) => sum + x*x, 0) / values.length);

// Require two reversals along one axis, ignoring noise around zero.
function oscillates(samples) {
    return [0,1,2].some(axis => {
        let sign = 0, changes = 0;
        for (const { a } of samples) {
            if (Math.abs(a[axis]) < 1) continue;
            const next = Math.sign(a[axis]);
            if (sign && sign !== next) changes++;
            sign = next;
        }
        return changes >= 2;
    });
}

export class Imu {
    constructor({ upright, confirmed, shakeRms, impactG, recoveryHalfLife, quietMedian = 0.35 }) {
        if (!vector(upright) || !norm(upright)) throw Error("Invalid IMU upright vector");
        this.axis = upright.map(x => x / norm(upright));
        Object.assign(this, { confirmed, shakeRms, impactG, recoveryHalfLife, quietMedian });
        this.load = 0;
        this.reset();
    }

    reset() {
        this.samples = [];
        this.previous = null;
        this.posture = this.motion = "unknown";
        this.timers = new Map();
        this.lastKey = null;
        this.high = false;
        this.lastImpact = -Infinity;
    }

    update(p, now = Date.now()) {
        if (p.type === "heartbeat") return;
        const { gravity_m_s2:g, linear_acceleration_m_s2:a, gyro_rad_s:w, acceleration_m_s2:raw } = p.motion ?? {};
        const t = p.monotonic_s;
        const time = p.unix_s * 1000;
        if (p.type !== "pose" || !Number.isFinite(t) || !Number.isFinite(p.unix_s)
            || Math.abs(now-time) > 1000 || !Number.isSafeInteger(p.seq)
            || typeof p.boot_id !== "string" || ![g,a,w,raw].every(vector)
            || norm(g) < 8 || norm(g) > 12) return;
        const prev = this.previous;
        if (prev?.boot_id === p.boot_id && (p.seq <= prev.seq || t <= prev.monotonic_s)) return;
        if (prev && (prev.boot_id !== p.boot_id || t-prev.monotonic_s > 0.1 || p.seq !== prev.seq+1)) this.reset();
        const dt = this.previous ? t-this.previous.monotonic_s : 0;
        this.previous = p;
        const held = (name, active, seconds) => {
            if (!active) this.timers.delete(name);
            else if (!this.timers.has(name)) this.timers.set(name,t);
            return active && t-this.timers.get(name) >= seconds;
        };
        const dot = g.reduce((s,x,i) => s+x*this.axis[i],0)/norm(g);
        const tilt = Math.acos(Math.max(-1,Math.min(1,dot)))*180/Math.PI;
        const inverted = held("inverted", tilt >= (this.posture === "inverted" ? 145 : 150), 1);
        const severe = held("severe", tilt >= (["severe","inverted"].includes(this.posture) ? 60 : 65), 1);
        const tilted = held("tilted", tilt >= 25, 0.5);
        const upright = held("upright", tilt <= 15 || (this.posture === "unknown" && tilt < 25), 0.5);
        if (inverted) this.posture = "inverted";
        else if (severe) this.posture = "severe";
        else if (tilted) this.posture = "tilted";
        else if (upright) this.posture = "upright";

        // At rest, acceleration minus gravity should agree with the fused
        // linear vector. Ignore inconsistent samples only for quiet detection.
        const residual = norm(raw.map((x,i) => x-g[i]-a[i]));
        this.samples.push({ t,a, speed:norm(w), consistent:residual < 0.4 });
        while (this.samples[1]?.t <= t-0.5) this.samples.shift();
        const acceleration = rms(this.samples.map(s => norm(s.a)));
        const speed = rms(this.samples.map(s => s.speed));
        const full = t-this.samples[0].t >= 0.5 && this.samples.length >= 11;
        const consistent = this.samples.filter(s => s.consistent).map(s => norm(s.a)).sort((x,y) => x-y);
        const enough = full && consistent.length >= Math.max(5, this.samples.length * 0.15);
        const quiet = held("quiet", enough
            && consistent[Math.floor(consistent.length / 2)] < this.quietMedian && speed < 0.1
            && acceleration < this.shakeRms, 1);
        const shaking = full && acceleration >= this.shakeRms && oscillates(this.samples);
        this.motion = !full ? "unknown" : shaking ? "shaking" : quiet ? "quiet" : "moving";
        const high = norm(raw) >= this.impactG*9.80665;
        const impact = high && !this.high && t-this.lastImpact > 0.5;
        this.high = high;
        if (impact) this.lastImpact = t;
        const recovering = held("recover", quiet && (this.posture === "upright" || !this.confirmed) && !high && full, 2);
        if (recovering) this.load *= 2 ** (-dt/this.recoveryHalfLife);
        this.load = Math.min(1,this.load+(impact ? 0.3 : 0)+(shaking ? dt*0.15 : 0));
        const posture = this.confirmed ? this.posture : "unknown";
        const need = shaking ? 1 : !full ? "unknown" : ({ upright:0, tilted:0.5, severe:0.9, inverted:1 })[posture] ?? "unknown";
        const key = [posture,this.motion,need >= 0.75,this.load >= 0.75].join("/");
        const transition = key !== this.lastKey || impact;
        if (!transition && t-this.sent < 0.25) return;
        this.sent = t;
        this.lastKey = key;
        const checkpoint = transition || !this.saved || t-this.saved >= 60;
        if (checkpoint) this.saved = t;
        const calibration = p.diagnostics?.error ? null : p.diagnostics?.calibration;
        const level = value => Number.isInteger(value) && value >= 0 && value <= 3 ? value : null;
        return { checkpoint, input:{ type:"sensor.imu_sample", source:"bno055",
            observed_at:new Date(time).toISOString(), payload:{ posture, motion:this.motion,
                tilt_deg:Math.round(tilt), gravity:g, confirmed:this.confirmed, hz:p.sample_hz,
                linear_acceleration:a, angular_velocity:w,
                calibration:{ accel:level(calibration?.accel), gyro:level(calibration?.gyro) },
                consistent_ratio:full ? consistent.length / this.samples.length : null,
                consistent_rms:enough ? rms(consistent) : null,
                acceleration_rms:acceleration, angular_rms:speed, impact, peak_g:norm(raw)/9.80665,
                need, load:Number(this.load.toFixed(3)), recovering, seq:p.seq, boot_id:p.boot_id } } };
    }
}

// Anchor the Pi's monotonic clock to local elapsed time, independently of NTP.
// Charge the entire status round trip to the sample age (conservative bound).
export function imuClock({ status, age_s, latest }, started, ended) {
    if (status !== "ok" || !Number.isFinite(age_s) || age_s < 0 || age_s > 1
        || !Number.isFinite(latest?.monotonic_s) || !latest.boot_id || ended-started > 500) {
        throw Error("No fresh IMU clock reference");
    }
    return (packet, elapsed) => {
        if (packet.boot_id !== latest.boot_id) throw Error("IMU restarted");
        const age = elapsed-started + 1000*(age_s + latest.monotonic_s-packet.monotonic_s);
        if (!Number.isFinite(age) || age < -(ended-started+50)) throw Error("Invalid IMU clock");
        return Math.max(0, age);
    };
}

export async function streamImu(url, config, signal, publish, status) {
    const imu = new Imu(config);
    while (!signal.aborted) {
        const connection = new AbortController();
        const timeout = () => connection.abort();
        let timer = setTimeout(timeout,5000);
        try {
            const options = { signal:AbortSignal.any([signal,connection.signal]), redirect:"error", cache:"no-store" };
            const started = performance.now();
            const reference = await fetch(new URL("api/status",url), options);
            if (!reference.ok) throw Error("IMU status unavailable");
            const ageOf = imuClock(await reference.json(), started, performance.now());
            const response = await fetch(new URL("api/stream",url), options);
            if (!response.ok) throw Error("HTTP " + response.status);
            imu.reset();
            let buffer = "";
            for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
                buffer += chunk;
                let end;
                while ((end = buffer.indexOf("\n")) >= 0) {
                    const line = buffer.slice(0,end);
                    buffer = buffer.slice(end+1);
                    if (!line.trim()) continue;
                    const packet = JSON.parse(line);
                    if (packet.type === "error") throw Error("HAL error");
                    if (packet.type !== "pose" || !Number.isFinite(packet.unix_s)) continue;
                    const age = ageOf(packet, performance.now());
                    if (age > 1000) continue;
                    const now = Date.now();
                    const event = imu.update({ ...packet, unix_s:(now-age)/1000 }, now);
                    if (!event) continue;
                    event.input.payload.hal_unix_s = packet.unix_s;
                    clearTimeout(timer);
                    timer = setTimeout(timeout,2000);
                    await publish(event);
                    status("online");
                }
                if (buffer.length > 65536) throw Error("Oversized IMU packet");
            }
        } catch {
            if (!signal.aborted) status("offline");
        } finally {
            clearTimeout(timer);
            connection.abort();
        }
        if (!signal.aborted) await delay(2000,null,{signal}).catch(() => {});
    }
}
