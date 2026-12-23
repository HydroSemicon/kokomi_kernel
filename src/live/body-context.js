export function bodyContext(snapshot, { intoxicationSignal, quantization }) {
    const describe = (fact) => fact?.status === "known" ? fact.value : fact?.status ?? "unknown";
    const environment = snapshot.world.environment;
    const people = snapshot.state.perception.visible_people.slice(0, 5).map((person) => person.name ?? person.identity_status);
    const facts = `現在の身体観測（定性的な世界モデル）: `
        + (snapshot.world.body ? `あなた自身の機体（相手ではない）の姿勢=${snapshot.world.body.posture === "severe" ? "大きく傾いている" : snapshot.world.body.posture}; 動き=${snapshot.world.body.motion}; 安定化欲求=${snapshot.world.body.stability}; 動揺負荷=${snapshot.world.body.load}; ` : "姿勢・動揺は不明。")
        + `温熱状態=${describe(environment.thermal_condition)}; `
        + `明るさ=${describe(environment.lighting_condition)}; `
        + `在室=${describe(snapshot.world.room.is_occupied)}; `
        + `撫でられている=${describe(snapshot.state.interaction.being_petted)}; `
        + `見えている人物=${people.join("、") || "未確認"}。unknown は未取得、stale は古い情報。`;
    const level = snapshot.drives.external[intoxicationSignal]?.level;
    const band = typeof level !== "number" ? "unknown" : level < quantization.lightIntoxication ? "sober"
        : level < quantization.moderateIntoxication ? "light" : "moderate";
    const style = { unknown: "身体側の酔い状態は不明。普段どおりに話し、酔っていると推測しない。",
        sober: "現在は素面。普段の話し方に戻す。以前の酔った話し方の指示を解除する。",
        light: "現在は軽い酔い状態。少しゆっくり、語尾を柔らかく話す。",
        moderate: "現在は酔い状態が強まっている。少し甘える調子で、時々短く言い直す。聞き取れる明瞭さは保つ。" }[band];
    if (!snapshot.sleep) return { facts, style };
    const sleeping = snapshot.sleep.state === "sleeping";
    const sleepStyle = sleeping
        ? "睡眠中。呼びかけには明瞭に応じ、眠そうに、少しゆっくり穏やかに短めに話す。自然な間や相づちを使い、眠気やあくびを繰り返さない。周囲の変化への自発的な反応や新しい話題は控える。依頼は通常どおり正確に扱う。"
        : "覚醒中。眠そうな話し方の指示を解除する。";
    return { facts: facts + (sleeping ? " 睡眠中。" : " 覚醒中。"),
        style: style + " 最新の睡眠状態を話し方に反映し、切替自体は告知しない。" + sleepStyle };
}
