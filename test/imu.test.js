import test from "node:test";
import assert from "node:assert/strict";
import { Imu, imuClock } from "../src/perception/imu.js";

test("IMU clock preserves buffered age and rejects a different sampler", () => {
    const clock = imuClock({ status:"ok", age_s:0.02, latest:{boot_id:"a", monotonic_s:50} }, 100, 110);
    const packet = {boot_id:"a", monotonic_s:50.1};
    assert.ok(Math.abs(clock(packet, 220)-40) < 0.01);
    assert.ok(clock(packet, 1300) > 1000);
    assert.throws(() => clock({...packet,boot_id:"b"}, 220));
    assert.throws(() => clock({...packet,monotonic_s:55}, 220));
});
import { BehaviorArchitecture } from "../src/behavior/index.js";
import { LiveKernelBridge } from "../src/live/kernel-bridge.js";
import fs from "node:fs";

const config = JSON.parse(fs.readFileSync(new URL("../config.json",import.meta.url))).imu;
function setup(confirmed = true) {
    let now = 0;
    const imu = new Imu({ ...config, confirmed });
    const kernel = new BehaviorArchitecture({clock:()=>now});
    function run(n, gravity = [0,0,9.81], shake = false, impact = false) {
        for (let i=0;i<n;i++) {
            now += 20;
            const packet = {type:"pose", boot_id:"test", seq:now/20, monotonic_s:now/1000, unix_s:now/1000,
                quaternion_rel_wxyz:[1,0,0,0], motion:{ gravity_m_s2:gravity, gyro_rad_s:[0,0,0],
                    linear_acceleration_m_s2:[shake ? 4*Math.sin(now/40) : 0,0,0],
                    acceleration_m_s2:[0,0,impact ? 30 : 9.81] }};
            const event = imu.update(packet,now);
            if (event) kernel.observe(event.input);
        }
        return kernel.snapshot();
    }
    return {run, expire:()=>{ now+=1100; return kernel.snapshot(); }};
}

test("brief shaking cannot consume the tilt cooldown, including while leased", () => {
    let now = 1000;
    const kernel = new BehaviorArchitecture({clock:()=>now});
    const sample = (posture, motion, load = 0) => kernel.observe({
        type:"sensor.imu_sample", source:"test", payload:{posture,motion,load,
            need:motion === "shaking" ? 1 : posture === "severe" ? 0.9 : 0},
    });
    const lease = id => kernel.composeContext({id, type:"system.spontaneous_tick",payload:{}}, {leaseProposals:true});
    sample("upright","shaking");
    assert.equal(lease("shake").behavior_proposals[0].reason,"imu_shake");
    now += 410;
    sample("upright","moving");
    assert.equal(sample("severe","moving").proposals[0].reason,"imu_tilt");
    kernel.releaseProposalLease("shake");
    assert.equal(lease("tilt").behavior_proposals.length,1);
    assert.equal(sample("severe","moving").proposals.length,0);
    kernel.acknowledgeProposalLease("tilt","silent");
    now += 9999;
    assert.equal(sample("severe","moving").proposals.length,0);
    now++;
    assert.equal(sample("severe","moving").proposals.length,1);
    lease("again");
    kernel.acknowledgeProposalLease("again","spoken");
    now += 15000;
    assert.equal(sample("severe","moving").proposals.length,0);
    assert.equal(sample("upright","quiet",0.9).proposals.length,0);
    assert.equal(kernel.evaluatePeriodic({social:true}).length,0);
    assert.equal(kernel.evaluatePeriodic({periodic:true})[0].reason,"imu_load");
    assert.equal(sample("upright","quiet",0.2).proposals.length,0);
    assert.equal(kernel.peekPendingProposals().length,0);
});

test("sideways torso prompts once despite viewer zero, then expires",()=>{
    const {run,expire} = setup();
    const s = run(100,[9.81,0,0]);
    assert.equal(s.world.body.posture,"severe");
    assert.equal(s.drives.needs.physical_stability_need,0.9);
    assert.equal(s.pending_proposals.length,1);
    assert.equal(s.pending_proposals[0].context.subject,"self");
    assert.equal(s.pending_proposals[0].context.physical_stability_need,"high");
    assert.equal(s.pending_proposals[0].context.posture,"severely_tilted");
    assert.equal(expire().world.body,null);
    assert.equal(expire().pending_proposals.length,0);
    assert.equal(run(10).world.body.posture,"unknown");
    assert.equal(setup(false).run(100,[9.81,0,0]).world.body.posture,"unknown");
});

test("oscillation accumulates load, stillness restores stability before load decays",()=>{
    const {run} = setup();
    const s = run(350,undefined,true);
    assert.equal(s.world.body.motion,"shaking");
    assert.ok(s.drives.needs.motion_load > 0.75);
    const still = run(120);
    assert.equal(still.drives.needs.physical_stability_need,0);
    assert.ok(still.drives.needs.motion_load > 0.75);
    assert.ok(run(1600).drives.needs.motion_load < 0.55);
});

test("quiet detection tolerates intermittent linear spikes but requires corroborating acceleration", () => {
    for (const consistent of [true, false]) {
        const imu = new Imu(config);
        let last;
        for (let i=1; i<=200; i++) {
            const event = imu.update({type:"pose", boot_id:"a", seq:i, monotonic_s:i/100, unix_s:i/100,
                motion:{gravity_m_s2:[0,0,9.81], acceleration_m_s2:[0,0,9.46], gyro_rad_s:[0,0,0],
                    linear_acceleration_m_s2:[consistent && i%2 ? 0 : 1.28,0,-0.35]}}, i*10);
            if (event) last = event.input.payload;
        }
        assert.equal(imu.motion, consistent ? "quiet" : "moving");
        assert.ok(last.acceleration_rms > 0.9);
        assert.ok(Math.abs(last.consistent_ratio - (consistent ? 0.5 : 0)) < 0.02);
        if (consistent) assert.ok(Math.abs(last.consistent_rms - 0.35) < 1e-6);
        else assert.equal(last.consistent_rms, null);
    }
});

test("one high acceleration episode counts once",()=>{
    assert.equal(setup().run(100,undefined,false,true).drives.needs.motion_load,0.3);
});

test("silent or invalidated spontaneous responses never produce speech or actions",async()=>{
    let allowed = true;
    const bridge = new LiveKernelBridge({live:{requestRemark:assert.fail}, executeAction:assert.fail,
        runBackend:async()=>({turn_id:"one",result:null})});
    const context = { turn_id:"one" };
    assert.equal(await bridge.submitSpontaneous(context,()=>allowed),null);
    bridge.runBackend = async()=>{ allowed=false; return {turn_id:"one",result:"test"}; };
    assert.equal(await bridge.submitSpontaneous(context,()=>allowed),null);
});
