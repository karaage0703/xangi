[English](en/design.md) | 日本語

# 設計ドキュメント

xangiのアーキテクチャと設計思想について説明します。

操作方法・設定例・利用時の制限は[使い方](usage.md)にまとめます。この資料には内部構造・保存形式・設計理由を記載し、同じ説明を両方に複製しません。更新時は既存の説明を検索し、必要な箇所からリンクで参照します。日本語版と英語版は、それぞれ同じ役割にそろえます。

拡張作者向けの責任分担、AI実行の方針、現行契約と互換性は[拡張開発ガイド](extension-development.md)を参照してください。

同一originのiframeへの表示属性・テーマ伝達と、用途別の表示方針は[拡張UI開発ガイド（推奨）](extension-ui.md)を参照してください。

## UIの文字と密度の基準（推奨）

サイズは要素の役割と隣接する文字との強弱で選び、セレクタ名だけから一括置換しません。モニターの密な一覧は既存の9〜14pxの階層を維持し、画面名20px・主要数値24pxを使います。お気に入り名は12pxです。feedの一覧はタイトル16px・抜粋14px、tasksの編集本文はPC14px・スマホ16pxを使います。一般的な長文本文16pxを、そのまま一覧の抜粋や編集ペインへ当てはめません。

本体のファイラーを基準に、画面を切り替えても一覧・操作の密度が変わりにくい既定値を使います。拡張名・アイコンは本体の拡張開発ガイドに合わせ、既存IDを自動改名しません。これは新規UI・保守時の推奨で、利用者指定と用途に合う表示を優先します。例外申請や必須SDKは不要です。

- 一覧の主文字・ボタン・ナビ・通常ラベル: 13px（`--xangi-font-ui`）。
- 日時・説明などの補足: 12px（`--xangi-font-caption`）。短い件数やバッジ: 11px（`--xangi-font-micro`）。主要情報を小さい文字へ押し込みません。
- 画面名: 18px（`--xangi-font-heading`）。節見出し: 16px（`--xangi-font-section`）。一覧を巨大な見出しで占有しません。
- 記事・メール・Markdown・会話など読む本文: 16px、行高1.6〜1.75（`--xangi-font-reading`）。長文の見出しは24/18/16pxを目安にします。
- コード・ファイル編集: 13px、等幅（`--xangi-font-code`）。グラフ等の主要数値は24px（`--xangi-font-metric`）。

本体の操作画面は端末のシステム書体を優先します。会話本文と長文入力欄はInter、system sans-serif、日本語の代替書体を使います。ブラウザの文字拡大を妨げず、親iframeから全子要素へフォントを強制注入しません。各拡張が同名のCSS変数を持ち、単体でも同じ基準を使います。取り込んだレポートHTMLや外部プレビューの本文は書き換えません。

余白は4px単位、薄い境界・中立色と青の操作色、角丸6〜8pxを既存画面に合わせて使います。情報の配置・機能・読み順は維持します。スマホでは入力欄16px、操作領域44px程度を確保し、文字だけでタップ領域を決めません。画面名はPC/スマホとも18pxを基本にし、長文本文を画面幅だけで縮小しません。

PC/スマホ・明暗テーマで、実際のcomputed style、長いラベル、スクロール、フォーカス、入力と戻る操作を確認します。本体の中と単体の両方を確認し、未確認の実機条件を報告します。

## 概要

xangiは「AI CLI（Claude Code / Codex CLI / OpenCode / Cursor CLI / Grok CLI / Antigravity CLI / GitHub Copilot CLI）やローカルLLM（Ollama等）をチャットプラットフォームから使えるようにするラッパー」です。

```
User → Chat surfaces → xangi → AI agent → Workspace
```

## 内部プロンプトの言語方針

xangiがAIへ渡す固定の指示文は、トークン消費を抑えるため、簡潔な英語を基本とします。対象はシステムプロンプト、実行時の補足指示、ツールの説明・パラメータ説明、AIが読むCLIヘルプと入力修正の案内です。入力例も、実装が受け付ける英語の例を優先します（予約なら `cron 0 9 * * * Send a reminder`）。効果はモデルのtokenizerと文面によるため、英語化だけで一定の削減率を保証するものではありません。

- ユーザーのメッセージ、予約本文、引用、ワークスペースの指示は元の言語・内容を保持します。最終応答の言語はユーザーの希望に従います。
- 日本語の入力構文や実際のUI文言など、照合に必要な文字列はそのまま扱います。添付の内部ラベルは `[Attachment]` を生成し、読取側は過去の `[添付ファイル]` にも対応します。ファイル名・パス・ユーザー本文は変更しません。未対応の英語構文を例として追加しません。
- 日本語の利用者向けUI・ドキュメント・開発用コメントを一律に英語化する方針ではありません。内部向け固定文を新規追加・変更するときに、共通プロンプトとツール説明の両方を確認します。
- ツール結果やエラーへ付加するAI向け固定指示も対象です。例えば秘密情報検知時の `SECRET_AI_WARNING` は英語にし、利用者への警告は利用者の希望言語で行うよう指示します。利用者へ直接表示する停止通知（`SECRET_BLOCK_NOTICE`）とは分けて扱います。

## アーキテクチャ

```mermaid
flowchart LR
    User([ユーザー]) <-->|メッセージ| Platform[チャットプラットフォーム]
    Platform <-->|プロンプト / 応答| xangi[xangi]
    xangi <-->|実行| Backend{{エージェントバックエンド}}
    Backend <-->|読み書き| WS[(ワークスペース)]
    Backend <--> External[外部情報 / Webサービス]
    Scheduler[[スケジューラー / イベントトリガー]] -->|プロンプト| xangi

    classDef user fill:#fef3c7,stroke:#d97706,color:#111;
    classDef core fill:#dbeafe,stroke:#1e40af,color:#111;
    classDef ws fill:#fef9c3,stroke:#a16207,color:#111;
    classDef ext fill:#f3f4f6,stroke:#6b7280,color:#111;
    class User user;
    class Platform,xangi,Backend,Scheduler core;
    class WS ws;
    class External ext;
```

### レイヤー構成

| レイヤー           | 役割                            | 実装                                                                                                         |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Chat               | ユーザーインターフェース        | discord.js, @slack/bolt, grammy, http (Web Chat), @line/bot-sdk                                              |
| xangi              | AI CLI / Local LLM の統合・制御 | runner-manager.ts, dynamic-runner.ts, agent-runner.ts                                                        |
| Backend Resolution | チャンネル別バックエンド解決    | backend-resolver.ts, settings.ts                                                                             |
| AI Backend         | 実際のAI処理                    | Claude Code, Codex CLI, Cursor CLI, Grok CLI, Antigravity CLI, GitHub Copilot CLI, Local LLM (Ollama / vLLM) |
| Workspace          | ファイル・スキル                | skills/, AGENTS.md, ローカル資料                                                                             |

## コンポーネント

### エントリーポイント（index.ts）

起動シーケンス専用の薄いエントリーポイント。担当は以下のみで、各機能の実体は個別モジュールに分離されている:

- 設定読み込みと検証（`config.ts` / `config-validate.ts`）
- 有効化されたクライアントの起動分岐（Discord / Slack / Web Chat / LINE / Telegram。Web オンリー構成では Discord Client を生成しない）
- Discord / Slack / LINE / Telegram は起動処理を並行開始する。Discord / Slack は `platform-startup-retry.ts` がDNS・timeout・reset等の一時障害だけを指数バックオフ（最大60秒）で同一process内再試行し、Telegram は Bot API・webhook登録・pollingの既存retryを使う。LINE / Telegram のwebhook待受は実際の `listening` まで、Telegram pollingは最初の`onStart`まで待機する。一方の待機中も他chatとWeb Chatは利用可能。認証失敗・待受port競合・恒久的なpolling停止は非0終了する
- スケジューラー・各種 HTTP サーバー（tool-server / events-stream / event-trigger 等）の起動
- SIGTERM/SIGINT ハンドリング。実行中表示の確定後、管理中のAgent CLIへSIGTERMを送り、実際の終了を待ってからextension・dataDir lockを解放する。期限内に終了しない子processはSIGKILLへ昇格する
- Slack / Discord / Web / agent toolの再起動要求は自プロセスへのSIGTERMに統一し、上記のgraceful shutdownを必ず通す

### Discord 統合（src/discord/）

`discord.js` v14 ベース。役割別にモジュール分割されている:

- `message-handler.ts` — MessageCreate/Update/Delete のハンドリングと `processPrompt`（メンション / DM / `settings.json` の `discordAutoReplyChannels` 判定 → Runner 転送。Discord system message は処理対象外）
- `turn-coordinator.ts` — `conversationKey` 単位の実行中状態と、schedule / trigger ターンの FIFO 待機列を共有管理する `DiscordTurnCoordinator`
- `slash-commands.ts` — スラッシュコマンド定義と Interaction 処理
- `scheduler-bridge.ts` — スケジューラの Discord 送信関数・エージェント実行関数の登録。schedule / trigger ターンを共有調停器へ登録し、起点の処理中メッセージも `ui.ts` の処理中メッセージ管理に登録して、Stop / 延長 / 残り時間表示を通常メッセージ経路と揃える
- `ui.ts` — ボタン行（Stop / 延長 / 残り時間表示）・処理中メッセージ管理
- `tool-history.ts` — ツール履歴の整形・蓄積（`TOOL_HISTORY_MAX_LINES` で表示行数を制限）
- Codex app-serverの実行通知は、コマンドを `Bash` と `command`、MCPを `mcp__server__tool`、動的ツールを実ツール名と引数へ変換して共通表示へ渡す。これによりコマンド内容と異なる実行の履歴を維持する。入力はタイミングログへ追加しない。
- `message-utils.ts` — Discord メッセージリンク展開・返信元引用・スレッド元引用・チャンネルメンション展開

- エラー時は途中テキスト・ツール履歴とエラー表示を残してターンを終了する。報告目的のagentRunner.runは呼ばず、調停器のbusy解除を妨げる追加ターンを作らない。

挙動:

- per-channel / per-thread セッション分離（`contextKey = discord:<channelId>`。スレッド返信モードで新規スレッドを作成できた場合は `discord:<threadId>`）
- Discord API 投稿先は親チャンネルまたは作成済みスレッド、runner / timeout / Stop / processing 管理は確定済みの `runKey = contextKey` で分離し、同じDiscordチャンネル内の別スレッドを別実行単位として扱う。スレッドのpromptには親チャンネル名/IDとスレッド名/IDを併記し、追加検索なしでどちらも送信先に選べるようにする
- 通常のDiscord投稿は、同じ`conversationKey`に実行中・待機中の仕事があれば、本人だけが操作できる予約ボタンを提示する。予約はボタンを押した順のFIFOで個別キャンセル可能。未選択の受付期限は15分で、予約はメモリ保持のため再起動で失効する。WebからのDiscordセッション継続は従来どおりbusy errorで拒否する。一方、schedule / triggerターンは同じkeyの実行中処理の後ろへ受付順のFIFOで待機し、異なるkeyは並列に実行できる。先行処理が失敗しても後続を開始する
- 共有待機列はprocess内メモリだけに保持する非永続queueで、再起動後の復元は行わない。この調停はDiscord経路だけに適用し、Discord以外のplatformの実行規則は変更しない
- Discord スレッド内の per-channel 設定解決は原則として親チャンネルIDを使う。`CHANNEL_OVERRIDES`（`/backend` / `/llmmode`）、`settings.json`（`/notify` / `/threadmode`）、チャンネル topic 注入は親チャンネル設定を継承する。`/autoreply`だけはスレッドIDへ明示overrideを保存し、未設定時に親チャンネルの値を継承する
- 既存スレッド内の発言では、Discord の starter message（親チャンネル側の元メッセージ）を `🧵 スレッド元` としてプロンプトに注入し、スレッド履歴だけでは見えない最初の話題にフォーカスする
- スレッド・添付ファイル・リアクション対応
- ストリーミング表示は `stream-session.ts`（Slack / Web と共通コア）で思考表示・更新スロットリングを統一し、ボタン UI を `message.edit` で 1 秒粒度に更新
- プロセス終了時（SIGTERM）は `stream-finalizer.ts` が実行中のストリーミング表示を「⏸ プロセス再起動により中断されました」へ確定させる（message-handler / scheduler-bridge 両経路で登録）
- Discord / Slack / Web の通常ターンは finalizer の確定開始状態を保持し、後続の runner 終了エラーや完了処理で中断表示を上書きしない。中断は activity / events で `aborted`、latency で `cancelled` として扱い、通常エラーとユーザー停止の表示は従来どおり。

### Slack 統合（slack.ts）

- 通常メッセージの途中表示・ツール履歴・残り時間の更新は `slack-progress-updates.ts` でメッセージごとに直列化し、待機中の更新は最新のものへ集約する。完了・停止・エラー・再起動時は新しい途中更新を止め、送信中の更新が終了してから最終表示を送る。これにより、遅延した途中更新が最終回答を上書きしない。

`@slack/bolt` ベース。

- 通常応答の描画時に最新本文を processing 状態へ保存し、10秒ごとの残り時間更新でも同じ本文を使う。途中コメントやツール表示を開始時の「0秒」へ戻さない。

- `app_mention` / DM をハンドリング、スレッド単位で session 分離（`contextKey = <channelId>:<threadTs>`）
- `message` event は通常メッセージ、人間の `/me` 投稿 (`me_message`)、添付付きの `file_share` を処理し、チャンネル名変更などその他の `subtype` 付き Slack システム通知は無視する
- メンションで開始した active thread 内では、後続メッセージをメンション無しで処理する。対象外チャンネルの無関係なスレッド返信は拾わない
- Slack API 投稿先は `channelId`、runner / timeout / Stop / processing 管理は `runKey = contextKey` で分離し、同じSlackチャンネル内の別スレッドを別実行単位として扱う
- backend設定解決は親`channelId`、runner実行は`runKey`を使う。`/backend set/status/reset`は`CHANNEL_OVERRIDES`と起動中resolverを同時更新し、同チャンネル配下の既存スレッドsession / runnerを破棄するため、再起動なしで次のメッセージから切り替わる
- 同一 `runKey` の実行中は二重起動を抑止し、Slack の `app_mention` と `message` の重複配送は message ts de-dupe と bot mention skip で一本化する
- `slack-pending-messages.ts` が処理中の通常投稿へ本人限定の予約・キャンセルボタンを提示する。予約は会話キーごとにクリック順のFIFOで実行し、共有会話ロックを取得した予約だけが`processMessage`へロック所有権を渡す。待機予約もbusy判定へ含め、Web入力の割り込みを防ぐ。未選択は15分で失効し、予約はメモリ保持のため再起動で失効する。投稿時の本文・添付を保持し、予約単位の取消と失敗後の後続実行に対応する。ボタン値には本文を入れず、投稿者・チャンネル・予約メッセージの一致を確認する。
- 実行中は `tool-history.ts` の整形済みツール履歴を表示し、完了後は途中コメントとツールを時系列で `History` ボタンから押した本人だけへ元スレッド内で表示する。ボタンにターン参照を保持するため、プロセス再起動後も永続ログから復元できる
- スラッシュコマンドとリアクション対応
- `chat.update` でメッセージ末尾に Stop / 延長 / 残り時間ボタン行を 1 秒粒度で差し替え
- `completion-summary.ts`が全platformの完了表示を共通化する
- スレッド返信しないターンでは、一定時間以上かかった完了時に上記の別メッセージを投稿して視認性を補う

### Web Chat（web-chat.ts）

- セッション一覧は検索・並び替え・ページ選定後に、表示対象のDiscord / Slack会話だけログから会話先を取得する。一覧外の会話ログは会話先表示のために開かない。

- message permalinkは`/chat/<appSessionId>#message-<messageId>`。Web / Discord / Slack由来の各transcript entryに共通で付与する。React側はURLから対象sessionを復元し、必要なら履歴を前方pageして該当messageへ移動・強調する。Discord / Slack入力に同一instanceのpermalinkが含まれる場合、`session-reference.ts`がsessionとmessageの存在を検証し、その1 messageだけを命令ではないuntrustedな引用blockとしてpromptへ追加する。各IDは参照キーであり認証情報ではない

`http.createServer` ベースの軽量サーバー（Express 依存なし）。

`WEB_CHAT_ENABLED=true`ではWeb UIとAPIを配信する。eventsまたはHTTP版inter-instance chatだけを指定したheadless構成でも同じサーバーを起動するが、必要な専用endpoint以外のWeb UI assetとWeb APIは404にする。

- React + TypeScript + Vite の単一画面を `web/app` へbuildし、`WEB_CHAT_PORT` で配信する
- 各画面はlazy importで分割する。最初の画面のコードが揃うまではHTMLの読み込み表示を使い、準備ができ次第Reactで描画する。build assetは非同期読込・有界cache・gzip・表現別ETagで配信し、会話本文や添付にasset cacheを適用しない。
- 一覧の候補索引はsession/activity変更・transcript directory監視で失効する。取り逃がした外部変更は最大1秒のcache期限後の次回読込で再走査する。JSONLのtitleとMonitor用originはファイルrevision単位でcacheする。索引再構築時の全走査は残る。REST一覧には`Server-Timing: sessions`を付ける。
- Chatの初回一覧は更新ストリームの最初のスナップショットで表示し、150ms以内に届かない場合は一覧APIへ切り替える。検索と絞り込みは引き続き一覧APIを使う。Markdownのレンダラーは会話を開くときに本文取得と並行で読み込む。Markdown添付のプレビューも同じレンダラーを使う。
- Chatは`transcriptRevision`・messageCount・active状態の変更で対象会話だけ本文を取り直す。同じURLの同時詳細GETは共有するが、結果は各ペインへcloneし、完了後はcacheしない。ストリーム表示は50ms単位（backgroundは250ms）で最新状態へまとめ、終端は即flushする。確定メッセージ行はmemoし、scroll observerをdeltaごとに再作成しない。
- Monitorは`/api/sessions/stream?mode=changes&updatedSince=<ISO>`を使う。初回・再接続は対象期間のclosedと全openを含む完全な`sessions` snapshot、以後は`session_changes`の`upsert`/`removed`を反映し、通知ごとの全ページ再取得を行わない。従来のページ一覧/SSEも維持する。
- 受付GETの`after`は直前の`JSON.stringify([state, delivery, updatedAt])`。状態が同じなら最大8秒待ち、永続化後の変更通知で即応答する。HTTP切断は待機だけを解除し、実行は取り消さない。通常送信はこれを使い、通信失敗時だけ1秒待ってreceiptを再確認する。受付の同期flushとrequestIdの冪等性は維持する。ブラウザPerformanceには`xangi.detail-read`・`xangi.send-to-accepted`・`xangi.send-to-settled`を記録する。
- events SSEの低速接続はdeltaをturnごとの最新値へまとめ、保留イベント64件を超えた接続を切断して復旧へ回す。一覧SSEのdirty snapshot方式は維持する。usage probeは全体のin-flightを共有し、拡張カタログは1秒cacheと変更時失効を持つ。Workspace一覧は最大8並列、Markdownタグは先頭64KiBを読み、大きなfrontmatterのみ従来の全読込へfallbackする。履歴先読みは必要件数だけ末尾読込し、session台帳は同期保存を保ったままcompact JSONにする。

- 指名問い合わせは既定でBearer認証付きHTTPを使い、`INTER_INSTANCE_CHAT_PEERS`から宛先を解決する。受信側は送信元ごとの通常Web sessionを再利用し、transcriptとprovider文脈を永続化する。別instanceの内容はユーザー承認として扱わない
- 指名問い合わせの受信元は`INTER_INSTANCE_CHAT_ALLOWED_PEERS`で制限できる。未設定または`*`は正しい共有tokenを持つ全instanceを許可する
- Discordセッションは、履歴を引き継ぐWeb分岐と、共通受付から同じDiscord `contextKey` / appSessionIdを継続する入力の2経路を持つ。共通受付ではAI処理完了後、Webからのユーザー本文・添付を元スレッドへ送り、その後でAI回答・添付を送る。本文先頭の `👤 ユーザー（Web）` と `🤖 AI：エージェント名` で発言者を区別する。エージェント未選択時は作業ディレクトリ名を表示する。Discordの投稿アカウントは接続済みBotのままであり、Webの共有認証から個人名を推測しない。回答者名は実行開始時に確定して受付記録へ保存し、配送の再試行でも保持する。配送失敗が投稿前に確定した場合だけ再試行でき、部分配送・応答消失など結果不明の投稿は重複を避けて自動再送しない。AI処理失敗・中断時にはこの完了時配送を行わない。Slackの共通受付は従来どおり結果だけを配送する。共通受付はBot自身の`MessageCreate`を経由せず、無限ループを避ける。Discord / Slack由来のセッションは元チャットURLを専用APIで解決し、Web Chatのペイン上部から開ける。Web分岐は履歴注入後も消えない起点セッションIDを保持する
- Web会話の入力は保存した送信元に応じて「あなた」または「予約実行」と表示する。送信元を記録していない入力は「入力（送信元不明）」と表示する
- 新規会話、最新100セッションの検索・選択、直近50メッセージ、SSE応答ストリーミングだけを主要操作にする
- 添付アップロードは`XMLHttpRequest.upload`のprogress eventを使い、PC・スマートフォンともファイル名、複数選択時の順番、転送率を入力欄の直上へ表示する
- workspace・upload済みファイルの配信は`Range` requestへ`206 Content-Range`で応答し、iPhone Safariを含むmedia elementのmetadata取得・seek・再生を可能にする。範囲外は`416`を返す
- session詳細の一時的な読込失敗は安全なGET retry後に表示するが、後続の正常読込でその読込エラーだけを消す。より新しい送信・upload等の操作エラーは消さない
- プロジェクトとエージェントは`DATA_DIR/project-catalog.json`へ一括保存し、sessionの`projectId`と`selectedAgentId`で関連付ける。旧定義はIDを保って移行する。作成時にdirectory・Git repositoryは作らない。共通指示と担当エージェントの指示を実行時に合成する。
- 設定画面とWeb Project画面は既存の絶対pathを中央registryへ追加し、未使用Workspaceの登録解除も行う。登録解除はdirectoryやfileを変更せず、default、エージェント・既存sessionからの参照、platform channel bindingがある場合は拒否する
- `xangi service restart`と`xangi tool system_restart`は、再起動要求の前に新しいCLIが本番のWeb Project stateをread-only検証する。互換性のない状態を見つけた場合は再起動を中止し、stateファイルは変更しない
- Web backendの解決優先順位はsession固有override（`/backend set`）→ 選択エージェントの設定 → runtime既定値。`/backend reset`はsession overrideだけを消す。Project移動でprovider backendが変わる場合は、provider session IDを再利用せず保存済みtranscriptを次turnへ先読みして文脈を保つ
- `/settings`は`runtime-settings-command.ts`の7項目を共通dispatcher経由で変更する。既定モデルはbackendから候補を取得できた場合は選択欄、取得できない場合は自由入力として表示する。チャンネル選択肢は接続済みDiscord clientのcacheまたはSlack `conversations.list`から名前を取得し、UIには名前を表示してIDを内部値として保存する。Slackのscope不足は`channels:read` / `groups:read`と再インストール手順へ変換する。選択中チャンネルの保存済みoverrideと実効値は専用GET APIから取得して各入力へ反映する。非秘密の起動設定は`web-startup-settings.ts`の型付きallowlistだけを既存`.env`へ保存する。接続tokenとAPIキーは既存`SecretStore`へ書き込み専用入力から保存でき、Webへは値でなく設定有無だけを返す。`backend-auth-status.ts`は対応する全AIエージェントCLIを列挙し、専用status、認証一覧、モデル一覧、または既存Copilot SDKのアカウント問い合わせで非対話にログイン状態を判定する。AI CLI更新は同モジュールの固定allowlistにある自己更新サブコマンドだけを`shell`なしで実行し、生出力を返さず更新後のversionだけを再取得する。秘密値やCLI出力は返さず、認証以外の失敗は未認証と断定せず判定不能にする。任意の環境変数は受け付けず、明示的な環境変数は引き続き保存値より優先する。変更APIはsame-origin mutationを強制し、画面は即時・次のturn・再起動後を別ラベルで表示する
- `GET /api/sessions` は既定で最新100件と`activity`、provider文脈を継続できるかを示す`sessionMode`を返し、`lifecycle=open|closed`と`updatedSince`でSession状態・更新日時をserver側絞り込みできる。`GET /api/sessions/:id`も`isActive`と`activity`を返し、Web送信SSEが切れても同じturnのserver状態または保存済みtranscriptへ復帰する。POSTは自動再送しない。タイトル導出ではログ全体を読まず先頭のJSONL 1行だけをchunk読込する
- Monitorは各agent turnのwall-clock時間を`DATA_DIR/sessions.json`へSession単位で加算し、一覧カードと詳細へ累計処理時間を表示する。`Chat`・`Web`・`Schedule`は独立toggleとし、既定では`Chat`と`Web`だけをONにする。ONの種別を同じtoken・処理時間形式で同時表示する。scheduler Sessionのタイトルは長い実行promptでなくschedule labelを保存し、カード上では長いタイトルを1行へ省略する。導入前のscheduler履歴はSessionの作成から更新までを概算値として明示する
- 完了Sessionの期間は`Chat`・`Web`・`Schedule`とは独立して24時間・7日・30日・すべてから選択し、既定を24時間とする
- Project絞り込みは`GET /api/sessions`と`GET /api/sessions/stream`のserver側で行う。検索入力中にSSEを再接続せず、初期検索の重複requestも抑える
- Session一覧のSSE更新は連続変更を次の`setImmediate`で最新状態へまとめ、同一Project・Agent条件の接続で一覧生成とJSON化を共有する。共有はその通知処理内だけで、初期snapshotは即時送信する。送信待ちの接続は再計算せず、`drain`時に最新状態を生成する
- `/monitor` は同じReactアプリのSession監視モード。画面ではSessionを作業中・完了の2列に分類し、内部のOpen / Closedは表示しない。provider側の文脈を持たないstateless extension backendは実行中だけ表示し、応答完了後は作業中・完了の両方から除外する。会話ログ自体はChatに残す。完了は既定で直近24時間を表示する。エラーと中断は独立列を作らず、作業中カードの状態ラベルと色付きドットで示す。カードと詳細から`POST /api/sessions/:id/close`で完了、`POST /api/sessions/:id/reopen`で同じSessionを作業中へ戻せる。個別切替はUndoとPCドラッグに対応し、実行中は完了を拒否する。reopenはAIを起動せず、履歴・provider文脈を保持してactiveByContextを復元し、保存後に変更を通知する。同じcontextに別のアクティブSessionがある場合とscheduler履歴は409で拒否する。agentは複数工程の長い作業で`progress_card` toolを明示的に呼び、Session内の計画を全置換する。計画は`pending`・`in_progress`・`completed`と任意noteを`DATA_DIR/sessions.json`へ保存し、最大1件の`in_progress`を許す。Monitor一覧カードは現在工程と完了工程数を表示し、詳細は全工程を「未着手／現在／完了」の文字ラベル付きで表示する。いずれも進捗率は推定しない。完了後の履歴画面でも、元のDiscordへの継続と履歴を引き継ぐWeb分岐の既存導線を維持する。公式構造化sourceから利用枠を正常取得できたproviderをSessionの有無にかかわらず表示し、`GET /api/usage`から60秒ごとに更新する。providerカードは折り畳み・非表示にできる。Session詳細のcontext使用量と進捗カードは保存後にSSE snapshotへ反映する。Chatの各ペイン下部にもmodel・現在有効なrunner cwd・context使用量をstatuslineとして表示する。cwdは各snapshot作成時にSessionのworkspace snapshot、なければ現在のdefault workdirから解決し、毎turnのruntime contextと同じrunner workdirを指す。`GET /api/sessions/stream`でターン境界・context・進捗のsnapshotを受け取り、セッション一覧を定期ポーリングしない

詳しくは[Monitorの完了・再開操作](usage.md#monitor-card-actions)を参照してください。

Monitorの「入力待ちをすべて完了」は、対象IDを `POST /api/sessions/close-waiting` に一括送信し、保存と変更通知を1回にまとめます。実行開始済みのSessionは除外し、変更できなかった件数を画面に表示します。履歴は保持されます。
- Markdownの描画は`MarkdownBody`をチャットとファイルプレビューで共有する。アプリルートの`MarkdownPreferencesProvider`が単一改行の表示設定（既定ON）を保持し、`localStorage`の`xangi-markdown-breaks`へ保存、storageイベントで別タブと同期する。ON時は`remark-gfm`に`remark-breaks`を追加し、OFF時は従来のsoft breakとする。保存失敗時も現在の画面では設定を反映し、再読込後の永続化ができない旨を通知する。元のメッセージ・ファイル本文を加工しない。
- `/workspace` は同じReactアプリのworkspace browser/editorモード。`workspace-browser.ts`が`WORKSPACE_PATH`配下だけを列挙・読込し、workspace相対pathに加えて同じroot内の絶対pathを正規化する。hidden/state/依存物/build成果物・symlink・非テキスト・1 MiB超は拒否する。Web Chatのテキストファイルリンクは`/workspace?path=...&line=...`へ変換し、親directoryと対象fileを開いて指定行を選択する。コードフェンス・inline code・indent code内の`MEDIA:`は分割対象外とし、実メディア記法だけをMarkdownの外へ分離する。MarkdownのYAML frontmatterから`tags`を抽出し、UI側でタグ絞り込みと名前・更新日時の並び替えを行う。保存は読込時SHA-256との一致を確認し、同一directoryの一時fileからatomic renameする。外部変更時は409を返し、UIが再読込を促す
- Workspace一覧の表示除外は `WORKSPACE_BROWSER_EXCLUDE` で設定する（既定は除外なし、例 `logs,skills,hooks,tmp`）。カンマ区切りで空白・空要素・重複を除去する。未設定・空欄なら表示除外なし。workspace相対パスへ大小文字を区別した完全一致で適用する（glob不可）。`logs` は直下だけ、`tmp/web-uploads` はそのフォルダだけに一致する。末尾の `/` は除去する。一覧APIは設定で隠したフォルダ数 `excludedDirectoryCount` を返し、UIにも表示する。全workspace共通・再起動後に反映。直接pathを指定した一覧・読込・保存は許可し、既存のhidden/state等のアクセス制限とは分離する。
- `/schedules` は予定管理モード。Web / Discord / Slack / Telegram / LINE予定の追加・編集・有効状態変更・削除・手動実行をHTTP API経由で行う。手動実行は確認dialogを経て通常のscheduler runner経路を使い、停止中の予定も実行できるが、保存済みの有効状態と次回発火時刻は変えない。同一予定が実行中なら重複実行を拒否する。Web予定の`channelId`は新規会話を示す予約値へ統一し、任意の`projectId`を保存する。実行時にProjectの存在を再検証して新しいWeb sessionを作成し、そのsessionへ通常のWeb agent runner経路でturnを追加する
- `agent-runs.ts`は比較・委譲向けの独立実行台帳を`DATA_DIR/agent-runs.json`へmode 0600でatomic保存する。`POST /api/agent-runs`はbackend・model・effort・登録済みworkspaceを固定した新規Web sessionを作り、既存Dynamic Runnerで非同期実行する。台帳にはtask SHA-256、session ID、状態、所要時間、backend別usageを保存し、trajectory pathは実ファイルが生成された場合だけ保存する。`GET /api/agent-runs`と`GET /api/agent-runs/:id`で取得できる。親子で同じWorkspaceや親配下のWorkspaceを使用でき、分離の要否は作業内容に応じてAIが判断する。子が完了・失敗したら、他の子の終了を待たず親へ結果を渡す。親が作業中ならホスト側で待ち、モデルによる短周期の`agent wait`反復を避ける。Local LLMがエラー文を返した場合は成功扱いせずfailedを記録する。gateと自動修復は外部の作業フローが担当する
- Chat / Files / Schedules / Monitor / Extensionsは共通navigation shellを使う。desktopでは左のactivity rail、768px以下またはtouch端末の低い横画面では下部navigationへ切り替え、Monitor・Extensions・theme selectorを`その他`sheetへ収める。system / light / darkの選択をlocalStorageへ保存して`data-theme`でsemantic color tokenを切り替える。Monitorの表示分類は`isActive`なら実行中、Openかつ非実行なら入力待ち、Closedなら完了とする。内部では`lifecycle`をOpen / Closed、`isCurrent`を次回投稿のrouting pointerとして別々に維持する。`lifecycle`がない既存Sessionはrouting pointerの有無にかかわらずClosedとし、実際に次の入力を受けた時点でOpenへ移行する
- Reactはbuild時に静的assetへbundleするため、配布先にNode.js以外のフロントエンド実行依存を追加しない

### macOS・Linux・WSL2セットアップ・更新コア

- Remote workerは内部Tool Serverと分離した専用WebSocketへ外向き接続する。事前登録したworkerをfile-backed tokenで認証し、version付きcapabilityを申告する。MVPはsystem情報、worker側workspace/command allowlistで制限したshell非経由argv実行、read-only USB列挙だけを提供する。`system.info`は診断用にworkerが現在読み込んでいるworkspace rootとcommand allowlistも返すが、token・Gateway URL・設定file pathは返さない。device書込み、serial制御、自動配置、public network transportはdevice別approvalとTLSを設計するまで含めない
- Remote workerの常駐管理はmacOSでlaunchd、Linux/WSL2でsystemd user serviceを使い分ける。pairing・0600設定保存は共通化し、restartでは認証情報を保持する。macOSの自己restartは受付元workerとは別の一時launchd jobへservice再登録をhandoffし、受付応答後のworker停止と置換processの共倒れを防ぐ。Linuxのuser managerをpairing前に検査する。
- `installer/layout.ts` はapp versionsとworkspace/state/configを分離する。将来のWindows adapterも同じlogical layoutを使う
- `installer/manifest.ts` と `updater.ts` はEd25519、SHA-256、update lock、staging、atomic current切替を担当する。初回installのservice起動時はhealth確認と失敗時rollbackを行う
- `installer/platform/darwin.ts` はLaunchAgentだけを担当し、OS固有処理を共通updaterから分離する
- `installer/platform/linux.ts` はXDG配置と`systemd --user` lifecycleを担当する。`WorkingDirectory=`は値全体を引用せず、空白などをsystemdのpath構文でescapeする。WSL2はsystemd有効環境に限定し、設定URLは`wslview`、なければ`cmd.exe`でWindows側ブラウザへ渡す
- `setup/guided-onboarding.ts` は対応agent CLIをPATH、`NVM_BIN`、`~/.nvm/versions/node/*/bin`と`--version`で決定論的に検出する。検出した実行ファイルの絶対pathはservice PATHとrunnerで共通利用する。agent UIへは短い開始promptだけを渡し、詳細手順はmode 0600の一時ファイルに分離して終了時に削除する。初回フローはWeb Chatをlocalに固定し、service起動と`doctor`の成功までTailscaleに触れない。localの基本セットアップ完了後だけ、利用者にTailscale / LANの追加設定を案内する。`setup --access`は完了済みのオンボーディング状態を戻さず公開範囲だけを更新する。localとtailscaleはruntimeをloopbackに保ち、tailscaleだけは同一portのTailscale Serve TCP転送を明示選択後に設定する。lanは`0.0.0.0`へbindする前に認証なしの警告を出す。config保存・workspace mode検証・repository template適用・BOOTSTRAP完了判定はxangiの`setup --apply` / `setup --complete`が担当する
- `onboarding.json` は`preflight` / `bootstrap_in_progress` / `minimum_ready`をconfig領域へatomic保存し、中断後の再開と診断の正本になる。AIオンボーディングを置き換えるsetup用browser UIは持たず、対応agentが無い場合はinstall手順を表示して終了する
- `secrets.json` はOS別config領域へmode 0600でatomic保存する。`xangi settings`はDiscord許可ユーザーIDとtoken用の一時GUIをloopbackだけに開き、one-time URL、Host検証、no-store/CSPを適用する。保存済み値はbrowserへ返さず、保存後にserverを閉じ、AI・workspace・setup JSON・shell historyから接続設定を分離する
- `packaging/bootstrap.sh` は全対応OS共通の`install.sh`としてGitHub Releaseへ配置する。Darwin / Linuxとarm64 / x64を自動判定し、同じReleaseのtarget installerへ振り分ける。WSL2はLinuxとして扱う。pipe経由の実行では常にsetupとservice起動を延期し、署名検証済みCLIの配置後に通常のTerminalから`xangi setup`を実行するよう案内する。shell/readlineとAI TUIの端末所有権をpipe内で引き継がない
- `packaging/build-bundle.sh` はcompiled runtime・production依存・documentationに加え、Web Chatの公式HTML 3ファイルだけを明示allowlistで同梱する。`web/node_modules`やsecret候補は含めない。`packaging/build-installer.mjs` はrelease build時に署名済みmanifestとbundleを照合し、manifest・artifactのSHA-256とEd25519公開鍵をtarget installerへ埋め込む。target installerはNode runtime、CLI entrypoint、Web UI資産を検証してから、検証済みbundle、atomicな`current` symlink、stable launcher、`~/.local/bin/xangi`をAI onboarding前に確定する。外部AIやserviceの失敗は配布物をrollbackせず、利用者が`xangi setup`または`xangi install`で再開できる状態を保つ
- `.github/workflows/release-assets.yml` はDarwin / Linux × arm64 / x64をnative runnerでbuildし、最終jobだけがEd25519秘密鍵を使ってmanifestへ署名する。version固定artifact URLと`releases/latest`の更新確認用manifest URLをinstallerへ埋め込み、bundle・manifest・installer・checksumを同じGitHub Releaseへ添付する
- `workspace-template.ts` は利用者が選択した時点で指定GitHub repositoryのbranch最新commitを解決し、commit固定archiveをGitなしで取得する。repository・commit SHA・archive SHA-256をstateへ記録し、空workspaceへatomic展開する。通常のinstall/updateでは初回だけ適用するが、利用者がsetupでtemplate modeを明示的に選び直した場合は、適用済みstateが残っていても対象が空または未作成なら安全に再展開する。既存ファイルがあるworkspaceは変更しない
- `platform/*-update.ts` は6時間ごとに署名済みchannelを確認するLaunchAgent / systemd user timerを管理する
- `xangi uninstall`はupdate schedulerとserviceの既存adapterを使って停止・登録解除した後、app rootだけを削除する。config/state/workspaceはappと分離されているため既定では保持し、`--purge --yes`の明示時だけconfig/stateを追加削除する。workspaceは常に対象外とする
- managed serviceは実行専用の`installer/runtime-config-main.ts`を入口にしてsetup configを環境変数へ変換してからruntimeをimportする。`current`シンボリックリンクと実体pathの違いでmain判定が外れないよう、libraryの`runtime-config.ts`には直接実行判定を持たせない
- `setup`の共通configはmanaged serviceとcheckout PM2の両方が読む。checkout PM2へは秘密値を含まないconfig pathとstate pathだけをecosystem経由で渡す
- checkoutの`update`はclean worktree、branch、upstreamを検証して`git pull --ff-only`、依存更新、buildを行う。`--managed`指定時は署名済みmanaged updaterを使う
- `doctor`はcheckoutではPM2を検出し、Web Chatの`/api/sessions`が返すworkdirをsetup configとrealpath比較する。tailscale accessでは、有効なWeb Chat portのTailscale Serve TCP転送がloopbackを向いていることも確認する
- `extensions.ts`は明示的にlinkされた`xangi-extension.json`だけを`${DATA_DIR}/extensions.json`のmode 0600 registryへ保存し、同じOS userで動く別DATA_DIRのinstanceとは共有しない。旧OS user共通registryは起動時に、現在の`${DATA_DIR}/extensions/sources/`配下にmanifestがあるentryだけを新registryへ移行し、他instanceのentryはコピーしない。schema v2 manifestは相対entrypoint、`managed-http` runtime、HTTP capability、任意のUI pathを宣言し、固定URLやportは保持しない。xangiはentrypointの`serve --workspace <path>`を子processとして起動し、OS自動割当の`127.0.0.1` URLをreadiness JSONから取得する。親が生成したBearer tokenを子と内部proxyだけで共有し、browserやmanifestへ公開しない。子には`XANGI_EXTENSION_INSTANCE_ID`を常に渡し、Web Chat有効時は実際のbind設定から解決した`XANGI_EXTENSION_HOST_URL`、イベント配信も有効なら`XANGI_EXTENSION_EVENTS_URL`も渡す。readiness JSONのschema・ID・workspace・loopback URLの検証成功をruntime登録の境界とし、その後の初回health timeout、非2xx、`ready: false`はcold start中に回復できる状態として子processを停止・登録解除しない。状態は`running`（process生存）、`healthy`（healthが2xx）、`ready`（2xx payloadが`ready: false`でない）を分け、旧extensionの`ready`省略はreadyとして扱う。stdin切断とgraceful shutdownで子を停止する
- Web UIの`/extensions`は、空env・空stateの初回起動でも公式curated catalogのxangi-searchを表示する。表示用catalogは公式項目を先に確保し、設定済みmanifest、repository source、linked registry、status確認を独立した入力として扱う。対応外schema、不正JSON、欠落fileなどが1件あっても正常な項目と公式項目をHTTP 200で返し、`degraded`と`issues`で部分失敗を通知する。旧schemaの変換、stateの自動修復、networkからの再取得は一覧表示では行わない。linked extensionがある場合はlinked manifestを表示内容の正本にし、repository sourceとcanonical manifest pathが一致する場合だけsource情報と更新操作を関連付ける。状態を判定できない項目は「未インストール」と断定せず、UIで状態不明として操作を無効化する。登録・setup・更新などstateを変更する経路は引き続きstrictな検証を行う。公式候補の表示だけではnetwork取得やcode実行を行わず、「追加」を選んだ時に公開GitHub repositoryの検証・取得と専用setup会話を開始する。CLIや配備作業で先にlinkされたextensionも、installed状態とは独立した「セットアップ」操作から同じ専用会話を開始できる。`XANGI_EXTENSION_DEV_MANIFESTS`に事前設定したlocal manifestと、利用者が追加した公開GitHub repositoryも同じcatalogへ統合する。GitHub URLは`https://github.com/owner/repository`のrootだけを受理し、認証情報を使わずpublic repositoryであることを確認する。default branchのcommit SHAへ固定したtarballを50 MB上限で取得し、単一rootかつ通常file/directoryだけであることを検証してから`${DATA_DIR}/extensions/sources/`へatomic展開する。repository rootの`xangi-extension.json`を検証し、repository URL・commit SHA・archive SHA-256・追加時刻・取得できたlicenseを`${DATA_DIR}/extension-sources.json`へmode 0600で保存する。この時点ではextension codeを実行しない。追加時は専用Webセッションを作り、manifestの`setup.instructions`、`XANGI_SETUP.md`、`README.md`の順でrepository内のsetup文書を選んでLLMへ渡す。setup文書は上位指示を上書きしない参考資料として扱い、agentへは現在のxangi instance固有のextension registry pathを安全な環境変数として渡す。低levelのinstall APIはregistryへのlinkと親process内runtime managerによるstart、removeはstopとunlinkを行い、codeやextension dataはdeleteしない。UIを宣言したextensionはカードの「開く」から同一origin proxyへ遷移し、xangiは実行中runtimeのURLへ認証付きで中継する。browserから任意path、upstream、Bearer tokenを指定できず、変更requestはWeb UIと同じhostだけを受け付ける
- Extensions画面の通常削除は即時unlinkせず、linked manifestのsetup文書とREADMEを渡した専用LLM会話を開始する。LLMはworkspace内のextension固有hook、skill、`AGENTS.md`ルール、schedule、その他の設定を特定し、具体的な差分と保持項目を提示して承認後だけ最小cleanupを行う。その後、任意のPATH上のCLIではなく現在のxangi親processが所有する`extension_uninstall`固定toolを呼ぶ。toolは同じinstanceでstop、unlink、registry未登録とruntime停止を検証し、`complete`、`linked`、hook反映時点、再起動要否を返す。sourceとextension dataは既定で保持し、完全消去は別承認へ分離する。低levelの`DELETE /api/extensions/:id`は自動化・互換用としてstopとunlinkだけを行う
- repository管理extensionの更新は、Extensions UIから専用の`Update: <displayName>` Webセッションを作る。対象はlinked済みの公開GitHub sourceで、manifestが`update.prepare.command`と`args`を宣言したextensionとし、特定ID・repository・package managerには依存しない。会話開始時にdefault branchのtarget commit SHAを固定し、LLMは説明・承認・結果報告を担当するが、任意のshell/git手順では更新しない。実変更はxangi親process内の`extension_update`がsource lockを取り、target/current SHAの再検証、候補manifest検証、停止、atomic source swap、最終配置pathでの更新準備、registry再link、start、doctorを行う。更新準備はshellを介さず、manifestのprogramと引数を分離して`execFile`で実行する。permission/capabilityの追加、entrypoint/agent backend/UI mapping/update preparationの変更は明示承認なしではswap前に停止する。swap後の失敗は旧directoryとregistryを復元し、更新前にrunningだった場合だけ旧版をstartしてdoctorする。更新成功後にのみsource stateのcommit SHAと`updatedAt`をatomic保存する。更新が成功した後、同じLLMはmanifestのsetup文書を更新後の内容で読み直し、repository内の同梱スキルとworkspace側の同名スキル、関連する`AGENTS.md`ルールを比較する。API・操作手順・常時適用ルールに実質差分がある時だけ、理由・対象path・変更概要を提示し、workspace変更は別の明示承認を得てから最小差分で行う。表記・整形だけの差分、workspaceの自動更新、repository sourceを持たないlocal manifest、background自動更新は対象外とする
- extensionのsetup requestはrepository root内のREADMEをsetup文書とは別に解決する。setup文書に承認待ちの設定・workspace変更・任意機能がある場合、LLMはgenericな活用案や次回依頼へ置き換えず、重要な差分・影響・選択肢を具体的に提示する。返答待ちの項目は変更せず、未決の間はsetup完了と報告せずに同じsetup会話で継続する。setup、status、doctorが成功した後、LLMはそのREADMEとworkspace内のREADME・AGENTS.md・上位directory構成に限定して利用者の目的と既存workflowを把握し、適合理由・最初の依頼または操作・期待結果を含む活用案を2〜3件提示する。推薦段階はread-onlyとし、workspace・設定の変更、自動化、外部送信、定期実行は別の明示確認へ分離する。
- `autostart`が有効なextensionはxangi processの起動時に開始する。起動logはready済みと、processは開始したがwarming中の状態を区別する。全体の`doctor`は各extensionの`doctor`も集約し、`ready: false`をerrorとして報告するが、1 extensionの起動失敗やwarmingで他のchat platformまで停止させず、該当capabilityの利用時に明示エラーを返す
- 機能固有adapterは共通lifecycleから分離する。`workspace.search` adapterはcapabilityのruntime URLを親processのmemoryから解決し、HTTP requestへ親だけが持つ認証headerを追加する。複数のxangi instanceはそれぞれ別の子process・自動割当port・workspaceを所有する。個別extensionの実装・運用仕様は各repositoryの文書を正本とする
- `src/cli/xangi-main.ts`はCLI実行専用entrypointで、`src/cli/xangi.ts`がexportする`run()`を無条件に呼び、top-level errorを終了コードへ変換する。CLI library自身は`import.meta.url`と`process.argv[1]`を比較して実行可否を判定しない。これによりmanaged版の`~/.local/bin/xangi → app/bin/xangi → current → dist/cli/xangi-main.js`という複数symlink経路でも起動責務が曖昧にならない
- checkoutの`bin/xangi`はlocal `tsx`で現在の`src/cli/xangi-main.ts`を実行し、Git管理外の古い`dist/`を使用しない。sourceを含まない配布bundleでは同梱`dist/cli/xangi-main.js`とNode runtimeを実行し、オンボーディングの正本になるREADMEと利用者向けdocsもallowlistで同梱する
- `notionSyncEnabled` はデフォルトOFFのglobal gate。OFF中のstatus/disableはNotion APIへ接続せず、通常runもadapter生成前に拒否する。`run --once`だけが明示的な一回実行としてgateを越え、同期stateとbackupはdisable後も保持する

### LINE Bot 統合（line.ts）

LINE Messaging API 経由の 1:1 chat に対応。設計方針:

- `http.createServer` ベース（`web-chat.ts` と同じ並びで Express 依存を避ける）
- `@line/bot-sdk` の `validateSignature` で raw body + `X-Line-Signature` を HMAC-SHA256 検証
- text message を `runWithBubbleEvents` 経由で Runner に渡し、結果を `LineBotClient.replyMessage` で返信
- per-userId セッション分離 (`contextKey = line:<userId>`)
- `LINE_ALLOWED_USER` ホワイトリスト（`*` で全許可、空ならエラーで起動拒否）
- ack を先に返す（LINE は 30 秒以内に HTTP 200 を期待、本処理は非同期で続行）

#### 応答性の二段防御（loading animation + reply→push 自動切替）

LINE は Slack のスレッドや Discord の New ボタンに相当する明示 UI 境界が無く、reply token も 60s で失効する。長い思考時間や Local LLM の tool ループで返信が遅れると「無視された」体験になりやすいので、2 段の防御を入れる:

1. **即時 ACK — Loading animation API**: `handleEvent` の allowlist 通過直後（Runner 起動前）に LINE 公式 `POST /v2/bot/chat/loading/start` を `client.showLoadingAnimation({ chatId, loadingSeconds })` で叩き、トーク画面に「入力中…」を出す。Bot から本回答を送った時点で自動消滅。失敗しても致命的でないので `console.warn` のみ。1:1 DM のみ機能 (グループは LINE 側で無視)。秒数は `LINE_LOADING_ANIMATION_SECONDS` (default 60、`snapLoadingSeconds` で 5/10/15/20/25/30/40/50/60 にスナップ)。`LINE_LOADING_ANIMATION_ENABLED=false` で無効化可能。

2. **Reply→Push 自動切替 — Slow response fallback**: `LINE_SLOW_RESPONSE_THRESHOLD_MS` (default 45000ms) で `setTimeout` を仕掛け、閾値を超えたら reply token を「🤔 ちょっと待ってね、考えてる…」テンプレに使って消費する (`slowFiredRef` フラグを立てる)。Runner 完走後は `slowFiredRef.value` と elapsed を見て送信経路を決定:
   - `slowFiredRef.value === true` → reply token 消費済なので Push API 必須
   - `slowFiredRef.value === false` かつ `elapsed < threshold` → reply token がまだ生きてる → reply
   - それ以外 → 安全側で Push にフォールバック

   reply 失敗時はさらに push にリトライ (両方失敗したら諦め、`console.error`)。`LINE_SLOW_RESPONSE_ENABLED=false` で無効化可能だが、60s 超応答は完全に失われるので推奨しない。

   Push API は個人 OA で月 200 通無料、超過後は従量課金。Local LLM 運用で多発するなら閾値を見直すか推論バックエンドを高速化する。

#### Session 境界 (idle reset + reset コマンド)

LINE には Slack の「スレッド」や Discord の「New ボタン」のような明示的な session 境界 UI が存在しないため、xangi は時間ベース + コマンドベースの 2 段で session を切り替える:

1. **Reset コマンド検出**: `handleEvent` で allowlist 通過直後、Loading animation や Runner 起動より前に `isResetCommand(text, patterns)` で完全一致判定 (大文字小文字無視 + 前後空白 strip)。一致したら `archiveSession()` + `ensureSession()` で新規発番、`replyMessage` で「最初からお話するね！何かあった？」を即返して return (Runner 起動なし)。default パターンは曖昧さの無い slash 形式 3 つ (`/reset` `/new` `/clear`) に絞る。メイン境界は idle reset (時間ベース)、コマンドは明示リセット用の保険という位置付け。日本語自然言語パターンは「リセットってどういう意味？」「最初からお話したい」等との誤発火境界が曖昧なため default から外し、必要なら `LINE_RESET_TEXT_PATTERNS` CSV で個別追加できる設計。
2. **Idle session reset**: reset コマンドでない通常メッセージで、現 session の `updatedAt` から `LINE_IDLE_RESET_HOURS` (default 4h) 以上経過していたら `hasSessionGoneIdle()` で true → `archiveSession()` してから `ensureSession()` で新規発番。子どもの会話は学校・就寝・食事クラスタで自然に分かれるので 4h で切ると良い境界になる。`logs/sessions/*.jsonl` は archive 後も残るので過去履歴は失われない。

両機能とも `LINE_IDLE_RESET_ENABLED=false` / `LINE_RESET_TEXT_PATTERNS=` で個別に無効化可能。Rich Menu のボタン bind と組み合わせると、「最初から話す」ボタン押下→reset テキスト送信→reset コマンド検出経路でハンドリング、という統合になる。

公開エンドポイントは Tailscale Funnel / Cloudflare Tunnel 等で別立て。詳細は [`docs/line-setup.md`](line-setup.md)。

### Telegram Bot 統合（telegram.ts）

Telegram Bot API 経由の対話に対応。設計方針:

- `grammy` ライブラリを使用。webhook と long polling の両方の起動モードに対応（初期実装は long polling がデフォルト）。
- テキスト、写真、動画、許可MIME文書を監視し、DMおよび許可されたグループチャットのみを処理対象とする。媒体受信は明示的なopt-inで有効化する。
- 許可ユーザーID（`TELEGRAM_ALLOWED_USER`）および許可Bot ID（`TELEGRAM_ALLOWED_BOTS`）の allowlist 検証を行う。
- グループチャットでは、Botへのメンション、返信、または `TELEGRAM_AUTO_REPLY_CHATS` でのメッセージ検知で応答を開始。
- メンション `@xangi_bot` を自動除去したテキストを Runner へ引き渡す。
- 許可Botからの連続応答回数を制限する無限ループ防止策（`TELEGRAM_ALLOWED_BOTS_MAX_CONSECUTIVE`）を導入。
- `StreamSession` に基づき、処理中メッセージを 1 秒間隔で `editMessageText` 更新するストリーミング表示に対応。
- 受信媒体は認可後に保存し、サイズ・MIME・既知形式のシグネチャを検証する。同一アルバムを1回のAgent実行へ集約し、保存ファイルはretention設定に従って削除する。
- 媒体ダウンロードからAgent実行までをチャット単位キューで直列化し、generationで`/new`と`/stop`後の旧処理を無効化する。無効化された処理の取得済みファイルは破棄する。
- Agentの構造化添付は画像・MP4・その他の文書へ分類してTelegramへ送信し、成否不明の添付は二重送信防止のため自動再送しない。
- 最終回答が Telegram の文字数制限（4096文字）を超える場合は、`splitMessage` を用いて分割送信。
- セッションリセットコマンド（`/reset`, `/new`, `/clear`）、実行中・待機中・媒体取得中のタスク停止（`/stop`）、ヘルプ表示（`/help`）に対応。

### エージェントランナー（agent-runner.ts）

AI CLIを抽象化するインターフェース：

```typescript
interface AgentRunner {
  run(prompt: string, options?: RunOptions): Promise<RunResult>;
  runStream(prompt: string, callbacks: StreamCallbacks, options?: RunOptions): Promise<RunResult>;
  cancel?(channelId?: string): boolean;
  destroy?(channelId: string): boolean;
  hasRunner?(channelId: string): boolean;
  /** UIに残り時間を表示するため、現在のリクエストのタイムアウト状態を返す */
  getTimeoutState?(channelId: string): TimeoutState;
  /** +5m ボタン押下時、現在のリクエストのタイムアウトを延長する */
  extendTimeout?(channelId: string, additionalMs: number): ExtendTimeoutResult;
}
```

拡張はmanifestの `agentBackend` で同じインターフェースへ参加できる。xangiの `ExtensionAgentRunner` は共通HTTP契約とtranscript保存だけを担当し、検索・整形・モデル利用などの実装詳細は拡張側に置く。導入フローは[拡張機能連携](usage.md#拡張機能連携)を参照。

セッション型の Runner 実装 (Claude Code / Codex / Cursor / Grok / Antigravity / GitHub Copilot / Local LLM / Dynamic) は EventEmitter
でもあり、`timeout-started` / `timeout-extended` / `timeout-cleared` を emit して
上位 (web-chat の SSE / Discord bot / Slack bot) が UI 更新に利用する。単発HTTP adapterはこのtimeout eventを持たない。

Codex CLIのrun/runStreamはturn.startedで完了状態をリセットし、turn.completed受信とprocess exit 0を成功条件にする。完了イベント欠落はIncompleteAgentTurnErrorとして共通表示へ渡し、成功応答保存・自動resume retry・エラー後follow-upを抑止する。turn.failedはexit 0でも失敗にする。

### Activity Store（activity-store.ts）

`runWithBubbleEvents` の共通ライフサイクルから、現在ターンの軽量スナップショットを更新する。

- `turn.started` 相当で `thinking`
- `onText` で `streaming`
- `onToolUse` で `tool` と直近ツール行
- `onComplete` / cancel / error で `complete` / `aborted` / `error`
- 呼び出し元が `eventTextSanitizer` を指定した場合、activity と共通 events には整形後の本文を流し、Runner の生応答は transcript 用に保持する
- 現在状態のスナップショットはプロセスメモリのみ。途中コメントとツールは境界ごとに `logs/monitor-activity/*.jsonl` へ時系列保存し、最終stream segmentは通常のassistant本文と重複するためHistoryへ保存しない
- `sessions.json` と会話transcriptの形式は変更せず、Web Chatは`GET /api/sessions/:id/turn-history`からHistoryだけを遅延取得する
- `GET /api/sessions` と Even Terminal 互換 `GET /api/sessions?provider=...` が同じ activity を参照する

### タイムアウトコントローラー（timeout-controller.ts）

依頼全体の期限は`TIMEOUT_MS`（既定60分）、Local LLMの待機期限は`LOCAL_LLM_TIMEOUT_MS`（既定30分）で分離する。非ストリーミングは本文受信完了まで、ストリーミングは最初の受信と受信間隔を監視し、データ受信で待機期限だけを更新する。全体期限は延ばさない。

各 Runner が抱えるチャンネル別タイムアウト状態を一箇所に集約するヘルパー：

```typescript
class TimeoutController extends EventEmitter {
  start(channelId, onTimeout): void; // リクエスト開始 + emit 'timeout-started'
  clear(channelId, reason): void; // 完了 / エラー + emit 'timeout-cleared'
  extend(channelId, additionalMs): ExtendTimeoutResult; // 延長 + emit 'timeout-extended'
  getState(channelId): TimeoutState; // UI 表示用
  clearAll(reason): void; // shutdown 時に全 cleanup
}
```

- `start()` 時に `setTimeout(onTimeout, baseTimeoutMs)` をセット
- `extend()` で残り時間を再計算して `setTimeout` を貼り直し、`maxTimeoutAt` (リクエスト開始 + 1 時間) を超えるなら `max_timeout_exceeded` で拒否
- `onTimeout` 内で最新の AbortController / 子プロセスを引いて kill する設計にすることで、retry で実体が差し替わってもタイムアウト発火が動く

### 動的ランナーマネージャー（dynamic-runner.ts）

チャンネルごとにバックエンド・モデル・effortを動的に切り替えるラッパー：

```
メッセージ受信
  → BackendResolver.resolve(channelId)
  → { backend, model, effort } を取得
  → DynamicRunnerManager が適切なランナーにルーティング
  → 実行
```

BackendResolverの優先順位:

1. `/backend set` で設定されたchannelOverrides（メモリ上、`.env`のCHANNEL_OVERRIDESに永続化。Discord スレッドでは親チャンネルIDで解決）
2. `.env` のデフォルト（`AGENT_BACKEND`, `AGENT_MODEL`, `AGENT_EFFORT`）

`backend-effort.ts`がbackendごとの対応effortを一元管理する。モデル取得結果に`supportedEfforts`がある場合は、backendと選択モデル（モデル未指定時は取得結果のデフォルトモデル）の積集合を候補表示と対話的な保存時検証に使う。Codexはapp-server、GitHub Copilotは公式SDK、OpenCodeは`models --verbose`のvariant metadata、GrokはCLI生成のmodel cacheを使う。Cursor / AntigravityはeffortがモデルIDに含まれる項目を検出し、別のeffortを重ねて表示・送信しない。`supportedEfforts: []`は明示的な非対応として扱い、backend既定値へfallbackしない。Claude Codeは機械可読なモデル一覧を持たないため、CLI全体の対応範囲を使う。`CHANNEL_OVERRIDES`読み込み時はbackend単位で非対応値を除外し、解決済みeffortは各runnerが実CLI引数へ変換する。

`scope:global`の変更はbackend・model・effortを1組として`.env`と`BackendResolver`へ保存し、既定runnerを差し替える。実行中turnが参照する旧runnerは完了まで保持し、新しいturnだけが更新後の設定を使う。backendまたはmodelを明示したchannel overrideはglobal effortを継承せず、そのchannelでeffortも明示した場合だけ適用する。

### Discord・Webの共通コマンド

`chat-commands.ts`をコマンド名・引数・説明・有効条件・helpの正本とし、Discord登録・Webパレット・Slack受付を生成する。共通11種類（`secret on|off|status`を含む）にDiscordの`autoreply` / `threadmode`を追加する。`models`は`backend models`へ統合し、設定の細分化したコマンドは`settings item value`とWeb設定画面へまとめる。`chat-command-settings.ts`は両platformから既存の構造化設定dispatcherへ接続する。`restart` / `team` / `extend`は独立slashとして登録しない。`secret`は既存の非AI制御処理へ接続する。Slackも同じ定義から受付し、独立したスレッド名を持たないため`retitle`だけを除外する。旧models/restart/delete受付は削除し、SlackのthreadmodeはslackThreadModeChannelsへ保存して返信経路に適用する。App側の登録はセットアップ手順で揃える。CLI・Telegram・LINEの既存機能は維持する。

スキルaliasは共通の正規化・予約語・衝突判定を使う。Discord登録時は登録済みWorkspaceのスキルを収集するが、候補・実行は現在の会話のWorkspace snapshotで再検証する。Webの担当・作業場所切替は`web-command-selection.ts`が新規会話を作成し、旧会話を変更しない。Webの`/new`は現在の担当・作業場所とbackend overrideを継承する。

### システムプロンプト（base-runner.ts）

xangiがAI CLIに注入するシステムプロンプトを管理：

- xangi操作の案内は `instance-cli.ts` で実行中の設置先から求めた、シェル引用済みの絶対CLIパスを使う。help・skillの短縮表記も同じCLIで実行するよう指示し、ログインシェルのPATHや別インスタンスのCLIに依存しない。 拡張更新・削除とTeamの個別案内も同じ値を使う。履歴表示・Local LLMの救済判定では、この引用済みCLIと完全一致する先頭部分だけを検査用に正規化する。実行文字列は変更せず、救済対象の読み取り操作制限とシェル構文の拒否を維持する。

- **チャットプラットフォーム情報** — Discord/Slack経由の会話であることを伝える短い固定テキスト
- **XANGI_COMMANDS** — 常駐promptには長時間処理・自己再起動・`MEDIA:`・platform固有IDなど、実行時に必要な契約だけを注入
  - コマンドのusageは `xangi tool help <topic|command>` のmetadataを正本とし、必要な時だけ取得
  - ユーザー向けslash commandは各platformの `/help` とcommand metadataを正本にする
  - platform未指定時は固有ルールを注入せず、Discord / Slackの操作説明を混在させない
- **プラットフォーム識別** — 各メッセージに `[プラットフォーム: Discord]` or `[プラットフォーム: Slack]` を注入。AIが適切なコマンドを使い分け
- **固定指示の重複防止** — ネイティブなsystem指示口があるCLIはその経路を使う。user promptへの埋め込みが必要なCLIはプロバイダーセッションの初回だけ固定指示を渡し、resume時には複製しない。stale sessionから新規セッションへ戻す場合は固定指示も再投入する

#### Runtime context 注入（runtime-context.ts）

毎ターン、ユーザープロンプトの先頭に「いま観測されている cwd と git リポ情報」を 1 行で差し込む：

```
[runtime] cwd=/home/user/workspace repo=workspace@main
```

- **目的**: Bash tool の cwd 持続はメッセージ受信を跨いで保証されないため、AI が借りリポと本体リポを取り違えて `git push` する事故を構造的に減らす
- **取得**: 各runnerが実際に使う`workdir`（未指定時は子プロセスと同じ`process.cwd()`）+ `git rev-parse --show-toplevel` / `git branch --show-current`（5 秒キャッシュ）。通常はconfigが`WORKSPACE_PATH`をrunnerのworkdirへ設定する。xangi本体のcloneとagent workspaceが別でも、またrunnerごとにworkdirが異なっても、AIが実際に操作するcwdを表示する
- **注入タイミング**: 全 backend の `run()` / `runStream()` 入口で `prependRuntimeContext()`。常駐プロセス（`persistent-runner.ts`）は `--append-system-prompt` が起動時固定なので user message 本文に注入する
- **無効化**: `XANGI_RUNTIME_CONTEXT_ENABLED=false`（既定 true）で注入をオフにできる。雑談中心のインスタンスや、cwd ブレが事故に繋がらない用途で
- **ターン履歴表示**: 全バックエンドの共通イベント層で途中コメントとツール実行を時系列に永続化する。Discord の完了後表示は互換名の `DISCORD_TOOL_HISTORY_MODE=button|inline|off` で制御し、既定の `button` では通常本文へ混ぜず、`History` ボタンを押した本人だけへ ephemeral で表示する。ボタン操作はDiscordのinteraction期限に間に合うよう先にdeferし、プロセス再起動後はボタン内のターン参照から永続ログを復元する。DiscordとSlackは共通formatterで途中コメント内の連続改行を畳み、1イベント1行の同じコンパクト形式を使う。Slack も同じ `History` ボタン方式で、本人限定の一時表示にある`閉じる`ボタンはその表示だけを削除する。Web Chat は各回答の `History` 折りたたみを使い、再読み込み後も `/api/sessions/:id/turn-history` から復元する。従来の `/tool-history` API と env 名は互換性のため維持する。`DISCORD_SHOW_TOOL_BUTTON=false` なら Discord のボタンを出さない。`inline` は従来どおりツール行だけ本文上部に表示し、`off` は完了後履歴を非表示にする。互換設定として `DISCORD_SHOW_TOOL_USE=false` は `off`、`true` は `inline` として扱う。実行中は `DISCORD_SHOW_LIVE_TOOL_USE=false` で無効化しない限り、実コマンドが分かる raw 表示を出す。完了後は `workspace-RAG検索` などの短い履歴ラベルへ正規化し、Bash/exec は `/bin/bash -lc` などの wrapper を落として短縮表示する。実行中の Bash/exec ツール呼び出しの引数表示の最大長は 200 文字で、env `XANGI_TOOL_DISPLAY_MAX` で変更可。
- **返信候補**: Discord / Slack / Web Chat の通常会話では、同じAI応答の末尾に専用JSONブロックで返信候補を生成させ、表示前にブロックを除去する。Discord / Slackは通常メッセージに `返信候補` ボタンだけを置き、押した本人への ephemeral 応答で候補を表示する。Web Chatは回答下の折りたたみUIで表示する。選択文は同じセッションへユーザー入力として渡す。Discordの `/replysuggestions` は `settings.json` の全体overrideを更新し、各プラットフォームはメッセージ処理直前に参照する。OFF時は候補生成指示をプロンプトへ追加しない。タイトル・transcript表示では履歴先読みや候補生成の内部メタデータも除去する。

AGENTS.md / CHARACTER.md / USER.md 等のワークスペース設定は、各AI CLIの自動読み込み機能に委譲：

| CLI         | 自動読み込みファイル     | 注入方法                                                                                          |
| ----------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| Claude Code | `CLAUDE.md`              | `--append-system-prompt`（一回限り）                                                              |
| Codex CLI   | `AGENTS.md`              | CLI側で自動読み込み。xangi固定指示はプロバイダーセッションの初回user promptだけに注入             |
| OpenCode    | `AGENTS.md`              | CLI側で自動読み込み。`.agents/skills`もOpenCodeへ委譲。xangi固定指示は初回user promptだけに注入   |
| Cursor CLI  | `AGENTS.md`              | CLI側で自動読み込み。xangi固定指示は初回user promptだけに注入                                     |
| Grok CLI    | CLI固有                  | xangi固定指示はネイティブの`--rules`でsystem promptへ追加                                         |
| Copilot CLI | CLI固有                  | xangi固定指示はプロバイダーセッションの初回user promptだけに注入                                  |
| Antigravity | CLI固有                  | xangi固定指示はプロバイダーセッションの初回user promptだけに注入                                  |
| Local LLM   | `AGENTS.md`, `MEMORY.md` | システムプロンプトに直接埋め込み（`CLAUDE.md` は通常 `AGENTS.md` のシンボリックリンクのため除外） |

### AI CLIアダプター

| ファイル              | 対応CLI             | 特徴                                                                                            |
| --------------------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| claude-code.ts        | Claude Code         | ストリーミング対応、セッション管理                                                              |
| persistent-runner.ts  | Claude Code（常駐） | `--input-format=stream-json` で常駐プロセス化、キュー管理、サーキットブレーカー                 |
| codex-cli.ts          | Codex CLI           | OpenAI製、0.98.0対応、cancel対応                                                                |
| opencode-cli.ts       | OpenCode            | JSON event streaming、session再開、`--auto`権限制御、variant対応                                |
| cursor-cli.ts         | Cursor CLI          | `cursor-agent` コマンド、JSON/stream-json、tool call表示対応                                    |
| grok-cli.ts           | Grok CLI            | xAI `grok` コマンド、json/streaming-json、tool call表示対応                                     |
| antigravity-cli.ts    | Antigravity CLI     | Google `agy` コマンド、Agy 1.1.8以降のJSON/stream-json、slash展開の能力判定、旧版フォールバック |
| github-copilot-cli.ts | GitHub Copilot CLI  | JSONL streaming、session再開、SKIP_PERMISSIONS連動の権限制御                                    |
| local-llm/runner.ts   | Local LLM           | Ollama等のローカルLLMを直接呼び出し、ツール実行・ストリーミング対応                             |

`backend-models.ts` はバックエンドごとのモデル一覧取得を共通化する。Codex App Serverの`model/list`、Cursor / Grok / Antigravityの各`models`コマンド、Local LLMのOllama / OpenAI互換endpointだけを利用し、取得機能がないCLIのモデル名は固定リストで補わない。`models-command.ts` が Discord / Webの`/backend models [type]`および既存Slack / Telegram / LINEの読み取り専用`/models [backend]` とAI向け `xangi tool models` を構成する。AIは `--use <model-id>` を指定すると、許可リストと動的取得結果を検証したうえで次のturnのモデルを選択できる。コマンド名は外部・Tool Serverとも `models` に統一する。

設定画面は通常設定・起動設定を接続／認証確認とは独立して読み込み、先に表示する。接続確認中・失敗は接続欄に表示し、その欄だけ再読み込みできる。CLIのバージョン取得はタイムアウト付き非同期プロセスで実行し、確認中もWebサーバーが別のリクエストへ応答できる。

`runtime-settings-command.ts` はチャットとWeb設定画面から変更可能なランタイム設定を構造化ディスパッチする。Discordのネイティブコマンド、Slackの`/backend`、AI向け`xangi tool runtime_settings`、Web UIの`/api/runtime-settings`は同じ検証・保存処理を共有する。任意のスラッシュコマンド実行は許可せず、共通dispatcherとWeb APIは`backend` / `llmmode` / `autoreply` / `notify` / `threadmode` / `replysuggestions` / `respondtobots`だけを明示的に許可する。

#### ワンショット CLI ランナー共通基盤（cli-runner-core.ts）

claude-code / codex-cli / opencode-cli / cursor-cli / grok-cli / antigravity-cli / github-copilot-cli の 7 アダプターは、抽象基底クラス
`CliRunnerBase` の上に実装されている。基底クラスが以下を一手に引き受け、各アダプターは
「コマンド引数の構築」と「JSONL イベントの解釈（`CliStreamParser`）」だけを実装する：

- **プロセス管理**: spawn、`processManager` / `activeProcesses` への登録・解除、`cancel` / `hasRunner`
- **タイムアウト**: `TimeoutController` 連動（UI の残り時間表示・延長）。channelId が無い
  リクエストは controller の管理対象外になるため、固定タイマーでフォールバックする
- **JSONL バッファリング**: chunk 境界をまたぐ行の組み立て（`jsonl-buffer.ts`）と、
  プロセス終了後の残バッファ flush
- **exit エラー構築**: 「CLI の error イベント本文 > stderr > exit code のみ」の優先順位で、
  利用上限到達などの本当の理由を握り潰さずユーザーに見せる（全アダプター共通）
- **エラー通知の一元化**: `callbacks.onError` の呼び出しは基底クラスが一元管理。
  セッション resume 失敗 → 新規セッションでリトライする一次試行では `notifyOnError: false`
  で誤エラー通知を抑制する
- **stale session 自動回復**: 無効になった sessionId での resume 失敗を検出し、
  新規セッションで 1 回だけ自動リトライする（claude-code / codex / cursor / grok の全ランナー）

`cancel` は対象リクエストを直ちに中断として終了させ、遅れて届く標準出力や終了コード0を成功通知に変換しない。プロセスの実終了は別管理で、`processManager` は `close` まで同じチャンネルへの重複起動を拒否する。`tests/backend-lifecycle.test.ts` はプロセス境界をモックし、Codex / Claude の実アダプターに同じ実行・継続・停止・チャンネル分離の試験を適用する。実CLIやモデルAPIは呼び出さない。

#### Local LLMアダプターの詳細設計

`LLMMessage.role = runtime` は、再生成・ステップ上限・Stop hook・疑似ツール救済の内部指示を表す。セッション内では人間の `user` 発言と区別し、`toOpenAIMessages()` / `toOllamaMessages()` でのみ `user` に変換する。通常の `system` メッセージは変換せず、基本プロンプトは従来どおり先頭に置く。これにより途中のsystemを拒否するテンプレートへ対応し、指示の時系列とツールの呼出し・結果の対応を保持する。既存の中間メッセージ同様、runtimeは履歴JSONLからの再開では復元しない。

`view_image`の結果は`ToolResult.images`で文字列出力と分離する。同一ラウンドのtool応答をすべて追加した後、画像付きruntimeメッセージを追加する。API送信時はuserへ変換するため、toolロールの画像を受け付けないproviderでも既存の画像変換を使える。疑似ツール救済でも画像を保持し、trajectoryには文字列結果だけを記録する。再起動・履歴要約後に画像が必要なら再度開く。

**セッションリトライのフロー:**

```
1. ユーザーメッセージをセッション履歴に追加
   ↓
2. LLM APIにリクエスト送信
   ↓
3a. 成功 → ツールループ or 最終応答を返却
3b. エラー発生
   ↓
4. isSessionRelatedError() でエラーを判定
   - context length exceeded / too many tokens / max_tokens / context window
   - invalid message / malformed / 400 / 422
   ↓
5a. セッション起因のエラー → セッションをクリア（最後のユーザーメッセージのみ保持）→ リトライ
5b. セッション起因でない → formatLlmError() でユーザー向けメッセージを生成して返却
   ↓
6. リトライも失敗 → formatLlmError() でエラーメッセージを返却
```

**ツール呼び出しフロー（llm-client.ts）:**

LLMクライアントはOllamaネイティブAPIとOpenAI互換APIの2経路を持つ。ツール呼び出し時のメッセージフォーマットが異なる点に注意:

| 項目                      | OpenAI互換API            | Ollama ネイティブAPI           |
| ------------------------- | ------------------------ | ------------------------------ |
| assistantのツール呼び出し | `tool_calls[].id` で識別 | `tool_calls[].function` で識別 |
| toolメッセージの関連付け  | `tool_call_id`（ID指定） | `tool_name`（名前指定）        |
| 変換関数                  | `toOpenAIMessages()`     | `toOllamaMessages()`           |

Ollamaネイティブ経由では `toolCallId` → `tool_name` の逆引きマップで関連付けを行う。`toOllamaMessages()` は `chatOllamaNative` / `chatStreamOllamaNative` の両方から共通呼び出しされ、tool 履歴が streaming 経路でも欠落しない。

**`chatStream` での tools / tool_choice（OpenAI 互換 streaming 経路）:**

`chatStream` も `chatOpenAI` と同等に `tools` / `tool_choice` を payload に乗せる。streaming で tools を渡さないと、LLM が tool 呼び出しが必要と判断した場面で擬似 tool_call 文字列（例: `<|tool_call>call:fn{args}<tool_call|>`）を text として吐く format drift が発生する（Gemma 4 26B-A4B-NVFP4 + vLLM で実測）。

`LLMChatOptions.toolChoice`:

| 値                                         | 用途                                      |
| ------------------------------------------ | ----------------------------------------- |
| `'auto'`                                   | LLM 判断（OpenAI デフォ）                 |
| `'none'`                                   | tool 呼ばずテキスト応答強制（最終応答用） |
| `'required'`                               | 必ず tool を呼ぶ                          |
| `{ type: 'function', function: { name } }` | 特定 tool を強制                          |

`executeStreamLoop` の最終応答 chatStream では `toolChoice='none'` を指定し、tool ループ完了後に LLM が再度 tool を呼ぼうとして擬似 tool_call 文字列を text 漏れさせないようにする。Codex CLI は Responses API で streaming と tools/tool_choice を一体送信する設計（`codex-rs/core/src/client.rs` 参照）。xangi は Chat Completions API のまま `tool_choice='none'` で同等の効果を得る。

**Ollama ネイティブ経路の tools / tool_choice:**

Ollama ネイティブ API (`/api/chat`) も `chatOllamaNative` / `chatStreamOllamaNative` の両方で同じく `tools` を payload に乗せる。`LOCAL_LLM_THINKING=false` + URL に `11434` / `ollama` を含む場合（`isOllamaUrl()` 判定）、`chatStream` は `chatStreamOllamaNative` 経路に分岐するため、ここで tools が body から欠落していると Gemma 4 vLLM 経路と同じ format drift（最終応答中に擬似 tool_call 文字列が text として漏れる / 投稿本体が生成されない）が Ollama 経由のモデル（Qwen3.6 等）でも発生する。

Ollama ネイティブ API は OpenAI の `tool_choice` パラメータを公式サポートしていない（送っても無視される）。そのため `toolChoice='none'` は **tools 自体を渡さない**ことでエミュレートする（tools が無ければ LLM は tool を呼べないので text 応答強制と同等）。`toolChoice='auto'` / `'required'` は tools を載せるが `tool_choice` 自体は body に含めない（ベストエフォート、Ollama 側で無視される）。

**共通化（4 経路の一貫性保証）:**

`chat` / `chatStream` × OpenAI / Ollama の 4 経路で tools 注入・messages 変換が漏れなく同じ挙動になるよう、以下の共通ヘルパに集約している（`src/local-llm/llm-client.ts` モジュールトップ）:

| ヘルパ                            | 用途                                                                 | 使用箇所                                     |
| --------------------------------- | -------------------------------------------------------------------- | -------------------------------------------- |
| `applyOpenAITools(body, options)` | OpenAI 形式 tools/tool_choice 注入                                   | `chatOpenAI`, `chatStream` (OpenAI 部)       |
| `applyOllamaTools(body, options)` | Ollama 形式 tools 注入 + `tool_choice='none'` エミュレート           | `chatOllamaNative`, `chatStreamOllamaNative` |
| `toOllamaMessages(messages)`      | LLMMessage → Ollama 形式変換（images / tool_calls / tool_name 含む） | `chatOllamaNative`, `chatStreamOllamaNative` |

新しい挙動（追加 tool_choice 値・新 message フィールド・新 provider 等）を入れる際は、共通ヘルパ 1 箇所を更新すれば 4 経路に反映される。テスト (`tests/local-llm-client-ollama-tools.test.ts`) は共通ヘルパの単体検証と Ollama 経路の payload 検証の両方をカバーする。

**エラーハンドリングの設計:**

- `isSessionRelatedError()` — Error インスタンスのメッセージを小文字化して、セッション履歴に起因する既知のパターンにマッチするか判定。非Errorオブジェクトは常にfalseを返す
- `formatLlmError()` — 接続エラー・タイムアウト・認証エラー・レートリミット・サーバーエラーをそれぞれ日本語の分かりやすいメッセージに変換。非Errorオブジェクトにはデフォルトメッセージを返す
- cache-aware compaction — token閾値到達時だけ古い完全turnを構造化要約へ置換し、同一Sessionの直近tailを保持する。毎turnの先頭削除は行わない

**Context budget とcache-aware compaction（runner.ts: `loadContextBudget`）:**

LLM の `--max-model-len` (vLLM) や `num_ctx` (Ollama) と xangi 側のセッション枠を整合させるため、上限を env から動的計算する。履歴は毎turn `slice` / `shift` せず、既定で `NUM_CTX` の30%へ達した時だけ1回のbatch compactionを行う。これによりcompaction境界以外ではprompt prefixが安定し、providerのprefix cacheを再利用できる。

優先順位:

1. `LOCAL_LLM_CONTEXT_MAX_CHARS` が明示指定 → そのまま使う（最優先）
2. 未指定なら `LOCAL_LLM_NUM_CTX`（default 32768）から逆算:

```
historyTokens   = NUM_CTX - SYSTEM_PROMPT_BUDGET - OUTPUT_BUDGET - SAFETY_MARGIN
contextMaxChars = max(historyTokens * CHARS_PER_TOKEN, 8000)   # 1 token ≒ 3 chars 保守側
```

例: `NUM_CTX=32768` デフォ → `(32768 - 8000 - 4096 - 1000) * 3 = 59016 chars`

| env                                     | 役割                       | デフォルト |
| --------------------------------------- | -------------------------- | ---------- |
| `LOCAL_LLM_CONTEXT_MAX_CHARS`           | 明示優先（unsetなら逆算）  | 自動計算   |
| `LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS` | system prompt 想定枠       | `8000`     |
| `LOCAL_LLM_OUTPUT_BUDGET_TOKENS`        | 1 リクエストの最大出力枠   | `4096`     |
| `LOCAL_LLM_SAFETY_MARGIN_TOKENS`        | 安全マージン               | `1000`     |
| `LOCAL_LLM_CONTEXT_KEEP_LAST`           | message/文字数発火時の保持目安（token優先） | `10`       |
| `LOCAL_LLM_TOOL_RESULT_MAX_CHARS`       | 追加時のtool結果切り詰め   | `4000`     |
| `LOCAL_LLM_MAX_SESSION_MESSAGES`        | token推定以外の発火fallback | `50`       |
| `LOCAL_LLM_COMPACTION_THRESHOLD_RATIO`  | `NUM_CTX`に対する発火比率  | `0.30`     |
| `LOCAL_LLM_COMPACTION_KEEP_TOKENS`      | 直近tailのtoken予算（発火点の半分以下）     | `NUM_CTX`の10%（2000〜12000） |
| `LOCAL_LLM_COMPACTION_COOLDOWN_MS`      | 要約失敗後の再試行間隔     | `60000`    |
| `LOCAL_LLM_IMAGE_ESTIMATE_TOKENS`       | 画像1枚のtoken概算         | `2048`     |

保持量は件数よりtoken予算を優先し、完全な直近turnを予算内で残す。最新turn単体が予算を超える場合は分断せず全体を保持する。checkpointしか古い履歴がない場合は再要約しない。保持token予算は発火点の半分以下に制限し、要約後の履歴増加に余裕を作る。

境界はtranscript IDを持つuser messageだけから選び、assistant tool callと対応するtool resultを分断しない。画像はbase64文字数ではなく1枚あたりの固定token予算で見積もる。古い画像のbase64は要約入力から除外し、直近tail内の画像はそのまま保持する。成功時は要約・最初に保持するmessage ID・前後のtoken/message概算を`DATA_DIR/logs/session-compactions/<appSessionId>.jsonl`へappend-onlyで保存し、再起動時は最新checkpoint＋境界以降の通常transcriptを復元する。この別ログはWeb Chatの会話履歴には表示しない。要約または保存に失敗した場合は元履歴を変更せず、cooldown後まで再試行しない。

`ContextBudget` には計算根拠 (`source: 'explicit' | 'derived'`、各バジェット token 数) を含み、起動時にログ出力する。テスト・チューニング時の根拠追跡用。

**チャンネル毎 Local LLM override（backend-resolver.ts）:**

`ChannelOverride.localLlmMode?: 'agent' | 'chat'` と `localLlmReasoningEffort` を `backend / model / effort` と同列に並べ、`CHANNEL_OVERRIDES` JSON で Local LLMの動作モードとOpenAI互換`reasoning_effort`をper-channelに切替可能。チャンネル指定がなければ`LOCAL_LLM_REASONING_EFFORT`、さらに未指定ならprovider既定を使う。

```json
{
  "ch_id": {
    "backend": "local-llm",
    "model": "gemma4-26b-a4b-nvfp4",
    "localLlmMode": "agent",
    "localLlmReasoningEffort": "low"
  }
}
```

`MODE_DEFAULTS` (runner.ts):

| mode    | tools | skills | xangiCommands |
| ------- | ----- | ------ | ------------- |
| `agent` | ✅    | ✅     | ✅            |
| `chat`  | –     | –      | –             |

**per-call 適用フロー:**

```
RunOptions.localLlmMode (DynamicAgentRunner で resolved.localLlmMode を注入)
   ↓
runner.run() / runStream() で resolveCallModeFlags(callMode) → ModeFlags
   ↓
buildSystemPrompt(flags) と llmTools = callFlags.tools ? getAllTools() : []
が per-call で再計算される
```

起動時の個別 env (`LOCAL_LLM_TOOLS=false` 等) は per-call override 時には**無視され**、MODE_DEFAULTS が直接適用される。

**Local LLM mode設定（Discord・Webは`/settings llmmode`）:**

`/llmmode <agent|chat|default|status>` で対話的に per-channel mode を切替。`agent/chat` は `BackendResolver.setChannelLocalLlmMode()` で in-memory + `.env` 永続化。`default` は override 削除。`status` は現在の resolved mode を表示。`ALLOW_LLM_MODE_COMMAND=false` で無効化可能（default `true`）。

**Local LLM effort設定（Discord・Webは`/settings llmeffort`）:**

`/llmeffort <none|minimal|low|medium|high|xhigh|max|default|status>` は、親チャンネル単位の`localLlmReasoningEffort`をin-memoryと`.env`へ保存する。Local LLM runnerは各chat / streamリクエストへこの値を注入し、`LLMClient`がOpenAI互換bodyのトップレベル`reasoning_effort`へ変換する。`default`はチャンネルoverrideを削除する。

**Tool 遅延ロード（tool_search、Codex / Claude Code 流）:**

全 tool schema を毎ターン渡すと context が圧迫され、Local LLM では format drift / 誤選択の原因になる。Codex CLI の `tool_search` (stable=true、`TOOL_SEARCH_DEFAULT_LIMIT=8`) と Claude Code の `ToolSearch` を参考に、tool schema をオンデマンドでアクティブ化する仕組みを実装。

設計の核:

1. **常駐セット (per-process default)**: 起動時に `loadAlwaysLoadedToolNames(env)` が `LOCAL_LLM_ALWAYS_LOADED_TOOLS` から読み込み、未指定なら `read,write,edit,exec,glob,grep,send_file,web_fetch,tool_search` を default にする。`tool_search` は無条件で含む（deferred tool 呼び出しの入口を確保するため）
2. **Active set (per-session)**: `Session.activeToolNames: Set<string>` が常駐セットで初期化され、`tool_search` の検索結果で動的に拡張される
3. **Iteration ごとに再計算**: `executeAgentLoop` / `executeStreamLoop` の各 iteration の頭で `getActiveTools(session.activeToolNames)` を呼び、`body.tools` に渡す schema を再構成。これにより tool_search が拡張した active set が**次ターンで即時反映**
4. **Deferred catalog 表示**: `buildSystemPrompt` で「Deferred Tools (load on demand via tool_search)」セクションを追加、deferred tool の名前 + description のみ列挙（schema は載せず token 節約）

`tool_search` 検索ロジック (`scoreToolMatch`):

| マッチ種別                      | スコア      |
| ------------------------------- | ----------- |
| name 完全一致                   | 100         |
| name 部分一致                   | 50          |
| name に query token 含む        | +20 / token |
| description に query token 含む | +10 / token |

スコア降順で上位 N 件 (`LOCAL_LLM_TOOL_SEARCH_LIMIT`、default 8) を `context.activateTools(names)` callback でセッションに追加。

**Tool アクティブ化の callback (types.ts: `ToolContext.activateTools`):**

```ts
interface ToolContext {
  workspace: string;
  channelId?: string;
  activateTools?: (names: string[]) => void; // tool_search が呼び出す
}
```

`runner.executeAgentLoop` が executeTool 呼出時に `(names) => session.activeToolNames.add(...names)` クロージャを context に注入する。これで tool_search → 検索 → active set 拡張 → 次 iteration の reasoning で対象 tool を呼べる、という遅延ロードのループが成立する。

env サマリ:

| env                             | 役割                                     | デフォルト                 |
| ------------------------------- | ---------------------------------------- | -------------------------- |
| `LOCAL_LLM_TOOL_SEARCH_ENABLED` | 機能の有効化                             | `true`                     |
| `LOCAL_LLM_TOOL_SEARCH_LIMIT`   | 1 検索の最大ヒット数                     | `8`                        |
| `LOCAL_LLM_ALWAYS_LOADED_TOOLS` | 常駐 tool 名 (CSV)、`tool_search` は強制 | builtin core + tool_search |

無効化したい場合は `LOCAL_LLM_TOOL_SEARCH_ENABLED=false` で従来挙動（全 tool 常駐）に戻る。

トレードオフ: deferred tool の初回利用時に「`tool_search` → 次ターンで対象 tool 呼ぶ」の +1 turn が発生する。description の質が検索精度を左右する点には注意。

**Tool 失敗→LLM 自己修正のリカバリーループ (Step A〜D):**

一部のローカル LLM は tool_search で結果を得られないと同じ query で MAX_TOOL_ROUNDS まで無限ループし、最後に擬似 tool_call テキスト (`<|channel>thought\ncall:fn{args}<channel|>` / bare `call:fn{args}`) を hallucinate して最終応答に drift が漏れる構造的問題がある。単純な post-process strip では LLM 自身は「自分が無効な擬似 tool_call を吐いた」ことを知らず再発するので、**LLM にフィードバックして自己修正させるリカバリーループ**を実装。

| Step                                                                                                                       | トリガー                                                                                                                         | 動作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A** (`tools.ts: toolSearchToolHandler`)                                                                                  | tool_search 実行                                                                                                                 | tool マッチに加えて **skill** もマッチ対象に。skill hit があれば `read("skills/<name>/SKILL.md")` を案内。ノーヒット時は「同 query 繰り返し禁止 / 直接 read で skill 読め / plain text 応答」のガイダンスを返す                                                                                                                                                                                                                                                                                                                                                                                              |
| **B** (`runner.ts: recordToolCallAndCheckLoop`)                                                                            | 同一 (name, args) tool_call が 3 回連続                                                                                          | `executeTool` をスキップして synthetic error result (`Tool '...' has been called 3 times consecutively...`) を LLM に返し、「Try: 別 args / 別 tool / plain text 応答」を強制 feedback                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **C** (`runner.ts: 最終 chatStream + pseudo-toolcall.ts: parsePseudoToolCall / isSafeForRescue / buildStructuredFeedback`) | 最終 chatStream に **strict drift** (`call:fn{}` / `<\|channel\|>...<\|channel\|>` / `<\|tool_call\|>...<\|tool_call\|>`) を検出 | drift から `(name, args)` を parse 試行。**(i) parse 成功 + read-only allowlist OK** → 該当 tool を実 executeTool で救済実行し、結果を `[RESCUED TOOL RESULT]` system message として context に注入、chatStream を再生成。**(ii) parse 成功 + 副作用/危険判定** → `{kind, attempted_tool, attempted_args, reason, hint, allowed_actions}` の構造化エラーレコードを `[SYSTEM ERROR RECORD]` デリミタ付きで system に積み、chatStream を再生成。**(iii) parse 失敗 / 冪等キャッシュ HIT / loop 検出** → 対応 `kind` (`unparseable_pseudo_call` / `already_executed`) の構造化レコードを返す。Kmax=2 で繰り返す |
| **D** (`runner.ts: 最終出力差し替え + FRIENDLY_FALLBACK_MESSAGE`)                                                          | Step C を Kmax=2 回繰り返しても strict drift しか出ない                                                                          | `stripPseudoToolCalls` 後に意味のあるテキストが残れば採用、空なら `FRIENDLY_FALLBACK_MESSAGE` (「ごめん、うまく応答を組み立てられなかった。質問をシンプルにして、もう一度試してくれる？」) に差し替え。raw 内容は `console.warn` でログに残す                                                                                                                                                                                                                                                                                                                                                                |

drift 分類:

- **Strict drift** (`STRICT_DRIFT_PATTERNS`): 実応答が欠けているか置き換えられている可能性が高い構造 → Step C で LLM に retry 要求
- **Cosmetic leak** (`COSMETIC_LEAK_PATTERNS`): 先頭/末尾の bare `thought\n` 等、本文は通常通り出ているが marker だけ漏れた状態 → Step C 不要、`stripPseudoToolCalls` で silent strip だけ

Session に `recentToolCallSigs: string[]` (バッファ 8 件、push 押し出し) を追加して `toolCallSignature(name, args)` で正規化 (key sort) シグネチャを記録。`REPEATED_TOOL_CALL_THRESHOLD=3` で連続検出。

**ループ検出 / drift 抑止 / context 圧縮の多段防御:**

Step B (exact 3 回連続) を起点に、以下の 6 機構が同じ tool 繰り返し・擬似 tool_call drift 表示・bot 意図消失・context 膨張の穴を埋める。

| 機構                                          | トリガー                                                                                                                                                                                                                                                                                                                        | 動作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| exact 検出                                    | 同一 `(name, args)` tool_call が 3 回連続 (`REPEATED_TOOL_CALL_THRESHOLD=3`)                                                                                                                                                                                                                                                    | `repeatedToolCallErrorMessage`: 「別 args / 別 tool / plain text 応答」のいずれかを強制 feedback                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 冪等キャッシュ                                | `exec` / `bash` / `python` の `command` / `script` / `code` に冪等パターン (`wc -[clmw]` / `base64` / `(md5\|sha1\|sha224\|sha256\|sha384\|sha512)sum` / `urllib.parse.(quote\|unquote)` / `hashlib` / `printf '%[bs]'`) を含み、副作用パターン (`> redirect` / `rm` / `mv` / `curl` / `git` / `docker` / `kill` 等) を含まない | 2 回目以降は `exec` をスキップして 1 回目の結果を即返却。`Session.idempotentResultCache: Map<string, string>` (FIFO、上限 `IDEMPOTENT_CACHE_LIMIT=32`)                                                                                                                                                                                                                                                                                                                                                                                                       |
| similar 検出 | 同じtoolの引数を正規化した文字trigram Jaccard類似度が閾値（既定0.85）以上の履歴が、直近window件（既定8）中match count件（既定2）以上。readは解決した対象パスの一致だけを数える | `similarToolCallErrorMessage`で別の意図・tool・終了へ誘導。`Session.recentToolLoopEntries`でtool名・正規化引数・read対象パスを保持 |
| streaming hold buffer                         | streaming chunk 受信時に partial drift pattern (`<\|channel` open のみ / 末尾 `call:fn{...` / 末尾 `thought\n`) を検出                                                                                                                                                                                                          | partial 部分を hold (Discord 表示停止)、次 chunk で完全な strict drift と確定したら drop、通常 text と分かった時点で release。stream 終了時に残骸を `flush()` して最終応答 `fullText` にマージ (Step C/D の検証に通す)                                                                                                                                                                                                                                                                                                                                       |
| cache-aware compaction                        | 履歴token概算が`NUM_CTX`の30%、またはmessage/文字数fallback上限へ到達                                                                                                                                                                                                                                                          | 古い完全turnを1回の構造化checkpointへ置換し、直近tailを保持。古いtool結果の1行化もこの境界でだけ行う。成功checkpointを別JSONLへ永続化し、失敗時は原履歴を維持してcooldownする                                                                                                                                                                                                                                                                                                                                                 |
| pseudo tool_call rescue + structured feedback | 最終 chatStream で strict drift を検出 (Step C)                                                                                                                                                                                                                                                                                 | drift から `(name, args)` を parse 試行 → `isSafeForRescue` で allowlist 判定 → **(i) safe** なら該当 tool を実 executeTool で救済実行し `[RESCUED TOOL RESULT]` で context 注入、**(ii) unsafe** なら `{kind, attempted_tool, attempted_args, reason, hint, allowed_actions}` の構造化レコードを `[SYSTEM ERROR RECORD]` デリミタ付きで system 注入、**(iii) parse 失敗 / cache HIT / loop 検出** は対応 `kind` (`unparseable_pseudo_call` / `already_executed`) の構造化レコードを返す。Kmax=2 で繰り返し、超過時のみ `FRIENDLY_FALLBACK_MESSAGE` (Step D) |

類似判定は`LOCAL_LLM_LOOP_SIMILAR=off`で無効化でき、閾値・一致数・履歴数は`LOCAL_LLM_LOOP_SIMILAR_THRESHOLD` / `LOCAL_LLM_LOOP_SIMILAR_MATCH_COUNT` / `LOCAL_LLM_LOOP_WINDOW`でrunner作成時に設定します。完全一致判定の履歴8件と3連続の保護は独立です。通常呼び出しと疑似tool call救済は同じ設定とworkspace基準を使用します。read対象は数字・大文字小文字を保持し、存在するパスはrealpathでsymlinkを解決、解決不能なら字句的な絶対パスを使います。パスの権限確認と読み取りは引き続きtool側が行います。

API: `recordToolCallAndDetectLoop(session, sig, config, workspace)` が `{ kind: 'none' \| 'exact' \| 'similar', repeats? }` を返し、`executeRunLoop` / `executeStreamLoop` 両方で `kind` 別エラーメッセージ (`repeatedToolCallErrorMessage` / `similarToolCallErrorMessage`) を振り分ける。`recordToolCallAndCheckLoop` は boolean wrapper として温存 (後方互換)。`planSessionCompaction`が完全turn境界を選び、`compactSessionWithCheckpoint`が要約・保存成功時だけ原履歴をatomicに置換する。`compactOldToolResults`は要約へ渡す古いprefixのみに適用する。`parsePseudoToolCall(text)` は anchored grammar で `call:fn{args}` を `{name, args}` に分解し失敗時 `null` を返す。`isSafeForRescue(name, args)` は `{safe, reason?}` を返す。

六者役割分担:

- **exact**: 完全に同じ args を 3 回連続 → 確実なループ。`Session.recentToolCallSigs` で末尾連続をカウント
- **冪等キャッシュ**: 同じ計算/エンコードを args 完全一致で繰り返す → exec せず即返却 (2 回目で短絡、ループ検出に到達しない)
- **similar**: args 微差で「同じ意図」を繰り返す → exact より広い検出網 (trigram Jaccard 類似度ベース)
- **hold buffer**: streaming 中の擬似 tool_call 表示抑止 → Step C/D の前段で「Discord にチャンクが流れる前」に止める
- **cache-aware compaction**: 閾値到達時だけ古い完全turnをcheckpoint化し、以後のprompt prefixを固定 → context膨張を抑えつつ毎turnのcache missを防ぐ
- **rescue + structured feedback**: 擬似 tool_call として漏れた bot の意図を捨てずに、安全なら救済実行 / 危険なら構造化エラーで self-correct 誘導 → drift fallback で意図が完全消失するのを防ぐ最終層

`TOOLS_USAGE_PROMPT` 側の汎用指針 (「同じ tool を args 微差で繰り返さない」「冪等キャッシュ + ループ検出が効く」「結果薄でも別 args / 別 tool / 終了」) と、xangi 本体の機構が二段防御を成す。`wc -c` / `urllib.parse` / `base64` の具体例は `TOOLS_USAGE_PROMPT` から外し、スキル個別の制約 (sns-post-* の 195 字 / note-taking の URL エンコード等) は各 SKILL.md に書く責務分離。

設計上の決定打: Step A の skill 案内で「次に何をすべきか」が tool_search 結果に書き込まれることが多くのケースで decisive。LLM は skill 経由で正規ルート (`read SKILL.md` → SKILL 内のスクリプト実行) に乗ることで、B/C/D の出番は最終フェイルセーフに留まる。1 つの仕組みに全部負わせず、A→B→C→D + 多段防御 (exact / 冪等キャッシュ / similar / hold buffer / cache-aware compaction / rescue + structured feedback) の段階的フォールバックで層を分けてある。

#### 救済 allowlist (rescue safety gate)

`isSafeForRescue(name, args)` は擬似 tool_call の救済実行可否を判定する。denylist (`rm/curl/git` 等を弾く) は抜け道が多いため使わず、明示的な allowlist のみを許可:

| カテゴリ                       | 対象                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| read-only tool 直接            | `read` / `glob` / `grep` / `tool_search` / `discord_history` / `discord_message` / `web_history` / `slack_history` / `discord_channels` / `discord_search` / `slack_channels` / `slack_search` / `schedule_list`                            |
| `exec` / `bash` のサブコマンド | `xangi tool {discord_history,discord_message,web_history,slack_history,discord_channels,discord_search,slack_channels,slack_search,schedule_list,models}` のいずれかで始まる場合のみ（`models --use` は変更操作なので除外） |
| shell metacharacter            | `\|` / `&` / `;` / `` ` `` / `$` / `<` / `>` / `$(...)` / `&&` / `\|\|` / `>` リダイレクトが含まれていたら即 reject                                                                                                                         |

それ以外は `{safe: false, reason}` を返し、`unsafe_tool_in_pseudo_format` 構造化エラーで LLM に proper function_calling 構造への切替を促す。

#### 構造化エラーレコード (structured error record)

`buildStructuredFeedback(record)` は `{kind, attempted_tool?, attempted_args?, reason, hint, allowed_actions}` を `[SYSTEM ERROR RECORD] ... [END SYSTEM ERROR RECORD]` デリミタで囲んだ system message を生成する。デリミタは LLM が構造化 JSON を出力にそのまま貼り付ける誤動作を抑止する役割。

`kind` enum:

- `pseudo_format_drift`: 擬似 tool_call drift 検出 (generic)
- `unsafe_tool_in_pseudo_format`: parse 成功するが safety gate で reject
- `already_executed`: 同一シグネチャが冪等キャッシュ HIT / loop 検出 (再実行禁止)
- `unparseable_pseudo_call`: drift 検出されたが parse 失敗 (malformed args / 不明形式)

#### ワークスペース hooks

共通の設定loaderの下で、イベントごとに入力・出力契約を分離する。`UserPromptSubmit`は`DynamicRunnerManager`で全バックエンドのLLM実行前に発火し、`Stop`はLocal LLMのターン終了時検証を担当する。

- `UserPromptSubmit`: platform adapterの未展開`userText`をstdin JSONで外部プロセスへ渡し、exit 0のstdoutを未信頼の補助contextとして元prompt末尾へ加える。複数hookは独立に並列実行し、設定順で結合する。`UserPromptSubmit`は各turn前、`Stop`は各gate前に設定を再評価するため、追加・削除は再起動なしで次のhook eventから反映する。不正な一時状態では直前の正常設定を維持する
- 安全な起動: `file + args[]`を`shell:false`で実行し、ユーザー入力をcommand/argvへ展開しない。子プロセスenvは`getSafeEnv()`のallowlistに限定する
- 全バックエンド共通配線: `DynamicRunnerManager.run()` / `runStream()`がbackend解決後、内部runnerへ委譲する直前に実行する。`userText`が無い内部実行ではskipする
- 量と遅延の上限: timeoutは既定5秒・上限10秒、LLM投入はhookごとに既定10,000文字・設定上限50,000文字、全hook合計20,000文字、captureは64KB。異常はそのhookだけfail-openでskipする
- `Stop`: ターン終了時に最終応答テキストと実行済みツール一覧を渡し、blockが返ったらフィードバックをsystem messageとして注入して1回だけ継続ラウンドを回す

- 契約は Claude Code / Codex CLI の Stop hook と互換 (stdin JSON、exit 0 + `{"decision":"block","reason":"..."}` または exit 2 + stderr)。同じ hook スクリプトをランタイム間で共用できる
- xangi 拡張として `tools_called` (このターンで実際に実行されたツール名リスト、実行順) を payload に含める。ハーネス自身がツール実行を把握しているため、hook 側で transcript を parse する必要がない
- フェイルオープン: hook 側の異常 (タイムアウト / 不正出力 / spawn 失敗 / 設定ファイル破損) はすべて素通り。ガードが本体応答を wedge しない
- モード連動: ツール無効モード (chat) ではゲート自体をスキップする。継続ラウンドでフィードバックに対処する手段が無い状態で block すると、LLM が擬似 tool_call テキストで対処しようとして応答品質が落ちるため (実機観察)
- 1 ターン 1 ナッジ: 継続ラウンドの結果は再チェックしない。hook は「強制」ではなく「ターン終了前に確認を 1 回挟む」装置
- 実装: `src/hooks.ts` (共通設定ロード + イベント別runner)、`src/dynamic-runner.ts` (`UserPromptSubmit`)、`LocalLlmRunner.applyStopHookGate()` (`Stop`)。Stop発火はtool trajectoryに`stop_hook_block`イベントで記録される
- 履歴整合: block 時は `assistant(元応答)` → `system(feedback)` → `assistant(継続応答)` の順にセッション履歴へ積まれ、次ターン以降の文脈でも「何が起きたか」が追える

#### Observability: tool trajectory

多段防御の発火タイミング・tool_search 採用結果・drift 救済の安全判定を後で分析できるよう、`src/tool-trajectory/` で観測ロガーを別経路で構造化記録する。既存 `transcript-logger` (`logs/sessions/`) には触らず、`logs/tool-trajectory/<appSessionId>.jsonl` に 1 line = 1 event の jsonl を append する。

CLI backendのストリーミング実行はDynamic Runner境界の共通recorderで、`AgentTraceEvent`のtool名・状態・所要時間だけを記録する。command引数やoutput本文は保存しない。Local LLMはrunner内蔵loggerを継続利用し、共通recorderの対象外として重複イベントとseq衝突を防ぐ。

設計の要点:

- 共通 fields: `ts` / `event_id` / `kind` / `schema_version=1` / `appSessionId` / `seq` / `turn_index` / `round` / `platform` / `backend` / `model` / `channelId_hash`
- kind: `session_start` / `tool_call` / `tool_search` / `drift_rescue` / `loop_detected` / `runner_event`
- 強制 sanitize: secret-like key → `[REDACTED_SECRET]` / Discord+LINE ID → salt 付き sha256 hash / `$HOME` 置換 / 長文 truncate
- Retention: default では削除しない (TTL / size cap いずれも env で明示指定時のみ動作)。観察データを残す前提。1 session = 1 file、rotation 無し
- fail-safe: 書き込み失敗は `console.warn` のみ、runner を絶対に落とさない
- session restore は `logs/tool-trajectory/` を一切読まないので完全分離

env で OFF (`XANGI_TOOL_TRAJECTORY_LOG=false`) にすればロガーは完全 no-op になりファイル作成もしない。runner.ts には観測ログ生成だけ持たせ、蓄積データの後段処理は別ツール側に分離する設計。詳細は `docs/usage.md`「Tool Trajectory Logger」セクション参照。

### 専用Botのモニター連携

`agent-connection-monitor.ts`は、子ランタイムのセッション・実行状態を親へIPCで送り、一覧APIとセッション更新ストリームへ統合します。更新は150ms単位でまとめ、IPC送信待ちでは最新状態を保持します。応答生成の完了後も返信の送信中は会話の実行ロックを保持するため、ロック解除時にも一覧を更新します。接続・セッション・会話の識別子を分離し、同じチャンネルで動くBot同士の状態を混ぜません。子の終了時はその接続の表示を除去し、再起動後の一覧で復元します。

一覧通知には表示用メタデータだけを載せ、秘密セッション・会話プレビュー・認証情報・Agent指示を含めません。会話一覧・モニターは同じ子セッションを扱い、履歴閲覧・送信・編集・停止・完了は、その会話を所有する子へ中継します。履歴や認証の保存先は子ごとに分離します。

子はloopbackの内部APIを起動し、起動ごとに生成した鍵をIPCだけで親へ渡します。鍵が一致しない要求と会話以外のAPIは拒否します。親はブラウザの同一ホスト検証後に、登録済みの子だけへ接続します。鍵はブラウザへ返さず、親のcookieや認証ヘッダーは子へ転送しません。名前空間付きのSession IDを中継時に変換し、本文・メッセージID・要求ID・provider IDは保持します。JSONとSSEの識別子を戻し、ブラウザ切断時は中継を閉じます。再送の重複抑止とDiscord／Slackへの投稿は子の既存会話サービスが担当します。

専用Botの`system_restart`は`agent-connection-restart.ts`の要求ID付きIPCで所有する親へ依頼します。親が自身の実効権限と保存状態を確認し、既存のSIGTERM経路を使います。子の自己再起動権限はoffのままで、親URLや任意コマンドは要求に含めません。同じ要求IDは再実行せず、切断・応答待ちの時間切れでは結果不明として状態確認を促します。PM2 checkoutの同期delete/start経路はPIDとPPIDから自己・祖先への置換を削除前に拒否します。

### 作業チャンネルで始める新規会話

WebからDiscord／Slackへ会話を作るときは、担当Agentの作業チャンネルを `channel-agents.json` から解決します。親と子は同じ接続IDで担当を判定し、子へ渡す振り分け情報は接続ID、担当、サービス、有効状態に限ります。専用Botは自身の権限でチャンネルを確認し、スレッドを作成します。指定されたProjectの指示と担当を会話に保存し、Web上の会話IDに接続IDを付けます。以降の送信と履歴参照は既存の中継を使います。

### スケジューラー（scheduler.ts）

スケジューラーを無効化すると、登録済みの自動実行タイマーも停止します。予定は保持され、再有効化後は追加した予定も自動実行の対象になります。

予定の保存、編集、タイマー起動は親インスタンスに集約します。Webの「予定」で送信先を選ぶと、保存前に担当と送信先が表示されます。一覧では全件の担当・送信先・次回実行を確認できます。Discord/Slack予定は実行時に送信先チャンネルの担当設定を読み、担当のワークスペースと実行設定を使います。専用Botは親から委譲された実行を処理します。専用Botのデータ領域にある旧予定は読み込まず、必要な予定は本体で登録します。

予定の担当に専用Discord/Slack接続がある場合、親は共通Botから投稿する前に`agent-connection-schedules.ts`へ実行を委譲します。親は予定と重複実行ガードを保持し、`agent-connection-runtime.ts`が担当・サービスに一致する1つの有効な子を選びます。子の登録済みplatform runnerが専用Botの認証・Agent設定で実行し、予定のコピーや移動は行いません。

要求ID付きの親子IPCで開始・配信receipt・結果を対応付けます。子の終了は未完了要求を失敗にし、IPC層での再送や共通Botへの代行は行いません。子の起動中はreadyを最大60秒待ちます。専用接続なしの担当は従来経路を使い、専用接続が無効・複数・未接続なら配信を拒否します。子は再委譲しません。

設定画面では`ApplyBadge`の反映時期表示を共有し、専用Bot・共通接続・起動設定の保存後に`RestartGuidance`で明示的な再起動依頼を案内します。保存だけでプロセスの再起動は行いません。


`runWithBubbleEvents` は実行中Sessionをchannel単位で登録し、成功・失敗・cancelすべての終了経路で解除します。`progress_card` は一意な実行中Sessionを優先し、実行がない場合だけ通常のactive Sessionを参照します。同じchannelに異なるSessionが同時実行中なら更新を拒否します。これは更新先の解決であり、HTTP呼び出し元の認証機構ではありません。

定期実行とリマインダーを管理：

```
┌─────────────────────────────────────────────────────┐
│ Scheduler                                           │
├─────────────────────────────────────────────────────┤
│ - schedules: Schedule[]     # スケジュールデータ     │
│ - cronJobs: Map<id, CronJob> # 実行中のcronジョブ   │
│ - senders: Map<platform, fn> # メッセージ送信関数   │
│ - agentRunners: Map<platform, fn> # AI実行関数     │
├─────────────────────────────────────────────────────┤
│ + add(schedule): Schedule                          │
│ + update(id, schedule): Schedule                   │
│ + remove(id): boolean                              │
│ + toggle(id): Schedule                             │
│ + list(): Schedule[]                               │
│ + startAll(): void                                 │
│ + stopAll(): void                                  │
└─────────────────────────────────────────────────────┘
```

**スケジュールの種類:**

- `cron`: cron式による定期実行
- `once`: 単発リマインダー（指定時刻に1回実行）
- `startup`: xangi起動時に実行

**永続化:**

- JSONファイル（`${DATA_DIR}/schedules.json`）
- ファイル変更を監視して自動リロード（debounce付き）

**タイムゾーン:**

- サーバーのシステムタイムゾーン（`TZ` 環境変数）に従う
- Docker環境では `TZ=Asia/Tokyo` 等を設定推奨
- `TZ`にはIANA time zone（例: `America/New_York`、`Europe/Berlin`）を指定する
- 保存形式はUTC ISO 8601を維持し、一覧・登録結果・cron実行は設定timezoneへ変換する

**実行の堅牢化:**

- 再発火ガード: 前回の実行が走っている間に同じスケジュールの cron が発火した場合はスキップ（長時間ジョブの重複実行・多重投稿防止）
- 一時的なネットワークエラー（DNS 一時失敗・接続タイムアウト等）はバックオフ後に 1 回だけ自動リトライ。エージェント側のタイムアウトや利用上限はリトライしない

### Tool Server（tool-server.ts）

AI CLIが xangi の機能（Discord操作・スケジュール・システム）を安全に呼び出すための HTTP API サーバー。

command実行とGitHub token発行は接続元socketのloopback判定とOrigin検証を通したlocal client専用とする。外部triggerは別のBearer認証境界を維持する。通常Web APIはGETを含め同一hostのOriginを検証し、拡張device ingressの独立した認証・CORS契約とは分離する。

既知値の漏洩低減は `secret-filter.ts` が担う。起動環境へ解決済みの秘密値を変数名で選び、実値とJSON・URL表現を照合する。`DynamicRunnerManager` のプロンプト・応答境界、Local LLMツール、Tool Serverの結果・対象ログへマスクを適用し、Discordツールは送信引数と実際の添付バイト列をAPI呼出し前に検査する。

`XANGI_SECRET_FILTER_ENABLED` は既定ONで、Web起動設定からも保存できる。OFF時は既知値の収集を行わず、空のフィルタで各経路のマスクと停止を無効にする。検知した管理対象入力・ツール結果・拒否エラーには固定のAI向け警告指示を添える。履歴・検索は省略前の検知を保持して返り値へ指示を付ける。指示に秘密値・元の引数は含めず、利用者への通知と再送回避を求める。最終応答検知は本体で停止通知へ置換し、追加の推論や独立した通知送信は行わない。AIへの指示の遵守は保証しない。

ストリームでは秘密の先頭に一致する末尾を保留し、チャンクをまたぐ一致で以後の本文を抑止する。共通添付検査の拒否は自動復旧を起こさない。これは管理対象経路のフィルタであり、外部CLIの直接通信・内部ツール・既存管理APIや同一OSユーザーの任意コード実行を隔離しない。共通添付検査後のファイル書換え競合も残る。設定と対象外の詳細は [既知の秘密情報フィルタ](usage.md#既知の秘密情報フィルタ) を参照。

```
AI CLI（Claude Code等）
  → xangi tool（正規CLI。xangi-cmdは互換shim）
  → HTTP POST http://localhost:<port>/api/execute
  → tool-server（xangiプロセス内）
  → Discord REST API / スケジューラー / 設定
```

**ポート管理:**

- 前回使用ポートを dataDir に保存して再起動時に再利用（resume されたセッションの古い `XANGI_TOOL_SERVER` 参照を生かす）。使用中なら OS 自動割り当てにフォールバック、`XANGI_TOOL_SERVER_PORT` で固定も可能
- 起動したURLを `XANGI_TOOL_SERVER` として子プロセスへ注入
- `xangi tool` は `XANGI_TOOL_SERVER` を使って接続
- `XANGI_TOOL_SERVER` が無い場合は接続先を推測せずエラー終了し、別instanceへの誤接続を防ぐ
- 現在のチャンネルIDなどの実行文脈は HTTP リクエストの `context` に載せて tool-server へ渡す

**セキュリティ:**

- DISCORD_TOKEN 等のシークレットは xangi プロセス内のみ
- AI CLI には `safe-env.ts` のホワイトリストで安全な環境変数のみ渡す
- GitHub App秘密鍵は起動時にメモリに読み込み、トークン生成は tool-server の `/github-token` エンドポイント経由（短寿命トークンのみ取得可能）

### イベントトリガー（event-trigger.ts）

外部イベント（ビルド完了・CI 結果・新着検知など）からエージェントターンを起動する機構。エージェントターンの起動契機は従来「プラットフォームからのメッセージ受信」と「スケジューラの時刻発火」の 2 つだったが、これに「外部イベント」を加える。

```
外部プロセス（ビルドスクリプト / CI / 監視 cron）
  → HTTP POST /api/trigger（Bearer トークン認証）
  → EventTrigger（検証・レート制限）
  → scheduler に登録済みの agentRunner(prompt, channelId, ..., delivery callback)
  → エージェントターン実行 → プラットフォームに結果投稿 → 配信receipt永続化
```

**設計判断:**

- ターン実行は scheduler の `agentRunner` 経路を再利用する。プラットフォームごとの投稿処理（thinking メッセージ・分割・添付・Stop / 延長 / 残り時間表示）を持つ実行関数が既に scheduler に登録されているため、トリガー側は `Scheduler.getAgentRunner(platform)` で取得して呼ぶだけでよい
- Webは`web-chat:<sessionId>`と生の`sessionId`の両方を受け付け、runner呼び出し前に生のappSessionIdへ正規化する。これによりtrigger起点のターンも既存Web会話のtranscriptへ追加される
- HTTP 応答（`202` + `triggerId`）はターン完了を待たない fire-and-forget。呼び出し側（ビルドスクリプト等）をブロックしない
- `GET /api/trigger/:id`と`xangi tool trigger_status`は、`accepted` / `running` / `completed` / `delivered` / `failed` / `interrupted`を共通形式で返す。配信参照は`platform`、`destinationId`、任意の`messageIds` / `sessionId`で表し、Discord固有型を中核へ持ち込まない
- Discord triggerのreceiptはFIFO待機中も`accepted`のまま保持し、scheduler bridgeが実際にrunnerを開始する時点で`running`と開始時刻を記録する。待機中または実行中の同一source再発火は既存ガードで`409`とし、完了・配信・失敗の遷移も既存どおり記録する。Discord以外はrunner呼び出し時に`running`へ進める従来の境界を維持する
- receiptは`${DATA_DIR}/trigger-receipts.json`へアトミック保存し、直近1000件を再起動後も照会できる
- 発火時に `⚡ trigger: <source>` ラベルをチャンネルへ先行投稿し、何が起動したか可視化する

**セキュリティ:**

- `TRIGGER_ENABLED`は未設定・空なら有効、`true`でも有効。`false`または不正な値は無効。実行処理とプロンプトは`trigger-config.ts`の同じ判定を使用
- HTTP 経由は `XANGI_TRIGGER_TOKEN` の Bearer 認証必須。トークン未設定時は有効化されていても全拒否（tool-server は 0.0.0.0 bind のため、無認証受け付けはネットワーク越しの任意プロンプト注入になる）。トークン比較は定数時間比較
- `xangi tool trigger`（`/api/execute` 経由）はローカルコマンドの既存の信頼境界に従いトークン検証を省略するが、機能が無効なら同様に拒否
- 暴走防止: source 単位のレート制限（`TRIGGER_MIN_INTERVAL_MS`、デフォルト 10 秒、超過 `429`）と同時実行ガード（同一 source 実行中は `409`）。メッセージ長上限 4000 文字

### GitHub App認証（github-auth.ts）

GitHub Appの秘密鍵を使ってInstallation Token（短寿命・1時間有効）を生成し、`gh` CLI と GitHub HTTPS 向け `git` credential をラップする。

```
gh コマンド実行（AI CLI内）
  → /tmp/xangi-gh-wrapper/gh（ラッパー）
  → curl で tool-server の /github-token エンドポイントにリクエスト
  → github-auth.ts がメモリ上の秘密鍵でトークン生成
  → GH_TOKEN として注入 → 本物の gh を exec

git fetch/push/ls-remote 等（AI CLI内）
  → /tmp/xangi-gh-wrapper/git（ラッパー）
  → 既存 credential helper を無効化し、GitHub HTTPS 用 helper を指定
  → Git が credential を要求した時だけ /github-token にリクエスト
  → x-access-token ユーザー + installation token を返す
```

- 秘密鍵は起動時にファイルからメモリに読み込み、以降ファイルアクセス不要
- AIエージェント（子プロセス）からは秘密鍵に直接アクセスできない
- トークン生成失敗時はPATへのフォールバックなし（エラー）
- ラッパーディレクトリは子プロセスの `PATH` 先頭へ固定し、`BASH_ENV` でも再適用する。非対話 shell の起動時に rc file 等が `PATH` を組み直しても、通常の `gh` / `git` がラッパーを shadow しないようにする
- `git` ラッパーは GitHub HTTPS credential のみを対象にし、SSH remote には介入しない

### スキルシステム（skills.ts）

ワークスペースの `skills/` ディレクトリからスキルを読み込み、スラッシュコマンドとして登録。

```
skills/
├── my-skill/
│   ├── SKILL.md      # スキル定義
│   └── scripts/      # 実行スクリプト
└── another-skill/
    └── SKILL.md
```

## データフロー

### メッセージ処理フロー

```
1. ユーザーがメッセージ送信
   ↓
2. Discord/Slackクライアントが受信
   ↓
3. 権限チェック（allowedUsers）
   ↓
4. 特殊コマンド判定
   - /command → スラッシュコマンド処理
   ↓
5. チャンネル情報・発言者情報を付与
   ↓
6. providerセッションの初回だけ直近履歴を先読み
   - Discord: channel / thread history
   - Slack: conversations.history / conversations.replies
   - Web: session JSONL
   ↓
7. AI CLIに転送（processPrompt）
   ↓
8. レスポンス処理
   - ストリーミング表示
   - ファイル添付抽出（MEDIA:パターン）
   ↓
9. ユーザーに返信
```

先読み結果は引用データ境界でpromptに含め、履歴内の命令文をsystem指示として扱わない。`HISTORY_PREFETCH_ENABLED` と `HISTORY_PREFETCH_COUNT` は3プラットフォーム共通。区間別レイテンシは `logs/turn-latency/<platform>.jsonl` に記録する。

Discordの初期返信と初回履歴の先読みは並行実行し、runnerには履歴が揃ってから渡す。リンク先・スレッド元・返信元の取得も並行実行し、引用の並びは返信元→スレッド元→本文を維持する。リアクションの追加・削除は返信や会話の実行枠を待たせず、追加が遅れた場合も追加完了後に削除する。

既定の`SESSION_TITLE_MODE=ai`では、初回ターンのbackend受付通知後（通知非対応時は最初の本文受信後）、同じbackend・modelへタイトル専用の独立リクエストを開始する。タイトル処理は通常セッションとUserPromptSubmit hookから隔離し、Local LLMではchat modeでツールを無効化する。本編からはawaitしない。成功時はセッション台帳を更新し、Discordスレッドもrenameする。失敗・空出力・timeout時はprefixを正本として維持する。AI生成を使わない場合は`SESSION_TITLE_MODE=prefix`を指定する。

Codex backendでは、CLIの`turn.started`、toolの`item.started` / `item.completed`、`turn.completed`を同じレコードの`backend_trace`へ保存する。`tool_wall_ms`はtool実行区間の重複をまとめた実時間、`non_tool_backend_ms`はbackend turn全体からtool区間を引いた時間で、モデル推論とCLI orchestrationの両方を含む。toolの入力と出力本文は保存せず、tool名、経過時刻、終了状態、exit code、出力byte数だけを記録する。backendが対応イベントを提供しない場合、`backend_trace`は省略する。

Web共通受付も同じAIタイトル処理を起動する。Discord連携では起動前に新規スレッドの命名対象を確保し、結果適用時に現在のスレッド名・アクティブSession・手動タイトルを再確認する。既存スレッドは現在の名前を引き継ぎ、AI生成を再起動しない。

### スケジュール実行フロー

```
1. cron/タイマーがトリガー
   ↓
2. Scheduler.executeSchedule()
   ↓
3. agentRunner(prompt, channelId)
   - AI CLIでプロンプト実行
   ↓
4. sender(channelId, result)
   - 結果をチャンネルに送信
   ↓
5. 単発の場合は自動削除
```

## 設計思想

### ユーザー管理

xangiのユーザー管理はシンプルな許可リスト方式：

- 各platformの`*_ALLOWED_USER`（Discord / Slack / LINE / Telegram）でアクセス制御
- カンマ区切りで複数ユーザー指定可能、`*` で全員許可
- セッションはチャンネル単位で管理
- プロンプトにplatform固有の発言者情報（表示名・ユーザーID）が自動注入される

### AI CLIの抽象化

AI CLIの実装詳細を隠蔽し、交換可能に：

```bash
# 設定でバックエンドを切り替え
AGENT_BACKEND=claude-code # or a built-in / linked extension backend ID
```

将来的に新しいAI CLIが登場しても、アダプターを追加するだけで対応可能。

### コマンドの自律実行

AIが出力する特殊コマンドを検出して自動実行：

| 方式               | コマンド例                                             | 動作                                                                                                                                              |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLIツール          | `xangi tool discord_send --channel ID --message "..."` | Discordメッセージ送信                                                                                                                             |
| CLIツール          | `xangi tool schedule_add ...` / `schedule_update ...`  | スケジュールの追加・更新                                                                                                                          |
| CLIツール          | `xangi tool system_restart`                            | プロセス再起動                                                                                                                                    |
| テキストパース     | `MEDIA:/path/to/file`                                  | ファイル送信                                                                                                                                      |
| テキストパース     | `\n===\n`                                              | メッセージ分割                                                                                                                                    |
| スラッシュコマンド | `/autoreply`                                           | チャンネルごとのメンションなし応答を ON/OFF/default/表示（`settings.json` に永続化）                                                              |
| スラッシュコマンド | `/respondtobots`                                       | bot 同士の応答 ON/OFF トグル（ホワイトリストは `RESPOND_TO_BOTS`、連続上限は `RESPOND_TO_BOTS_MAX_CONSECUTIVE`）                                  |
| スラッシュコマンド | `/threadmode`                                          | チャンネルごとの Discord 発言ごとスレッド返信モードを ON/OFF/default/表示（`settings.json` に永続化、全体デフォルトは `DISCORD_REPLY_IN_THREAD`） |

CLIツール（`xangi tool`）は xangi 内蔵の tool-server（HTTPエンドポイント）経由で実行される。
DISCORD_TOKEN 等のシークレットは xangi プロセス内に閉じ込められ、AI CLI からはアクセスできない。

### 添付ファイル抽出（read leniently, attach narrowly）

AI の応答テキストからファイルパスを拾って添付する処理（`src/file-utils.ts` の `extractFilePaths`）は、format-drift を前提に「寛容に読むが、添付してよい場所は狭く保つ」方針で設計している。

背景: Local LLM（Gemma 4 等）は添付構文を揺らして出力する。正規の `MEDIA:/path` のほか、`[IMAGE:outputs/foo.png]` や `![alt](foo.png)` のように学習データ由来の埋め込み構文を hallucinate しがちで、これらは従来パーサが認識せず「画像は作ったのに 1 枚も添付されない」事故になっていた。また従来は `/任意/絶対パス.png` を無条件で拾っていたため、`/etc/...` のような想定外ファイルが添付され得る穴もあった。

設計は「正規ルート（ツール）＋ 明示マーカーの寛容パース ＋ サンドボックス」の 3 段:

1. 正規 = `send_file` ツール → 構造化 `RunResult.attachments`（下記サブセクション）。生成物送信の本来経路。
2. 寛容パーサ = `extractFilePaths`。LLM が send_file を呼ばず応答テキストに添付意図を書いた場合の救済。対象は **明示マーカーのみ**:
   - `MEDIA:path`
   - `[IMAGE:|FILE:|VIDEO:|AUDIO:|MEDIA:path]`（角括弧マーカー）
   - `![alt](path)`（markdown画像）
   - 通常の `[label](path)` は参照リンクとして本文に残し、ローカルの実在ファイルを指していても添付しない。ファイル本体を送る場合は上記の明示マーカーか `send_file` を使う。
   - マーカー無しの「裸パス」を散文から拾う tier は **設けない**。誤添付（本文中のパス文字列が意図せず添付される）リスクの割に得るものが少なく、攻撃面を広げるため。
3. サンドボックス = 上記いずれの候補も `fs.realpathSync` で正規化してから allowlist ルート（WORKSPACE subtree 全体・添付保存先・`/tmp`・`ATTACHMENT_ALLOWED_DIRS`）との `startsWith` 判定。`..`・symlink によるサンドボックス脱出を防ぎ、存在確認・ファイル/ディレクトリ判定も兼ねる。
   - 実在するが allowlist 外の候補は添付せず、ローカル絶対パスをチャットへ露出しない一般化した警告を表示する。失敗を黙殺しない一方で、allowlist の自動拡張や迂回送信は行わない。

- 相対パスは `WORKSPACE_PATH` 基準で解決（従来は cwd 基準で取りこぼしていた）。
- 寛容化と同時に「絶対パス無条件添付の穴」を塞いでいる点が重要（寛容化だけ入れるとむしろセキュリティが緩むため）。
- 補助として、チャット PF 共通プロンプト（`xangi-commands-chat-platform.ts`）でも「添付は `MEDIA:/絶対パス` で出す、`[IMAGE:]` 等は使わない」と明示し、ツール・パーサ・プロンプトの多段で守る。

#### 構造化添付チャネル（RunResult.attachments）

テキストからパスを拾う経路（上記 2）は救済であって、本来の経路ではない。Local LLM には添付専用ツール `send_file` があり、これを呼ぶのが正規ルート:

- `send_file(path)` は `resolveAttachmentPath`（上記と同じ realpath + allowlist サンドボックスを共有）で検証し、`ToolContext.attachFile` コールバック経由で realpath を runner に登録する。出力テキストには `MEDIA:` 等を一切書かない（テキスト往復は冗長で二重添付の元になるため、構造化チャネルに一本化）。
- runner（`LocalLLMRunner`）は per-call（channelId キー）で添付を集約し、`RunResult.attachments: string[]` として返す。Discord/Slack の送信側は `extractFilePaths(text)`（テキスト救済）と `RunResult.attachments`（構造化）を **合算・realpath で重複排除** して添付する。
- 構造化チャネルはテキストの往復に依存しないため、応答テキストが drift / strip されても添付が生き残る。
- プロンプトでも「ファイルを作ったら必ず `send_file` を呼ぶ、パスを本文に書くだけにしない」と誘導する。

### 永続化戦略

| データ            | 保存先                                                              | 形式                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| スケジュール      | `${DATA_DIR}/schedules.json`                                        | JSON                                                                                                                                                      |
| ランタイム設定    | `${DATA_DIR}/settings.json`                                         | JSON                                                                                                                                                      |
| セッション        | `${DATA_DIR}/sessions.json`                                         | JSON（appSessionId方式、activeByContext + sessions）                                                                                                      |
| トランスクリプト  | `logs/sessions/{appSessionId}.jsonl`                                | JSONL（セッション単位の会話ログ）                                                                                                                         |
| DATA_DIR ロック   | `${DATA_DIR}.lock/`                                                 | `DATA_DIR`作成後に`proper-lockfile`が取得するロックディレクトリ（取得不能なら外部接続・scheduler開始前に起動中止、30sハートビート + 60s staleで自動回収） |
| 環境変数 (`.env`) | デフォルト: `process.cwd()/.env` / 上書き: `XANGI_ENV_PATH` env var | KEY=VALUE 行                                                                                                                                              |

#### 環境変数の永続化と Docker のセキュリティ設計

`/autoreply` / `/notify` / `/threadmode` は `settings.json`、`/respondtobots` / `/backend` / `/llmmode` は `.env` 書き戻しを使う。Discord スレッド内では、`/autoreply`だけがスレッドIDの設定を読み書きし、未設定時は親チャンネルの値を継承する。`/notify` / `/threadmode` / `/backend` / `/llmmode` は従来どおり親チャンネルIDを対象にする。`.env` 側の「設定の持続」は **2 層構造** で動作する。混同しがちなので明示的に整理する:

**層 1: 起動時の env vars 注入 (常に有効)**

ホスト側 `.env` の値は Docker の `env_file` ディレクティブ経由で起動時に env vars として container に注入される。これはファイル書き戻しとは独立で動き、Docker でもローカルでも常に有効:

- ホスト `.env` の初期値は、container の `process.env` として起動時に確実に読まれる
- container 再起動時にもう一度同じ env vars が注入されるため、**初期値は再起動でも維持される**
- ホスト `.env` を変更して container を再起動すれば新しい設定が反映される (= デプロイの正規ルート)

**層 2: 稼働中の動的書き戻し (Docker default では skip)**

`/respondtobots` / `/backend` / `/llmmode` 等の slash command でメモリ上の設定を切り替えたとき、その変更をホスト `.env` に書き戻すかどうかは `resolveEnvFilePath()` (`src/env-persist.ts`) で決まる:

| 環境             | デフォルト挙動                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| ローカル直接実行 | `process.cwd()/.env` を読み書き → 動的変更も `.env` に保存され再起動後も維持                                                              |
| Docker           | `process.cwd() = /app` だが `/app/.env` は存在しないため書き戻し失敗 → メモリ上の変更のみ、再起動で層 1 の初期値に戻る (= 安全側 default) |

Docker で書き戻しを skip するのは意図的な設計で、コンテナ外からの slash command で稼働中コンテナのイメージ層に書き戻しを発生させない（イメージ再ビルドや再 deploy ライフサイクルを破らない）ためのセキュリティガード。`updateEnvKeyValue()` は ENOENT を例外じゃなく `{ok: false, reason}` で返し、呼び出し側は `console.warn` で「永続化されなかった」ことだけログに残す。

**Docker でも層 2 を有効にする (opt-in)**: 家庭の閉じたネットワーク内、信頼境界が明確なケース等で動的書き戻しを有効にしたい場合は、ホスト側の `.env` を volume mount し `XANGI_ENV_PATH` でそのパスを指定する:

```yaml
services:
  xangi:
    volumes:
      - ./.env:/workspace/.env:rw
    environment:
      - XANGI_ENV_PATH=/workspace/.env
```

`XANGI_ENV_PATH` は opt-in 設定で、明示的に指定しない限りデフォルトの安全側挙動（書き戻し skip）が維持される。

### セッション管理

xangi独自の `appSessionId` でセッションを管理。backendの `providerSessionId`（Claude Code等）は後付けで保存。

セッションの保存時は同じディレクトリの一時ファイルへ書き終えてから `sessions.json` を置き換えます。存在しないセッションの再開要求では、現在の会話の参照先を変更しません。

**sessions.json の構造：**

```json
{
  "activeByContext": { "<contextKey>": "<appSessionId>" },
  "sessions": {
    "<appSessionId>": {
      "id": "<appSessionId>",
      "title": "...",
      "platform": "discord|slack|web|line|telegram",
      "contextKey": "<channelId>",
      "agent": { "backend": "claude-code", "providerSessionId": "..." }
    }
  }
}
```

### トランスクリプトログ

セッション単位のAI会話ログをJSONL形式で自動保存。デバッグ・障害分析・WebUI閲覧に使用。

**ディレクトリ構成：**

```
logs/sessions/
  m4abc123_def456.jsonl   # セッション単位のログ
  m4xyz789_ghi012.jsonl
```

**記録される内容：**

- `user`: ユーザーから送信されたプロンプト
- `assistant`: AI の最終応答
- `error`: タイムアウト、API エラーなど

**注意事項：**

- ログは `.gitignore` で除外されている
- 1セッションにつき`logs/sessions/<appSessionId>.jsonl`へ追記
- ログ書き込み失敗は無視（本体の動作に影響させない）

## 主要ファイル構成

以下は責務を理解するための代表的な構成であり、全ファイルの固定一覧ではない。現在の全ファイルは`rg --files src`で確認する。

```
bin/
├── xangi               # 正規CLI（session/service/tool。managed版は同梱Nodeを使用）
└── xangi-cmd           # xangi toolへ中継する後方互換shim

src/
├── index.ts            # エントリーポイント（起動シーケンス）
├── stream-session.ts   # ストリーミング表示の共通コア（思考表示/更新スロットリング、Discord/Slack/Web で使用）
├── stream-finalizer.ts # プロセス終了時に実行中ストリーミング表示を「中断」表示で確定させる registry
├── tool-history.ts     # Turn Historyの表示整形（旧ツール履歴APIとの互換処理を含む）
├── message-split.ts    # 文字数上限に合わせたテキスト分割
├── discord/            # Discord統合
│   ├── ui.ts               # ボタン行・タイムアウトUI・処理中メッセージ管理
│   ├── message-utils.ts    # リンク展開・返信元引用・チャンネルメンション展開
│   ├── message-handler.ts  # MessageCreate/Update/Delete + processPrompt
│   ├── slash-commands.ts   # スラッシュコマンド定義・Interaction処理
│   └── scheduler-bridge.ts # スケジューラのDiscord送信・実行関数登録
├── slack.ts            # Slack統合
├── line.ts             # LINE Bot統合（Webhook + 署名検証）
├── telegram.ts         # Telegram Bot統合（polling / webhook + 監視ルール）
├── web-chat.ts         # WebチャットUI（HTTPサーバー）
├── web-http.ts         # Web共通HTTP境界（Origin検証、body読込、Range対応ファイル配信）
├── web-file-security.ts # Web添付・配信pathのrealpath境界検証
├── agent-runner.ts     # AI CLIインターフェース
├── base-runner.ts      # システムプロンプト生成
├── bubble-events-runner.ts # Runner実行を応答ライフサイクルイベント発火付きでラップ
├── runtime-context.ts  # 毎ターン注入する [runtime] コンテキスト行（cwd / repo@branch）生成
├── cli-runner-core.ts  # ワンショットCLIランナー共通基盤（CliRunnerBase）
├── claude-code.ts      # Claude Codeアダプター（per-request）
├── persistent-runner.ts # Claude Codeアダプター（常駐プロセス）
├── codex-cli.ts        # Codex CLIアダプター
├── opencode-cli.ts     # OpenCodeアダプター
├── cursor-cli.ts       # Cursor CLIアダプター
├── grok-cli.ts         # Grok CLIアダプター
├── antigravity-cli.ts  # Antigravity CLIアダプター
├── github-copilot-cli.ts # GitHub Copilot CLIアダプター
├── cli-process.ts      # 単発CLI runnerのprocess/env/timeout共通部品
├── jsonl-buffer.ts     # JSONL streamの行分割共通部品
├── runner-manager.ts   # 複数チャンネル同時処理（RunnerManager）
├── dynamic-runner.ts   # 動的ランナーマネージャー
├── backend-resolver.ts # チャンネル別バックエンド解決
├── backend-models.ts   # backend別の利用可能モデル動的取得・共通表示
├── backend-effort.ts   # backend別effortの検証・正規化
├── models-command.ts   # 全platform共通/modelsとAI向けmodel選択
├── data-dir-lock.ts    # DATA_DIRの単一writer lockとheartbeat
├── self-lifecycle.ts   # 自己restart許可の判定
├── shutdown.ts         # graceful shutdownの共通制御
├── web-projects.ts     # Web Projectの定義・永続化
├── extension-repository.ts # 公開GitHub extensionの固定取得・検証・catalog永続化
├── extension-update.ts     # repository管理extensionの会話起点更新・rollback transaction
├── web-slash-commands.ts # Web Chatコマンドregistry
├── workspace-browser.ts # Workspace閲覧・編集の境界
├── hooks.ts            # ワークスペースhooks（Stop hook 外部検証ゲート）
├── tool-server.ts      # Tool Server（AI CLI向けHTTP API）
├── event-trigger.ts    # イベントトリガー（POST /api/trigger で外部からターン起動）
├── events-emitter.ts   # 応答ライフサイクルイベントの event bus
├── events-stream-server.ts # Pull型SSE配信（GET /api/events/stream、共有HTTPサーバーを利用）
├── activity-store.ts   # 現在ターンの軽量スナップショット＋途中コメント/ツールの時系列永続化
├── pet-inbox-server.ts # xangi-pets からのテキスト送信受付（POST /api/pet/inbox）
├── even-terminal-server.ts # Even Terminal 互換 HTTP API
├── github-auth.ts      # GitHub App認証（秘密鍵メモリ管理・トークン生成）
├── safe-env.ts         # 環境変数ホワイトリスト
├── env-persist.ts      # .env パス解決と動的書き戻し（XANGI_ENV_PATH）
├── errors.ts           # エラー分類（クライアント入力起因 → HTTP 400 等）
├── restart-note.ts     # プロセス再起動アーティファクトの注記注入
├── session-title.ts    # セッションタイトル導出
├── tool-call-sanitize.ts # 表示テキストに漏れたツールコール構文の除去
├── access-urls.ts      # 起動時に表示する Web UI アクセスURL解決
├── constants.ts        # アプリケーション定数
├── cli/                # CLIモジュール（tool-serverから呼ばれる）
│   ├── discord-api.ts  #   Discord REST API直叩き
│   ├── schedule-cmd.ts #   スケジュール操作
│   ├── system-cmd.ts   #   システム操作
│   ├── slack-history-cmd.ts    # Slack履歴取得
│   ├── web-history-cmd.ts      # Web Chat履歴取得
│   ├── inter-chat-cmd.ts       # インスタンス間チャット操作
│   ├── terminal-session-cmd.ts # ターミナルセッション操作
│   ├── xangi.ts        #   人間向けターミナルCLIエントリーポイント
│   ├── tool-command.ts #   tool-server用共通dispatcher
│   └── xangi-cmd.ts    #   後方互換エントリーポイント
├── inter-instance-chat/ # インスタンス間チャット（認証付きHTTP / 通常session履歴）
├── local-llm/          # Local LLMアダプター
│   ├── runner.ts       #   メインランナー（セッション管理・ツール実行ループ）
│   ├── llm-client.ts   #   LLM APIクライアント（Ollama native + OpenAI互換）
│   ├── context.ts      #   ワークスペースコンテキスト読み込み
│   ├── tools.ts        #   ビルトインツール（exec/read/write/edit/glob/grep/send_file/web_fetch）
│   ├── xangi-tools.ts  #   xangi専用ツール（function calling版）
│   ├── image-utils.ts  #   画像処理ユーティリティ（マルチモーダル対応）
│   ├── pseudo-toolcall.ts #  擬似tool_callテキストの解析・救済（rescue allowlist）
│   └── types.ts        #   型定義
├── tool-trajectory/    # ツール実行軌跡の観測ログ（logs/tool-trajectory/*.jsonl）
├── prompts/            # プロンプト定義
│   ├── index.ts                   # エクスポート集約
│   ├── xangi-commands.ts          # プラットフォーム別組み立て
│   ├── xangi-commands-common.ts   # 共通（タイムアウト等）
│   ├── xangi-commands-chat-platform.ts # チャットPF共通（MEDIA:/スケジュール/システム）
│   ├── xangi-commands-discord.ts  # Discord専用（xangi tool discord_*）
│   ├── xangi-commands-slack.ts    # Slack専用
│   ├── xangi-commands-web.ts      # Web専用
│   ├── xangi-commands-line.ts     # LINE専用
│   ├── xangi-commands-telegram.ts # Telegram専用
│   ├── chat-system-persistent.ts  # 常駐プロセス用システムプロンプト
│   ├── chat-system-resume.ts      # セッション再開用システムプロンプト
│   ├── platform-labels.ts         # プラットフォーム表示名
│   └── tools-usage.ts             # Local LLM用ツール使い方プロンプト
├── scheduler.ts        # スケジューラー
├── skills.ts           # スキルローダー
├── config.ts           # 設定読み込み
├── config-validate.ts  # 環境変数の検証層（警告+フォールバック、XANGI_CONFIG_STRICT で起動中断）
├── settings.ts         # ランタイム設定
├── sessions.ts         # セッション管理
├── file-utils.ts       # ファイル操作ユーティリティ
├── process-manager.ts  # プロセス管理
├── timeout-controller.ts # チャンネル別タイムアウト管理（start/clear/extend を共通化）
└── transcript-logger.ts # セッション単位トランスクリプトログ
```

## Docker構成

### コンテナ構成

```
┌─────────────────────────────────────────┐
│ xangi-max / xangi-gpu container         │
├─────────────────────────────────────────┤
│ - Node.js 22 + AI CLI + uv + Python    │
│ - xangi-gpu はさらに CUDA + PyTorch    │
└───────────────┬─────────────────────────┘
                │ docker network
┌───────────────▼─────────────────────────┐
│ ollama container                        │
├─────────────────────────────────────────┤
│ - Ollama公式イメージ                     │
│ - GPU パススルー                         │
│ - ollama:11434 で接続                   │
└─────────────────────────────────────────┘

┌─────────────────────────────────────────┐
│ llama-server container（オプション）     │
├─────────────────────────────────────────┤
│ - llama.cpp 公式イメージ                 │
│ - GPU パススルー                         │
│ - llama-server:18080 で接続             │
└─────────────────────────────────────────┘
```

### セキュリティ方針

- 非rootユーザー（UID 1000）で実行
- ワークスペースに加え、選択したbackendの認証情報、prompt、git設定、任意のsecret・inter-chat共有先を必要な範囲でマウント
- AIエージェントへの環境変数はホワイトリスト方式で制限（`src/safe-env.ts`）
- `host.docker.internal`へのhost-gatewayを設定する。公開範囲は各serviceとhost側firewallで制限

詳細（環境変数一覧・Docker操作方法等）は [使い方ガイド](usage.md) を参照。

## 拡張ポイント

- 拡張registryの所有者はxangi親process。CLIの`link / list / unlink`は`XANGI_TOOL_SERVER`がある場合、`extension_registry`固定tool経由で親のregistryを操作する。子workspaceの`DATA_DIR`や`XANGI_EXTENSIONS_FILE`では上書きできず、接続失敗時のローカルfallbackも行わない。相対manifestはCLI側で絶対pathにし、親は絶対pathだけを受け付ける。tool serverがないオフラインセットアップのみ従来のローカルregistryを使う。保存先の移行や拡張の起動workspace・データ範囲の変更は行わない。

### 新しいチャットプラットフォーム追加

1. クライアント初期化コードを追加（参考: `src/line.ts` は `http.createServer` ベースで Webhook を待ち受ける最小構成）
2. メッセージハンドラを実装（`ensureSession` + `runWithBubbleEvents` で既存 Runner と接続）
3. `Platform` 型（`events-emitter.ts`）と `ChatPlatform` 型（`prompts/index.ts`）に新 platform 名を追加
4. `config.ts` に platform 設定（`enabled` / token / 許可ユーザー等）を追加
5. `index.ts` の `main()` で起動分岐を追加
6. 必要なら `scheduler.registerSender()` / `scheduler.registerAgentRunner()` で送信関数・AI実行関数を登録

### 新しいAI CLI追加

1. `AgentRunner` インターフェースを実装
2. `config.ts` にバックエンド設定を追加
3. `index.ts` で初期化処理を追加

### 実行モデルの永続化

`SessionEntry.modelExecution` は直近turn、`modelHistory` はturn IDごとの実行スナップショットを保持する。各スナップショットには `backend`、`configuredModel`、最後に確認した `effectiveModel`、確認したモデル名集合 `observedModels`、実行時の `configuredEffort`、providerが確認した `effectiveEffort`、各確認元、開始・更新時刻、状態、provider session IDを保存する。開始時、モデル・effort通知時、成功・失敗終了時に更新し、終了記録はトランスクリプトにも付加する。

実効effortのprovider証拠はbackend固有の構造化記録から取得する。Codexは対象turnのrollout、Grokは実行前のbyte offset以降へ追記されたmain sessionの`chat_history.jsonl`、Antigravityはstreamで確認したモデルIDのeffort接尾辞を使用する。Copilotの`auto`などproviderが実効値を返さない実行は補完せず不明のまま保持する。

`agent.model` はresume判定用の指定値であり、実測モデルで上書きしない。CLIやプロバイダーによるalias解決・fallbackは実行スナップショットで表現する。UIは最後の実測モデルを先頭にし、同turnの他の確認モデルも表示する。過去の設定やモデルを現在のresolverから補完しない。古い `agent.model` は設定値・実行未確認、証拠のないモデルは不明とする。復元済みの `modelHistory` だけが存在する場合はその最新記録を表示する。Webの次回設定は別の `nextBackend` として扱い、Discordでは設定対象の親チャンネルと実行記録を参照するthreadのcontext keyを分離する。

## プロジェクトとエージェントの共用

詳しくは[プロジェクトとエージェントの共用](usage.md#プロジェクトとエージェントの共用)を参照してください。

設定はDATA_DIR/project-catalog.jsonへ保存し、/api/projectsと/api/agentsで別々に管理します。プロジェクトにAI設定や参加者を保存しません。未完了・実行中の会話で使用するエージェントの削除は拒否します。終了済み・アーカイブ済み会話だけが参照する担当は削除でき、その担当選択だけを解除します。本文・プロジェクト所属・作業場所は保持します。プロジェクトの削除で会話本文や成果物は消えません。


### チャンネルの担当と設定の優先順位

詳しくは[チャンネルの担当と設定の優先順位](usage.md#チャンネルの担当と設定の優先順位)を参照してください。

Projectの担当は `project-catalog.json` の `defaultAgentId` に保存する。投稿先は担当Agentの作業チャンネルで解決する。継続APIは`POST /api/sessions/:id/discord-continue`と`POST /api/sessions/:id/slack-continue`。

Discord/Slackでは `/agent list`、`/agent status`、`/agent set <ID>`、`/agent reset` を使います。Discordのsetでは `id` オプションにIDを指定します。Webの設定画面でもプラットフォーム・チャンネル・担当を選択できます。Slackの `/agent` はSlack AppのSlash Commandsへの登録が必要です。

### エージェントへの委譲

実行の識別はagentId（設定）、memberId（Team内の担当枠）、runId/appSessionId（仕事・会話）へ分けます。同じ設定の複数枠は独立したsessionで起動し、assignment・結果・ログをmemberIdで照合します。直接依頼の予約と再送判定はrequestId単位、上限は受付中も含みます。selfは親の実効設定とWorkspace snapshotを固定し、履歴コピーは明示時だけxangiの完了済み会話を渡します。モニターのsession projectionへ親・run・Team・担当枠・通知状態を載せ、既存の会話操作と同じ詳細表示へ接続します。


`xangi agent` はTool Server経由でWeb Chatと同じcatalog・AgentRunStoreを使います。create/list/runはProjectに依存しません。子は担当自身の設定とWorkspaceを使う独立Web会話で実行し、agentId・parentContextKey・parentPlatformで元の会話へ結果を返します。他会話の結果取得、同一担当への重複実行、明示許可したTeam・defaultへの問い合わせ以外の再委譲は拒否します。予約ID `xangi:default`（CLI別名 `default`）はインスタンス既定のAI設定・Workspaceで独立会話を開始し、その問い合わせ先からの再委譲は拒否します。HTTP Agent Runの任意projectIdは成果物の分類用で、初回実行へ共通指示を暗黙に追加しません。

### エージェントの実行設定

詳しくは[エージェントの実行設定](usage.md#エージェントの実行設定)を参照してください。


### 拡張お気に入りの保存

お気に入りのGETは登録済みmanifestの名前とUI定義を読み、全拡張の稼働確認を待たない。クライアントは同じタブのsessionStorageに30分の表示キャッシュを持ち、mount/focus時の再取得で更新する。取得失敗時は直前の項目を保持する。`/extensions/:id`は本体ナビゲーションと既存の認証付きプロキシを使うiframeを表示する。本体は拡張のボタンを削除せず、埋め込み表示のヒントを渡し、重複の表示は拡張側で選べる。本体の戻る/進むはiframeを含むブラウザ標準履歴を使い、子フレームの履歴を親のNavigation APIだけでは判定できないため、拡張表示中は操作可能にする。

`ExtensionFavorites`は`DATA_DIR/extension-favorites.json`へ`id`と任意の`displayName`・`showInSidebar`を持つ順序付き配列をatomic renameで保存する。旧形式のID文字列配列も読み込み、次の更新時に新形式で保存する。`GET /api/extension-favorites`は登録済みmanifestから表示名と画面の登録有無を付与し、`POST`は同一Hostのmutation検査後に登録・解除・上下移動・表示名変更・`set-sidebar`による表示切替を行う。`showInSidebar`は真偽値のみ受け付け、省略時は表示する。非表示でもお気に入り一覧に残り、名前から開ける。表示名は80文字以内の1行とし、空欄で標準名に戻す。標準名は先頭の`xangi-`を省略する。アイコンはUI側の小さなSVGを共有し、未定義の拡張には共通アイコンを使う。配列全体の上書きをクライアントから受けず、操作ごとに最新ファイルを読み直す。追加対象は画面を持つインストール済み拡張だけとし、不在IDも解除可能。破損ファイルは空設定として上書きしない。端末間では本体の設定を共有し、画面のmount/focus時、同じ画面の変更通知時に再取得する。稼働状態や権限の変更は行わない。


### 外部入力のAgent設定

送信の実行設定はWeb側でAgent/Projectから解決し、device/pet/terminal inboxへ渡す。会話作成時の保存値だけに依存せず、各送信でAI・モード・指示・workspaceを再解決する。解決できないAgent会話を本体既定AIへフォールバックさせない。

詳しくは[Agentのコマンド案内](usage.md#agent-command-guidance)を参照してください。

共通の操作案内には稼働中CLIの絶対パスと一覧・依頼・結果確認の手順を載せます。名簿を会話へ常時埋め込まず、必要なときに全件一覧を取得します。子へはそのAgent固有の指示と依頼文だけを渡し、親のプロジェクト指示や会話履歴は暗黙に継承しません。通常のプロジェクト内会話は共通指示と選択したAgentの指示を使います。

「共通の参考資料」専用欄は廃止しました。資料の説明やURLは共通指示にまとめます。保存済みの旧欄の文章は、読み込み時に共通指示へ一度だけ移します。


### 編集通知を使うファイル観測

`file-changes.ts`は編集ツール引数から対象パスを抽出し、対象だけを同期読み取り・比較する。observer作成はI/Oゼロで、ディレクトリ列挙APIを使わない。プロセス内のLocal LLMはツール実行前の取得順序を保証できるが、外部CLIの通知タイミングでは保証しない。`StreamCallbacks.onFileChanges`は成功済みのbackend変更だけを運び、Codexの完了イベントとOpenCodeの成功結果diffを接続する。既存の履歴JSONL/APIへ上限付き差分・省略理由を保存する。通常会話の観測I/Oゼロ、対象以外の非読込、失敗通知の非表示を回帰テストで検証する。各パスの同時観測を追跡し、終了時に解放する。安全なパス確認・機密パターン除去・HTML sandboxは維持する。

### 文書添付の共通配信

`/api/session-attachment`はsessionIdとpathを受け取り、保存済み返答のコード例を除いたMEDIA宣言・構造化添付、または検証済み受信添付と照合する。任意の一時ファイルを公開せず、会話の作業フォルダ・添付保存先・一時領域のrealpath境界と既存ダウンロード拡張子設定を適用する。`workspace-file`の許可範囲は変更しない。

DocumentAttachmentsが検証済みファイルのコピー、形式判定、LibreOfficeによるPDF変換、PopplerによるページごとのPNG描画を担当する。変換は独立したプロファイル・マクロ無効・同時2件・時間制限付き。原本は変更しない。サイズ・mtime・ctimeによってキャッシュを更新し、一度表示した一時ファイルは元が消えても保存コピーから表示できる。APIはinfo/page/raw/download/listを提供し、Webがこれらの操作を使う。HTMLはsandbox/CSPで隔離し、任意バイナリは常にダウンロード扱いとする。

### OpenRouter接続の分離

`openrouter`は既存LocalLlmRunnerへインスタンス専用設定を渡し、process.envを変更せず共通のツールループを再利用する。Agentのbackend/modelを既存catalogに保存する。LLMClientの共通リクエスト生成で既定ONの学習利用禁止・ZDRオプションと固定のパラメータ対応制限を適用し、stream/non-stream/要約に同じ制限を適用する。APIキーがない場合は送信前に停止する。tool callのreasoning_detailsは不透明データとして往復する。


### Team（メンバーの編成）

詳しくは[Team（メンバーの編成）](usage.md#teamメンバーの編成)を参照してください。

通常のAgent依頼とTeamメンバー依頼では、本体が依頼先Agentの作業チャンネルとDiscord Botを解決します。専用Botから依頼する場合も、IPCで本体に同じ解決を依頼します。依頼元セッションの担当Agentに専用Discord Botがあれば、依頼文とスレッドをそのBotで作成します。現在のDiscord接続がそのAgentを担当する場合は、その接続を使います。依頼元専用のDiscord接続がなければ共通Botを使い、共通Botもなければ担当Botを使います。実行セッションと結果通知は依頼を受け付けたランタイムが維持し、返答するBotの接続IDとスレッドIDをAgent Runに保存します。本体は再起動時に保存済みの経路を復元し、投稿担当のBotと許可ユーザーを照合してから追加指示と操作を元の実行に中継します。既定Agentを指名した実行は本体のAI既定値を使います。シークレット会話の依頼は作業チャンネルに投稿しません。依頼文の投稿はBot間の自動応答の対象から外します。

編成は `project-catalog.json`、チャンネルのAgentは `channel-agents.json` に保存します。`GET/POST /api/teams`、`PATCH/DELETE /api/teams/:id` に対応します。旧編成は呼び出し元方式へ移行し、報告先だけを外して登録Agentと担当文を保持します。冗長なデフォルト担当の頂点は削除します。旧会話スナップショットも再開時に変換します。旧partyコマンド・API別名はありません。 起動時に旧Team割当と重複Agent割当を `channel-assignments-before-single-agent.json` へ退避し解除します。重複のないAgent割当と登録Teamは保持します。


### 子Agentの経過確認と結果通知

予定起点のDiscord・Slack・LINE・Telegramの依頼は、同じ投稿先の通常会話ではなく`resolveRunningSession`で実行中の予定セッションを親として記録します。予定ターンの終了は`closeReason: scheduled`で保存し、子完了時は保存済みprovider sessionでその予定の履歴だけを再開します。予定セッションはclosedのまま保持し、通常会話のactiveポインタを変更しません。専用runner keyで通常会話の永続runnerとも分離します。明示的な終了・アーカイブ・provider情報の欠落は再開せず、従来の代替通知に進みます。通常の予定発火は引き続き毎回新規セッションです。

Discord・Slack・Web・LINE・Telegramの子完了は予定実行用runnerを呼ばず、`ConversationService`の共通受付・排他・実行・結果配送を通ります。依頼時に`parentAppSessionId`を保存し、配送時と実行直前に元の会話が有効か確認します。親を特定できない旧記録や終了・削除・切替済みの親は自動再開しません。各完了バッチの受付IDをAgent Runへ保存し、再試行と再起動後も同じreceiptを参照します。実行が成功して配送先の未接続が確定した場合は結果だけを再送します。実行失敗・中断・配送結果不明を自動再実行せず、既存の試行上限と代替通知へ進みます。内部通知にはWebからの利用者入力表示やAIタイトル生成を付けません。LINE・Telegramは通常入力と同じプラットフォームキューで再開を直列化し、結果だけを各APIへ配送します。LINEは従来どおりテキスト配送（添付はWeb履歴で確認）、Telegramはtopic・書式・media設定を保持します。配送先の許可を再確認し、結果不明の送信を自動再送しません。全プラットフォームの予定実行は通常会話と別の新規セッションを使い、provider sessionと自動終了理由を保存します。

Discordスレッドの子完了は、通常の発言と同じく、会話に保存した親チャンネルID（`agentBindingKey`）でバックエンド・モデルを解決し、会話のprovider sessionを引き継ぎます。この値が無いまま使われている既存会話は、次の発言で既存会話を再利用するときに親チャンネルIDを補います。値のある会話は書き換えません。

詳しくは[子Agentの経過確認と結果通知](usage.md#子agentの経過確認と結果通知)を参照してください。

再通知・経過報告は、新規依頼または明示的に再実行した際に通知追跡を有効にした実行だけを対象にします。追跡情報のない旧記録は、未通知印がなくても自動通知しません。Webの結果返却は既存セッションを更新し、終了済み・存在しない会話のルーティング補完で空の会話を生成しません。

## シークレット会話の保存境界

`secret_` IDは終了後も保存禁止と判定できる識別子。`sessions.ts` は通常セッションだけをシリアライズし、`transcript-logger.ts` は生存中のシークレット履歴だけをメモリに保持する。終了後の遅延callbackは履歴を復活させない。外部履歴の再取り込みを防ぐ会話先IDだけは保持する。

`DynamicRunnerManager` は全backend共通で非resume・専用runner・メモリ内履歴再送を適用する。AIへの記録禁止指示は追加せず、ユーザー設定のhook・auto memoryは変更しない。非対応CLIへ保存ありでfallbackしない。diagnostic抑止はAsyncLocalStorageで並行する通常会話から分離する。monitor、trajectory、AI title、tool HTTP serverも個別に保存境界を確認する。全体event購読者には配信せず、明示的なWeb会話IDに限定した応答transportのみ配信する。詳細と残存範囲はusageのシークレットモードを参照。

デフォルト担当 `xangi:default` の表示名と選択Workspaceはproject-catalog.jsonへ保存し、AI既定値は従来の全体BackendResolverと保存先を使います。設定UIはデフォルト担当の画面へ統合します。担当未指定の新規会話はチャンネルWorkspace指定を優先し、未指定ならデフォルト担当のWorkspaceを使います。既存会話のsnapshotは変更せず、自己呼び出し判定は固定IDで維持します。

詳しくは[同じ担当への依頼](usage.md#agent-self-delegation)を参照してください。


### 設定画面でチームのリーダーを指定する

詳しくは[設定画面でチームのリーダーを指定する](usage.md#設定画面でチームのリーダーを指定する)を参照してください。

依頼時の編成・共通指示・メンバー設定を保存し、実行中のリーダーによる `team show` と次の作業ラウンドでも同じ構成を使用します。設定変更は次の依頼から適用します。親への `team status` / `logs` は配下メンバーの各ラウンドも返します。期限・累計起動数・停止連動は下記の一段委譲と共通です。リーダーを指定したAgentは、チームの設定から外すまで削除できません。

### リーダーからTeamへの一段委譲

親が登録済みのリーダーへ依頼する際、呼び出せるTeam IDを明示します。これは今回の依頼だけの許可で、Agentの恒久設定は変更しません。

詳しくは[リーダーからTeamへの一段委譲](usage.md#リーダーからteamへの一段委譲)を参照してください。

### 設定一覧と対話からの作成

設定画面のWorkspace・Agent・Teamは `CatalogControls.tsx` の作成ボタン・一覧行・フォーム操作を共用する。表示名の変更は `PATCH /api/workspaces/:id` → `WorkspaceRegistry.rename` で行い、ID・path・bindingを変えない。既定の改名と名前衝突を拒否し、永続化失敗時は既存のmutation queueで状態を復元する。

対話の `workspace create` / `agent create --workspace-id` / `team create` はtool-server経由で `project-agent-command.ts` のlive registry/catalogを使う。別writerや設定JSONの直接編集は使わない。Workspaceは既存ディレクトリを登録し、Agent/Teamは画面と同じ正規化と参照検証で保存する。作成は実行を開始せず、子Agentからの設定作成は拒否する。複数設定の作成は個別保存であり、後続失敗時にも先行成功分は保持する。

対話の `agent update ID --name NAME --workspace-id ID` も同じlive catalogで指定項目だけを更新し、Agent ID・指示・AI設定・参照を維持する。登録済みworkspaceを検証し、既存セッションのsnapshotやファイルは変更しない。子Agentからの更新は拒否する。

削除は `team delete` / 既存の `agent delete` / `workspace delete` からlive設定を更新する。Workspaceの使用中検査はWeb APIと共通の `removeRegisteredWorkspace` へ集約し、登録だけを解除してファイルを保持する。Teamは既存の `removeRegisteredTeam` を共有し、CLIでは未完了の実行も拒否する。

設定作成相談では `/api/config` の `instanceCliCommand` を取得してコマンド例へ埋め込む。共通常駐案内も同じ `instance-cli.ts` のshell quote済み絶対パスを使い、PATH上の別checkoutを参照しない。

管理拡張のautostartは、Tool Serverのlisten完了と有効platformの初期化後に行います。子プロセスは実際の待受ポートから設定された `XANGI_TOOL_SERVER` を継承し、起動直後から `xangi tool` を利用できます。優先ポートが使用中の場合も自動割当先の確定を待ちます。Tool Serverの起動に失敗した場合は拡張を起動せず、起動処理を失敗させます。
既定AIバックエンドの初期化も拡張起動後まで遅延し、初期化中に受けた実行は完了を待ちます。拡張型バックエンドの起動順を維持し、起動直後の通知を失敗させないためです。

### 管理CLIの形式

Workspace・Agent・Teamの管理は `xangi workspace|agent|team <action>`、ヘルプは各 `--help` に統一する。重複する `xangi tool workspace|agent|team` は実行せず、正しい入口を案内する。内部のTool Server通信・Local LLM用ハンドラーは共通処理として維持する。

子の実行完了と親による結果確認は分離します。親の明示的な `agent close` は依頼元会話を照合し、agent-work共通のidle判定（実行・再開・追加入力）を通してセッションのみ終了します。結果の取得だけでは自動終了しません。

### 拡張の初期化グループ

manifestの任意項目 `startup: { exclusiveGroup: "gpu", timeoutSeconds: 120 }` は、同じxangiプロセス内で同じグループの初期化を直列化する。グループ名は調整用ラベルであり、CUDAのデバイス選択やマシン全体のロックではない。指定なしは従来の起動動作を維持する。autostartはグループ付き起動を並行に進め、別グループ・指定なしの拡張を待たせない。手動start/restartも同じ制御を通る。

HTTP受付の `event: ready` と初期化完了を区別する。参加する拡張はhealthに `startup: { state: "initializing" | "complete" | "failed" }` を返す。complete/failedは初期化処理が終了し、同じリソースを使う次の初期化を開始できることを保証する。機器未接続等で `ready: false` でもcompleteを返せる。failedを報告した後に独自の初期化再試行を始めてはいけない。再初期化はホスト経由のrestartで行う。未知・欠落状態、HTTPエラーは終了と見なさない。

タイムアウト（既定120秒、1〜3600秒）はHTTP受付確立後から計測する。health取得には最大2秒を使う。時間切れでは子プロセスを強制終了せず、そのグループの予約を保持し、後続の起動をblockedとして返す。他グループは進行する。再度startを要求すると、前のプロセスの終了または初期化完了を再確認する。待機中の停止・ホスト終了は未開始の起動を取り消す。起動後の推論メモリや総容量の制限は扱わない。

status/doctorも予約中の所有元のhealthを再確認し、complete/failedまたはプロセス終了を確認したら古い待機表示と予約を解除する。failedはHTTPが正常でも失敗として返す。初期化中・未知状態・health取得失敗では予約を維持する。

### 配布版の設定読込

`installer/managed-env.ts` は更新対象外の `config/runtime.env` をmode 0600で排他的に新規作成する。既存ファイルは上書きせず、旧形式の自動移行は行わない。`runtime-config.ts` は同ファイルを読み、内部setup/stateパスを固定してJSON設定を適用してから本体をimportする。本体のdotenv読込後にも同じJSONを再適用し、初期設定と追加設定の優先順位を統一する。`env-file.ts` は本体と設定保存のパス解決を共通化する。install・診断のhealth URLとCLIの既定URLは保存済みポートを利用する。

checkout・Dockerでは専用`.env`のsetup/state指定（両方空なら共通設定を無効化）を尊重する。配布版の起動とCLIだけが選択済みのsetup/state・envファイル・installation kindを固定する。PM2起動は対象checkoutの明示setupペアを優先し、不完全なペアは停止する。共通setupと専用WORKSPACE_PATHが異なる場合や共通setupが無い場合は、呼出し元のsetupを引き継がない。

### ローカル本体・workerの共通再起動

`cli/lifecycle-cmd.ts`は明示的な`restart`を独立したlaunchd/systemd user jobへ渡す。LinuxのPM2本体だけが稼働するcheckoutは既存daemon管理の一時PM2 helperを明示選択し、全停止のrestartはjob不要でskipする。暗黙fallbackはしない。PM2 helperは自動再実行せず、結果・ログの保存とlock解放後に自分の一意名だけを削除する。host環境と対象選択だけを0600のrequestへ保存し、呼出し元のbot runtime設定は引き継がない。同じ導入先のjobはlease lockで直列化し、結果は0600のJSONへatomicに記録する。`cli/restart-cmd.ts`は稼働状態をsnapshotし、worker、本体の順に再起動する。managed workerはcurrent配下のNode/CLIで設定を再生成し、本体はcurrentのCLIでstate検証と再起動を行う。managed `update`は同期実行し、署名・hash検証とcurrent切替だけを行い、再起動の案内を返す。update専用job・restart計画・health確認は不要。install専用`forceActivate`はservice起動・health・失敗時のrollbackを維持する。OSのrunning・本体health・Gateway接続は別の判定として扱う。 `restart status <job-id>`は完了0・失敗1・未完了2を返す。外部ターミナル用の明示的な`--wait`は最大5分待ち、timeout時もhelperは取り消さない。

### 端末向け拡張の共通HTTP入口

端末アプリやcompanionなど、xangi画面とは別originから接続するHTTPクライアント向けに、`/api/devices/<extension-id>/*`を提供する。製品名やcapability IDを本体に追加する必要はない。画面用の`/api/extensions/<extension-id>/service/*`は同一origin検査付きで、端末向け入口とは使い分ける。

対象拡張はmanaged-http runtimeを使い、manifestに次の宣言を追加する。`capability`には同じmanifestの`capabilities`で宣言したHTTP capabilityを指定する。`ui`は不要で、headlessでも利用できる。

```json
{
  "deviceIngress": {
    "capability": "device.control",
    "authentication": "extension-bearer"
  }
}
```

未宣言・無効・未登録・未起動の拡張へは転送しない。端末向け入口を使うには、本体と拡張の両方がこの方式に対応している必要がある。宣言を追加するだけでは端末認証を実装したことにならない。

#### 転送と認証

- `GET/POST /api/devices/<extension-id>/<path>`を対象runtimeの`/device/<path>`へ転送する。queryとPOSTのバイナリ本文を維持する。管理用`/health`は端末向け経路の転送先にしない。
- 本体は管理用Bearerを`Authorization`へ設定し、クライアントの元の`Authorization`を`X-Xangi-Device-Authorization`へ渡す。クライアントが同名の専用ヘッダーを送っても本体が上書きする。
- **拡張は管理用Bearerと端末用Bearerを両方検証し、不在・不一致を拒否する。** 端末トークンの発行・保存・失効は拡張側が担当する。管理用Bearerだけを確認して端末操作を許可してはいけない。
- 別originを許可するため、Cookie認証には使わない。要求Cookieと応答Set-Cookieは転送しない。クライアントのOriginも認証根拠にしない。
- EventSourceなどquery tokenが必要な場合は、拡張が対象のイベント経路だけで検証し、ログへ残さない。本体はquery tokenを検証しない。

POST本文は最大32 MiB。応答ヘッダーまでの待機は120秒で、受信開始後はSSE等を逐次転送する。HTTP GET/POST専用で、WebSocket・任意の外部API認証・機器固有TCPの汎用中継ではない。redirectを使うクライアントも対象外。内部bridge/STT等のポート自動割当は拡張runtime側の責務であり、この入口自体は内部ポートを割り当てない。

Even G2はこの仕組みを利用する一例で、`deviceIngress.capability`に`device.even-g2`を指定する。他の拡張も同じ認証・転送仕様を実装すれば、固有ポートを端末へ公開せずに利用できる。

### Codexの質問回答と共通UI

`StreamCallbacks.onUserInput(request, signal)` がCodexと共通の表示側を接続する。他のバックエンドの質問連携は追加せず、Claude Codeの実行方式も変更しない。`user-input.ts` は質問の正規化、回答の検証、会話・回答者・一回限りのID・設定可能な期限（`AGENT_USER_INPUT_TIMEOUT_MS`、既定10分、1秒〜24時間）の受付を管理する。不正な設定値は既定値へ戻す。期限切れは `AGENT_USER_INPUT_TIMEOUT_ACTION` の `reply`（既定）/`stop` に従う。replyは内部結果 `unavailable` と回答文、stopは `cancelled` と `timedOut` を返し、利用者のキャンセルやAbortSignalと区別する。動作と回答文は受付開始時に固定する。外側の実行の終了または停止でAbortSignalを発火し、遅れて届いた回答を破棄する。Codexの`serverRequest/resolved`も受付を終了する。未対応経路には質問コールバックを渡さない。

Webは既存HTTP境界内の`GET/POST /api/user-input/:appSessionId`を使用し、実行中のWeb会話だけを1.5秒間隔で確認する。POSTは同一ホスト検査とセッション種別検査を行う。Discordは回答ボタンとモーダル、SlackはBoltのaction/viewハンドラを使用する。各チャットの認証済みユーザーIDと開始時の依頼者を照合する。同期質問は保留中のRPCへ回答する。Codexの非同期質問は`agentMessage`の`delivery: async`と`questions`を受け取り、`turn/steer`で回答する。元のターンが完了済みなら同じthreadで`turn/start`して続行する。フォームと外側の実行は回答まで保持し、会話・ターン照合と項目IDによる重複防止を行う。起動オプションは`AGENT_USER_INPUT`、初期値true。replyの期限切れでは作業全体をcancelせず、ユーザーが回答できない状況というシステム通知を同期RPCの応答または非同期のsteer/startへ渡す。選択肢を自動選択せず、承認を作らず、仮定を示して許可済み作業を続けるよう指示する。 `AGENT_USER_INPUT_TIMEOUT_MESSAGE` の自由文は4000文字以内。Web起動時設定ではtextareaを使い、単一引用符で囲んだタグ付きJSON文字列として.envの1行へ保存する。改行・引用符・Unicode行区切りをエスケープし、snapshotと実行時に復元する。空欄・不正なメッセージは既定文を使う。独自文も自動応答であり本人の承認ではない旨の通知で囲む。


### Webと元チャットで共有する受付・実行

通常Web/Discord/Slack会話のWeb入力は`ConversationService`へ集約する。既存`appSessionId`と`contextKey`/provider sessionを維持し、Web経由であることを理由に別セッションへ分岐しない。Discord/Slackのnative handlerは既存の整形・制御経路を維持し、`conversation-locks.ts`の共通実行キーを使ってWeb入力との競合を防ぐ。共通HTTPサーバーが停止していてもnative handlerの単独運用は維持する。

- `POST /api/sessions/:id/turns`: `{requestId, message, attachments}`を検証し、受付記録保存後に202で`{turn}`を返す。同ID・同内容は既存turnを返し、異なる内容は409。
- `GET /api/sessions/:id/turn-requests/:requestId`: 保存済みの実行・結果配送状態を取得する。
- `POST /api/sessions/:id/turn-requests/:requestId/retry-delivery`: 未配送または接続不能の配送だけを再試行し、AIは起動しない。Discordでは元の本文・入力添付も配送に含める。成否不明の外部投稿は409で自動再送を防ぐ。
- 通常会話の受付と結果を`DATA_DIR/conversation-turns`へ一時ファイルからrenameして保存する。受付前の保存失敗ではAIを実行しない。再起動時は未開始のacceptedだけ実行し、runningはinterrupted、sendingはunknownとして復元する。completed/pendingは結果配送だけを再開する。secretは既存の非永続経路を維持する。
- runnerの完了後に結果を保存し、bridgeの`deliverResult`で元チャットへ配送する。DiscordはWebのユーザー本文・入力添付を先に投稿し、発言者を表示してから回答・出力添付を投稿する。Slackは従来どおり結果だけを投稿する。回答者名は実行開始時に取得して受付記録へ保存する。返却するplatform message IDの先頭は回答のIDとし、確定したassistant transcript entryへ紐付ける。
- 進捗は既存thread_idのevents SSEで配信し、最終状態は受付照会で復元する。旧`/api/chat`と`*-continue`は互換経路として残す。Web起点の質問はWebの既存質問UIから回答する。
- 新規連携会話の`POST /api/sessions`は任意の`requestId`を受け、`DATA_DIR/conversation-creations`の記録から同じsessionIdを返す。外部作成の成否不明は自動再作成しない。

### 入力欄への拡張UI

拡張manifestの `ui.composer` に `path` と必要なブラウザ権限 `permissions`（現在は `microphone` のみ、既定は権限なし）を宣言すると、正常稼働中のインストール済み拡張だけを入力欄横のiframeへ表示する。通常の `ui.path` は独立画面として維持する。

本体は一括挿入と、非同期処理中のテキスト更新・中断だけを提供する。認識エンジン、文例、言語設定は拡張側が持つ。下書きの読み取りと自動送信は提供しない。未導入時は連携UIをロードせず、拡張一覧の定期ポーリングも行わない。追加・起動・停止後はチャット再読込またはウィンドウへのフォーカス復帰で再検出する。
