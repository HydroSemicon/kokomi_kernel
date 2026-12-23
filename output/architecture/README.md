# Kokomi Kernel 最新アーキテクチャ図

作成対象は、ローカル `main` のEleven移行コミット `b62121a` と、同じ作業ディレクトリに残る姿勢モニター・コンソールの更新である。図はソースコードと `config.json` で確認した構造を示し、サービスが現在接続中・稼働中であることは意味しない。

| 図 | 目的 | 保存・編集 |
| --- | --- | --- |
| 全体概要 | 音声会話・身体状態・推論・行動・記憶の関係 | [SVG](kernel-overview.svg) / [PNG](kernel-overview.png) / [Mermaid](kernel-overview.mmd) |
| 実装詳細 | 実装モジュール、外部サービス、永続化、フィードバック | [SVG](kernel-detail.svg) / [PNG](kernel-detail.png) / [Mermaid](kernel-detail.mmd) |
| 記憶保存 | 確定発話から候補の抽出、独立検証、採用、再利用まで | [SVG](memory-flow.svg) / [PNG](memory-flow.png) / [Mermaid](memory-flow.mmd) |

3図をMermaidコードブロックとしてまとめた版は [kernel-architecture.md](kernel-architecture.md) に保存する。拡大・印刷・編集にはSVG、通常の画像としての保存・貼り付けにはPNGを使用する。PNGは同じMermaidソースから倍率2で出力する。

## 図の読み方と現在の仕様

青は入出力・運用、水色は会話、黄は身体状態、紫はバックエンド推論、赤は行動の検証と実行、緑は記録・記憶を示す。実線は主なデータ・要求・結果の経路、破線は構成・制御・復旧などの補助的な関係である。破線の自発行動ノードは、既定設定で自動ディスパッチが無効であることを明記している。

音声会話の既定プロバイダーはEleven Realtime v1 Miniであり、OpenAI Responses（`gpt-6-luna`、推論強度 `low`）が機体制御判断、静止画解析、公開Web検索、記憶抽出と独立検証を担当する。通常の会話はResponsesのJSON監査を通さず、行動要求はスキーマ、ターン・セッション照合、ActionGateを経て実行する。公開投稿と顔登録には現在ターンでの明示的許可が必要である。

カーネルはセンサーの数値を内部状態として保持するが、LLM向けの投影と会話への身体情報には定性的な世界モデルを用いる。カメラの動画表示と、要求時にResponsesへ送る静止画は別の経路である。姿勢モニターのBNO055データは現在、表示専用であり、カーネルの身体観測へ投入されていない。

Elevenのセッション内の会話文脈と、カーネルが永続化する長期記憶は別の仕組みである。長期記憶は既定60秒ごとに処理し、根拠・独立検証・明示性などの条件を満たす候補のみ自動採用する。ユーザーの疑問文を文字起こしの記号だけで機械的に肯定文へ変換する処理ではない。ただし、文字起こしとLLMによる意味判断の正確性を保証するものではない。

会話初期化には `control_prompt.md` と選択した過去の参考情報を渡す。人格設定用MDは使用しない。旧OpenAI Live実装は `live.provider: openai` による明示切替用として残るが、既定経路では使用しないため図では省略した。PuppeteerによるChatGPT操作、独立したEleven TTS経路、独自Filler Generatorも現在の会話経路には含めない。

BEATs咳検出とDeepSORTは、カーネルが別プロセスの起動・停止を管理する任意機能である。自発行動の自動ディスパッチは `enabled=false`、`armed=false`。咳などツール呼び出しを伴わない背景更新が、Elevenから即座の発話を必ず起こすわけではない。

候補の採用・却下は記憶・社会状態用HTTP APIに存在する。現在のダッシュボードの長期記憶欄は一覧と更新を提供するもので、図は未実装の採否ボタンを表していない。記憶候補の独立検証は同じResponsesバックエンドへの別リクエストであり、別モデルや別ベンダーによる検証ではない。

## 主な参照先

| 領域 | コード |
| --- | --- |
| 全体の結線・ルート・復旧 | [alice.js](../../alice.js)、[config.json](../../config.json) |
| 状態・世界・欲求・行動候補 | [behavior/index.js](../../src/behavior/index.js)、[context-composer.js](../../src/behavior/context-composer.js) |
| 会話と信頼境界 | [eleven-session-service.js](../../src/live/eleven-session-service.js)、[eleven-media.js](../../src/live/eleven-media.js)、[eleven-client.js](../../dashboard/eleven-client.js) |
| 非同期要求・推論・応答検証 | [kernel-bridge.js](../../src/live/kernel-bridge.js)、[responses-backend.js](../../src/live/responses-backend.js)、[llm-response.js](../../src/protocol/llm-response.js) |
| 行動の許可・結果 | [action-gate.js](../../src/behavior/action-gate.js)、[event-store.js](../../src/behavior/event-store.js) |
| 記憶・社会状態 | [memory-extractor.js](../../src/live/memory-extractor.js)、[conversation-store.js](../../src/live/conversation-store.js)、[memory-store.js](../../src/memory/memory-store.js)、[social-state-store.js](../../src/social/social-state-store.js) |
| 映像・姿勢・咳 | [console-monitors.js](../../src/perception/console-monitors.js)、[pose-monitor.js](../../dashboard/pose-monitor.js)、[cough-service.js](../../src/perception/cough-service.js)、[beats-cough-bridge.js](../../src/perception/beats-cough-bridge.js) |

## 再生成

作図用に [Mermaid CLI](https://github.com/mermaid-js/mermaid-cli) 11.12.0を使用する。アプリケーション本体の `package.json` は変更しない。Node.js 22と、インストール済みのChrome/Chromiumが必要である。

リポジトリのルートで、最初に作図用依存関係を導入する。

```powershell
$env:PUPPETEER_SKIP_DOWNLOAD = 'true'
npm install --prefix data/runtime/diagram-tools --no-audit --no-fund --save-exact @mermaid-js/mermaid-cli@11.12.0
```

`.mmd` を編集した後、次を実行する。Chromeの場所が異なる場合は変数を変更する。

```powershell
$env:PUPPETEER_EXECUTABLE_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node output/architecture/render.mjs
```

`render.mjs` はSVG・PNGと、3図を含むMarkdownを再生成する。作図にはローカルの図ソースだけを使用し、カーネルの起動、実機操作、会話APIの呼び出し、APIクレジットの消費は行わない。
