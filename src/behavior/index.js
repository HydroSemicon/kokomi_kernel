import { createObservation } from "./observation.js";
import { StateStore } from "./state-store.js";
import { WorldModel } from "./world-model.js";
import { SpontaneousBehaviorEngine } from "./spontaneous-behavior.js";
import { ContextComposer } from "./context-composer.js";
import { DriveSystem, PRESENT_SOCIAL_FACTOR } from "./drive-system.js";

export class BehaviorArchitecture {
    constructor({ config = {}, clock = () => Date.now() } = {}) {
        this.clock = clock;
        const isoClock = () => new Date(clock()).toISOString();
        this.stateStore = new StateStore({ clock, freshness: config.freshness });
        this.worldModel = new WorldModel({ thresholds: config.thresholds });
        this.driveSystem = new DriveSystem({ clock, config: config.drives });
        this.behaviorEngine = new SpontaneousBehaviorEngine({
            clock,
            cooldowns: config.cooldowns,
            proposalTtlMs: config.proposal_ttl_ms,
        });
        this.contextComposer = new ContextComposer({ protocolVersion: "1.2" });
        this.isoClock = isoClock;
        this.pendingProposals = [];
        this.proposalLeases = new Map();
    }

    observe(input, { generateProposals = true } = {}) {
        const observation = createObservation(input, { now: this.isoClock });
        const state = this.stateStore.apply(observation);
        const world = this.worldModel.derive(state);
        this.driveSystem.observe({ observation, state, world });
        const drives = this.driveSystem.snapshot({ state, world });
        const candidates = generateProposals
            ? this.behaviorEngine.evaluate({ observation, state, world, drives })
            : [];
        const proposals = this.#enqueue(candidates);
        return { observation, state, world, drives, proposals };
    }

    snapshot() {
        const state = this.stateStore.snapshot();
        const world = this.worldModel.derive(state);
        return {
            state,
            world,
            drives: this.driveSystem.snapshot({ state, world }),
            pending_proposals: this.peekPendingProposals(),
        };
    }

    composeContext(trigger, {
        memories = [],
        social = {},
        actionGate = {},
        consumeProposals = true,
        leaseProposals = false,
        minimumProposalPriority = 0,
    } = {}) {
        const state = this.stateStore.snapshot();
        const world = this.worldModel.derive(state);
        const proposals = leaseProposals
            ? this.#leasePendingProposals(trigger.id, { minimumPriority: minimumProposalPriority })
            : consumeProposals
                ? this.takePendingProposals({ minimumPriority: minimumProposalPriority })
                : this.peekPendingProposals().filter((proposal) => proposal.priority >= minimumProposalPriority);
        return this.contextComposer.compose({
            trigger,
            state,
            world,
            behaviorProposals: proposals,
            memories,
            social,
            drives: this.driveSystem.snapshot({ state, world }),
            actionGate,
        });
    }

    evaluatePeriodic({ periodic, social }) {
        const { state, world, drives } = this.snapshot();
        return this.#enqueue(this.behaviorEngine.evaluate({
            observation: { type: "timer" }, state, world, drives, periodic, social,
        }));
    }

    #enqueue(candidates) {
        this.#removeExpiredProposals();
        const busy = new Set([...this.pendingProposals, ...Array.from(this.proposalLeases.values()).flat()]
            .map(p => p.cooldown_key));
        const fresh = candidates.filter(p => !busy.has(p.cooldown_key));
        this.pendingProposals.push(...fresh);
        return fresh;
    }

    clearProposals() {
        this.pendingProposals = [];
        this.proposalLeases.clear();
    }

    peekPendingProposals() {
        this.#removeExpiredProposals();
        return this.pendingProposals.map((proposal) => ({ ...proposal }));
    }

    takePendingProposals({ minimumPriority = 0, limit = 10 } = {}) {
        this.#removeExpiredProposals();
        const selected = this.pendingProposals
            .filter((proposal) => proposal.priority >= minimumPriority)
            .sort((a, b) => b.priority - a.priority)
            .slice(0, limit);
        const selectedIds = new Set(selected.map((proposal) => proposal.id));
        this.pendingProposals = this.pendingProposals.filter((proposal) => !selectedIds.has(proposal.id));
        return selected;
    }

    acknowledgeProposalLease(turnId, decision = "spoken") {
        const proposals = this.proposalLeases.get(turnId);
        if (proposals && decision !== "cancelled") this.behaviorEngine.complete(proposals, decision);
        return this.proposalLeases.delete(turnId);
    }

    releaseProposalLease(turnId) {
        const proposals = this.proposalLeases.get(turnId) ?? [];
        this.proposalLeases.delete(turnId);
        const nowMs = this.clock();
        this.pendingProposals.push(...proposals.filter((proposal) => Date.parse(proposal.expires_at) >= nowMs));
        return proposals.length;
    }

    #leasePendingProposals(turnId, { minimumPriority = 0, limit = 10 } = {}) {
        const proposals = this.takePendingProposals({ minimumPriority, limit });
        if (proposals.length > 0) this.proposalLeases.set(turnId, proposals);
        return proposals;
    }

    isCurrentProposal(proposal, snapshot) {
        if (Date.parse(proposal.expires_at) <= this.clock()) return false;
        const { world, state, drives } = snapshot;
        switch (proposal.kind) {
        case "social.greet_arrival":
            return state.perception.visible_people.some(p => p.track_id === String(proposal.context.track_id));
        case "social.respond_to_touch":
            return state.interaction.being_petted.body_parts.includes(proposal.context.body_part);
        case "environment.mention_temperature":
            return world.environment.thermal_condition.value === proposal.context.thermal_condition;
        case "environment.consider_lighting":
            return world.environment.lighting_condition.value === "dark";
        case "homeostasis.consider_regulation": {
            const name = proposal.context.drive.name;
            if (proposal.cooldown_key === "social_contact" || proposal.reason === "sustained_social_contact_need") {
                return world.room.is_occupied.value === true && drives.needs.social_contact >= 0.75 * PRESENT_SOCIAL_FACTOR;
            }
            return (drives.needs[name] ?? drives.external[name]?.level) >= 0.75;
        }
        case "body.consider_stability":
            if (!world.body) return false;
            if (proposal.reason === "impact_candidate") return true;
            if (proposal.reason === "imu_shake") return world.body.motion === "shaking";
            if (proposal.reason === "imu_tilt") return ["severe", "inverted"].includes(world.body.posture);
            return world.body.load === "high" && world.body.stability !== "high";
        default: return true;
        }
    }

    #removeExpiredProposals() {
        if (!this.pendingProposals.length) return;
        const state = this.stateStore.snapshot();
        const world = this.worldModel.derive(state);
        const drives = this.driveSystem.snapshot({ state, world });
        this.pendingProposals = this.pendingProposals.filter(p => this.isCurrentProposal(p, {state, world, drives}));
    }
}

export { createObservation, StateStore, WorldModel, SpontaneousBehaviorEngine, ContextComposer, DriveSystem };
