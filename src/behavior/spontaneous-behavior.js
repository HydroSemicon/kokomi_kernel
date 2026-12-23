import { describeBody } from "./context-composer.js";
import { PRESENT_SOCIAL_FACTOR } from "./drive-system.js";
import { randomUUID } from "crypto";

export class SpontaneousBehaviorEngine {
    constructor({ clock = () => Date.now(), cooldowns = {}, proposalTtlMs = 30_000 } = {}) {
        this.clock = clock;
        this.proposalTtlMs = proposalTtlMs;
        this.cooldowns = {
            imu_shake_ms: cooldowns.imu_shake_ms ?? 30_000,
            imu_tilt_ms: cooldowns.imu_tilt_ms ?? 30_000,
            imu_impact_ms: cooldowns.imu_impact_ms ?? 30_000,
            imu_load_ms: cooldowns.imu_load_ms ?? 30_000,
            social_contact_ms: cooldowns.social_contact_ms ?? 300_000,
            greet_person_ms: cooldowns.greet_person_ms ?? 120_000,
            respond_to_touch_ms: cooldowns.respond_to_touch_ms ?? 10_000,
            mention_temperature_ms: cooldowns.mention_temperature_ms ?? 900_000,
            mention_darkness_ms: cooldowns.mention_darkness_ms ?? 900_000,
            homeostasis_ms: cooldowns.homeostasis_ms ?? 300_000,
        };
        this.silenceMs = cooldowns.silence_ms ?? 10_000;
        this.nextAllowed = new Map();
    }

    complete(proposals, decision) {
        const now = this.clock();
        for (const { cooldown_key: key } of proposals) {
            const duration = this.cooldowns[key + "_ms"];
            this.nextAllowed.set(key, now + (decision === "silent" ? Math.min(this.silenceMs, duration) : duration));
        }
    }

    evaluate({ observation, world, drives = {}, periodic = false, social = false }) {
        const candidates = [];
        const personPresent = world.room.is_occupied.value === true;

        if (["vision.person_recognized", "vision.person_enrolled", "vision.person_unknown"].includes(observation.type)) {
            candidates.push(this.#candidate({
                kind: "social.greet_arrival",
                priority: 80,
                cooldownKey: "greet_person",
                reason: "a_person_became_visible",
                context: { track_id: observation.payload.track_id, identity: observation.payload.identity },
            }));
        }

        if (observation.type === "touch.petting_started") {
            candidates.push(this.#candidate({
                kind: "social.respond_to_touch",
                priority: 85,
                cooldownKey: "respond_to_touch",
                reason: "petting_started",
                context: { body_part: observation.payload.body_part },
            }));
        }

        if (observation.type === "sensor.imu_sample" && world.body) {
            if (observation.payload.impact) candidates.push(this.#body(world, "impact"));
            if (world.body.motion === "shaking") candidates.push(this.#body(world, "shake"));
            if (["severe", "inverted"].includes(world.body.posture)) candidates.push(this.#body(world, "tilt"));
        }
        // In an occupied room the drive is scaled to 0..0.35. Compare to
        // 75% of that range without changing the reported need.
        if (social && personPresent && drives.needs.social_contact >= 0.75 * PRESENT_SOCIAL_FACTOR) {
            candidates.push(this.#candidate({ kind: "homeostasis.consider_regulation", priority: 76,
                cooldownKey: "social_contact", reason: "sustained_social_contact_need",
                context: { drive: { name: "social_contact", level: drives.needs.social_contact } } }));
        }
        if (!periodic) return candidates.filter(Boolean);
        if (world.body?.load === "high" && world.body.stability !== "high") {
            candidates.push(this.#body(world, "load"));
        }
        const thermal = world.environment.thermal_condition.value;
        if (personPresent && ["cold", "hot"].includes(thermal)) {
            candidates.push(this.#candidate({
                kind: "environment.mention_temperature",
                priority: thermal === "hot" ? 75 : 70,
                cooldownKey: "mention_temperature",
                reason: `room_is_${thermal}`,
                context: { thermal_condition: thermal },
            }));
        }

        if (personPresent && world.environment.lighting_condition.value === "dark") {
            candidates.push(this.#candidate({
                kind: "environment.consider_lighting",
                priority: 50,
                cooldownKey: "mention_darkness",
                reason: "room_is_dark",
                context: {},
            }));
        }

        const dominantDrive = drives.dominant?.find(d => !["physical_stability_need", "motion_load",
            "thermal_comfort", "social_contact"].includes(d.name));
        if (dominantDrive?.level >= 0.75) {
            candidates.push(this.#candidate({
                kind: "homeostasis.consider_regulation",
                priority: Math.round(50 + dominantDrive.level * 35),
                cooldownKey: "homeostasis",
                reason: `dominant_drive_${dominantDrive.name}`,
                context: { drive: dominantDrive },
            }));
        }

        return candidates.filter(Boolean);
    }

    #body(world, stimulus) {
        return this.#candidate({
            kind: "body.consider_stability", priority: stimulus === "load" ? 75 : 90,
            cooldownKey: "imu_" + stimulus, reason: stimulus === "impact" ? "impact_candidate" : "imu_" + stimulus,
            context: { ...describeBody(world.body), desired_state: "upright_and_quiet",
                available_strategy: "request_assistance_for_self", speech_required: false },
        });
    }

    #candidate({ kind, priority, cooldownKey, reason, context }) {
        const nowMs = this.clock();
        if (nowMs < (this.nextAllowed.get(cooldownKey) ?? 0)) return null;
        return {
            id: `proposal_${randomUUID()}`,
            kind,
            priority,
            created_at: new Date(nowMs).toISOString(),
            expires_at: new Date(nowMs + (cooldownKey === "imu_impact" ? Math.min(6000, this.proposalTtlMs) : this.proposalTtlMs)).toISOString(),
            cooldown_key: cooldownKey,
            reason,
            context,
            execution: "cognitive_review_required",
        };
    }
}
