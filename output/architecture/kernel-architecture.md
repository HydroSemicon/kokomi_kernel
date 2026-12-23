# Kokomi Kernel アーキテクチャ

作成時のローカルmain（`b62121a`）と、姿勢モニター・運用画面の未コミット変更を含む実装を参照。設定上の既定経路を示す図であり、実機やサービスの稼働状態を表すものではない。詳細な前提と参照先は [README](README.md) を参照。図は `.mmd` から再生成する。

## 全体概要

[SVG](kernel-overview.svg) · [PNG](kernel-overview.png) · [Mermaidソース](kernel-overview.mmd)

```mermaid
flowchart TB
    accTitle: Kokomi Kernel 全体概要 — Eleven会話とResponses推論
    accDescr: 会話、身体状態、制御判断、実行、長期記憶を分離した現在の既定構成。

    U["ユーザー"]
    UI["ブラウザ・操作コンソール<br/>マイク／スピーカー／開始・終了"]
    SERVER["カーネルの会話接続管理<br/>認証・文字起こし・結果中継"]
    ELEVEN["Eleven Realtime v1 Mini<br/>通常会話・音声生成・短期文脈"]
    INPUT["環境・人物・タッチ・音<br/>内部身体信号"]
    STATE["カーネルの身体・世界モデル<br/>観測の鮮度・定性的な環境・欲求"]
    TASK["非同期要求と推論文脈の構成<br/>LiveKernelBridge / ContextComposer"]
    RESP["OpenAI Responses / gpt-6-luna<br/>制御判断・静止画解析・Web検索"]
    GATE["応答検証 → ActionGate<br/>ターン照合・現在の許可・重複制限"]
    HW["機体・外部サービス<br/>LED／涙機構／顔登録／Bluesky"]
    OUTCOME["実際の結果を確定<br/>成功・失敗・拒否・不明"]
    JOURNAL[("会話履歴・観測履歴<br/>チェックポイント")]
    MEMORY["長期記憶<br/>60秒ごとの抽出・独立検証・採用"]

    U <-->|"音声・操作"| UI
    UI <-->|"ローカルWS・公式SDK"| SERVER
    SERVER <-->|"音声・文字起こし"| ELEVEN
    ELEVEN -->|"非同期 ask_kernel"| TASK
    INPUT --> STATE -->|"状態・世界・欲求"| TASK
    STATE -->|"定性的な身体情報"| SERVER
    UI -->|"テキスト指示"| TASK
    TASK -->|"文脈JSON・必要な画像"| RESP
    RESP -->|"構造化JSON"| GATE
    GATE -->|"許可された行動"| HW --> OUTCOME
    GATE -->|"読み取り専用の所見"| SERVER
    OUTCOME -->|"確定結果"| SERVER
    OUTCOME -->|"状態へ反映"| STATE
    SERVER -->|"確定発話"| JOURNAL
    STATE -->|"観測記録"| JOURNAL
    JOURNAL --> MEMORY
    MEMORY <-->|"抽出・別リクエストで検証"| RESP
    MEMORY -->|"関連する採用済み記憶"| TASK
    MEMORY -->|"過去の参考情報"| SERVER

    classDef input fill:#edf4ff,stroke:#5073ad,color:#172c48
    classDef voice fill:#eaf8fc,stroke:#32829c,color:#163a4d
    classDef body fill:#fff3dc,stroke:#bf8b32,color:#4e371b
    classDef llm fill:#f1ebfc,stroke:#8e6bb3,color:#39294e
    classDef gate fill:#ffe9ed,stroke:#bc6778,color:#542c36
    classDef memory fill:#e8f6ed,stroke:#518e67,color:#21452d
    class U,UI,INPUT input
    class SERVER,ELEVEN voice
    class STATE,TASK body
    class RESP llm
    class GATE,HW,OUTCOME gate
    class JOURNAL,MEMORY memory
```

## カーネル内部の詳細

[SVG](kernel-detail.svg) · [PNG](kernel-detail.png) · [Mermaidソース](kernel-detail.mmd)

```mermaid
flowchart TB
    accTitle: Kokomi Kernel 実装詳細 — 作成時のmainとローカル変更
    accDescr: 観測、定性的な世界モデル、二系統の推論、応答検証、実行結果、記憶と運用表示を区分した実装図。

    subgraph INPUT["入力・外部の実装"]
        HAL["HAL：環境・照度・タッチ<br/>BME280／CDS／touchイベント"]
        VISION["Vision：DeepSORT・顔識別<br/>人物イベント／画像／顔登録"]
        SOUND["YAMNet：音分類<br/>BEATs：咳検出（任意・別プロセス）"]
        INTERNAL["内部身体信号<br/>POST /internal_state"]
        USER["ユーザー：音声／テキスト／手動操作"]
    end
    subgraph RUNTIME["ランタイム・運用画面"]
        RUN["alice.js<br/>構成・HTTPルート・タイマー・復旧"]
        DASH["dashboard/app.js<br/>開始・終了／状態／履歴／記憶一覧"]
        DISPLAY["perception-monitors / pose-monitor<br/>MJPEG・NDJSON中継・Web Worker<br/>カメラと相対姿勢の表示"]
        BOOT["control_prompt.md / config.json<br/>役割と能力・設定値"]
        ADMIN["候補決定用HTTP API<br/>memory・social/proposals の decision"]
    end
    subgraph MODEL["観測・身体状態・世界モデル — src/behavior"]
        INGEST["ingestObservation → BehaviorArchitecture.observe<br/>observation.js：型・時刻・入力検証"]
        STATE["StateStore<br/>生観測を保持／known・unknown・stale"]
        WORLD["WorldModel<br/>在室・温熱・明暗・静けさ等を導出"]
        DRIVES["DriveSystem<br/>社会的欲求・恒常性・外部身体信号"]
        PROPOSAL["SpontaneousBehaviorEngine<br/>優先度・期限付きの行動候補"]
        AUTO["自発行動の自動ディスパッチ<br/>既定：enabled=false / armed=false"]
        COMPOSE["ContextComposer<br/>cognitive_context / protocol 1.2<br/>環境数値を除いたLLM向け投影"]
    end
    subgraph SPEECH["音声会話 — src/live・dashboard"]
        SDK["Eleven公式ブラウザSDK<br/>PCM入力16 kHz／出力24 kHz<br/>再生キュー・割り込み・無音警告"]
        SESSION["ElevenSessionService / eleven-media<br/>カーネルがプロバイダー接続を所有<br/>所有者トークン・heartbeat・終了確認"]
        ELEVEN["Eleven Realtime v1 Mini<br/>通常会話・音声生成・セッション文脈"]
        BODYCTX["body-context.js<br/>定性的な身体状況・酔い状態の発話スタイル"]
        BRIDGE["LiveKernelBridge<br/>ask_kernelを実際の発話に照合<br/>訂正・期限・セッション終了で無効化"]
        QUEUE["BackendQueue：制御用キュー<br/>会話の音声中継を待たせない"]
    end
    subgraph INFERENCE["OpenAIによるバックエンド推論"]
        BACKEND["ResponsesBackend<br/>gpt-6-luna / reasoning: low<br/>JSON Schema / store=false"]
        VERIFY["LlmResponseProtocol.audit<br/>完全な応答・task別スキーマ・turn_id照合<br/>1ターンの行動数・要求の組合せ検証"]
        REQUEST["読み取り要求の実行<br/>静止画取得／kernel_query／Web検索"]
        WEB["公開Web検索<br/>Responses web_search・出典付き結果"]
        FACTS["バックエンド結果<br/>自然言語の所見・実行結果を会話へ返す"]
    end
    subgraph ACTION["行動と実世界へのフィードバック"]
        GATE["ActionGate<br/>許可・社会的境界・重複・cooldown<br/>公開投稿・顔登録は現在ターンで明示許可"]
        INTENT["action.intentionを先に永続化"]
        EXEC["実行アダプター<br/>LED・涙機構・Bluesky・顔登録"]
        POST["Bluesky API<br/>公開投稿"]
        OUTCOME["action.outcome<br/>実際の成功／失敗／拒否／不明<br/>未完了操作は再起動時に自動再実行しない"]
    end
    subgraph PERSIST["永続化・記憶・社会状態"]
        EVENTS[("EventStore<br/>観測イベントJSONL<br/>高頻度センサーは間引いて保存")]
        SOCIAL[("SocialStateStore<br/>可視人物・関係・境界・約束")]
        CONV[("ConversationStore<br/>話者・確定発話・根拠ID<br/>受信時刻・セッション・位置")]
        MEX["MemoryExtractor<br/>60秒ごと・終了時・明示保存時<br/>抽出→独立検証→根拠と競合の判定"]
        MQ["BackendQueue：記憶専用キュー<br/>抽出と検証を直列実行"]
        MEMORY[("MemoryStore<br/>pending / accepted / rejected<br/>重複は履歴を残して置換")]
        CHECKPOINT[("記憶処理チェックポイント<br/>前回要約・処理済み範囲・準備済み結果")]
        LOG[("ApiDiagnostics<br/>処理段階・時間・ID・エラー・使用量<br/>キー・署名URL・音声本体は記録しない")]
    end

    USER --> DASH
    USER <-->|"音声"| SDK
    DASH -.->|"会話開始・終了"| SESSION
    DASH -->|"テキスト指示"| COMPOSE
    DASH -->|"手動の機体操作"| GATE
    RUN -.-> INGEST
    RUN -.-> SESSION
    RUN -.-> BACKEND
    BOOT -.-> SESSION
    BOOT -.-> BACKEND
    HAL --> INGEST
    VISION -->|"人物イベント"| INGEST
    SOUND --> INGEST
    INTERNAL --> INGEST
    INGEST --> STATE --> WORLD --> DRIVES --> PROPOSAL
    WORLD --> PROPOSAL
    PROPOSAL --> COMPOSE
    PROPOSAL -.-> AUTO -.-> COMPOSE
    STATE --> COMPOSE
    WORLD --> COMPOSE
    DRIVES --> COMPOSE
    INGEST --> EVENTS
    INGEST --> SOCIAL --> COMPOSE
    EVENTS -.->|"再起動時の状態復元"| INGEST
    VISION -->|"映像表示"| DISPLAY --> DASH
    HAL -->|"姿勢NDJSON・表示専用"| DISPLAY
    SDK <-->|"ローカルWS・音声のみ上り"| SESSION
    SESSION <-->|"音声・プロバイダー由来のイベント"| ELEVEN
    ELEVEN -->|"非同期 ask_kernel"| BRIDGE
    SESSION -->|"確定発話を保存"| CONV
    SESSION -->|"発話の活動時刻だけ更新"| INGEST
    WORLD --> BODYCTX
    STATE --> BODYCTX
    DRIVES --> BODYCTX -->|"contextual_update"| SESSION
    BRIDGE -->|"該当ターンの発話と会話文脈"| COMPOSE
    COMPOSE --> QUEUE --> BACKEND
    BACKEND --> VERIFY
    VERIFY -->|"検証済みの行動要求"| GATE
    VERIFY -->|"requests"| REQUEST
    REQUEST -->|"画像取得"| VISION
    VISION -->|"カメラ静止画をAPIへ添付"| BACKEND
    REQUEST -->|"state・world・drives等"| COMPOSE
    REQUEST --> WEB -->|"本文・出典"| FACTS
    VERIFY -->|"result"| FACTS
    GATE --> INTENT --> EXEC
    INTENT --> INGEST
    EXEC --> HAL
    EXEC -->|"顔登録"| VISION
    EXEC --> POST
    EXEC -->|"結果・例外"| OUTCOME --> INGEST
    OUTCOME --> FACTS --> BRIDGE
    BRIDGE -->|"client_tool_result / 背景更新"| SESSION
    CONV --> MEX --> MQ --> BACKEND
    VERIFY -->|"memory_extraction / memory_verification"| MEX
    MEX -->|"候補・採用判定"| MEMORY
    MEX <--> CHECKPOINT
    MEMORY -->|"採用済み記憶を検索"| COMPOSE
    MEMORY -->|"開始時・会話中の関連記憶"| SESSION
    CONV -->|"日時付き参考履歴・新セッション境界"| SESSION
    USER --> ADMIN
    ADMIN -.->|"候補の明示的な採用・却下"| MEMORY
    ADMIN -.->|"社会状態候補の採用・却下"| SOCIAL
    SESSION -.-> LOG
    BACKEND -.-> LOG
    MEX -.-> LOG

    classDef input fill:#edf4ff,stroke:#5073ad,color:#172c48
    classDef voice fill:#eaf8fc,stroke:#32829c,color:#163a4d
    classDef body fill:#fff3dc,stroke:#bf8b32,color:#4e371b
    classDef llm fill:#f1ebfc,stroke:#8e6bb3,color:#39294e
    classDef gate fill:#ffe9ed,stroke:#bc6778,color:#542c36
    classDef store fill:#e8f6ed,stroke:#518e67,color:#21452d
    classDef off fill:#f3f4f6,stroke:#8b929e,color:#343a43,stroke-dasharray:5 4
    class HAL,VISION,SOUND,INTERNAL,USER,RUN,DASH,DISPLAY,BOOT,ADMIN input
    class SDK,SESSION,ELEVEN,BODYCTX,BRIDGE,QUEUE voice
    class INGEST,STATE,WORLD,DRIVES,PROPOSAL,COMPOSE body
    class BACKEND,VERIFY,REQUEST,WEB,FACTS llm
    class GATE,INTENT,EXEC,OUTCOME,POST gate
    class EVENTS,SOCIAL,CONV,MEX,MQ,MEMORY,CHECKPOINT,LOG store
    class AUTO off
```

## 記憶保存の流れ

[SVG](memory-flow.svg) · [PNG](memory-flow.png) · [Mermaidソース](memory-flow.mmd)

```mermaid
flowchart TB
    accTitle: 音声会話から長期記憶へ — 保存・検証・再利用
    accDescr: 音声モデルのセッション文脈とカーネルの永続記憶を区分し、記憶候補の独立検証と採用条件を示す。

    VOICE["Eleven Realtimeの会話文脈<br/>現在セッションの短期的な文脈"]
    TRANSCRIPT["プロバイダーからの確定文字起こし<br/>ユーザーとアシスタントを区別"]
    JOURNAL[("ConversationStore<br/>確定発話をターン単位で記録<br/>話者・時刻・セッション・根拠ID")]
    TRIGGER["処理の契機<br/>既定60秒ごと／会話終了／明示保存要求"]
    BATCH["未処理の安定した発話を選択<br/>会話の文脈・前回要約・既知記憶"]
    EXTRACT["Responses：live_memory<br/>関連発話をまとめた日本語の記憶候補<br/>ユーザー発話の根拠参照・要約"]
    REVIEW["Responses：live_memory_review<br/>別リクエストで候補を独立検証<br/>疑問・仮定・否定・後続の訂正も文脈で確認"]
    PREP[("抽出結果と検証結果を先に保存<br/>再試行時に同じ候補を使用")]
    CHECK{"カーネルの自動採用条件を満たす？<br/>根拠一致・検証済み・明示的・長期<br/>対象=user・許可/秘密/不確実性/競合を除外"}
    ACCEPT[("accepted：採用済み長期記憶<br/>preference / episodic / semantic")]
    PENDING[("pending：採用待ち候補<br/>自動採用しない・確認対象")]
    DECISION["候補決定用HTTP APIで<br/>明示的に採用・却下"]
    COMMIT[("チェックポイントを更新<br/>処理済み範囲・継続要約")]
    RETRIEVE["必要な記憶だけ検索<br/>本文・根拠ID・関連度<br/>全記憶を一括送信しない"]
    CONTEXT["Responsesの推論文脈へ<br/>ContextComposer"]
    RESTART["Elevenの開始時・会話中へ<br/>過去の参考情報として送信<br/>過去の操作や許可は引き継がない"]

    VOICE --> TRANSCRIPT --> JOURNAL
    TRIGGER --> BATCH
    JOURNAL --> BATCH --> EXTRACT --> REVIEW --> PREP --> CHECK
    ACCEPT -->|"既知記憶・競合確認"| BATCH
    CHECK -->|"満たす"| ACCEPT
    CHECK -->|"満たさない有効な候補"| PENDING --> DECISION
    DECISION -->|"採用"| ACCEPT
    DECISION -->|"却下"| REJECT[("rejected：不採用記録")]
    ACCEPT --> COMMIT
    PENDING --> COMMIT
    COMMIT -->|"次回の範囲を決定"| BATCH
    ACCEPT --> RETRIEVE --> CONTEXT
    RETRIEVE --> RESTART --> VOICE
    NOTE["無効な形式・参照不明の根拠・API失敗は保存完了にしない<br/>再試行はバックオフし、連続失敗上限で自動処理を停止"]
    NOTE -.-> EXTRACT

    classDef voice fill:#eaf8fc,stroke:#32829c,color:#163a4d
    classDef llm fill:#f1ebfc,stroke:#8e6bb3,color:#39294e
    classDef store fill:#e8f6ed,stroke:#518e67,color:#21452d
    classDef gate fill:#fff3dc,stroke:#bf8b32,color:#4e371b
    classDef note fill:#f3f4f6,stroke:#8b929e,color:#343a43
    class VOICE,TRANSCRIPT,RESTART voice
    class EXTRACT,REVIEW,CONTEXT llm
    class JOURNAL,PREP,ACCEPT,PENDING,REJECT,COMMIT store
    class TRIGGER,BATCH,CHECK,DECISION,RETRIEVE gate
    class NOTE note
```
