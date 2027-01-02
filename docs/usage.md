[English](en/usage.md) | 日本語

# 使い方ガイド

xangiの詳細な使い方ガイドです。

## 目次

- [AIサービスの利用規約](#aiサービスの利用規約)
- [基本操作](#基本操作)
- [プラットフォーム別のメッセージ処理](#プラットフォーム別のメッセージ処理)
- [チャンネルトピック注入](#チャンネルトピック注入)
- [タイムスタンプ注入](#タイムスタンプ注入)
- [セッション管理](#セッション管理)
- [スケジューラー](#スケジューラー)
- [Terminal CLI（xangi）](#terminal-clixangi)
- [チャット操作（xangi tool）](#チャット操作xangi-tool)
- [イベントトリガー](#イベントトリガー)
- [ランタイム設定](#ランタイム設定)
- [AIによる自律操作](#aiによる自律操作)
- [Docker実行](#docker実行)
- [Extension連携](#extension連携)
- [Remote Platform Adapter](#remote-platform-adapter)
- [Local LLM](#local-llm)
- [ワークスペース hooks](#ワークスペース-hooks)
- [Tool Trajectory Logger](#tool-trajectory-logger)
- [セキュリティ](#セキュリティ)
- [環境変数一覧](#環境変数一覧)
- [複数インスタンスの運用](#複数インスタンスの運用)
- [セッションの保持期間](#セッションの保持期間)
- [オプション](#オプション)
- [トラブルシューティング](#トラブルシューティング)

## AIサービスの利用規約

AIサービスの利用条件は、提供会社・サービス・契約プラン・認証方式（サブスクリプションのログインやAPIキーなど）によって異なります。xangiから利用する前に、外部ツールとの連携や自動実行を含め、ご自身の使い方が最新の利用規約・公式案内に沿っていることを確認してください。規約や案内は変更されるため、導入後も必要に応じて確認してください。

参考となる公式ページの例です。利用するサービスに適用される規約・ポリシーを確認してください。

- [Anthropic: Legal center](https://www.anthropic.com/legal)
- [OpenAI: Terms & policies](https://openai.com/policies/)
- Google Antigravity: [利用規約](https://antigravity.google/terms) / [FAQ](https://antigravity.google/docs/faq)
- [Google: Gemini API追加利用規約](https://ai.google.dev/gemini-api/terms)

## 基本操作

### メンションで呼び出し

```
@xangi 質問内容
```

### 専用チャンネル

`/autoreply` で有効化したチャンネルではメンション不要で応答します。設定は `settings.json` に保存されます。

### エラー後の再開

Discordでは、エラーを表示した後にAIを自動で呼び直しません。途中のテキストとツール履歴を残して処理を終了し、次の指示を受け付けます。報告用の指示から編集などが再開されるのを防ぐためです。途中までのファイル変更や外部送信は元に戻りません。結果を確認してから続行を指示してください。

依頼全体の上限は `TIMEOUT_MS`（既定3600000ミリ秒＝60分）、Local LLM通信は独立した `LOCAL_LLM_TIMEOUT_MS`（既定1800000ミリ秒＝30分）です。後者は非ストリーミングでは本文受信完了までの総時間、ストリーミングでは最初の応答と受信データ間の待ち時間に適用し、受信のたびにリセットします。ツール選択は非ストリーミング、通常の返答にはストリーミング経路があります。タイムアウトと手動停止を区別して表示します。

既存の `TIMEOUT_MS` 指定は依頼全体に引き続き適用しますが、Local LLM通信の上限には流用しません。以前この設定でLLM通信も調整していた場合は `LOCAL_LLM_TIMEOUT_MS` を明示してください。データが届いていても依頼全体の上限は延びません。

### Codex CLIの途中終了

Codex app-serverを使う場合、接続の初期化からターン完了まで同じ `TIMEOUT_MS` の期限を使います。初期化やターン開始の応答が返らない場合も、依頼全体の期限に達すると処理を停止します。手動停止や、タイムアウト延長に対応する画面での期限延長は、開始を待っている間も使えます。

Codex CLIは、プロセスの終了コードが0でも、`turn.completed`を受信していなければ正常完了として扱いません。途中の説明やツール単体の完了は、会話ターン全体の完了とは別です。完了通知がない場合は警告を表示し、自動再試行やエラー後の自動フォローアップを行いません。ファイル変更や外部送信が済んでいる可能性があるため、続行前に実際の結果を確認してください。会話履歴を自動で書き換えたり、別セッションへ勝手に切り替えたりはしません。

## プラットフォーム別のメッセージ処理

プラットフォームごとに、処理中の追加メッセージ、会話の区切り、媒体の扱いが異なります。

### Discord / Slack

Discordでは、リンクの表示名に絵文字があるとリンクとして表示されません。xangiは通常の返信や定期配信、`discord_send`・`discord_edit` で、たとえば `[📝 原稿](https://example.com)` を `📝 [原稿](https://example.com)` に直します。表示名が絵文字だけなら、その横にURLを表示します。コード例はそのまま残します。

Discord・Slackで処理中に同じ会話へ追加投稿すると、「完了後に送信」だけが表示されます。投稿した本人が15分以内に「完了後に送信」を押すと、現在の処理が終わった後に、その投稿内容（添付を含む）を自動で処理します。複数件はボタンを押した順に1件ずつ実行し、予約するとボタンが「予約をキャンセル」に切り替わり、待機中は各投稿を個別に取り消せます。開始後の停止は処理メッセージの`Stop`を使ってください。ボタンを押す前に現在の処理が終わっていた場合は、押すと処理を開始します。

Discordでは、親が子エージェントの成果を自動レビューするときに、元の会話に🔒を表示し、レビュー終了時に同じ投稿を🔓に更新します。子が別で実行中でも親の処理が終了していれば、次の依頼を処理できます。

Discordでは予約時の待機理由（子エージェントの成果レビュー待ちなど）と予約からの経過時間を表示します。開始後は1秒以上の待機時間を開始・終了メッセージに残します。

予約はメモリ内だけに保持され、再起動で失効します。投稿時点の内容を使うため、編集後の内容を送りたい場合は予約をキャンセルして再投稿してください。処理エラー時の自動再試行はありません。

DiscordのスレッドとSlackのスレッドは、それぞれ独立したSessionとして扱います。

終了後の`New`、スレッド内の`Close`、`History`などの操作は[セッション管理](#セッション管理)を参照してください。

### Telegram

#### グループ、トピック、処理中のメッセージ

グループでは他Botの誤反応を避けるため、最初の「考え中...」と最終回答への編集だけを行い、途中経過は更新しません。また、自分以外のBot username（`bot`で終わるusername）へのメンションを含む投稿には反応しません。許可Botからの投稿も、グループ内ではxangi自身への明示メンションがある場合だけ処理し、返信やメンションなしの投稿は無視します。

ループ防止カウンターはグループChat IDと送信元Bot IDごとに5分間保持し、人間が同じグループで発言するとリセットします。xangi自身の投稿、スケジュール投稿、DMはこのカウンターに加算しません。

Telegramのメンションentityを使って宛先usernameを完全一致で判定するため、似たusernameやコード例に含まれる文字列には反応しません。トピックが有効なスーパーグループとDMでは、会話履歴、処理キュー、`/new`、`/stop`を`message_thread_id`ごとに分離します。処理中の追加メッセージは同じチャットまたはトピックのキューへ積み、受付順に処理します。

#### コマンド

| コマンド                 | 動作                                     |
| ------------------------ | ---------------------------------------- |
| `/new` `/reset` `/clear` | セッションをリセットして新しい会話を開始 |
| `/stop`                  | 実行中のタスクを停止                     |
| `/help`                  | 使い方の案内を表示                       |

#### 画像・動画

`TELEGRAM_MEDIA_ENABLED=true`にすると、写真、動画、許可MIMEに一致するファイルをDMとグループで受信できます。キャプションは指示文として扱い、キャプションがない場合は添付の確認をAgentへ依頼します。同じTelegramアルバムの媒体は、既定750ms待って1回のAgent実行へまとめます。

アルバムは最初の媒体を受信した時点でチャット内キューの順番を予約するため、集約待ちの間に後続テキストが届いても受付順を追い越しません。

受信ファイルは送信者・Chat allowlistとメンション条件を通過した後だけダウンロードし、`.xangi/media/attachments/telegram`へ保存します。既定の上限は20MBで、Telegram Bot APIの`getFile`上限に合わせて20MBを超える設定は受け付けません。保存ファイルは既定24時間で削除し、`TELEGRAM_MEDIA_RETENTION_HOURS=0`で自動削除を無効化できます。

`TELEGRAM_MEDIA_ALLOWED_MIME`は、Telegramから通知された送信者申告のMIMEメタデータを検査します。JPEG、PNG、WebP、MP4、PDF、ZIPはダウンロード後にファイル先頭のシグネチャも照合し、一致しなければAgentへ渡しません。それ以外の独自MIMEは内容自体を保証しないため、信頼できるallowlist登録済み送信者からの利用を前提とします。

Agentが画像、MP4動画、またはその他のファイルを生成して返した場合、xangiはそれぞれTelegramの写真、動画、文書として送信します。送信タイムアウトはTelegram側で成功済みか判別できないため、失敗した添付は自動再送しません。複数添付では後続の未試行ファイルの送信を続け、確認できなかった件数を利用者へ通知します。最終テキストの編集・送信に失敗しても、まだ試していない生成添付は独立して1回だけ送信を試みます。

媒体の取得中またはチャット内キューで待機中に`/stop`を送ると、その処理を無効化し、取得済みファイルを破棄してAgent実行を開始しません。会話Session自体は維持します。

動画はファイルをそのままAgentへ渡します。キーフレーム抽出や音声文字起こしは行わないため、利用するAgentバックエンドが動画入力を扱える必要があります。

### LINE

#### Codex app-server

LINEの受付はツールサーバーとGitHub認証の準備完了後に開始します。Codexの常駐プロセスは各ユーザーの最初の発言時に起動するため、再起動後の初回だけ初期化を待ちます。2回目以降は同じプロセスを再利用します。

LINEの会話でCodexを使う場合、`.env`に`CODEX_LINE_TRANSPORT=app-server`を設定すると、Codexのプロセスを会話中に再利用できます。継続する会話ではCLIの起動時間を省けるため応答が速くなる一方、会話ごとにプロセスを保持する分、待機中もメモリを消費します。既定の`exec`ではメッセージごとにCLIを起動します。この設定はLINEの通常会話だけに適用され、予定配信や他のプラットフォームには適用されません。設定変更後はxangiを再起動してください。

#### 応答表示とreply→push切り替え

LINEはSlackやDiscordのようなスレッドがなく、reply tokenも60秒で失効します。xangiは次の2段階で長い処理にも応答します。

1. webhook受信直後にLoading animation APIを呼び、1:1トークへ「入力中…」を表示します。Botが次のメッセージを送ると表示は消えます。グループとルームではLINE側に無視されます。`LINE_LOADING_ANIMATION_ENABLED=false`で無効化でき、`LINE_LOADING_ANIMATION_SECONDS`には5〜60秒の対応値を指定できます。
2. `LINE_SLOW_RESPONSE_THRESHOLD_MS`（既定45秒）を超えると、reply tokenで待機中の通知を送り、本回答はPush APIで後から送信します。`LINE_SLOW_RESPONSE_ENABLED=false`で無効化できますが、60秒を超えた応答は失われる可能性があります。

Push APIの送信はLINE公式アカウントのメッセージ通数へ加算されます。頻繁に切り替わる場合は、閾値または推論バックエンドを見直してください。

#### 連投時の扱い

処理中に同じユーザーから次のメッセージが届いたら、キューに積んで前のターンの完了後に処理します。

- 直列化の単位は`line:<userId>`。別のユーザーは待たされません
- `/reset` `/new` `/clear`はキューを経由せず即座に応答し、待機中のターンを無効化します
- 待った分だけ経過時間が延びるため、Push APIでの応答になる頻度が上がります
- 待たされたターンは、自分の処理が始まる時点でLoading animationを出し直します

#### Session境界

LINEには明示的なスレッド境界がないため、時間ベースとコマンドベースの2段階で新しいSessionを開始します。

- 最後の発話から`LINE_IDLE_RESET_HOURS`（既定4時間）以上経過すると、次のメッセージ到着時に既存Sessionをarchiveして新しいSessionを作ります。会話ログは保持されます。小数も指定でき、`LINE_IDLE_RESET_ENABLED=false`で無効化できます
- `/reset` `/new` `/clear`の完全一致で、Agentを起動せずSessionを切り替えます。大文字小文字は区別せず、前後の空白を除いて判定するため、`/reset please`のような部分一致では発火しません
- 日本語などの追加パターンは`LINE_RESET_TEXT_PATTERNS`へCSVで指定できます。空文字列を指定するとコマンド検出を無効化します

Rich Menuのボタンからreset patternに一致するテキストを送る構成にもできます。

#### 同時送信された画像

LINEで複数枚をまとめて送ると、各画像は別のwebhookイベントとして届きます。xangiは同じ`imageSet.id`のイベントを集め、`total`枚そろった時点で1ターンとして処理し、1回だけ返信します。

- 画像は到着時点から取得し、`index`順でLLMへ渡します
- 最後の到着から`LINE_SLOW_RESPONSE_THRESHOLD_MS`（デフォルト45秒）が過ぎてもそろわない場合、待機中であることを1回だけ通知します
- 未完成のまま次の発言が届いた場合、取得済み画像をそのターンへ合流させます
- 送信を中断して未送信分を送り直すと、LINE側で別送信として扱われ、元のセットへ戻らない場合があります
- idle resetまたは`/new`などのresetコマンドでは、未完成セットと取得済みファイルを破棄します

## チャンネルトピック注入

Discordチャンネルのトピック（概要）が設定されている場合、その内容がプロンプトに自動注入されます。

チャンネルごとに異なるコンテキストや指示をAIに渡すことができます。

### 設定方法

Discordのチャンネル設定 → 「トピック」に自然言語で指示を記述します。

### 活用例

- `作業前に必ず ~/project/README.md を読むこと`
- `このチャンネルでは日本語で返答すること`
- `常にmemory-RAGを検索してから返答すること`

トピックが空の場合は何も注入されません。

## タイムスタンプ注入

プロンプトの先頭に現在時刻（JST）を自動注入します。AIが時間経過を認識でき、経過時間の把握や時間に関連する判断が正確になります。

デフォルトで有効です。無効にするには：

```bash
INJECT_TIMESTAMP=false
```

注入フォーマット: `[現在時刻: 2026/3/8 12:34:56]`

## セッション管理

| コマンド              | 説明                                                             |
| --------------------- | ---------------------------------------------------------------- |
| `/new`, `!new`, `new` | 新しいセッションを開始                                           |
| `/retitle`            | 現在のWeb会話またはDiscordスレッドのタイトルをAIで再生成          |

### Discordボタン操作

応答メッセージにボタンが表示されます。

- **処理中**: `Stop` / `延長` / `⏱ MM:SS` ボタン
  - `Stop` — `/stop` と同等。タスクを中断
  - `延長` — タイムアウトを「**残り時間 2 倍**」に延長（`TIMEOUT_MAX_MS` 上限内）
  - `⏱ MM:SS` — 残り時間表示（クリック無効、残り 30 秒以下で赤色に）
- **完了後**: チャンネル直下の`New`はセッションをリセット。スレッド内はDiscord / Slackとも左端に`Close`を表示して現在のセッションを終了する。Slackでは元投稿に✅リアクションも付ける。`History`は途中コメントとツール実行を時系列で本人だけに表示し、Slackでは表示内の`閉じる`で一時表示だけを削除
- **Discordスレッド内の`Close`**: セッションを終了して履歴へ移したうえで、押したユーザー自身をスレッドから退出させ、そのユーザーのサイドバーから消す。会話ログとDiscordスレッド自体は削除しない。BotにDiscordの「スレッドの管理」権限が必要

`DISCORD_SHOW_BUTTONS=false` でボタンを非表示にできます。

返信候補は既定OFFです。ONにすると、Discord / Slackの完了後メッセージには `返信候補` ボタンを1つだけ表示します。押すと候補と数字ボタンが本人だけに表示され、選択すると同じセッションへ送信されます。Web Chatも回答下の `返信候補` から候補を展開して送信できます。Discordの `/settings item:replysuggestions value:on|off|status|default` で全プラットフォームを一括切替できます。OFF時は候補生成指示をAIプロンプトへ追加しないため、追加トークンや生成待ち時間は発生しません。各プラットフォームの `*_REPLY_SUGGESTIONS=true` で起動時にON、`*_REPLY_SUGGESTIONS_COUNT=1..5` で件数を変更できます（既定3件）。

### タイムアウト動的延長

長時間タスク（コード生成、調査タスク等）が初期タイムアウト（`TIMEOUT_MS`、デフォルト 60 分）に
ぶつかる前に、`延長` ボタンで残り時間を 2 倍にして引き伸ばせます。

- 初期タイムアウト: `TIMEOUT_MS` (デフォルト 60 分)
- 延長動作: 押下時点の残り時間を加算 → 結果として残り時間が **2 倍**
  - 例: 残り 3 分の状態で押すと残り 6 分に
  - 例: 残り 30 秒の状態で押すと残り 1 分に（緊急対応）
- 絶対上限: `TIMEOUT_MAX_MS` (デフォルト 10 時間 = 36000000ms)
  - さらに長く / 短く制限したい場合は `TIMEOUT_MAX_MS` で調整できる (例: `TIMEOUT_MAX_MS=3600000` = 1h)
- 機能 ON/OFF: `TIMEOUT_EXTEND_ENABLED` (デフォルト `true`)
  - `false` にすると `延長` ボタンが UI から消え、extendTimeout API は `unsupported` を返す
- UI:
  - Web Chat — 入力欄の `⏹` 右に `[延長][⏱ MM:SS]` が出る（送信中のみ）
  - Discord — 「考え中.」メッセージのボタン行に `[Stop][延長][⏱ MM:SS]` の順。通常メッセージ起点だけでなく schedule / trigger 起点のターンでも表示
  - Slack — メッセージ末尾の Block Kit actions に同様。通常メッセージ起点だけでなく schedule / trigger 起点のターンでも表示
- 残り 30 秒以下で表示が赤色 + パルスアニメーション
- 上限到達後は `延長` が disabled / 非表示

対応バックエンド:

- Claude Code (`persistent-runner`): タイマーをスケジュール再設定して延長
- Codex / Cursor / Grok / Antigravity: 子プロセスの kill タイマーを再設定
- Local LLM: AbortController を最新参照経由で延長
- Dynamic Runner: 内部 Runner にパススルー

API（プログラマブル操作）:

- `GET /api/sessions/:id/timeout` — 現在のタイムアウト状態 `{active, timeoutAt, maxTimeoutAt, remainingMs, timeoutMs}`
- `POST /api/sessions/:id/timeout/extend` — `{additionalMs?: number}`で延長。省略時は現在の残り時間を加算（残り時間を2倍）
- `POST /api/sessions/:id/close` — SessionをClosedにして次回投稿の紐付けとrunnerを外す。会話ログは削除しない。Web UIではMonitorのカードまたは詳細から実行する。実行中のSessionは確認なしには閉じない
- `POST /api/sessions/:id/reopen` — 同じSessionを作業中へ戻す。AI実行や分岐は行わない。同じ会話先に別Sessionが作業中の場合とスケジュール実行履歴は409、存在しないIDは404
- Monitorの完了Sessionは24時間・7日・30日・すべてから期間を選べる。既定は24時間で、`Chat`・`Web`・`Schedule`の表示切り替えとは独立する

MonitorはSessionを`作業中`・`完了`の2列に分け、内部のOpen / Closedは表示しません。provider側の文脈を持たないstateless extension backendは実行中だけ表示し、応答完了後はMonitorから消えます。検索結果などの会話ログはChatに残ります。完了は既定で直近24時間を表示します。エラーと中断は独立列にせず、作業中カードの状態ラベルと色付きドットで示します。完了後も履歴画面から元のDiscordで続けるか、履歴を引き継いだ新しいWeb会話へ分岐できます。Discord / Slack由来の会話では、Chatペイン上部のプラットフォーム名から元のチャンネルまたはスレッドをブラウザで開けます。Webへ履歴を引き継いだ後もこのリンクは維持されます。状態未確定の既存Sessionは一旦完了として扱い、次の入力を受けると入力待ちまたは実行中へ戻ります。Discordスレッドでは`Close`がSessionの完了と本人のスレッド退出をまとめて行います。

Chatでも通常の会話を完了した直後に「元に戻す」を表示します。直前の完了操作を取り消し、会話上部から完了して閉じた場合は同じ会話を再表示します。後から完了した会話を開いた場合は、入力欄付近の「作業中に戻す」から同じ会話を復帰できます。「Web会話として分岐」は別のWeb会話を作る操作として引き続き使えます。復帰だけではAIを実行せず、停止した処理や送信待ちも自動再開しません。同じ会話先に別の作業中Sessionがある場合は理由を表示します。スケジュール実行履歴と、完了時に破棄するシークレット会話は復帰の対象外です。

Monitorでは実行中と入力待ちを「作業中」にまとめ、カード内の状態ラベルで区別します。各カードの「✓ 完了」「↩ 作業中へ」で確認ダイアログなしに切り替え、直前の変更は「元に戻す」で取り消せます。PCではカードを列間でドラッグしても切り替えられます。スマホではタップ操作を使えます。実行中のカードは完了にできません。「作業中へ」は同じSessionを開き直すだけで、AIを実行しません。同じ会話先に別の作業中Sessionがある場合は置き換えずエラーを表示します。スケジュール実行履歴は手動切替の対象外です。

<a id="monitor-card-actions"></a>

Monitorの個別の完了・再開操作はカードごとに処理するため、別のカードを続けて操作できます。API成功後すぐ対象カードを更新し、一覧再取得はバックグラウンドでまとめます。処理中の同じカードへの重複操作と、一括完了との同時操作は防止します。

実行中のSessionを `POST /api/sessions/:id/close` の `{ "force": true }` で完了すると、現在のSessionに限り対象contextのcancelをdestroyより先に実行します。旧 `/api/chat` のLocal LLMリクエストも中断し、開始準備中のturnや遅れた完了通知が正常回答・provider IDを保存することを防ぎます。古いSessionの完了は同じcontextの新しいSessionを停止しません。再開はすぐ操作できますが、旧turnの終了処理が済むまで新しい送信は409になります。closeの200応答はSessionの完了を示し、推論サーバー側のGPU解放の確認ではありません。

Monitorの「入力待ちをすべて完了」は、対象IDを `POST /api/sessions/close-waiting` に一括送信し、保存と変更通知を1回にまとめます。実行開始済みのSessionは除外し、変更できなかった件数を画面に表示します。履歴は保持されます。

複数工程の長い作業では、agentが`progress_card` toolで計画を更新します。Monitorの一覧カードには現在工程と完了工程数が表示され、Sessionを選ぶと「未着手／現在／完了」の全工程と任意の補足を確認できます。ページ再読込やxangi再起動後も残り、進捗率は表示内容から推定しません。手動利用時は、引数を推測せず`xangi tool help progress_card`で現在の契約を確認してください。

予約処理中の進捗はその予約のSessionへ保存され、同じチャンネルの通常会話の計画を変更しません。複数Sessionが同時実行中で更新先を特定できない場合はエラーになります。

各Monitorカードと詳細には、そのSessionでagent turnの実行に費やした累計処理時間も表示します。値はSessionに保存され、xangi再起動後も引き継がれます。`Chat`・`Web`・`Schedule`は独立してON/OFFでき、初期状態は`Chat`と`Web`だけがONです。スケジュール実行Sessionも`Schedule`をONにすると、他の種別と同じtoken・累計処理時間の形式で同時に確認できます。新しいスケジュール実行Sessionは長い実行promptではなくスケジュール名をタイトルに使い、カード上の長いタイトルは1行へ省略します。

### Agent Run API

同じタスクを異なるbackend・modelで比較する場合は、Agent Run APIで独立したWeb sessionを作成できます。`workspaceId`を省略するとdefault workspaceを使います。POSTは実行受付後すぐHTTP 202を返すため、個別GETで終端状態を確認します。

```http
POST /api/agent-runs
Content-Type: application/json

{
  "task": "対象テストを通るように実装してください",
  "backend": "codex",
  "model": "gpt-5.6-sol",
  "effort": "high",
  "workspaceId": "default"
}
```

- `GET /api/agent-runs` — run一覧
- `GET /api/agent-runs/:id` — 状態、task hash、session ID、所要時間、usageを含むmanifest。`trajectoryPath`は実際にログが生成された場合だけ含まれる
- 状態は`queued`、`running`、`succeeded`、`failed`
- 初版はacceptance gate、自動修復、複数runの集計を行いません

## スケジューラー

定期実行やリマインダーを設定できます。AI に自然言語で頼むと、AI が `xangi tool schedule_add` などを呼び出してスケジュールを登録します。
スケジュール実行結果には、成功・失敗とも所要時間が表示されます。Discord・Slack・Telegram・LINEでは結果末尾、Webではメッセージヘッダーに表示されます。

Web IFの「予定」では、Discord・Slackの送信先をチャンネル名で選択できます。Discordはサーバー名も表示し、同名のチャンネルは併記したIDで区別できます。「IDを直接指定（スレッドなど）」を選ぶと、一覧にない送信先も入力できます（DiscordはスレッドID、Slackは `チャンネルID:スレッドのts`）。一覧を取得できない場合もID指定で保存できます。既存の予定を編集しても、一覧にない送信先IDは保持されます。

### 操作方法

| 入り口                           | 説明                                            |
| -------------------------------- | ----------------------------------------------- |
| `/schedule` (Discord スラッシュ) | GUI でスケジュールを追加・一覧・削除・切替      |
| Web UI の「予定」                | 全対応platformの予定を追加・編集・停止・削除    |
| `xangi tool schedule_*`          | AI または CLI から操作（下記）                  |
| 自然言語                         | 「毎日 9 時におはようって言って」等で AI が登録 |

### 時間指定の書き方

#### 単発リマインダー

```
30分後 〇〇をリマインド
1時間後 会議の準備
15:30 今日の15時半に通知
```

#### 繰り返し（自然言語）

```
毎日 9:00 朝の挨拶
毎日 18:00 日報を書く
毎週月曜 10:00 週次レポート
毎週金曜 17:00 週末の予定確認
```

#### cron式

より細かい制御が必要な場合はcron式も使えます：

```
0 9 * * * 毎日9時
0 */2 * * * 2時間ごと
30 8 * * 1-5 平日8:30
0 0 1 * * 毎月1日
```

| フィールド | 値   | 説明                |
| ---------- | ---- | ------------------- |
| 分         | 0-59 |                     |
| 時         | 0-23 |                     |
| 日         | 1-31 |                     |
| 月         | 1-12 |                     |
| 曜日       | 0-6  | 0=日曜, 1=月曜, ... |

### `xangi tool schedule_*`

AI ／ シェルから直接スケジュール操作できます。`schedule_add`は、いま会話しているチャンネルへ登録する場合は`--channel`を省略でき、そのターンの送信先が使われます。別の宛先へ送る場合は`--channel`で明示してください。platformは「`--platform`の明示 → `XANGI_PLATFORM` → 送信先からの推測 → `discord`」の順で決まります。Web Chatへ送る場合は`--platform web`とWeb session IDを、LINEへ送る場合は`--platform line`とLINEのuserIdを指定します。

```bash
# スケジュール追加（自然言語）
# 送信先を省略すると、いま会話しているチャンネルへ登録される
xangi tool schedule_add --input "毎日 9:00 おはよう"
xangi tool schedule_add --input "毎日 9:00 おはよう" --channel <channelId>
xangi tool schedule_add --input "30分後 ミーティング" --channel <channelId>
xangi tool schedule_add --input "15:00 レビュー" --channel <channelId>
xangi tool schedule_add --input "毎週月曜 10:00 週次MTG" --channel <channelId>
xangi tool schedule_add --input "cron 0 9 * * * おはよう" --channel <channelId>

# Webセッションに送りたい場合
xangi tool schedule_add --input "毎日 9:00 状況確認" --platform web --channel <sessionId>

# LINEに送りたい場合
xangi tool schedule_add --input "毎日 7:00 今日の予定" --platform line --channel <LINEのuserId>

# 一覧表示
xangi tool schedule_list

# 本文だけ更新（ID・日時・送信先・有効状態は維持）
xangi tool schedule_update --id <スケジュールID> --message "更新後の依頼"

# 日時・種別・本文をまとめて更新
xangi tool schedule_update --id <スケジュールID> --input "起動時に 更新後の依頼"

# 送信先platformを変更（platform変更時はchannelも必須）
xangi tool schedule_update --id <スケジュールID> --platform slack --channel <channelId>

# 削除（ID 指定）
xangi tool schedule_remove --id <スケジュールID>

# 有効/無効切り替え
xangi tool schedule_toggle --id <スケジュールID>
```

--input は日時と本文を一緒に置き換えます。時刻だけを変える場合も、既存の本文を含めて `--input "cron 0 9 * * * 既存の依頼本文"` と指定してください。裸のcron式や時刻だけの入力は使えません。

`schedule_update`は未指定項目を保持します。`--input`と`--message`は同時に指定できません。有効状態の変更には`schedule_toggle`を使います。

### データ保存

スケジュールデータは `${DATA_DIR}/schedules.json` に保存されます。

- デフォルト: `<WORKSPACE_PATHまたは起動時のカレントディレクトリ>/.xangi/schedules.json`（Dockerでは`/workspace/.xangi/schedules.json`）
- 環境変数 `DATA_DIR` で変更可能

## Gitを使わない初回インストール

macOS、Linux、WSL2で共通のコマンドです。

```bash
curl -fsSL https://github.com/karaage0703/xangi/releases/latest/download/install.sh | bash
```

共通`install.sh`がOSとCPUを判定し、同じGitHub Releaseにあるtarget installerを選択します。WSL2はLinuxとして扱います。`curl ... | bash`のpipeから起動した場合はxangi本体の配置だけを完了し、AI setupとservice起動を延期します。installer終了後、通常のTerminalから表示された`xangi setup`を実行してください。pipe内のshell/readlineからCodexなどのTUIへ端末を引き継がないことで、platform固有の端末初期化エラーを避けます。managed版は`~/.local/bin/xangi`を作成し、そのdirectoryがPATHに無い場合はbashまたはzshの起動設定へ重複なく追加して、現在のshell用の`export PATH=...`も表示します。

インストール中は、配布情報の取得・検証、本体のダウンロード、サイズとSHA-256の検証、アーカイブの安全性検査、展開、コマンドの配置を`[1/6]`〜`[6/6]`で表示します。端末ではダウンロードの転送量・進捗率・速度・残り時間を表示し、それ以外の長い工程では5秒ごとに経過時間を表示します。進捗の出力先をファイルへ変更した場合は、工程名と経過時間を通常の行として記録します。各工程の完了時には所要秒数を表示し、本体のインストール完了とAI初期設定・サービス起動の案内を分けます。工程番号は全体の進捗率ではありません。

## Terminal CLI（xangi）

`xangi --help` / `xangi -h` と各コマンドの `--help` / `-h` は、実処理より先にヘルプを表示します。`xangi settings --help` はGUIを開かず、起動・更新・削除なども実行しません。`xangi tool --help` は `xangi tool help`、`xangi tool <operation> --help` は `xangi tool help <operation>` と同じです。tool・agent・team・workspaceの詳細ヘルプは、従来どおり接続先のtool serverが必要です。

`xangi` は人間が端末から xangi Web セッションに接続するための薄いクライアントです。既存の Even Terminal 互換 API (`/api/sessions` / `/api/prompt` / `/api/messages` / `/api/status`) を使い、Claude Code / Codex CLI などのバックエンドを直接起動しません。実際の backend / model は xangi 本体の設定または `XANGI_EVEN_TERMINAL_BACKEND` 系の設定で決まります。

`xangi` はセッション操作・サービス操作・AI向けtool操作をまとめた正規CLIです。AIエージェントや運用スクリプトは `xangi tool <operation>` を使います。

```bash
# 開発中に xangi コマンドを PATH に通す
cd ~/xangi-dev
npm link

# npm link を使わない場合（単一 clone のとき）
mkdir -p ~/.local/bin
ln -sf ~/xangi-dev/bin/xangi ~/.local/bin/xangi

# 複数 clone を使う場合は名前付き symlink にする
ln -sf ~/xangi-dev/bin/xangi ~/.local/bin/xangi-dev
ln -sf ~/xangi-prod/bin/xangi ~/.local/bin/xangi-prod

# セッション一覧
xangi sessions --url http://127.0.0.1:18888

# 新規セッションに送信して応答まで待つ
xangi send "このリポジトリの状態を見て"

# 標準入力から送信
git diff | xangi send -

# 既存セッションへ送信して応答まで待つ
xangi send --session <sessionId> "続きお願いします"

# 送信だけして session ID を受け取る
xangi send --detach "あとで確認するタスクを投げる"

# 対話REPL
xangi chat --session <sessionId>

# macOS・Linux・WSL2初期設定
xangi setup

# config / service healthの診断（秘密値は表示しない）
xangi doctor

# xangi本体とは独立したAIにエラー調査・修正・再確認を任せる
# AIは最初に症状を質問し、回答後にその経路を優先して調査する
xangi rescue

# 実行中instanceのWeb UIアクセス先・bind・Chat/Workspace疎通をJSONで表示
# Discord・Slack専用接続でも親インスタンスを照会し、該当するTailscale ServeのHTTPS URLを含む。
xangi tool web_status

# 現在のreleaseまたはcheckoutのバージョンを表示
xangi --version

# 署名済みreleaseへ安全に更新（installerが保存した公開鍵とmanifest URLを使用）
xangi update

# 更新せずに稼働中の本体・workerをまとめて再起動
xangi restart

# managed版を削除（workspace・設定・token・履歴は保持）
xangi uninstall

# 設定・token・履歴も削除（workspaceは保持）
xangi uninstall --purge --yes

```

GitHub Copilot CLIを選んだ場合、`setup`と`rescue`は`copilot -i "<prompt>"`で初期プロンプトを渡し、対話を継続します。

`xangi setup` は最初にPATH上のCodex、OpenCode、Claude Code、Cursor Agent、Grok CLI、Antigravityをルールベースで検出し、`--version`が成功した候補だけを表示します。候補が複数なら利用するAIを選び、0件なら独立したAIツールセットアップを案内して終了します。Local LLMは通常利用できますが、ファイル操作を伴う初回オンボーディング役には選びません。

AIコーディングツールだけをセットアップする場合は、xangiをインストールせずに次のワンライナーを実行できます。

```bash
bash <(curl -fsSL https://github.com/karaage0703/xangi/releases/latest/download/setup-ai-tools.sh) codex
```

最後の引数は`codex`、`claude-code`、`cursor`、`grok`、`antigravity`、`github-copilot`、`opencode`から選びます。状態確認だけなら`check`を指定します。Codexは[OpenAI公式のstandalone installer](https://learn.chatgpt.com/docs/codex/cli#getting-started)から導入するため、Node.jsとnpmは不要です。GitHub Copilot CLIの導入に必要なNode.jsとnpmが無い場合は、nvmの導入手順を表示します。

OpenCodeは`setup-ai-tools.sh opencode`で公式installerから導入し、OpenCode自身の認証画面を開きます。その後の`xangi setup`で、既存のOpenCode設定・認証を使うか、OpenAI互換ローカルLLMを使うかを選べます。ローカルLLMを選ぶとbase URL、model ID、context/output上限を確認し、xangiのconfig directoryへ専用`opencode.json`をmode 0600で保存します。通常のOpenCode設定は上書きせず、xangi実行時だけ`OPENCODE_CONFIG`と`AGENT_MODEL`を適用します。

選択したAIは日本語の対話モードで起動し、workspaceを一問ずつ確認します。初回はWeb Chatを`local`（loopbackのみ）に固定し、workspaceの最低限の準備、service起動、`doctor`によるconfig・workspace・backend・service・health・runtime-workspaceの確認までTailscaleを調べたり変更したりしません。localの基本セットアップが動作した後だけ、希望者へ`tailscale`（同一portのTailscale Serve TCP転送でTailnet内へ公開）または`lan`（`0.0.0.0`、認証なしの警告付き）を追加設定として案内します。`setup --access <local|tailscale|lan>`は完了済みのオンボーディング状態を戻さず、Web Chatの公開範囲だけを変更します。Tailscaleを選んだ時だけ`tailscale serve --bg --tcp=<PORT> tcp://127.0.0.1:<PORT>`を設定し、転送確認に成功してから`setup --access tailscale`を適用します。Tailscaleの追加設定に失敗してもlocalの基本セットアップは成功したままです。agent UIへ表示する初回メッセージは短い開始案内だけで、詳細手順はmode 0600の一時ファイルからAIが読み、終了時に削除します。既知workspaceが無い場合は`ai-assistant-workspace`を最初に推奨します。利用者が選ぶと、GitHub repositoryの`main`最新commitを解決し、そのcommitのarchiveをGitなしで取得します。別の空workspaceや別の絶対pathにある既存workspaceも選べます。AIは回答後に`xangi setup --apply`をlocal指定で呼びますが、絶対path・backend・workspace mode・Web Chat accessの検証、mode 0600のatomic config保存、repository template適用、空workspace用BOOTSTRAP.md生成はxangi側が行います。最低限のBOOTSTRAPが終わるまでは`xangi setup --complete`を拒否します。基本セットアップ後は、そのまま使い始めるか、Web Chatの追加アクセス、Discord、他platform、schedule、skillの追加設定へ進むかをAIが確認します。これらxangi自体の設定はworkspace内の手順を探さず、xangi本体に同梱したREADME、`docs/usage.md`、各platformの公式documentを正本として案内します。checkout版は`service start`の後に`doctor`を実行し、Gitなし配布版はinstallerがOS serviceを起動して`doctor`で確認します。template適用時はrepository・commit SHA・archive SHA-256・適用時刻をstateへ保存し、その後の更新でworkspaceを上書きしません。

AIオンボーディングを置き換えるsetup用browser UIはありません。ただしtoken入力だけは`xangi settings`のローカル専用GUIを使います。対応AIが無い場合は上記の単体セットアップを表示して終了するため、導入後に`xangi setup`をやり直してください。LinuxはXDG Base Directory準拠、常駐化は`systemd --user`を使います。WSL2はsystemdを有効化した環境が対象です。

`setup`、`update`、`doctor`はGitなし配布版とGit checkout版の両方で使えます。checkout版の`setup`が保存した共通設定はPM2起動時にも読み込まれるため、`.env`へ`WORKSPACE_PATH`を重複記入する必要はありません。`doctor`はPM2、Web Chatのhealth、`/api/sessions`が報告する実際のworkspaceを確認し、設定と違えばERRORで終了します。

checkout版の`./bin/xangi update`は、未commit変更、detached HEAD、upstreamなしを先に拒否し、`git pull --ff-only`、`npm ci`、`npm run build`を順に実行します。署名済みmanaged appのupdaterをcheckoutから明示的に呼ぶ場合は`./bin/xangi update --managed`を使います。

managed版の`xangi update`は、署名・hash検証後にcurrentを切り替えて同期的に完了します。本体・workerを自動再起動せず、「反映には`xangi restart`が必要」と案内します。今すぐ再起動する場合はxangiに「再起動して」と依頼する案内も表示します。会話の案内は許可ではなく、その後の明示依頼を受けて対象を再起動します。既に同じ版なら変更なしと表示し、新たな更新があったとは案内しません。checkoutからのmanaged更新でも対象を間違えないよう、反映用のmanaged launcherの絶対pathも表示します。OS job・service/workerの状態確認・稼働中の本体health確認は要求しません。更新時点では旧プロセスが参照する可能性のある過去版を削除しません。service起動・health確認と失敗時のrollbackは`xangi install`の専用activation経路に残します。

配布版では、本体の起動処理が完了し、内蔵ツールサーバーのヘルスチェックに成功すると、蓄積した過去版を自動整理します。現在版（`current`）、直前版（`previous`）、実行中のプロセスが使う版は残します。更新中や使用状況を確認できない場合は整理を見送ります。整理に失敗しても本体は動作を続け、次回起動時に再試行します。Git checkoutは対象外です。

`xangi restart`はmanaged版の本体、または呼び出したcheckout自身のPM2 appと、ローカルに導入したworkerを対象にします。未導入・停止中のコンポーネントはskipして停止状態を保ち、他checkoutのapp、他マシン、外部サービスには触れません。managed workerのNode/CLIは`app/current`を使って起動設定を再生成するため、更新前の`versions/<version>`へ固定しません。再ペアリングは不要です。

`restart`は独立helperへ引き継ぎます。Macはlaunchd、Linux/WSL2のmanaged restart・稼働中systemd workerは`systemd-run --user`を使います。Linux checkoutで稼働対象がPM2本体だけの場合は、既存のPM2 daemonへ一意名の一時helperを登録します。systemd user managerは追加必須にしません。全対象が停止中・未導入のrestartはjobを作らずskip完了します。選択したsupervisorと理由を受付に表示し、受付失敗時に別経路へ暗黙fallbackしません。workerの状態を確認できない場合も拒否します。

PM2 helperは本体の子をdetachする方式ではなく、daemonが本体とは別appとして管理します。自動再実行を無効にし、本体の置換は対象名だけに限定します。helperは結果・ログとlock解放を確定してから自分の一意名だけを削除します。cleanupに失敗すると停止済みhelperが一覧に残るため、ログを確認してその名前だけ`pm2 delete`してください。helper実行中の`pm2 save`は避けてください。PM2 daemon全体の停止やOS再起動をまたぐjobの復旧は扱いません。

restart既定の`accepted (not completed)`と終了コード0は受付だけです。表示された`xangi restart status <job-id>`（managed操作は`--managed`付き）を同じ導入先・checkoutのlauncherで実行し、状態と失敗理由を確認します。statusの終了コードは完了0、失敗1、受付中・実行中2です。外部ターミナルからは`xangi restart --wait`または`xangi restart status <job-id> --wait`で最大5分待ち、最終終了コードを受け取れます。待機timeoutは2を返し、helperを取り消しません。自己終了対象の本体・worker配下からは`--wait`を使わず受付を受け取ってください。TTYでは親の所属を確定できないため、自動待機はしません。updateに`--wait`はありません。

restartの`result.json`の`state`（`accepted` / `running` / `completed` / `failed`）・`exitCode`と`output.log`にも最終状態を保存します。supervisor受付失敗は呼出しCLIも非0、受付後の失敗はhelperの結果を失敗にします。再起動後のOS runningとアプリhealth、Gateway再接続は別の判定です。`xangi worker status`とGateway側の`remote_worker --action list`で確認してください。heartbeatがない場合の接続状態はunknownです。

checkout版updateはbuild成功後に反映用の`xangi restart`を案内し、更新されたlauncherを含め再起動処理は呼びません。HEAD未変更でも依存導入・buildを再試行し、「HEAD変更なし・依存とbuildを再生成済み」と表示して、反映が必要な場合だけ手動restartするよう案内します。pull・依存導入・buildの失敗時は成功案内を出しません。checkoutのHEADは自動rollbackせず、その状態から再試行できます。`xangi update --help`（短縮形`-h`）はこれらの動作とoptionを表示します。既存の本体だけの`service restart`、workerだけの`worker restart`も利用できます。

`xangi --version`（`xangi -V`、`xangi version`も可）は、managed版では現在有効な署名済みrelease番号を、checkout版ではGitのtagまたはcommitを表示します。

managed版の`xangi uninstall`は定期update、OS service、xangi本体の順に削除します。workspace、設定、token、履歴は保持するため、表示されたinstall commandを再実行すれば以前の設定を使って再インストールできます。設定、token、履歴も削除する場合だけ`xangi uninstall --purge --yes`を使います。`--purge`は`--yes`が無ければ何も削除せず終了し、どちらの方法でもworkspaceは削除しません。

削除前に、設定・workspace登録・過去sessionのworkspace snapshotと削除対象を実体pathで照合します。workspaceを含む場合はservice停止前に拒否するため、先にworkspaceを管理領域外へ移してください。新規セットアップでもapp・config・state管理領域内のworkspaceは受け付けません。

再起動を伴わないmanaged更新では、稼働中の版の画面ファイルを守るため旧versionの削除を延期します。更新ロックはheartbeat付きで、60秒以上更新されなければ次回更新で回収します。旧形式の単一ファイル`update.lock`は所有者を確認できないため自動削除しません。更新processが停止していることを確認したうえで、その旧lockだけを退避して再実行してください。

開発checkoutの`./bin/xangi`は、`git pull`後もGit管理外の古い`dist/`を実行しないよう、`npm ci`で入れたlocal `tsx`から現在のsourceを起動します。配布bundleはsourceを含まないため、同梱`dist`とNode runtimeを使い、AIが参照するREADMEと利用者向けdocsも同梱します。

Discordの許可ユーザーID、Discord / Slack / LINE / Telegramのtoken、任意のAIプロバイダーAPIキーは`xangi settings`で入力します。一時GUIは`127.0.0.1`だけにbindし、one-time URLとHost検証を使い、保存済み値をbrowserへ返しません。保存後はserverを閉じ、OS別config directoryの`secrets.json`へmode 0600でatomic保存します。利用者が`read`や`printf`を組み立てたり、tokenをAIとの会話へ貼り付けたりする必要はありません。明示的な環境変数は互換性のため引き続き優先されます。

GitHub Releaseでは共通入口を`install.sh`として公開します。`packaging/bootstrap.sh`がOSとCPUを検出し、同じReleaseにある`xangi-installer-<darwin|linux>-<arm64|x64>.sh`を選びます。pipe起動時はtarget installerへ`XANGI_INSTALL_DEFER_SETUP=1`を渡し、署名検証済みCLIの配置だけを完了して、AI setupとservice起動を別の`xangi setup`へ分離します。target installerは`packaging/build-installer.mjs`で生成し、xangi本体のEd25519署名済みmanifest/artifactを照合します。検証前にarchiveを展開せず、公開鍵と`releases/latest`の更新確認用manifest URLをversion領域外へ保存し、検証済みbundle、`current`、launcher、`~/.local/bin/xangi`を確定します。setupやservice起動が失敗してもxangi本体はrollbackせず、`xangi setup`または`xangi install`で再開できます。artifact URLはrelease versionへ固定し、更新時はlatest manifestの署名を検証してから新しいartifactを取得します。AIコーディングツールはRelease assetの`setup-ai-tools.sh`でxangiとは独立して導入・認証できます。通常のTerminalから実行した`xangi setup`が対話型オンボーディングを担当し、完了後にserviceを起動します。初回install後はLaunchAgentまたはsystemd user timerが6時間ごとに`xangi update`を実行します。workspaceテンプレートは選択時にrepositoryの最新commitを取得して空の初回だけ適用し、利用者の編集を更新・merge・上書きしません。

主なオプション:

| オプション        | 説明                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--version`, `-V` | 現在有効なrelease番号、またはcheckoutのGit tag・commitを表示                                                                       |
| `--url`           | xangi Web Chat URL。未指定時は `XANGI_URL` / `XANGI_CLI_URL` / `~/.config/xangi/config.json` / `http://127.0.0.1:18888` の順で解決 |
| `--token`         | Even Terminal 互換 API token。未指定時は `.env` / `XANGI_TOKEN` / `XANGI_EVEN_TERMINAL_TOKEN` / config を使う                      |
| `--provider`      | Even Terminal 互換ラベル (`claude` / `codex`)。実 backend 選択ではなく互換用                                                       |
| `--session`       | attach する Web session ID                                                                                                         |
| `--detach`, `-d`  | `send` 後に応答を待たず、session ID だけを返す                                                                                     |

`send` はデフォルトで `/api/messages` をポーリングして最終応答を表示します。待たずに戻したい場合だけ `--detach` を指定します。

起動時には `XANGI_ENV_PATH`、`XANGI_DIR/.env`、カレントディレクトリの `.env` も自動で読みます。`~/xangi-dev` で実行する場合は、通常 `--token` を手で渡す必要はありません。

`~/.local/bin` が PATH に入っていない場合は、shell の設定ファイルに `export PATH="$HOME/.local/bin:$PATH"` を追加してください。

設定ファイル例:

```json
{
  "url": "http://127.0.0.1:18888",
  "token": "your-token",
  "provider": "codex",
  "sessionId": "optional-default-session"
}
```

## チャット操作（xangi tool）

AIが `xangi tool` CLIツール経由でDiscord / Slack操作を実行します。xangi内蔵のtool-server（HTTP API）を介するため、DISCORD_TOKEN / SLACK_BOT_TOKEN 等のシークレットはAI CLIからアクセスできません。

常駐システムプロンプトには全コマンド例を埋め込みません。AIは操作方法や引数が必要な時に `xangi tool help`、`xangi tool help <topic>`、`xangi tool help <command>` で現在のusageを確認します。topicは `discord` / `slack` / `web` / `schedule` / `models` / `trigger` / `system` / `local` です。ユーザー向けslash commandの正本は各platformの `/help` です。

| コマンド                                                                         | 説明                                                                                                       |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `xangi tool discord_history --channel <ID> [--count N] [--offset M]`             | チャンネル履歴取得                                                                                         |
| `xangi tool discord_message --channel <ID> --message-id <ID>`                    | 特定メッセージの全文取得                                                                                   |
| `xangi tool discord_send --channel <ID> --message "text" [--reply-to <message-id>]` | メッセージ送信・返信                                                                                       |
| `xangi tool discord_channels --guild <ID>`                                       | チャンネル一覧                                                                                             |
| `xangi tool discord_search --channel <ID> --keyword "text"`                      | メッセージ検索                                                                                             |
| `xangi tool discord_edit --channel <ID> --message-id <ID> --content "text"`      | メッセージ編集                                                                                             |
| `xangi tool discord_delete --channel <ID> --message-id <ID>`                     | メッセージ削除                                                                                             |
| `xangi tool discord_thread_rename --name "title" [--channel <ID>]` | スレッド名を指定して変更（省略時は現在のスレッド）。通常チャンネルは対象外。 |
| `xangi tool discord_thread_leave --user <ID> [--channel <ID>]`                   | スレッドから指定ユーザーを退出させる＝そのユーザーのサイドバーから消す（`--channel` 省略で現在のスレッド） |
| `xangi tool media_send --channel <ID> --file /path/to/file`                      | ファイル送信                                                                                               |
| `xangi tool web_history [--session <id>] [--count N]`                            | Web Chat 現ペイン履歴取得（`XANGI_CHANNEL_ID=web-chat:<id>` 自動解決）                                     |
| `xangi tool web_status`                                                          | 実行中instanceのWeb UIアクセス先・bind・port・Chat/Workspace HTTP状態をJSONで取得                          |
| `xangi tool slack_history [--channel <id>] [--count N]`                          | Slack 現チャンネル履歴取得（`XANGI_CHANNEL_ID=<channel>` 自動解決）                                        |
| `xangi tool slack_send --channel <id> [--as bot\|user] --message "text" [--thread-ts <ts>]`       | Slackメッセージ送信                                                                                        |
| `xangi tool slack_channels [--types public_channel,private_channel] [--limit N]` | Slackチャンネル一覧                                                                                        |
| `xangi tool slack_search --channel <id> --keyword "text" [--count N]`            | Slackメッセージ検索                                                                                        |
| `xangi tool slack_edit --channel <id> [--as bot\|user] --message-ts <ts> --content "text"`        | Slackメッセージ編集                                                                                        |
| `xangi tool slack_delete --channel <id> [--as bot\|user] --message-ts <ts>`                       | Slackメッセージ削除                                                                                        |

Slack では `SLACK_REACTION_DELETE_ENABLED=true`（デフォルト）かつ Slack App が `reaction_added` event / `reactions:read` scope を持つ場合、許可ユーザーが bot 投稿に `:wastebasket:` または `:x:` リアクションを付けると、その投稿を削除できます。対象リアクションは `SLACK_DELETE_REACTIONS=wastebasket,x` で変更できます。

### 使用例

```bash
# チャンネル履歴を取得
xangi tool discord_history --count 10
xangi tool discord_history --channel 1234567890 --count 10
xangi tool discord_history --channel 1234567890 --count 30 --offset 30  # 遡り
xangi tool discord_message --channel 1234567890 --message-id 111222333  # 履歴で省略された本文を全文取得

# 別チャンネルにメッセージ送信
xangi tool discord_send --channel 1234567890 --message "作業完了しました！"

# 既存の投稿に返信（--channel は元投稿のチャンネルまたはスレッドのID）
xangi tool discord_send --channel 123456789012345678 --message "ありがとうございます！" --reply-to 234567890123456789

# チャンネル一覧
xangi tool discord_channels --guild 9876543210

# メッセージ検索
xangi tool discord_search --channel 1234567890 --keyword "PR"

# Slack操作
xangi tool slack_send --channel C01234567 --message "作業完了しました！"
xangi tool slack_send --channel C01234567 --thread-ts 1719876543.000100 --message "スレッド返信"
xangi tool slack_channels --types public_channel,private_channel --limit 100
xangi tool slack_search --channel C01234567 --keyword "PR" --count 15
```

`discord_send` では `--channel` が必須です。返信には Bot のメッセージ履歴の閲覧権限と、送信先に応じたメッセージ送信権限が必要です。返信先が見つからない場合はエラーになります。長文を分割するときは先頭のメッセージが返信になります。

履歴取得など `--channel` を省略できる操作では、xangi上で実行中なら現在のチャンネルIDが使われます。CLI単体実行では `--channel` が必要です。

```bash
# メッセージ編集・削除
xangi tool discord_edit --channel 1234567890 --message-id 111222333 --content "修正後の内容"
xangi tool discord_delete --channel 1234567890 --message-id 111222333

# スレッドから指定ユーザーを退出させる＝そのユーザーのサイドバーから消す（--channel 省略で現在のスレッド）
xangi tool discord_thread_leave --user 111222333
xangi tool discord_thread_leave --user 111222333 --channel 1234567890
xangi tool slack_edit --channel C01234567 --message-ts 1719876543.000100 --content "修正後の内容"
xangi tool slack_delete --channel C01234567 --message-ts 1719876543.000100
```

本人から依頼された投稿だけ `--as user` を指定します。事前のユーザーOAuth設定と制約は[Slackセットアップ](slack-setup.md#本人名義の投稿任意)を参照してください。

### Tool Server

xangi toolはxangiプロセス内のtool-server（HTTP API）に中継します。

- ポートはOS自動割り当て（複数インスタンスでも競合なし）
- xangi本体が起動時に `XANGI_TOOL_SERVER` を子プロセスへ注入
- `xangi tool` は `XANGI_TOOL_SERVER` を使って接続先を解決
- `XANGI_TOOL_SERVER` が無い場合は接続先を推測せずエラー終了（別instanceへの誤接続を防止）
- 現在のチャンネルIDなど、xangi実行時の文脈は `context` としてtool-serverに引き渡されます

複数instanceを同じPCで動かす場合も、各xangiが自分の子プロセスへ異なる `XANGI_TOOL_SERVER` を注入するため混線しません。外部スクリプトから使う場合は、対象instanceの `XANGI_TOOL_SERVER` を明示して実行してください。

## イベントトリガー

外部の出来事（ビルド完了・CI 結果・新着検知など）をきっかけに、エージェントターンを起動できます。定期スケジュールでの確認（ポーリング）を「イベント発生時だけ起動」（プッシュ）に置き換えることで、即応性が上がり、空振りターンのトークン消費もなくなります。

### 有効化

Discord / Slack / Telegram / Web / LINE の実行経路が登録されたインスタンスで既定で有効です。`TRIGGER_ENABLED` が未設定・空なら有効、`false` なら無効です。不正な値も無効として扱います。HTTP経由で使う場合は `.env` に認証トークンを設定します:

```bash
# TRIGGER_ENABLED=false                  # ローカル・HTTP両方を無効にする場合
XANGI_TRIGGER_TOKEN=<ランダムな長い文字列>   # 例: openssl rand -hex 32
# TRIGGER_MIN_INTERVAL_MS=10000             # 同一 source の最短発火間隔（デフォルト 10 秒）
```

トークンは必須です。`XANGI_TRIGGER_TOKEN` が未設定の場合、`TRIGGER_ENABLED=true` でも HTTP 経由のリクエストはすべて拒否されます（tool-server はネットワークに開いているため、認証なしの受け付けは任意プロンプト注入の入口になります）。

### HTTP で発火する

```bash
curl -X POST "$XANGI_TOOL_SERVER/api/trigger" \
  -H "Authorization: Bearer $XANGI_TRIGGER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "channel": "<チャンネルID>",
    "message": "docker build が完了した。結果を確認して報告して",
    "source": "docker-build"
  }'
```

- `channel`（必須）: ターンを起動して結果を投稿するチャンネル ID
- `message`（必須）: エージェントへの指示（最大 4000 文字）
- `source`（任意）: 発火元の識別子（英数と `_.:-`、最大 64 文字）。表示ラベル・レート制限の単位になる
- `platform`（任意）: `discord`（デフォルト）、`slack`、`telegram`、`web`、`line`

成功すると `202 { "ok": true, "triggerId": "trg_..." }` が即座に返ります（ターンの完了は待ちません）。Discord / Slack / Telegramではチャンネルに `⚡ trigger: <source>` のラベルが投稿され、続けてエージェントの応答が流れます。Webでは `web-chat:<sessionId>` と生の`sessionId`のどちらも受け付け、同じWeb会話へ新しいターンが追加されます。

返されたIDから、プラットフォーム共通の実行・配信状態を照会できます。`status` は `accepted`、`running`、`completed`（ターン完了・配信参照なし）、`delivered`、`failed`、`interrupted`（完了前にxangiが再起動）のいずれかです。配信済みの場合はDiscord / Slack / TelegramのメッセージID、またはWebのセッションIDが`delivery`に入ります。直近1000件は`${DATA_DIR}/trigger-receipts.json`へ保存され、再起動後も照会できます。

```bash
curl "$XANGI_TOOL_SERVER/api/trigger/<triggerId>" \
  -H "Authorization: Bearer $XANGI_TRIGGER_TOKEN"
```

### xangi tool で発火する

ローカルのスクリプトからは `xangi tool` でも発火できます（トークン不要、`TRIGGER_ENABLED=false` では利用不可）:

```bash
xangi tool trigger --channel <チャンネルID> --message "ビルドが終わった。結果を報告して" --source build
xangi tool trigger_status --id <triggerId>
```

トリガーが有効な場合だけ、全対応プラットフォームのシステムプロンプトに成功・失敗の両方で終了状態とログを保存して通知し、配信状態を確認する指示を注入します。無効時はtriggerの案内を含めず、継続確認にはスケジュールを案内します。詳細な引数は `xangi tool help trigger`、具体的な起動・確認方法は各ワークスペースの指示を正本にします。

### 活用例

```bash
# 長時間ビルドの完了を即報告
docker build -t myapp . && \
  curl -X POST "$XANGI_TOOL_SERVER/api/trigger" \
    -H "Authorization: Bearer $XANGI_TRIGGER_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"channel":"...","message":"docker build 完了。イメージを確認して報告して","source":"docker-build"}'

# GitHub Actions の最後に 1 ステップ足して CI 結果を即通知
# 新着監視 cron が「新着があった時だけ」エージェントを起こす（空振りゼロ）
```

### 暴走防止

- 同一 `source` は `TRIGGER_MIN_INTERVAL_MS`（デフォルト 10 秒）以内の連続発火を拒否（`429`）
- 同一 `source` のターンが実行中の間は新規発火を拒否（`409`）

## ランタイム設定

`${DATA_DIR}/settings.json`（既定: `${WORKSPACE_PATH}/.xangi/settings.json`）にランタイム設定が保存されます。

```json
{
  "discordAutoReplyChannels": {
    "123456789012345678": true
  },
  "slackAutoReplyChannels": {
    "C01234567": true
  },
  "discordCompletionNotifyChannels": {
    "123456789012345678": "mention"
  },
  "discordThreadModeChannels": {
    "123456789012345678": true
  }
}
```

| 設定                              | 説明                                                               | デフォルト |
| --------------------------------- | ------------------------------------------------------------------ | ---------- |
| `discordAutoReplyChannels`        | チャンネルごとのメンションなし応答設定（`true` / `false`）         | なし       |
| `slackAutoReplyChannels`          | Slackチャンネルごとのメンションなし応答設定（`true` / `false`）    | なし       |
| `discordCompletionNotifyChannels` | チャンネルごとの完了通知 override（`off` / `message` / `mention`） | なし       |
| `slackThreadModeChannels` | Slackチャンネルごとのスレッド返信override（`true` / `false`） | なし |
| `discordThreadModeChannels`       | チャンネルごとの Discord スレッド返信 override（`true` / `false`） | なし       |

### 設定の確認・変更

Discord・Web・Slackは共通の定義からコマンド・引数・ヘルプを生成します。`/help` が現在有効な操作の一覧です。

| コマンド | 説明 |
| --- | --- |
| `/secret on\|off\|status` | シークレット会話の開始・終了・確認 |
| `/new` / `/stop` / `/retitle` | 会話の新規作成・停止・タイトル再生成 |
| `/skill [name] [args]` / `/<スキル名> [args]` | 現在の会話のWorkspaceにあるスキルを一覧・実行 |
| `/agent list\|status\|set <id>\|reset` | 担当Agentの確認・切替。作業委譲の`agent run`とは別操作 |
| `/workspace status\|list\|use <name>\|set <name> <path>\|reset` | 作業場所の確認・切替 |
| `/backend status\|models\|set\|reset` | AI・モデル・effortの確認・変更 |
| `/schedule add\|list\|remove\|toggle` | スケジュール管理 |
| `/settings [item] [value]` | 設定概要・詳細設定の案内。項目指定時は設定を確認・変更 |
| `/help` | 有効なコマンド一覧 |
| `/autoreply <status\|on\|off\|default>` | Discord・Slackのメンションなし応答（有効化時のみ） |
| `/threadmode <status\|on\|off\|default>` | Discord・Slackのスレッド返信（有効化時のみ） |

通知・回答候補・Bot応答・Local LLMのmode/effortは`/settings`で変更します。Discordでは`/settings item:notify value:mention`、Webでは`/settings llmmode chat`のように指定します。項目は`notify` / `replysuggestions` / `respondtobots` / `llmmode` / `llmeffort`、値を省略すると`status`、`default`で指定を解除します。通知はDiscordの対象チャンネル、回答候補は全プラットフォーム共通、Bot応答はDiscord全体、Local LLMの設定は現在の会話・チャンネルに適用します。設定画面からも対象チャンネルを選んで変更できます。Teamの確認・編集はWeb設定画面で行います。

`/models`は`/backend models [type]`へ統合しました。`/secret on|off|status`はDiscord・Webの共通コマンドです。`/restart`はコマンド一覧から外しています。再起動は管理用CLI、実行時間の延長は実行中のボタンを使います。シークレット機能と保存済み設定は削除していません。

Webの担当・Workspace切替は既存会話を保持して新しい会話を作ります。実行中の切替は拒否します。担当Agentが選択されている間はそのAgentのWorkspaceを使い、独立した作業場所を選ぶには先に`/agent reset`します。`/new`は現在の担当・Workspace・backend overrideを引き継ぎます。Discordのチャンネルで変更した作業場所は、担当指定時は次の通常ターン、担当未指定時は次の`/new`から適用します。

スキル一覧と実行は現在の会話のWorkspaceを使います。直接呼び出し名は小文字英数字・ハイフンへ変換し、予約語や変換後に重複する名前は`/skill`から実行します。Discordは起動時に登録済みWorkspaceのスキルを集め、登録上限まで直接コマンドを追加します。起動後に追加したスキルや上限で省略されたスキルも`/skill`から選べます。

Web UIでは入力欄の `/` ボタンから候補を開き、スキルを選びます。引数を省略する場合も「実行」ボタンを押せます。Discord／Slack連携会話では、その会話のWorkspaceのスキルが候補に出ます。スキルを実行すると同じ会話で処理し、入力と結果を元のチャットへ届けます。

SlackもDiscordと同じ定義から12種類を受付します。例外は独立したスレッド名を持たないSlackの`/retitle`です。`autoreply`・`threadmode`はSlackでも設定でき、Slackの返信経路へ即時適用します。ネイティブ操作にはSlack App側の登録が必要です。旧`/models`・`/restart`・`/delete`を削除し、[Slackセットアップ](slack-setup.md)の一覧へ揃えてください。登録なしの利用は通常のメンション・自然文依頼を使います。Telegram・LINEの既存コマンドは変更しません。

### バックエンド動的切り替え

チャンネルごとにバックエンド・モデル・effortレベルを切り替えられます。

| コマンド                                                    | 説明                                   |
| ----------------------------------------------------------- | -------------------------------------- |
| `/backend status`                                             | 現在のバックエンド・モデルを表示       |
| `/backend set claude-code`                                  | Claude Codeに切り替え                  |
| `/backend set cursor`                                       | Cursor CLIに切り替え                   |
| `/backend set grok`                                         | Grok CLIに切り替え                     |
| `/backend set antigravity`                                  | Antigravity CLIに切り替え              |
| `/backend set github-copilot`                               | GitHub Copilot CLIに切り替え           |
| `/backend set local-llm --model nemotron-3-nano`            | Local LLM + モデル指定                 |
| `/backend set claude-code --effort high`                    | effort指定付きで切り替え               |
| `/backend set codex --effort max`                           | Codexをmax effortで実行                |
| `/backend set cursor --model claude-opus-4-8 --effort high` | Cursorを明示モデル + high effortで実行 |
| `/backend set grok --effort max`                            | Grokをmax effortで実行                 |
| `/backend set antigravity --effort high`                    | Antigravityをhigh effortで実行         |
| `/backend reset`                                            | デフォルト（.env設定）に戻す           |
| `/backend status scope:global`                                | 全体の既定backend・modelを表示         |
| `/backend set codex model:gpt-5.6-sol effort:medium scope:global` | 全体の既定を次のturnから変更      |
| `/backend reset scope:global`                               | 全体の明示model・effort指定を解除       |

切り替え時は自動的に新しいセッションが開始されます（会話履歴は引き継がれません）。
Discord と Slack の両方で利用できます。Slack では App 設定に `/backend` を登録し、
Usage Hint を `status|set <backend> [--model <model>] [--effort <effort>] [--scope channel|global]|reset` にしてください。
設定はチャンネルID単位で `CHANNEL_OVERRIDES` へ永続化され、同じチャンネル内のスレッドにも再起動なしで次のメッセージから反映されます。
`scope:global`（Slackでは`--scope global`）は`AGENT_BACKEND` / `AGENT_MODEL` / `AGENT_EFFORT`と稼働中の既定ランナーを同時更新します。effortは選択モデルが対応する値だけ保存できます。実行中turnは旧ランナーで完了し、次のturnから全体へ反映されます。明示的なチャンネルoverrideは維持されます。

**Codex・Claude Code のアカウントを使い分ける**

Web の「設定」→「接続とAPIキー」→「AIアカウント」で、既定のログイン先も確認できます。

1. 対象サービスの「確認」で識別値を表示します。「名前変更」で表示名を保存しても登録IDと既存のチャンネル設定は変わりません。
2. 「アカウントを追加」で登録IDを入力します。表示されたコマンドを xangi と同じ OS ユーザーの端末で実行し、ログイン後に「確認」を押します。認証情報は Web に入力しません。
3. Web の会話ではすぐに選択できます。Discord に初めて選択欄を出すときは本体を再起動します。

追加したアカウントは「登録ID変更」で変更できます。ログイン先、表示名、既存の会話やチャンネル設定を引き継ぎます。変更前のIDは同じサービスの別アカウントには使えません。元のIDに戻すことはできます。既定の `default` は表示名のみ変更できます。

Web からの保存には書き込み可能な `.env` が必要です。登録先は `XANGI_ACCOUNTS`、表示名は `XANGI_ACCOUNT_LABELS` に保存されます。専用ディレクトリは `~/.xangi-accounts/` 配下に作成されます。

手動で登録する場合は、管理者がログイン先ごとに専用ディレクトリを作り、xangi を起動する OS ユーザーでログインします。以下は例です。Codex は各ディレクトリの `config.toml` で `cli_auth_credentials_store = "file"` を設定し、認証ファイルを本人だけが読めるようにしてください。`CLAUDE_CODE_BARE=true` でも追加できます。既定の Claude Code は API キー認証を維持します。追加アカウントは通常実行・常駐実行ともに専用の `CLAUDE_CONFIG_DIR` を使い、`--bare` と既定の `ANTHROPIC_API_KEY` は渡しません。

SSH などのヘッドレス環境で Codex にログインするには、表示された URL をスマホや PC で開き、コードを入力します。必要に応じて ChatGPT のセキュリティ設定でデバイスコード認証を有効にしてください。同じ端末でブラウザを使う場合は、`CODEX_HOME` を変えずに `--device-auth` を省略できます。

```sh
CODEX_HOME=/srv/ai/codex-01 codex login --device-auth
CLAUDE_CONFIG_DIR=/srv/ai/claude-01 claude auth login
```

インスタンスの `.env` に次の一行を追加し、起動時に読み込ませます。登録は最大24件。登録IDと表示名には文字・数字・ハイフン・アンダースコアを1〜32文字使えます。`default` は既定のログイン先を表す予約語です。

```dotenv
XANGI_ACCOUNTS=[{"backend":"codex","id":"A","home":"/srv/ai/codex-01"},{"backend":"claude-code","id":"A","home":"/srv/ai/claude-01"}]
```

- Discord では `/backend set type:codex account:A` を選択します。親チャンネルと配下のスレッドに適用されます。Web は会話ごとに `/backend set claude-code --account=A` を使います。全体設定とデフォルト担当ではアカウントを指定できません。
- 個別のエージェントは「設定」→「エージェント」→「編集」→「使用するAI」で Codex または Claude Code を選び、「AIアカウント」を保存します。新しい会話に適用されます。専用Botは本体の再起動後に設定を読み込みます。
- Discord の作業チャンネルで `/backend set type:codex account:A` を実行すると、担当エージェントの設定が更新されます。専用Botでも利用でき、次のターンから反映されます。既存の Project とシークレット会話は開始時の設定を維持します。
- 同じバックエンドで名前を省略すると選択を維持します。`account:default` で既定に戻ります。バックエンドを変更するときは名前を指定し直してください。登録が消えた場合は実行を止めます。自動で別の契約に切り替わることはありません。
- 「設定 → AIアカウント」で Codex と Claude Code の既定・登録済みのログイン先を確認できます。「ログイン先を再確認」でCLIの情報を読み直します。メールアドレスは既定でこの画面、Monitor の「AI利用量」、Discord の実行者限定の `/backend status` に表示されます。Web画面を共有する場合は「メールアドレスを非表示にする」をオンにすると、以降は識別値で表示します。既に届いた返信は変わりません。
- チャンネル固有設定とエージェント編集の「作業チャンネル」で「チャンネル一覧を再読み込み」を押すと、新しい設定先を取得できます。再読み込みで紐付けは変更されません。
- `/backend status` は登録名と、CLI が返すメールアドレスから作った識別値（メールアドレスを小文字化して計算した SHA-256 の先頭12桁）を表示します。取得できないときは「識別不可」と表示します。同一メールの組織・契約は区別できません。ログイン先を確認後、登録項目に `"fingerprint":"確認した12桁"` を加えると、実行前に照合し、不一致・取得失敗で停止します。未指定時はディレクトリを選ぶだけです。
- Monitor の「AI利用量」で登録名ごとに使用量と残量を切り替えられます。「取得不可」は残量ゼロを意味しません。
- アカウント名と利用量は共有画面に出ます。切替権限があるユーザーは登録先を選べます。CLI セッションの再開はアカウント別ですが、会話履歴・作業ファイル・ツール権限は共有され得ます。情報分離が必要な場合は実行環境を分けてください。

Discord・Webでは`/backend models [type]`、Slackでは同じ`/backend models [type]`、Telegram・LINEでは`/models [backend]`でモデル一覧を取得します。引数を省略すると `ALLOWED_BACKENDS` に含まれる全バックエンド、指定するとそのバックエンドだけを表示します。閲覧専用で、現在のバックエンドやモデル設定は変更しません。

モデル一覧は、各CLIが提供する公式の一覧取得機能から現在のアカウントで利用可能なモデルを動的取得します。Codexは`app-server model/list`、Cursorは`cursor-agent models`、Grokは`grok models`、OpenCodeは`opencode models`、AntigravityはAgy 1.1.12以降の`agy --output-format json models`を使用します。旧Agyが`--output-format`を明示的に拒否する場合は`agy models`へフォールバックし、タブ区切り形式と従来の1列形式を受理します。Local LLMはOllamaの`/api/tags`またはOpenAI互換の`/v1/models`を使用します。Claude Codeは会話を送信せずに `stream-json` の初期化応答からモデル候補を取得します。説明の先頭にモデル名とバージョンがある場合、Web・Discordの候補名にも表示します。たとえば `Opus 5.6 (opus)` の選択値は `opus` で、バージョンは固定されません。別の版はCLIが個別の候補として返した場合に選べます。取得に失敗した場合、固定のモデル名は補いません。

Webのスラッシュコマンドパレットでは、`/backend set`でbackendを選ぶと同じ動的取得結果からmodel候補を表示し、modelを選ぶとその組み合わせで利用可能なeffort候補を表示します。Web Project設定のmodel / effort候補も同じ取得結果を使用します。

Discordの`/backend set`でもmodelとeffortはautocomplete候補として表示されます。model候補は選択済みbackendの動的取得結果を使用し、effort候補は選択済みbackend/modelの両方で利用可能な値だけを表示します。

AIへ自然言語でモデルの利用可否を尋ねた場合も、システムプロンプトは回答前に次の読み取り専用コマンドで実測するよう指示します。

```bash
xangi tool models --backend codex
xangi tool models --backend codex --use gpt-5.4 --effort high
```

現在の設定は `status`、登録一覧は `list`、チームの詳細はWeb設定画面か `xangi team show` で確認します。

AIへの自然言語指示から設定を変える場合は、任意のスラッシュコマンド文字列を実行せず、許可された設定だけを扱う `runtime_settings` を使用します。`backend`、`llmmode`、`autoreply`、`notify`、`threadmode`、`replysuggestions`、`respondtobots` の `status` / `set` / `reset` を構造化引数で検証し、ネイティブコマンドと同じ保存経路へ反映します。Discordスレッドでは親チャンネルIDを `--channel` に指定します。

```bash
xangi tool runtime_settings --name autoreply --action set --value on
xangi tool runtime_settings --name backend --action set --backend codex --model gpt-5.4 --effort high
xangi tool runtime_settings --name backend --action set --backend codex --model gpt-5.6-sol --effort medium --scope global
xangi tool runtime_settings --name llmmode --action set --value chat
```

`/restart`、`/stop`、`/new`、`/schedule`、`/skill` などライフサイクルや任意処理を伴うコマンドは対象外です。バックエンド・モデル・effortを変更した場合は、次のturnで古いprovider sessionを再利用しません。

#### 環境変数で制限

```bash
# 切り替え許可バックエンド（未設定=全バックエンド許可）
ALLOWED_BACKENDS=claude-code,codex,cursor,grok,antigravity,github-copilot,opencode,local-llm

# チャンネル別バックエンド設定（JSON）
CHANNEL_OVERRIDES={"チャンネルID":{"backend":"local-llm","model":"nemotron-3-nano"}}
```

#### 永続化

`/backend set` で変更した設定は `.env` の `CHANNEL_OVERRIDES` に自動保存されます。再起動後も設定が維持されます。
Discord スレッド内では、`/backend`と`/settings`内のLocal LLM設定は親チャンネルの `CHANNEL_OVERRIDES` を読み書きします。通常の会話セッションや実行ロックはスレッドIDで分離したまま、モデル・バックエンド設定だけ親チャンネルから継承します。

Docker環境では `.env` はコンテナ外にあるため、AI（Claude Code等）から変更されることはありません。

### チャンネル別ワークスペース

Discordの `/workspace status` は、チャンネル設定に加え、選択中のエージェント名・パスと、実行した場所のセッションのパスを表示します。親チャンネルで「この場所では未固定」と出ても、スレッド内のセッションが未設定という意味ではありません。スレッドのセッションはそのスレッド内で確認してください。

設定画面の「チャンネル」でも、DiscordまたはSlackのチャンネルを選び、登録済みワークスペースを保存できます。「既定のワークスペースを継承」でチャンネルの指定を解除します。担当が未指定の場合、変更は次の `/new` から適用されます。担当エージェントが設定されている場合は Agent 自身の作業場所を保存し、現在のチャンネルとそのスレッドでは次の通常ターンから適用します。

DiscordとSlackではチャンネルごとに作業ディレクトリを選べます。スレッドは親チャンネルの設定を継承します。進行中の処理は開始時に選んだ作業場所で続きます。

| コマンド                                | 説明                                         |
| --------------------------------------- | -------------------------------------------- |
| `/workspace status`                       | チャンネル設定と現在のセッションの名前・パスを表示   |
| `/workspace list`                       | 登録済みワークスペースを表示                 |
| `/workspace set <name> <absolute-path>` | 絶対パスを登録し、チャンネルへ設定         |
| `/workspace use <name>`                 | 登録済みワークスペースをチャンネルへ設定     |
| `/workspace reset`                      | 起動時の`WORKSPACE_PATH`へ戻す               |

Discordでは各引数をスラッシュコマンドの入力欄へ指定します。`/workspace use` の `name` 欄には、登録済みの名前（`default` を含む）が最大25件表示され、入力した文字で絞り込めます。100文字を超える名前は候補に表示されないため、直接入力してください。新規登録用の `/workspace set` は名前と絶対パスを直接入力します。Slack App側にも `/workspace` Slash Commandを追加してください。xangi processがアクセスできる既存の任意の絶対パスを登録できます。登録時は実体パスへ正規化し、xangiのstate directory配下は拒否します。Dockerではコンテナへmount済みのパスだけを切り替えられ、host上の未mountパスへはアクセスできません。

Web UIでは設定画面の「ワークスペース」から、xangi processがアクセスできる既存の絶対パスを登録できます。設定画面ではパスの直接入力に加え、「参照…」でxangiが動くマシンのフォルダを選べます。ブラウザを開いている端末のローカルフォルダは選択できません。登録解除はregistryから項目だけを外し、ディレクトリとファイルを削除しません。default Workspace、エージェントまたは既存会話が参照しているWorkspace、Discord / Slack等のチャンネルへ設定済みのWorkspaceは登録解除できません。

#### effort オプション

effort候補はbackendのCLI対応範囲と、取得できたモデル固有情報の積集合です。Codexはapp-serverの`supportedReasoningEfforts`、GitHub Copilotは公式SDKの同名metadata、OpenCodeは`models --verbose`のvariant一覧、GrokはCLI生成のmodel cacheを使って候補を絞ります。Cursor / AntigravityでモデルID自体に`low` / `medium` / `high` / `xhigh` / `max`等が含まれる場合は、その値だけを候補にし、同じeffortをCLI引数へ重ねません。Cursorの`auto`にはeffortを設定できません。Claude Codeは初期化応答の `supportedEffortLevels` を使い、`supportsEffort: false` のモデルにはeffortを表示しません。

モデル固有情報を取得できない場合はbackend範囲へfallbackします。Codexは`low` / `medium` / `high` / `xhigh` / `max` / `ultra`、OpenCode / Cursorは`none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`、GrokとGitHub Copilotは`low` / `medium` / `high` / `xhigh` / `max`、Antigravityは`low` / `medium` / `high`です。OpenCodeのvariant名はモデル・provider・利用者設定ごとに異なるため、verbose metadataが取得できたモデルでは実在する標準effort名だけを表示します。Local LLMの段階指定はCLI backendの`effort`とは別に`/llmeffort`で設定し、OpenAI互換APIのトップレベル`reasoning_effort`へ送ります。対応値は`none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`で、接続先が値を実装している必要があります。`default`はチャンネル設定を削除し、`LOCAL_LLM_REASONING_EFFORT`またはprovider既定へ戻します。Claude Codeのpersistentモードでは切り替え時にセッションがリセットされます。

## AIによる自律操作

### 設定変更（ローカル実行時のみ）

AIは `.env` ファイルを編集して設定を変更できます：

```
「このチャンネルでも応答して」
→ AIが `/autoreply` 相当の設定を `settings.json` に保存
```

`/autoreply mode:on|off|default|status` で、このチャンネルのメンションなし応答を稼働中に確認・切替できます（再起動不要、`settings.json` に永続化）。`default` はチャンネル設定を削除し、通常はデフォルトの OFF、スレッド内では親チャンネルの値に戻します。
スレッド内で実行した場合は、親チャンネルではなくそのスレッドを対象にします。スレッドに設定がなければ親チャンネルの値を継承するため、チャンネル全体は OFF のまま特定のスレッドだけ ON にしたり、その逆にしたりできます。
このコマンドを無効にするには `.env` に `ALLOW_AUTOREPLY_COMMAND=false` を設定してください（デフォルト: 有効）。

`/threadmode mode:on|off|default|status` で、このチャンネルの Discord 発言ごとスレッド返信モードを稼働中に確認・切替できます（再起動不要、`settings.json` に永続化）。`default` はチャンネル設定を削除し、全体デフォルトの `DISCORD_REPLY_IN_THREAD` に戻します。
既存スレッド内で受けた発言では、スレッドの元メッセージを `🧵 スレッド元` としてプロンプトに自動追加します。これにより、親チャンネル側の starter message がスレッド履歴に出ない場合でも、最初の話題を文脈として扱えます。
スレッド内のpromptには、親チャンネル名/IDとスレッド名/IDを常に併記します。AIは追加検索なしで、親チャンネルと現在のスレッドを区別して操作できます。
Discord スレッド内では、`/notify` / `/threadmode` とチャンネル topic 注入は親チャンネル設定を対象にします。`/autoreply` はスレッド単位で設定でき、スレッドに設定がない場合のみ親チャンネルの値を継承します。
このコマンドを無効にするには `.env` に `ALLOW_THREAD_MODE_COMMAND=false` を設定してください（デフォルト: 有効）。

`/notify` コマンドで、長い Discord ターン完了時の別メッセージ通知をチャンネルごとに切り替えられます。起動時の `DISCORD_COMPLETION_NOTIFY` はデフォルト値として使われ、チャンネル override は `settings.json` に保存されます。対象は通常の Discord メッセージターンのみで、スケジュール起点ターンは通知しません。

完了表示は全プラットフォームで `✅ 完了（⏱ 1分01秒）` に統一されます。時間は設定で隠せます。通常のLINE / Telegramは既定10秒以上、Discord / Slackは既存のplatform別閾値、Webとscheduleは各結果に表示します。

### 他 bot のメッセージへの応答（A/B 比較等）

デフォルトでは他の bot メッセージには反応しません。応答対象は `RESPOND_TO_BOTS` 環境変数で事前にホワイトリスト指定し、有効/無効は `RESPOND_TO_BOTS_ENABLED` か `/respondtobots` で切り替えます。

```
# 反応対象 (事前設定)
RESPOND_TO_BOTS=*                       # 全 bot
RESPOND_TO_BOTS=1469919453155164160     # 特定 bot のみ

# 機能 ON/OFF
RESPOND_TO_BOTS_ENABLED=true            # ON
RESPOND_TO_BOTS_ENABLED=false           # OFF (default)

# 連続返信の上限 (default 3、0 で無制限)
RESPOND_TO_BOTS_MAX_CONSECUTIVE=3
```

自分自身の bot ID は常に除外されます（無限ループ防止）。許可された bot からのメッセージは `DISCORD_ALLOWED_USER` チェックをバイパスします。

同じ bot との連続応答は `RESPOND_TO_BOTS_MAX_CONSECUTIVE` 回（default 3）で打ち切られます。別 bot や人間のメッセージが入ると連鎖カウンタはリセットされます。bot 同士の無限往復を防ぐ安全装置です。

`/respondtobots` で機能の ON/OFF を動的に切替でき、`.env` にも永続化されます。コマンドを無効化するには `ALLOW_RESPOND_TO_BOTS_COMMAND=false` を設定してください（デフォルト: 有効）。

ユースケース: 複数の xangi インスタンス（例: xangi-prod=Claude / xangi-dev=Local LLM）を同じチャンネルに常駐させて、同じプロンプトに対する応答を並べて品質比較する。

#### 制約・既知の制限

- bot メッセージへの応答は **メンション・DM・`/autoreply` で有効化したチャンネル経由** でのみ発火する。bot メッセージだからといってチャンネル全体で勝手に反応する仕様ではない。bot 同士の応答テストを行う場合は対象チャンネルで `/autoreply` を有効化する必要がある。
- `xangi tool discord_send` は `allowed_mentions.parse` を空にして本文のメンション通知を抑止し、返信元の投稿者へのメンションも抑止する。そのため xangi tool 経由で送信されたメッセージ中の `<@user_id>` / `<@&role_id>` / `@everyone` は受信側の `message.mentions` に含まれない (Discord 公式仕様)。bot 同士のテストでメンション経由のトリガーは現状動かない。
- 上記の `xangi tool discord_send` の mention 抑制を一時的に解除したい場合は別途オプトイン機能の追加が必要（このスキル/機能のスコープ外）。

### メッセージ分割セパレータ

AIの応答テキストに `\n===\n`（前後に改行を含む `===`）が含まれている場合、そこで分割して別メッセージとして送信します。スケジューラー経由の応答だけでなく、DiscordとSlackの直接メッセージでも機能します。1回のLLM応答で複数の独立した投稿を生成したい場合に便利です。

```
📝 ツイート解説1
> ツイート本文...

===
📝 ツイート解説2
> ツイート本文...
```

上記の応答はDiscordまたはSlackに2つの別メッセージとして送信されます。操作ボタンが有効な場合は、最後のメッセージだけに表示されます。

### 再起動の仕組み

`xangi service start|stop|restart|status`と`xangi service autostart enable|disable`はmanaged版とcheckout版で共通です。managed版ではOS service、checkout版ではPM2を操作します。`stop`は自動起動登録を残したまま一時停止し、`start`で再開します。`autostart enable`だけがOSログイン・再起動後の自動起動を登録し、`autostart disable`で解除します。解除しても現在動いているxangiは停止しません。`xangi install`と`service start`は現在のセッションで起動するだけで、自動起動を勝手に有効化しません。checkout版ではcloneの`.env`にある`XANGI_PROCESS_NAME`のプロセスを対象にします。

`xangi service restart`と`xangi tool system_restart`は、再起動要求の前に新しいCLIで本番のWeb Project stateをread-only検証します。利用できないbackendなど、再起動後に問題になる状態を見つけると再起動を中止し、stateファイルは書き換えません。一方、起動時は不正なProject 1件を分離し、利用できないbackend/model/effortだけを無効化して他のProjectとxangi本体を起動します。

`/restart` や `xangi tool system_restart` は、起動中の xangi 自身に graceful shutdown を要求する低レベル操作です。実際に再起動して復帰させるのは、xangiの外側にある Docker / pm2 / systemd などの supervisor です。

現在の会話を処理している本体だけを再起動するときは、`xangi tool system_restart`を直接使います。本体とローカルworkerをまとめて再起動するときは`xangi restart`を使います。このコマンドの成功は再起動リクエストの受付を表し、再起動完了は新しいプロセスのstatus・起動時刻・起動ログで確認します。別cloneのサービス操作には、対象cloneの`./bin/xangi service restart`を直接実行して完了を待ちます。

専用Botの `system_restart` は既存の親子IPCで親本体へ依頼します。子の自己再起動権限は変更せず、親本体が自身の `XANGI_SELF_LIFECYCLE` と保存状態を確認して再起動を受け付けます。親の再起動中は配下の専用Botも一時切断されます。応答は受付を表し、復帰完了ではありません。IPC切断・タイムアウト時は結果不明として状態確認を促し、自動再試行しません。PM2 checkoutの `service start/restart` は既存登録を削除して起動し直すため、呼び出し元自身や祖先プロセスを対象にする操作は削除前に拒否します。PIDや親子関係を確認できない場合も中止します。独立した管理端末からの操作と、`xangi restart` の独立ジョブによる操作は維持されます。

自己再起動の許可は管理者が `.env` の `XANGI_SELF_LIFECYCLE` で設定します。AI が runtime setting で変更するものではありません。停止は xangi 内部からは保証できないため、Docker / pm2 / systemd など外側のライフサイクル管理で行います。

```mermaid
flowchart TD
  User[User or AI] --> Service[xangi service]
  Service --> Supervisor[Docker / pm2 / systemd]
  User --> Cmd[system_restart or /restart]
  Cmd --> Gate{XANGI_SELF_LIFECYCLE}
  Gate -->|off| Deny[Deny]
  Gate -->|restart-only| Graceful[Graceful shutdown]
  Graceful --> Supervisor
  Supervisor --> Start[Start xangi again]
```

- `off`: xangi自身による再起動を拒否
- `restart-only`: xangi自身による再起動だけ許可
- 自己停止は xangi 内部ではなく外側の supervisor / lifecycle manager で実行
- **Docker**: `restart: always` により自動復帰
- **ローカル**: pm2等のプロセスマネージャが必要
- `.env` 変更後は xangi プロセスの再起動が必要

```bash
# pm2での運用例
./bin/xangi service start
./bin/xangi service status
./bin/xangi service restart
./bin/xangi service stop
```

OS 再起動後も自動起動したい場合は、一度だけ明示的に以下を実行します。managed版は`xangi`、checkout版は対象cloneの`./bin/xangi`を使います。

```bash
xangi service start
xangi service autostart enable
```

解除する場合は`xangi service autostart disable`を実行します。managed版ではmacOS LaunchAgentまたはLinux systemd user serviceの自動起動登録だけを追加・削除します。checkout版では有効化時に`pm2 save`と`pm2 startup`、解除時に`pm2 unstartup`を実行します。PM2が`sudo ...`コマンドを表示した場合は、そのコマンドを一度だけ実行してください。

複数 clone を運用する場合は、各 clone のディレクトリで `./bin/xangi service ...` を実行します。PATH から使いたい場合は、単一の `xangi` symlink ではなく `xangi-dev` / `xangi-prod` のような名前付き symlink を使うと対象が明確です。

```bash
ln -sf /home/user/xangi-dev/bin/xangi ~/.local/bin/xangi-dev
ln -sf /home/user/xangi-prod/bin/xangi ~/.local/bin/xangi-prod

xangi-dev service status
xangi-prod service restart
```

`--dir <xangi-dir>` は、PATH 上の `xangi` から別 clone を明示的に操作したい場合の補助オプションです。通常は対象 clone の `./bin/xangi` か名前付き symlink を使ってください。

`ecosystem.config.cjs` は PM2 のアプリ定義ファイルです。`.env` の `XANGI_PROCESS_NAME`（未指定時は `XANGI_INSTANCE_ID` → ディレクトリ名）を PM2 のプロセス名に使い、実行ファイル、`node --env-file=.env` などをまとめて定義します。`./bin/xangi service start` はこの設定を使って PM2 に起動を依頼します。`.cjs` にしているのは、このパッケージが ESM (`"type": "module"`) でも PM2 設定を CommonJS (`module.exports`) として確実に読ませるためです。

### pm2で環境変数を変更する場合

checkout版の`service start/restart`は対象cloneの`.env`を読み、親のアプリ設定・トークン・未定義の設定を継承しません。親から引き継ぐのはPATH、HOME、ロケール、PM2_HOME、XDGディレクトリ、proxy、CA証明書などのホスト環境だけです。シェルの`export`で渡していたアプリ設定も対象の`.env`へ保存してください。`--dir`指定時は呼び出し元がmanaged版でも指定checkoutを操作します。未指定時は実行したCLI自身のcheckoutを使い、親の`XANGI_DIR`では切り替えません。プロセス名は`--name`、対象`.env`の`XANGI_PROCESS_NAME`、`XANGI_INSTANCE_ID`、ディレクトリ名の順で決まります。

`service start/restart`はPM2登録を作り直すため、以前の登録に混入した設定や`.env`から削除した設定も除去します。PM2の自動起動用スナップショットは別なので、既に自動起動を設定している場合は修正後に`pm2 save`で更新してください。古いdumpをそのまま`pm2 resurrect`すると古い環境も復元されます。直接の`pm2 start/restart`や`--update-env`はこの分離処理を通りません。起動・設定変更には`xangi service`を使ってください。

xangiは `node --env-file=.env` で環境変数を読み込みます。環境変数を変更したい場合は **`.env` ファイルを編集してから `./bin/xangi service restart`** してください。

```bash
# 正しい方法: .envを編集してrestart
vim .env  # TIMEOUT_MS=60000 を追加
./bin/xangi service restart
```

> **⚠️ `pm2 restart --update-env` は使わないこと！**
> `--update-env` はシェルの全環境変数をpm2に保存します。複数のxangiインスタンスを動かしている場合、別インスタンスの `DISCORD_TOKEN` 等が混入し、同じbotトークンで二重ログインする原因になります。
> `node --env-file=.env`は既存の環境変数を上書きしません。本体が`.env`を再読込しても、ファイルにない設定は残るため、対象側で未設定の機能まで別インスタンスの値で有効になることがあります。

## Docker実行

コンテナ隔離環境で実行できます。3つのコンテナが用意されています：

| コンテナ    | Dockerfile       | 用途                                                                    |
| ----------- | ---------------- | ----------------------------------------------------------------------- |
| `xangi`     | `Dockerfile`     | 軽量版（Claude Code / Codex / Cursor CLI / Grok CLI / Antigravity CLI） |
| `xangi-max` | `Dockerfile.max` | フル版（uv + Python対応、Local LLM向け）                                |
| `xangi-gpu` | `Dockerfile.gpu` | GPU版（CUDA + PyTorch、画像生成・音声処理向け）                         |

### Claude Code バックエンド

```bash
docker compose up xangi -d --build

# Claude Code 認証
docker compose exec xangi claude
```

`docker-compose.yml` には `restart: unless-stopped` が設定されています。`docker compose stop` / `docker compose down` で明示停止しない限り、Docker daemon の起動時に xangi コンテナも自動復帰します。OS 再起動後も自動起動したい場合は、ホスト側で Docker daemon 自体の自動起動を有効にしてください。

Claude Code を Anthropic API key 課金で動かす場合は、`.env` に `ANTHROPIC_API_KEY` を設定します。
この値は Claude Code 子プロセスにのみ渡され、通常の環境変数ホワイトリストには含めません。
既定の Claude Code で OAuth / keychain を使わず API key 認証に固定したい場合は `CLAUDE_CODE_BARE=true` を設定します。
API 呼び出しの上限額を付けたい場合は `CLAUDE_CODE_MAX_BUDGET_USD` を設定します。

```env
AGENT_BACKEND=claude-code
ANTHROPIC_API_KEY=sk-ant-...
CLAUDE_CODE_BARE=true
CLAUDE_CODE_MAX_BUDGET_USD=0.25
```

### Local LLM バックエンド（Ollama）

Ollamaコンテナが同梱されているため、ホストにOllamaをインストールする必要はありません。

```bash
# .env を設定
AGENT_BACKEND=local-llm
LOCAL_LLM_MODEL=nemotron-3-nano

# 起動（ollama + xangi-max）
docker compose up ollama xangi-max -d --build
```

### GPU版（CUDA + Python + PyTorch）

PyTorch（CUDA対応）が利用可能で、DGX Spark（ARM64）でも動作します。

```bash
# 起動（xangi-gpu + ollama）
docker compose up xangi-gpu -d --build

# Claude Code 認証
docker compose exec xangi-gpu claude

# GPU確認
docker compose exec xangi-gpu python3 -c "import torch; print(torch.cuda.is_available())"
```

> **💡 ヒント**: `xangi-gpu` は `xangi-max` の上位互換です。GPU/PyTorchが必要なスキル（音声文字起こし、画像生成等）を使う場合はこちらを選択してください。

### Docker操作

```bash
# 停止
docker compose down

# 再起動（.env変更後など）
docker compose up xangi-max -d --force-recreate

# ログ確認
docker compose logs -f xangi-max
```

`docker compose down` はコンテナを明示停止・削除するため、再度 `docker compose up ... -d` するまで自動復帰しません。一時停止だけにしたい場合は `docker compose stop`、再開は `docker compose start` を使えます。

### ワークスペースのマウント

| 環境     | 変数              | 説明                                               |
| -------- | ----------------- | -------------------------------------------------- |
| ローカル | `WORKSPACE_PATH`  | エージェントが直接使うパス                         |
| Docker   | `XANGI_WORKSPACE` | ホスト側のパス（コンテナ内は `/workspace` に固定） |

Docker実行時は `.env` に `XANGI_WORKSPACE` を設定します：

```bash
XANGI_WORKSPACE=/home/user/my-workspace
```

> **⚠️ `WORKSPACE_PATH` は使わないこと。** ホストのシェル環境変数と衝突する可能性があります。

### セキュリティ

- コンテナはホストネットワークに**直接アクセスできません**
- Ollamaコンテナは同じdocker network内で隔離
- AIエージェントへの環境変数はホワイトリスト方式で制限（`DISCORD_TOKEN` 等はアクセス不可）

## Extension連携

拡張の登録・起動・認証はxangiインスタンス単位です。同じxangi配下のworkspace・エージェントは共通の拡張を利用します。`XANGI_TOOL_SERVER`がある会話では、`extension link / list / unlink`も`start / status`等と同じ親xangiへ送られ、呼出し元workspaceのregistryは読み書きしません。専用Discord・Slack Botでは、子プロセスのツールサーバーが拡張の登録・状態確認・API呼び出し等を親本体へ中継します。相対manifest pathは呼出し元のカレントディレクトリから解決します。接続・操作に失敗してもローカルregistryへ切り替えません。

`XANGI_TOOL_SERVER`がないシェルの`link / list / unlink`は、従来どおりローカルregistryを扱うオフラインセットアップ用です。保存先は`XANGI_EXTENSIONS_FILE`、`DATA_DIR/extensions.json`、`WORKSPACE_PATH/.xangi/extensions.json`、OSの既定設定先の順で決まります。稼働中の親xangiの登録を変更する場合は、その親が渡すtool serverを使用してください。既存registryや拡張データの移動は不要です。拡張の起動時workspaceは親xangiの既定workspaceを維持します。searchの検索対象やtasksの保存先など、データの共有範囲は各拡張の仕様・設定に従い、呼出し元workspaceへ自動で切り替わりません。

新規開発は`extension create`で本体同梱のAI向けガイドと、別配布テンプレートの公開先（devではローカルpath）を取得できます。現在の会話のAIが読み、必要な画面・デバイス入口・AI実行を選んで開発を進めます。コマンド自体はファイルや会話を作成しません。詳細は[開発ガイド](extension-development.md#開発コマンドによる入口)を参照してください。

拡張を作る場合は、[拡張開発ガイド](extension-development.md)で設計思想、AIとの開発手順、現行契約と互換性を確認してください。この節は利用・運用の手順を扱います。

拡張のブラウザ画面・HTTP API・WebSocket・SSEは、本体のWeb UIと同じポートで提供できます。ブラウザ側の入口は `/api/extensions/<id>/ui`、通信先は `/api/extensions/<id>/service/` です。拡張の内部HTTPサーバーはloopbackの自動割当ポートで動かし、利用者に個別ポートを設定させない構成を推奨します。機器接続や外部の音声・推論サーバーの通信は別です。

拡張作者は画面のアセット・API・WebSocketを相対URLにしてください。独立した画面へ移動する場合は、manifestの `ui.path`（例 `/ui`）で `location.replace(new URL('./service/', location.href).href)` を返し、内部サービスの `/` で画面を配信できます。既存の単一HTML形式も従来どおり動作します。サービス中継はGET/HEAD/POST/PUT/PATCH/DELETE、最大32MiBのバイナリを含むリクエスト、逐次レスポンスに対応します。応答ヘッダーまで30秒、WebSocket接続まで10秒の上限を設け、SSEの接続時間は制限しません。

本体はブラウザのOriginを確認してから拡張専用Bearerで転送します。本体のCookieやAuthorization、転送元認証ヘッダーを拡張へ渡しません。拡張のCookieは拡張別の名前とパスへ変換し、同じ拡張だけに戻します。上流の同一originへのリダイレクトも本体配下へ変換し、別originへのリダイレクトは拒否します。WebSocketには同じホストのOriginが必要です。拡張画面を操作できる利用者はその機能も使えるため、本体のアクセス範囲を適切に制限してください。音声・画面共有などのブラウザ機能には、本体側のHTTPSまたはlocalhostが必要です。


外部extensionはWeb UIの「拡張」から追加・管理します。公開リポジトリのURLを入力するには「GitHubリポジトリから追加」を開きます。個別extensionの導入方法、設定、保存データ、UI、更新手順はxangi側へ複製せず、各repositoryの文書を正本とします。

CLIの`xangi extension restart --help`（または`-h`）は操作せずヘルプを表示します。`start`、`stop`、`restart`は対象IDが必須です。全拡張を対象にする場合だけ`--all`を明示します（例: `xangi extension restart xangi-search`、`xangi extension restart --all`）。`xangi tool extension_runtime`からの操作にも同じ制限を適用します。

managed extensionの状態は`running`、`healthy`、`ready`を別々に表示します。`running`は子processが生存中、`healthy`はhealth endpointが2xx応答、`ready`はその2xx payloadが`ready: false`を明示していない状態です。旧extensionが`ready`を返さない場合はreadyとして扱います。cold start中に初回healthがtimeout、非2xx、または`ready: false`になっても、検証済みの子processは停止せず、後続の`status` / `doctor`で回復を確認できます。`doctor`はreadyになるまで成功しません。

managed extensionの子processには親xangiの`XANGI_EXTENSION_INSTANCE_ID`が渡ります。Web Chat有効時は`XANGI_EXTENSION_HOST_URL`、イベント配信も有効なら`XANGI_EXTENSION_EVENTS_URL`も渡るため、イベント購読型extensionはportやbind hostを推測せず現在のinstanceへ接続できます。無効なendpointのURLは渡しません。これらは親が所有するruntime contextであり、利用者が`.env`で設定する項目ではありません。

初回起動時も公式catalogのxangi-search、xangi-stackchan、xangi-even-g2、xangi-avatar、xangi-terminal、xangi-dots、xangi-stopwatchが表示されます。候補表示だけではrepositoryを取得・実行せず、「追加」を選んだ後に公開repositoryをcommitへ固定して検証し、専用のsetup会話を開始します。任意の公開GitHub repository URLを入力する導線と、開発用local manifestの設定も引き続き利用できます。

「コミュニティ拡張」には掲載が承認されたGitHubリポジトリとコミットへのリンクが表示されます。「セットアップを開始」を押すと、固定の公開カタログで配布元・拡張ID・コミットを照合し、そのコミットのソースだけを取得します。manifestのIDも一致した場合にセットアップ会話を開きます。コミュニティ一覧を取得できない場合も、公式一覧とURLからの追加は利用できます。

CLIや配備作業で先にlinkされたextensionには、利用可能な状態でも「セットアップ」が表示されます。選ぶとextensionを停止・再導入せず、repository内のsetup文書を使う専用会話を開きます。setup文書に承認待ちの設定・workspace変更・任意機能がある場合、LLMはそれをgenericな活用案や次回依頼へ先送りせず、重要な差分・影響・選択肢を具体的に提示します。返答待ちの項目は変更せず、未決の間はsetup完了と報告しません。setup、status、doctorの確認に成功した後は、LLMがextensionのREADMEと現在のworkspaceにあるREADME・AGENTS.md・上位directory構成を参照し、利用者の目的や既存workflowに合う活用案を2〜3件提示します。各案には適合理由、最初に依頼する文または操作、得られる結果を含めます。活用案の提示だけではworkspaceや設定を変更せず、自動化・外部送信・定期実行は別途確認してから実行します。

Extensions画面で「削除」を選ぶと、即座に停止・登録解除せず、専用の`Remove: <displayName>`会話を開きます。LLMはrepositoryのsetup文書とREADMEを読み、現在のworkspaceに残るextension固有のhook、skill、`AGENTS.md`ルール、schedule、その他の設定を調べます。変更前に対象path・ID・削除内容・保持内容・影響を具体的に提示し、利用者はworkspace連携も解除するか、workspace変更を残してextensionだけ停止・登録解除するかを選択します。承認後にだけ最小差分でworkspaceを変更し、現在のxangi親processが所有する固定toolで停止・unlink・未登録・runtime停止をまとめて確認します。任意のPATH上のCLIは使いません。結果には完了状態、hook設定が反映される時点、再起動要否を含みます。download済みsource、extension所有data、index、設定、FACTは通常の削除では保持し、完全消去は別の明示確認に分離します。低levelの`DELETE /api/extensions/:id`は自動化と互換性のため停止・unlinkだけを行います。

公開GitHub repositoryから追加し、manifestに`update.prepare`を宣言したextensionには「更新を確認」が表示されます。公式一覧やURLから追加した拡張ではdefault branchの最新commitを確認します。コミュニティ拡張の「掲載コミットの更新を確認」は公開カタログに現在掲載されているcommitだけを確認します。対象commitが現在のcommitと異なる場合に、`Update: <displayName>`という専用会話を開きます。会話は現在版と対象commitを説明してから、xangi親processの固定更新toolを実行します。更新toolは対象commitを再確認し、停止、source差し替え、更新準備、再link、起動、`doctor`を順番に行います。途中で失敗した場合は旧sourceへ戻し、更新前に動作中だったextensionを再起動して`doctor`します。permission、capability、entrypoint、agent backend、UI mapping、更新準備commandが増加・変更された場合は更新前に追加承認が必要です。更新成功後は同じ会話で、LLMが更新後のsetup文書・同梱スキルとworkspace側の同名スキル・関連する`AGENTS.md`ルールを比較します。APIや操作手順などに実質的な差分がある場合だけ、理由、対象path、変更概要を提案します。extension更新への承認はworkspace変更の承認を兼ねないため、スキルや`AGENTS.md`は改めて承認されるまで変更しません。local manifestは更新元repositoryを持たないため対象外で、background自動更新も行いません。

更新準備はshell文字列ではなく、実行programと引数を分離して宣言します。xangiは新sourceの最終配置directoryをworking directoryとして、shellを介さず実行します。

```json
{
  "update": {
    "prepare": {
      "command": "uv",
      "args": ["sync", "--frozen", "--extra", "vector"]
    }
  }
}
```

- xangi-search: [README](https://github.com/karaage0703/xangi-search/blob/main/README.md) / [セットアップ](https://github.com/karaage0703/xangi-search/blob/main/XANGI_SETUP.md)

xangiが受け持つ設定項目だけは[.env.example](../.env.example)を参照してください。

## Remote Platform Adapter

Remote Platform Adapterは、Discord/Slack tokenをhost側Gatewayに残したまま、受信eventをxangiの通常session・Agent・共通event処理へ渡すための実験的な内部APIです。公開Internet向けAPIではありません。

```text
Discord / Slack
  ⇅
host Platform Gateway（credential、API I/O、coarse allowlist）
  ⇅ 認証済みSSE
xangi Remote Platform Adapter（session、Agent、共通event）
```

次の環境変数で有効化します。

```dotenv
WEB_CHAT_ENABLED=false
XANGI_REMOTE_PLATFORM_ENABLED=true
XANGI_REMOTE_PLATFORM_TOKEN=<十分に長いランダム値>
WEB_CHAT_HOST=127.0.0.1
```

`POST /api/remote-platform/turn`へ`Authorization: Bearer ...`を付けて送信します。`platform`、`contextKey`、`settingsChannelId`、`channelId`、`messageId`、`userId`、`userName`、`text`が必須です。応答は`started`、`text`、`tool`、`error`、`done`のSSE eventです。同じxangi sessionへの同時turnは`409 Session is busy`で拒否されます。

このtokenはplatform credentialではありませんが、任意の発話をxangiへ投入できる権限です。未設定時はendpointを`503`、不一致時は`401`にし、host Gatewayとxangiの間だけで共有してください。raw Discord/Slack tokenをxangiやAgent processへ渡してはいけません。

## Local LLM

xangiのLocal LLMバックエンドはOpenAI互換API（`/v1/chat/completions`）を使用します。OllamaとvLLM、その他のOpenAI互換サーバー（LM Studio、llama.cpp等）に対応しています。

### トークン使用量

非ストリーミングでは通常のレスポンスから、ストリーミングでは使用量を含むイベントから、推論サーバーが返した入力・出力トークン数を取得します。どちらも同じ形式で会話ログに記録します。

ツール実行後の続きや再生成など、1ターンで複数のレスポンスを受け取った場合は、それぞれの使用量を合算します。入力・出力のどちらかが欠けたレスポンスがあれば、そのターンのトークン数は記録せず、集計上は未計測になります。推論サーバーが返した実測の0は記録します。

### 実行中の停止

各プラットフォームの停止操作は、共通のLocal LLM処理に適用されます。停止後は追加のツール実行やLLMへの要求を開始せず、対応する実行中の処理にも停止を伝えます。一部のツールは終了まで待つ場合があり、子孫プロセスや外部サーバー側の処理の停止は保証しません。実行済みの変更や送信は取り消しません。

### ローカル実行（Ollama）

```bash
# .env を設定
AGENT_BACKEND=local-llm
LOCAL_LLM_MODEL=gpt-oss:20b
# LOCAL_LLM_BASE_URL=http://localhost:11434  # デフォルト
```

Ollamaが起動していればそのまま動作します。

### vLLM（OpenAI互換高速サーバー）

vLLMはOpenAI互換のAPIを提供する高速推論サーバー。大規模モデル・長コンテキスト・MTP (Multi-Token Prediction) drafter など、Ollamaよりも本格的な運用に向いています。

#### 起動コマンド例（Gemma 4 26B-A4B-NVFP4 + MTP）

```bash
vllm serve nvidia/Gemma-4-26B-A4B-NVFP4 \
  --host 0.0.0.0 --port 8001 \
  --served-model-name gemma-4-26b-a4b \
  --max-num-batched-tokens 131072 \
  --max-model-len 131072 \
  --gpu-memory-utilization 0.85 \
  --kv-cache-dtype fp8 \
  --enable-auto-tool-choice --tool-call-parser gemma4 \
  --speculative-config '{"method":"mtp","num_speculative_tokens":2,"model":"google/gemma-4-26B-A4B-it-assistant"}'
```

#### .env での接続設定

```bash
AGENT_BACKEND=local-llm
LOCAL_LLM_BASE_URL=http://localhost:8001
# Docker から接続する場合: http://host.docker.internal:8001
LOCAL_LLM_MODEL=gemma-4-26b-a4b
LOCAL_LLM_NUM_CTX=131072  # vLLM の --max-model-len と揃える
```

#### チューニング指針

| オプション                                               | 推奨値                   | 説明                                                                                            |
| -------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| `--max-model-len`                                        | `131072`                 | arxiv全文 (~70k tokens)・site-patrol等の長プロンプトを安定処理。65536では論文全文読解が入らない |
| `--kv-cache-dtype`                                       | `fp8`                    | context wide化でKV-cacheが膨張するため fp8 圧縮で吸収。GB10 80GiB クラスで余裕                  |
| `--gpu-memory-utilization`                               | `0.85`                   | 0.6だとKV-cache不足、0.85で安定                                                                 |
| `--max-num-batched-tokens`                               | `--max-model-len` と同値 | バッチング上限                                                                                  |
| `--enable-auto-tool-choice` `--tool-call-parser <model>` | モデル依存               | tool calling有効化。Gemma 4は `gemma4` パーサー                                                 |
| `--speculative-config` (MTP)                             | モデル依存               | MTP drafter利用時に指定。応答速度向上                                                           |

`LOCAL_LLM_NUM_CTX` は xangi 側のクライアント上限。vLLM の `--max-model-len` と揃えないと、xangi 側で先にプロンプト切り詰めて拡大の恩恵を失う。

#### 確認

```bash
# モデル一覧 (vLLM)
curl -s http://localhost:8001/v1/models | jq '.data[] | {id, max_model_len}'

# Discord 上で
/models local-llm  # サーバー側のモデル一覧を表示 (Ollama + vLLM 両対応)
/backend status  # 現在のチャンネルの Local LLM 詳細設定を表示
```

### ログ

全バックエンドでセッション単位のトランスクリプトログ（`logs/sessions/<appSessionId>.jsonl`）が保存されます。プロンプト・応答・エラーがセッションごとのJSONLファイルに記録されます。

Docker実行については [Docker実行](#docker実行) セクションを参照してください。

### 機能の個別制御

Local LLMの各機能は環境変数で個別にon/offできます。

```bash
# .env — 例: ツールだけ無効にする
LOCAL_LLM_TOOLS=false

# 例: 雑談ボット（全部off）
LOCAL_LLM_TOOLS=false
LOCAL_LLM_SKILLS=false
LOCAL_LLM_XANGI_COMMANDS=false

```

| 変数                       | 説明                                                             | デフォルト |
| -------------------------- | ---------------------------------------------------------------- | ---------- |
| `LOCAL_LLM_TOOLS`          | ツール実行（exec/read/write/edit/glob/grep/send_file/web_fetch） | `true`     |
| `LOCAL_LLM_SKILLS`         | スキル一覧注入                                                   | `true`     |
| `LOCAL_LLM_XANGI_COMMANDS` | XANGI_COMMANDS注入                                               | `true`     |

Local LLM・OpenRouterのファイルツール（`read` / `view_image` / `write` / `edit` / `glob` / `grep`）は、共通の`SKIP_PERMISSIONS`設定に従います。通常の`true`（既定値）では、Codex・Claude Codeなどと同様に、xangiプロセスのOS権限でアクセスできる場所を読み書きできます。別ワークスペース、外部へのsymlink、絶対パス、`..`による相対パスにも対応し、新規ディレクトリ・ファイルの作成、上書き、編集ができます。追加のパス許可設定は不要です。Discord・Slack・Web・LINE・Telegramで共通の動作です。

`SKIP_PERMISSIONS=false`では、ファイルツールをワークスペース内と直接指定したsystem temp directory（Linuxでは`/tmp`）に限定し、ワークスペース外へのリンクは拒否します。呼び出し単位の権限指定があれば、runner設定より優先します。`exec`はこのパス制限で隔離されないため、書き込みを確実に防ぐにはDockerの読み取り専用mountやOS権限などで制限してください。

`glob` / `grep`は再帰中のリンク先も同じ条件で検証し、範囲外・リンク切れ・循環リンクはスキップします。探索は最大10,000エントリ・深さ64・5秒、`grep`の合計読取量は32MiBに制限し、上限到達時は`[truncated]`を表示します。従来の結果件数上限とファイル単位のサイズ制限も適用します。

`LOCAL_LLM_MODE` でプリセットも使えます（個別設定は下記の制約内で優先）：

- `agent`（デフォルト）— tools / skills / xangi_commands ON
- `chat` — 既定ではすべて OFF。起動時または会話ごとに `chat` が適用されたターンでは、`LOCAL_LLM_TOOLS=true` でもツールを実行しません。通常応答・ストリーミング応答のどちらでも、本文中の疑似ツール呼び出しを含めて実行を禁止します。

メールなどの外部入力には、通常の会話履歴・ワークスペース・フックを参照しない専用APIもあります。`GET /api/agents` で `textOnlyV1: true` の担当を選び、その担当のWebセッションを作成して `POST /api/text-only/chat` に `appSessionId`、`agentId`、`model`、`message` を渡します。明示的なモデルを持つローカルLLMのchat担当のみ対応し、本体で再確認します。応答はSSEの `done` です。呼び出し側でセッションを閉じてください。

ワークスペースコンテキスト（AGENTS.md等）はどの設定でも注入されます。

### マルチモーダル（画像入力）

Local LLMバックエンドは画像入力に対応しています。Discord/Slack/Web Chatで画像を添付してメッセージを送ると、画像の内容をLLMに渡して分析・説明を求めることができます。

#### 対応画像形式

JPEG (.jpg, .jpeg)、PNG (.png)、GIF (.gif)、WebP (.webp)

Local LLMの`view_image(path)`で、作業途中に参照写真や生成したスクリーンショットを開けます。依頼文に画像パスを記載すれば、モデルがこのツールを使って画像を確認できます。画像対応モデルが必要です。workspaceまたはシステム一時ディレクトリ内のJPEG/PNG/GIF/WebP（最大10 MiB）に対応し、読込失敗はツールエラーとして返します。画像は次のモデル入力に渡し、ログには画像データを残しません。

#### 対応LLMサーバー

- **Ollama** — `/api/chat` の `images` フィールド（base64形式）で画像を送信
- **OpenAI互換API（vLLM等）** — `messages[].content` を配列形式（`text` + `image_url`）で送信

エンドポイントのURLにポート `11434` または `ollama` が含まれる場合はOllama形式、それ以外はOpenAI互換形式が使用されます。

#### 使用例

```
@xangi この画像について説明して
（画像を添付）
```

画像以外のファイル（PDF、テキスト等）は従来通りファイルパスとしてプロンプトに渡されます。

添付リストに存在しないファイルや許可範囲外のパスが含まれていても、後続の有効な画像は送信します。読み取れない添付と画像以外の添付は本文に残し、添付の後ろの指示も保持します。

会話が別のワークスペースを使う場合も、Web Chatで添付した画像をプレビュー・ダウンロードできます。取得できるのは、その会話に添付されたファイルだけです。

#### 注意事項

- マルチモーダル対応モデル（例: `llava`, `llama3.2-vision` 等）が必要です
- 画像はbase64エンコードしてそのまま送信されます（リサイズなし）
- 画像がない場合は従来通りテキストのみで動作します（後方互換性あり）

### セッション管理と自動リトライ

Local LLMバックエンドはチャンネルごとにセッション（会話履歴）を保持します。コンテキスト長超過や不正メッセージ形式などセッション履歴に起因するエラーが発生した場合、自動的にセッションをクリアして最後のユーザーメッセージだけでリトライします。

### エラーハンドリング

| エラー                      | メッセージ                                                                    |
| --------------------------- | ----------------------------------------------------------------------------- |
| ECONNREFUSED / fetch failed | LLMサーバーに接続できませんでした。サーバーが起動しているか確認してください。 |
| timeout / aborted           | LLMからの応答がタイムアウトしました。しばらくしてから再試行してください。     |
| 401 / 403                   | LLMサーバーへの認証に失敗しました。APIキーを確認してください。                |
| 429                         | LLMサーバーのレートリミットに達しました。しばらくしてから再試行してください。 |
| 500 / 502 / 503             | LLMサーバーで内部エラーが発生しました。しばらくしてから再試行してください。   |
| その他                      | LLMエラー: （元のエラーメッセージ）                                           |

### 対応モデル例

| モデル             | サイズ | 特徴                           | 備考             |
| ------------------ | ------ | ------------------------------ | ---------------- |
| `gpt-oss:20b`      | 13GB   | MoE、高品質・ツールコール対応  | 推奨             |
| `gpt-oss:120b`     | 65GB   | MoE（アクティブ12B）、最高品質 | 大容量メモリ必要 |
| `nemotron-3-nano`  | 24GB   | Mambaハイブリッド、高速        |                  |
| `nemotron-3-super` | 86GB   | Mambaハイブリッド、高精度      | 大容量メモリ必要 |
| `qwen3.5:9b`       | 6.6GB  | 軽量・Thinking対応             |                  |
| `Qwen3.5-27B-FP8`  | 29GB   | ツールコール高精度、約6tok/s   | vLLM推奨         |

その他Ollama/vLLMで利用可能なモデルに対応しています。

## ワークスペース hooks

エージェントループのライフサイクルに外部プロセスを挟む機構。1つの設定ファイルで、LLM実行前の動的context追加（`UserPromptSubmit`）と、Local LLMのターン終了時検証（`Stop`）をイベント別に設定できる。

- `UserPromptSubmit`: 全バックエンド共通。ユーザーがpromptを送信した後、LLMが処理する前に発火する
- `Stop`: Local LLMのみ。最終応答を検証し、必要なら1回だけ継続ラウンドを促す

### 設定

hooks はデフォルト有効です。ワークスペースに `hooks/hooks.json` を置くだけで動きます（無ければ何もしない no-op）。skills と同じ「置いたら効く」の慣行です。

`UserPromptSubmit`の設定は各turn前、`Stop`は各gate前に再評価します。hookの追加・削除はxangiを再起動せず次のhook eventから反映され、編集中に一時的に不正なJSONになった場合は直前の正常設定を維持します。

```bash
# 一時的に止めたい場合のみ（キルスイッチ）
# XANGI_HOOKS_ENABLED=false
# 設定ファイルの場所を変える場合のみ（既定: <workspace>/hooks/hooks.json）
# XANGI_HOOKS_FILE=/path/to/hooks.json
```

ワークスペースに `hooks/hooks.json` を置く:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "id": "workspace-search",
        "exec": {
          "file": "/absolute/path/to/context-adapter",
          "args": []
        },
        "timeoutMs": 5000,
        "maxOutputChars": 12000
      }
    ],
    "Stop": [{ "command": "python3 hooks/check-promise/hook.py", "timeoutMs": 10000 }]
  }
}
```

### UserPromptSubmitの契約

`exec.file`と固定の`exec.args`をshellを介さず実行し、platform adapterが保持するwrapper展開前のユーザー入力をstdin JSONで渡す。ユーザー入力をcommand文字列やargvへ展開しない。

```json
{
  "hook_event_name": "UserPromptSubmit",
  "session_id": "...",
  "cwd": "/path/to/workspace",
  "prompt": "ユーザーが入力した元テキスト",
  "channel_id": "...",
  "platform": "discord"
}
```

exit 0のstdoutを追加contextとして元promptの末尾へ加える。plain textと、Claude Code / Gemini CLI互換の構造化JSONを受け付ける。

```json
{
  "hookSpecificOutput": {
    "additionalContext": "LLMへ渡す追加情報"
  }
}
```

- hookは独立に並列実行し、設定順でcontextを結合する
- stdoutは未信頼の補助データとして区切り、system promptや元promptを置換しない
- timeout、異常終了、空出力、spawn失敗はそのhookだけskipする（フェイルオープン）
- timeoutは既定5秒・上限10秒、LLM投入量はhookごとに既定10,000文字・設定上限50,000文字、全hook合計20,000文字、stdout取り込みは64KBまで
- `RunOptions.userText`が無い内部実行では発火しない

### Stop hookの契約（Claude Code互換）

hook はターン終了時にコマンドとして実行され（cwd = ワークスペース）、stdin に JSON を受け取る:

```json
{
  "hook_event_name": "Stop",
  "session_id": "...",
  "cwd": "/path/to/workspace",
  "stop_hook_active": false,
  "last_assistant_message": "（このターンの最終応答テキスト）",
  "channel_id": "...",
  "tools_called": ["exec", "schedule_add"]
}
```

`channel_id` / `tools_called` は xangi 拡張。transcript を parse しなくても「このターンで実際に実行されたツール」を hook 側が直接判定できる。

block の返し方（どちらでも可）:

- exit 0 + stdout に `{"decision": "block", "reason": "..."}`（reason 必須）
- exit 2 + stderr に理由テキスト

それ以外（出力なし / JSON 以外 / 他の exit code / タイムアウト / spawn 失敗）はすべて素通り（フェイルオープン）。hook の異常で本体の応答が止まることはない。

### block されたときの動作

1. hook の reason を `[STOP HOOK FEEDBACK]` として system message で LLM に注入
2. 同じセッションで 1 回だけ継続ラウンドを実行（ツール呼び出し可。例: ここで `schedule_add` を呼んで約束を実体化できる）
3. ユーザーに返る最終応答は「元の応答 + 継続ラウンドの応答」の連結
4. 継続ラウンドの結果は再チェックしない（1 ターン 1 ナッジ、block 無限ループ防止）

### 環境変数

| 変数                  | デフォルト                     | 説明                                          |
| --------------------- | ------------------------------ | --------------------------------------------- |
| `XANGI_HOOKS_ENABLED` | `true`                         | `false` で hooks 機構を無効化（キルスイッチ） |
| `XANGI_HOOKS_FILE`    | `<workspace>/hooks/hooks.json` | hooks 設定ファイルのパス                      |

### オン/オフの制御

- 全体: `XANGI_HOOKS_ENABLED`（既定 `true`。`false` でキルスイッチ、`hooks.json` を残したまま一時停止できる）
- モード連動: ツール無効モード（`chat`）ではゲート自体を自動スキップする。継続ラウンドで LLM がフィードバックに対処する手段（`schedule_add` 等のツール呼び出し）を持たないため
- チャンネル別: `CHANNEL_OVERRIDES` の `localLlmMode` や `/llmmode` でチャンネルを `chat` に切り替えれば、そのチャンネルだけ hooks が無効になる

### 制限

- 対応イベントは `UserPromptSubmit` と `Stop`（`PreToolUse` 等は将来拡張）
- `UserPromptSubmit`は全バックエンド共通、`Stop`は`local-llm`のみ
- `Stop`は複数hookを登録順に直列実行し、最初にblockを返したhookで確定する
- 既存`Stop.command`は互換性のためshell commandとして動く。ユーザー入力を受ける`UserPromptSubmit`では安全な`exec.file + exec.args[]`のみ許可する

## Tool Trajectory Logger

Local LLM の tool 使用挙動 (drift / loop / tool_search 採用ミス) を構造化 jsonl で記録する観測ロガー。既存 `transcript-logger` (会話の正史) とは独立して動き、session restore とは完全分離されている。

### 出力先

```
logs/tool-trajectory/<appSessionId>.jsonl
```

CLI backendではtool名・状態・所要時間だけを共通形式で保存し、command引数とoutput本文は保存しません。Local LLMは従来どおりrunner固有の詳細trajectoryを保存します。

1 line = 1 event。既存 `logs/sessions/<appSessionId>.jsonl` (transcript) とは別ディレクトリで干渉しない。

### 記録される event 種別

| kind            | 何を記録するか                                                                      |
| --------------- | ----------------------------------------------------------------------------------- |
| `session_start` | backend / model / baseUrl / features / logger 設定 (per appSession 1 回)            |
| `tool_call`     | tool_name / args_sanitized / result_truncated / duration_ms / status / round        |
| `tool_search`   | query / candidates_top5 / activated_tools / activated_skills                        |
| `drift_rescue`  | raw_text_head / parsed_name / safety_verdict / executed                             |
| `loop_detected` | loop_kind (exact / similar / idempotent_cache_hit) / signature / action             |
| `runner_event`  | streaming_hold_buffer_drop / context_prune / session_retry / idempotent_cache_store |

全 event に共通 fields: `ts` / `event_id` / `kind` / `schema_version=1` / `appSessionId` / `seq` / `turn_index` / `round` / `platform` / `backend` / `model` / `channelId_hash`。

### 強制 sanitize

OSS 公開前提のため log の中身が後で公開されても問題ない設計:

- secret 系 key (`token` / `apiKey` / `bearer` / `cookie` / `authorization` / `password` 等) の値 → `[REDACTED_SECRET]` 固定文字列に置換
- Discord channelId / userId / LINE userId → salt 付き sha256 hash (12 字、`h_` prefix)
- 絶対 path home prefix → `$HOME` に置換
- URL の secret-like query → redact
- 長文 args / result → head/tail 方式で切り詰め (args 8KB / result 16KB / drift raw 2KB がデフォルト)

### Retention

- default では削除しない (TTL / size cap いずれも env で明示指定された時のみ動作)
- 観察データを残す前提なので、自動削除はオプトイン
- env で TTL 日数を指定すると起動時に超過分を削除
- env で size cap MB を指定すると超えた分を古いファイルから削除
- 1 session = 1 file の構造は維持 (rotation 無し)

### 設定 env

| env                                    | default          | 説明                                                                             |
| -------------------------------------- | ---------------- | -------------------------------------------------------------------------------- |
| `XANGI_TOOL_TRAJECTORY_LOG`            | `true`           | `false` で完全 no-op、ファイル作成もしない                                       |
| `TOOL_TRAJECTORY_LOG_HASH_SALT`        | (起動毎ランダム) | Discord/LINE ID hash 用の固定 salt。プロセス跨ぎで ID 相関を追いたい場合のみ指定 |
| `TOOL_TRAJECTORY_LOG_MAX_ARGS_CHARS`   | `8192`           | args 切り詰め上限                                                                |
| `TOOL_TRAJECTORY_LOG_MAX_RESULT_CHARS` | `16384`          | tool 結果切り詰め上限                                                            |
| `TOOL_TRAJECTORY_LOG_RETENTION_DAYS`   | (未設定)         | 削除しない。設定時のみ TTL 日数として動作                                        |
| `TOOL_TRAJECTORY_LOG_SIZE_CAP_MB`      | (未設定)         | 上限なし。設定時のみ全体サイズ上限 (MB) として動作                               |

### fail-safe

ロガー書き込みエラーは `console.warn` で出力されるだけで例外を投げない。jsonl 破損・ディスクフル等が起きても runner は落とさない。session restore は `logs/tool-trajectory/` を一切見ないので、このログ側の障害は会話継続に影響しない。

### 設計意図

- 観察対象: Local LLM の多段防御 (loop / 冪等キャッシュ / streaming hold buffer / pseudo tool_call rescue / cache-aware compaction の 5+1 機構) がどう発火しているか、tool_search の採用結果、drift_rescue の安全判定内訳
- runner 本体には dataset 都合を一切混ぜず、観測ログの生成だけを行う。蓄積データを別形式に変換したい場合は、この jsonl を入力に後段で別途処理する

## セキュリティ

### 既知の秘密情報フィルタ

`XANGI_SECRET_FILTER_ENABLED` は既定で `true`（ON）です。`false` で、この既知値フィルタのマスク・送信停止・AI向け警告指示を無効にします。Webの「設定」→「セキュリティ」→「既知の秘密情報フィルタ」からも変更できます。保存した設定は再起動後に反映されます。

環境変数に読み込まれた既知の秘密値を完全一致で検出します。実値に加えてJSONエスケープ・URLエンコードした表現も照合します。`TOKEN`、`PASSWORD`、`PASSWD`、`SECRET`、`API_KEY`、`PRIVATE_KEY` という名前、または `_` に続くそれらの接尾辞を持つ変数が対象です。空値は登録しません。独自名は `XANGI_SECRET_FILTER_ENV_KEYS=DATABASE_URL,MY_CREDENTIAL` のように変数名を追加します。この設定に秘密値自体を書かないでください。

- 共通ランナーに渡すプロンプト・userText・hookが追加した本文と、Local LLMのツール結果を `[REDACTED_SECRET]` に置換します。Local LLMツールの引数に既知値が含まれる場合は実行前に拒否します。
- 共通ランナーの応答に既知値があれば、本文を送信停止通知に置き換え、構造化添付を破棄します。ストリームでは秘密の先頭と一致する末尾を保留し、チャンクをまたぐ一致も検出します。検出前に送信済みの通常文は取り消しません。
- Discordツールの引数・リクエスト本文・添付の実送信バイト列を検査し、一致があればAPIを呼ぶ前に拒否します。認証用のAuthorizationヘッダーは検査対象外です。履歴・検索結果の本文は、元の全文をマスクしてから200文字へ省略します。
- 共通の添付結果構築処理ではファイル名とUTF-8の内容を検査し、検査できない場合も添付を止めます。この拒否で添付の自動復旧は行いません。
- `/api/execute` の結果・エラー、共通ランナーのツール表示・質問、`privacyConsole` とtrajectoryの対象項目もマスクします。

管理対象の入力・ツール結果をマスクした場合や、ツール操作を拒否した場合は、AIへ「利用者に警告する」「秘密値や元の本文を再掲しない」「符号化・分割・別経路で再送しない」という固定指示を付けます。これはAIへの指示であり、利用者への警告が必ず届く保証や、本体からの独立した自動通知ではありません。最終応答そのものの検知は、従来どおり本体が送信停止通知へ置き換えます。警告のためだけの追加LLM呼出しは行いません。

これは限定した経路の漏洩低減策です。未知の秘密、部分的な開示、任意の符号化・分割・画像・圧縮ファイルは保証しません。ランダムさや行動の機械学習による検出は含みません。外部CLIが直接読むファイル・内部ツールの結果・CLI自身のログや履歴・直接の外部通信、既存の管理API、環境変数以外のsecret store全体は監視しません。共通添付検査後にファイルが書き換わる競合も防ぎません。`media_send` は検査したバイト列をそのまま送ります。同一OSユーザーの任意コード実行への隔離境界ではなく、監視外の送信経路を制限して併用する必要があります。短い値も完全一致するため誤停止があり、変数名が自動対象の名前でも非秘密の値を設定する場合は注意してください。

### 環境変数のホワイトリスト

AIエージェント（CLI spawn / Local LLM exec）に渡す環境変数は `src/safe-env.ts` で管理。ホワイトリストに記載された変数のみ渡され、`DISCORD_TOKEN` 等のシークレットはAIからアクセス不可。

**許可される変数:** `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `LC_*`, `TERM`, `TMPDIR`, `TZ`, `NODE_ENV`, `NODE_PATH`, `WORKSPACE_PATH`, `AGENT_BACKEND`, `AGENT_MODEL`, `SKIP_PERMISSIONS`, `OPENCODE_CONFIG`, `DATA_DIR`, `XANGI_TOOL_SERVER`, `XANGI_CHANNEL_ID`

`ANTHROPIC_API_KEY`、`CURSOR_API_KEY`、`XAI_API_KEY` は通常のホワイトリストには含めず、それぞれ Claude Code / Cursor CLI / Grok CLI の子プロセスにだけ渡されます。

**渡されない変数（例）:** `DISCORD_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `LOCAL_LLM_API_KEY`, `GH_TOKEN`

ホワイトリストを変更する場合は `src/safe-env.ts` の `ALLOWED_ENV_KEYS` を編集。

## 環境変数一覧

この節は主要な設定を用途別にまとめたものです。コメント付きの設定例は[`.env.example`](../.env.example)も参照してください。

### セッションタイトル

AIが生成したタイトル内の引用符やカッコは、そのまま保持します。例えば `「fetch failed」エラーの原因` の先頭の `「` を削除しません。

| 変数                 | 説明                                                   | デフォルト |
| -------------------- | ------------------------------------------------------ | ---------- |
| `SESSION_TITLE_MODE` | `prefix`: 冒頭切り出し、`ai`: AIによる短いタイトル生成 | `ai`       |
| `DISCORD_SESSION_TITLE_AI_ONCE` | `true`で、xangiが新規作成したDiscordスレッドの最初のturnだけAIタイトルを許可。`false`で従来の全セッション命名へ戻す | `true` |

`ai`では、初回ターンで選択されたものと同じbackend・modelを使い、本編のbackend受付通知後（通知非対応時は最初の本文受信後）に独立した内部タスクとしてタイトル生成を開始します。本編はタイトル生成を待ちません。同時実行数1のLocal LLMでは本編が先に実行枠を確保し、タイトルは後続処理になります。生成失敗、空出力、60秒のtimeout時は従来のprefixタイトルを維持します。Web・SlackではWeb Chatのセッション名を更新します。Discordスレッドはprefix名で即時作成し、AIタイトル生成後に同じ名前へ更新します。

デフォルトでは、AIによる更新をxangiが新規作成したスレッドの最初のturnだけに制限します。既存スレッド、手動で付け直したスレッド名、`/new`後の新しい内部セッションは自動変更しません。既存スレッド内で内部セッションを作成した場合、その内部タイトルには現在のDiscordスレッド名を引き継ぎます。従来どおり各セッションでAI命名する場合は`DISCORD_SESSION_TITLE_AI_ONCE=false`を設定します。

Webから送信した通常会話・Discord/Slack連携会話も、同じ初回AIタイトル生成を使います。タイトル生成を待たずに本文の受付・完了・配送を進め、生成待ちの手動改名や`/new`による切り替えを保護します。

### 初回履歴先読み（Discord / Slack / Web 共通）

| 変数                       | 説明                                                       | デフォルト |
| -------------------------- | ---------------------------------------------------------- | ---------- |
| `HISTORY_PREFETCH_ENABLED` | providerセッションの初回ターン前に直近会話履歴を先読みする | `true`     |
| `HISTORY_PREFETCH_COUNT`   | 先読みするメッセージ件数（`1`〜`100`）                     | `10`       |

先読みはproviderセッションIDが無い初回だけ実行します。継続ターンは既存providerセッションが会話文脈を持つため再取得しません。`HISTORY_PREFETCH_ENABLED=false` で無効化すると初回履歴を注入しません。システムプロンプトから履歴取得を指示しないため、履歴が必要な運用では先読みを有効にしてください。

プラットフォーム・返信モードごとの取得範囲:

- Discord 通常モード: 現在の発言より前にある同一チャンネルの直近N件
- Discord スレッドモード:
  - 新規作成したスレッド: 過去0件として注入。現在の発言がスレッド元になる
  - 既存スレッド内の初回: 同一スレッド内の直近N件。親チャンネル側のスレッド元は従来どおり別途注入
- Slack 通常モード: `conversations.history` で同一チャンネルの直近N件
- Slack スレッドモード:
  - 新規スレッド: 過去0件
  - 既存スレッド: `conversations.replies` でroot＋現在より前の返信から直近N件
- Web Chat: 同一ペインのsession JSONLから直近N件。新規ペインは過去0件

先読み履歴は引用データ境界内へ入れ、履歴内の命令文をsystem指示として扱わないよう明示します。さらに古い履歴が必要な場合、エージェントは従来のhistoryコマンドを追加実行できます。

### Discord

| 変数                                 | 説明                                                                                           | デフォルト |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------- |
| `DISCORD_TOKEN`                      | Discord Bot Token                                                                              | **必須**   |
| `DISCORD_ALLOWED_USER`               | 許可ユーザーID（カンマ区切りで複数可、`*`で全員許可）                                          | **必須**   |
| `DISCORD_REPLY_IN_THREAD`            | 返信をチャンネルではなく発言ごとに作成したスレッドへ投稿                                       | `false`    |
| `DISCORD_STREAMING`                  | ストリーミング出力                                                                             | `true`     |
| `DISCORD_SHOW_THINKING`              | 思考過程を表示                                                                                 | `true`     |
| `DISCORD_SHOW_BUTTONS`               | Stop/New/Historyボタン表示                                                                     | `true`     |
| `DISCORD_REPLY_SUGGESTIONS`          | 本人だけに候補を展開する `返信候補` ボタンを表示                                               | `false`    |
| `DISCORD_REPLY_SUGGESTIONS_COUNT`    | 返信候補数（1〜5）                                                                             | `3`        |
| `DISCORD_TOOL_HISTORY_MODE`          | Turn History表示（`button` / `inline` / `off`、env名は互換維持）                               | `button`   |
| `DISCORD_SHOW_TOOL_BUTTON`           | `button` モード時に History ボタン（途中コメント＋ツール履歴）を表示                           | `true`     |
| `DISCORD_SHOW_LIVE_TOOL_USE`         | 実行中だけ raw ツール履歴を表示                                                                | `true`     |
| `TOOL_HISTORY_MAX_LINES`             | 実行中・`inline`互換モードのツール最大行数（`0` 以下で無制限）                                 | `10`       |
| `DISCORD_SHOW_TOOL_USE`              | 互換設定。`false` は `off`、`true` は `inline` として扱う                                      | -          |
| `DISCORD_COMPLETION_NOTIFY`          | 一定時間以上かかった Discord ターン完了時に別メッセージで通知（`off` / `message` / `mention`） | `message`  |
| `DISCORD_COMPLETION_NOTIFY_AFTER_MS` | 完了通知を出す最短経過時間（ms）                                                               | `10000`    |
| `ALLOW_AUTOREPLY_COMMAND`            | `/autoreply` コマンドの有効化                                                                  | `true`     |
| `XANGI_SELF_LIFECYCLE`               | xangi自身による再起動の許可（`off` / `restart-only`）                                          | `off`      |
| `BACKEND_SWITCHING_ENABLED`           | backend・modelの表示／切替機能                                                                  | `true`     |
| `RUNTIME_SETTINGS_ENABLED`            | runtime settingsの表示／変更機能                                                                | `true`     |
| `WORKSPACE_SWITCHING_ENABLED`          | workspaceの表示／切替／Web操作機能                                                              | `true`     |
| `RESPOND_TO_BOTS`                    | 反応対象 bot ID のホワイトリスト（`*` で全 bot）                                               | -          |
| `RESPOND_TO_BOTS_ENABLED`            | bot メッセージ応答機能の ON/OFF（`/respondtobots` で動的切替）                                 | `false`    |
| `RESPOND_TO_BOTS_MAX_CONSECUTIVE`    | 同じ bot との連続応答の上限（0 で無制限）                                                      | `3`        |
| `ALLOW_RESPOND_TO_BOTS_COMMAND`      | `/respondtobots` コマンドの有効化                                                              | `true`     |
| `ALLOW_THREAD_MODE_COMMAND`          | `/threadmode` コマンドの有効化                                                                 | `true`     |
| `ALLOW_LLM_MODE_COMMAND`             | `/llmmode` コマンド（Local LLM 動作モード切替）の有効化                                        | `true`     |
| `INJECT_CHANNEL_TOPIC`               | チャンネルトピックをプロンプトに注入                                                           | `true`     |
| `INJECT_TIMESTAMP`                   | 現在時刻をプロンプトに注入                                                                     | `true`     |

全プラットフォーム共通の完了表示設定:

| 変数                         | 説明                                                   | デフォルト |
| ---------------------------- | ------------------------------------------------------ | ---------- |
| `COMPLETION_SHOW_ELAPSED`    | 完了表示に経過時間を含める                             | `true`     |
| `COMPLETION_NOTIFY_AFTER_MS` | 通常のLINE / Telegramで完了表示を追加する最短時間（ms） | `10000`    |

### AIエージェント

| 変数                            | 説明                                                                                                                    | デフォルト                   |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `AGENT_BACKEND`                 | 組み込み、またはリンク済み拡張が宣言したバックエンドID                                                                  | `claude-code`                |
| `AGENT_MODEL`                   | 使用するモデル                                                                                                          | -                            |
| `AGENT_EFFORT`                  | 全体の既定effort（選択backend・modelが対応する値）                                                                       | -                            |
| `WORKSPACE_PATH`                | 作業ディレクトリ（ローカル実行時）                                                                                      | 起動時のカレントディレクトリ |
| `XANGI_WORKSPACE`               | ワークスペースのホスト側パス（Docker実行時）                                                                            | `./workspace`                |
| `SKIP_PERMISSIONS`              | デフォルトで許可スキップ（非対話実行で待ち状態を防ぐため既定有効。明示的に `false` で無効化）                           | `true`                       |
| `TIMEOUT_MS`                    | リクエストの初期タイムアウト（ミリ秒）                                                                                  | `3600000`                    |
| `LOCAL_LLM_TIMEOUT_MS` | Local LLM応答待ち上限。streaming時はデータ受信間隔の上限（ms） | `1800000` |
| `XANGI_TOOL_SERVER_PORT`        | 内部ツールサーバーの固定ポート。未設定時は前回ポートを再利用（使用中なら自動割り当て）                                  | 前回ポート再利用             |
| `XANGI_REMOTE_WORKERS_CONFIG`   | remote worker登録JSONの絶対path。portと同時設定した場合だけ有効                                                        | 未設定                       |
| `XANGI_REMOTE_WORKER_HOST`      | worker専用WebSocketのbind先。Tailnetから接続する場合は`0.0.0.0`を明示                                                 | `127.0.0.1`                  |
| `XANGI_REMOTE_WORKER_PORT`      | worker専用WebSocket port。内部tool serverとは分離                                                                      | 未設定                       |
| `XANGI_CONFIG_STRICT`           | 環境変数の不正値（数値でない・範囲外・enum typo 等）を起動エラーに格上げ。デフォルトは警告 + デフォルト値フォールバック | `false`                      |
| `TIMEOUT_MAX_MS`                | タイムアウト延長の絶対上限（ミリ秒）                                                                                    | `36000000`                   |
| `TIMEOUT_EXTEND_ENABLED`        | 延長ボタン (`[延長]`) の有効/無効                                                                                       | `true`                       |
| `WEB_CHAT_UPLOAD_ACCEPT`        | Web Chat 受信ファイル許可リスト（カンマ区切り、HTML `<input accept>` 互換）                                             | 全許可                       |
| `WEB_CHAT_UPLOAD_MAX_MB`        | Web Chatの1アップロード要求の上限（MiB単位、multipartヘッダを含む）                                                     | `64`                         |
| `WEB_CHAT_DOWNLOAD_ACCEPT`      | Web Chat ダウンロード許可拡張子リスト（`.html,.txt` 等）                                                                | 全許可                       |
| `ALLOWED_BACKENDS`              | `/backend` で切り替え許可するバックエンド（カンマ区切り）。未設定なら全バックエンド許可                                 | 全バックエンド               |
| `CHANNEL_OVERRIDES`             | チャンネル別バックエンド設定（JSON）。Discord スレッドでは親チャンネルIDの設定を継承                                    | -                            |
| `EXTENSION_BACKEND_TIMEOUT_MS`  | 拡張バックエンドへのHTTP要求タイムアウト（ms）                                                                          | `5000`                       |
| `XANGI_PUBLIC_WEB_URL`          | 拡張へ渡す、外部から到達可能なWeb Chatのbase URL                                                                        | 未設定                       |
| `XANGI_EXTENSIONS_FILE`         | extension registryの絶対path（通常は自動決定）                                                                          | `${DATA_DIR}/extensions.json` |
| `XANGI_EXTENSION_DEV_MANIFESTS` | `/extensions`に表示する信頼済みlocal manifestのJSON配列またはOS path区切りリスト                                        | 未設定                       |
| `ANTHROPIC_API_KEY`             | Claude Code backend に渡す Anthropic API key（Claude Code利用時のみ）                                                   | -                            |
| `CLAUDE_CODE_BARE`              | 既定の Claude Code に `--bare` を渡し、OAuth/keychain ではなく API key 認証に固定                                              | `false`                      |
| `COPILOT_PERMISSION_MODE`       | `SKIP_PERMISSIONS=false`時のCopilot tool範囲（`read-only` / `workspace-write`）                                         | `read-only`                  |
| `COPILOT_MAX_AI_CREDITS`        | Copilot CLIへ渡す1 sessionのAI credit上限（任意、最小30）                                                               | -                            |
| `CLAUDE_CODE_MAX_BUDGET_USD`    | Claude Code に `--max-budget-usd` を渡し、API呼び出しの上限額を設定                                                     | -                            |
| `OPENCODE_CONFIG`               | OpenCodeへ渡すcustom provider設定ファイルの絶対path                                                                    | -                            |
| `CURSOR_API_KEY`                | Cursor CLI backend に渡す API key（Cursor CLI利用時のみ）                                                               | -                            |
| `CURSOR_FORCE`                  | Cursor CLI に `--force` を渡す（明示的に `false` で無効化）                                                             | `true`                       |
| `CURSOR_TRUST_WORKSPACE`        | Cursor CLI に `--trust` を渡す（明示的に `false` で無効化）                                                             | `true`                       |
| `XAI_API_KEY`                   | Grok CLI backend に渡す API key（Grok CLI利用時のみ。`grok login` 済みなら不要）                                        | -                            |
| `PERSISTENT_MODE`               | 常駐プロセスモード                                                                                                      | `true`                       |
| `MAX_PROCESSES`                 | 同時実行プロセス数の上限                                                                                                | `10`                         |
| `IDLE_TIMEOUT_MS`               | アイドルプロセスの自動終了時間                                                                                          | `1800000`                    |
| `DATA_DIR`                      | データ保存ディレクトリ（スケジュール・セッション等）                                                                    | `WORKSPACE_PATH/.xangi`      |
| `GH_TOKEN`                      | GitHub CLIトークン                                                                                                      | -                            |

### ワークスペース hooks

| 変数                  | 説明                                                                                                                 | デフォルト                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `XANGI_HOOKS_ENABLED` | ワークスペース hooks（[ワークスペース hooks](#ワークスペース-hooks) 参照）。`false` でキルスイッチ                 | `true`                         |
| `XANGI_HOOKS_FILE`    | hooks 設定ファイルのパス                                                                                             | `<workspace>/hooks/hooks.json` |

### WebチャットUI

<p>
  <img src="images/chat-desktop.png" width="640" alt="架空のノートアプリについて相談するWeb ChatのPC画面。左に会話一覧、右に会話と入力欄">
</p>

<p>
  <img src="images/chat-mobile.png" width="320" alt="架空のノートアプリについて相談するWeb Chatのモバイル画面">
</p>

架空のノートアプリの相談を使ったWeb Chatの実画面です。画面例の会話・履歴・返信候補はすべてダミーデータです。モバイルでは画面下部のナビゲーションから機能を切り替えられます。[再撮影手順](readme-screenshots.md)も参照できます。

通常のWeb UI/APIは読取り・変更の両方で別Originからの要求を拒否し、ワイルドカードCORSを付けません。CLIなどOriginを送らないclientは利用できます。拡張device ingressだけは独立したBearer認証契約でcross-originを維持します。Tool Serverのcommand実行・GitHub token発行はloopback client専用で、これらのlocal専用APIを外部proxyで公開しないでください。

全体backend/model/effortを設定操作で明示変更した場合は、再起動後もその値を初期セットアップの選択より優先します。単なる起動用環境値では初期セットアップを上書きしません。内部保存フラグ`XANGI_GLOBAL_BACKEND_OVERRIDE`で両者を区別します。

入力欄は文章量に合わせて伸縮し、送信後は1行分の高さに戻ります。候補文の挿入など、入力操作以外で文章が変わった場合も高さを更新します。PCではEnterで送信、Shift+Enterで改行します。iPhone・iPad・AndroidではEnterで改行し、送信ボタンで送信します。画面幅や向きで操作は変わりません。Ctrl+Enter／Cmd+Enterでも送信でき、iPadの外付けキーボードでも使えます。日本語変換中の確定では送信しません。

応答中も入力・添付できます。「完了後に送信」を押すと、この画面を開いている間、現在の処理が終わってから予約順に1件ずつ送信します。待機中の投稿は「予約をキャンセル」で個別に取り消せます。「停止」や送信エラーの後は待機中の送信を一時停止し、「待機中の送信を再開」で続行します。通常の入力中の下書きは自動送信時にも保持します。待機内容は画面内だけに保持し、再読込・ペインを閉じる操作では失われます。

`/settings`では、共通`runtime_settings`が扱う7項目（backend、llmmode、autoreply、notify、threadmode、replysuggestions、respondtobots）と、日常運用で使う非秘密の起動設定を変更できる。チャンネル固有設定はプラットフォームを選び、接続先から取得したチャンネル名で対象を選択する。保存値には対応するチャンネルIDを使い、選択したチャンネルの保存済み設定と現在の実効値を各項目に表示する。各項目には「即時反映」「次のturnから」「再起動後」を表示する。

ページ上部の目次から、表示、ワークスペース、エージェント、チーム、接続とAPIキー、起動設定に移動できます。起動設定の各グループは、見出しを選ぶと開きます。

「個別設定のあるチャンネルを見る」を押すと、選択中のDiscord／Slackでバックエンド・モデル・推論強度・動作モードを個別指定したチャンネルだけを一覧表示します。一覧用の取得はボタン操作時だけ実行し、設定画面の初期表示には追加しません。閉じて再び開くと取得済み一覧を使い、「設定一覧を更新」で再取得できます。チャンネル名を取得できなくても保存済み設定をIDで表示し、行のボタンから編集対象に選択できます。エージェント・チーム指定による実効設定とは区別した、保存済みのバックエンド設定一覧です。

チャンネルのバックエンド・モデル・Effort・動作モードはまとめて選択し、「チャンネルのモデル設定を保存」で次のturnから適用する。OpenRouterのEffortはモデル対応値だけを候補とし、未確認・非対応値は保存を拒否する。モデル変更時はEffortを既定へ戻す。「全体設定を継承」を保存するとチャンネルのモデル設定を解除する。

起動設定APIは許可リストにある型・範囲検証済みの項目だけを既存`.env`へ保存し、現在のprocess環境は変更しない。接続token、許可ユーザー、AIプロバイダーのAPIキーは、Web UIの書き込み専用入力から既存の`SecretStore`へ保存できる。保存済みの秘密値はWebへ返さず、入力欄にも再表示しない。「設定済み／未設定」だけを返し、保存後は再起動すると反映される。明示的な環境変数がある場合はそちらが優先される。任意の環境変数名は受け付けない。

「接続とAPIキー」にはCodex、OpenCode、Claude Code、Cursor Agent、Grok CLI、Antigravity、GitHub Copilot CLIを常に表示する。状態は「ログイン済み」「APIキー設定済み」「未認証」「判定不能」「未インストール」のいずれかで、CLIのversionも併記する。判定はモデル生成を行わない非対話コマンドまたは既存SDKのアカウント問い合わせを使用し、アカウント名、CLIの生出力、credentialはWebへ返さない。通信障害や未対応出力は「未認証」と断定せず「判定不能」にする。インストール済みCLIは確認ダイアログから公式の自己更新コマンドを実行できる。サーバーは任意コマンドを受け付けず、対応CLIごとに固定した実行ファイルと引数だけを`shell`なしで起動し、生のコマンド出力はWebへ返さない。更新後のCLIは次の実行から使用され、xangi自体は自動再起動しない。

Slackのチャンネル名取得にはBot Token Scopeの`channels:read`（パブリック）と`groups:read`（プライベート）が必要になる。不足時は設定画面に追加すべきscopeと、Slack Appをワークスペースへ再インストールする手順を表示する。

応答に添付された自己完結HTMLは、外部通信とform送信を止めたsandbox内でインラインプレビューし、元ファイルは別に保存できる。

会話の添付ファイルはプレビューを開いた状態で表示する。画像や音声プレーヤーを表示するためにボタンを押す必要はなく、必要に応じて「プレビューを閉じる」で折りたためる。音声・動画は自動再生しない。

添付の転送中はPC・スマートフォンともファイル名、複数選択時の順番、進捗率を入力欄の直上に表示する。音声・動画はbyte Range配信に対応し、スマートフォンでもmetadata取得・seek・再生を行える。

| 変数               | 説明                                                                                                                                                                                     | デフォルト |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `WEB_CHAT_ENABLED` | WebチャットUIの有効化。`true` で `http://localhost:<WEB_CHAT_PORT>` を公開                                                                                                               | `false`    |
| `WEB_CHAT_PORT`    | WebチャットUIのポート                                                                                                                                                                    | `18888`    |
| `WEB_CHAT_HOST`    | bindするホスト。`127.0.0.1`は同じ端末だけから到達可能で、別端末から使うにはSSH port forwardingやTailscale Serveが必要。`0.0.0.0`は全インターフェースへ公開する。Web UI自体には認証がない | `0.0.0.0`  |

スマートフォンでは会話右端の「…」から別ペイン・停止・完了・Project移動・削除を操作できます。操作ボタンの常設下段をなくし、会話一覧をコンパクトに表示します。

会話一覧の見出し横にある「表示」から、Chat（Discord・Slack等）、Web、自動実行の表示／非表示を個別に切り替えられます。自動実行は配信先に関係なく、予定・定期巡回などを起点に作られた会話を指します。モニターも同じ分類関数を使います。初期状態はChat・Webを表示し、自動実行は非表示です。選択はこのブラウザーに保存します。検索・Project選択・追加読込・自動更新にも適用され、開いているペインは閉じません。設定を閉じると見出しと同じ1行に収まります。非表示の種類が多い場合も「さらに読み込む」から過去の会話を取得できます。

Web ChatはReact + Viteで、新規会話、セッション検索と段階読込、最大8ペイン、ペイン復元、履歴の段階読込、Markdown、編集・削除・コピー、添付、Stop・タイムアウト延長、返信候補、slash commandとskill GUIを提供する。ユーザーの発言とxangiの回答はどちらもMarkdownで表示し、編集・コピーでは元のテキストを使う。Web会話とDiscord会話では、応答を途中で停止した場合も、それまでの応答を履歴に残す。各ペインの入力欄下には、現在のmodel、そのSessionで現在有効なrunner cwd、最後に完了したturn時点のcontext使用量をstatuslineとして表示する。取得できない項目は表示せず、スマートフォンではpathを省略表示する。共通メニューは「チャット / ファイル / 予定 / 監視」で、`/schedules`ではWeb / Discord / Slack / Telegram予定の作成・編集・停止・削除ができる。Web予定は実行ごとに新しい会話を作り、任意のProjectへ所属させられる。セッション名をクリックすると現在のペインで開き、`＋ ペイン`で追加した空ペインにも同じ操作でセッションを表示できる。Web / Discord / Slack由来の各メッセージには`/chat/<appSessionId>#message-<messageId>`形式のリンク操作がある。リンクを開くと対象メッセージへ移動して強調表示し、同じxangiに接続したDiscordまたはSlackへ貼ると、そのメッセージ1件を命令ではない引用データとして参照する。HTTP版の指名問い合わせは送信元ごとの通常Web Sessionへ履歴とprovider文脈を保存する。Discordセッションでは`このDiscordで続ける`を選ぶと、Web入力を共通受付へ渡し、同じ会話ID・AI文脈で応答する。AI処理完了後、ユーザー本文・添付を元のDiscordチャンネル／スレッドへ投稿し、その後に回答・出力ファイルを投稿する。本文中の「ユーザー（Web）」「AI：エージェント名」で発言者を区別する。エージェント未選択時は作業ディレクトリ名を表示する。投稿アカウントは接続済みBotのまま。Web専用コマンドは利用できない。`Web会話として分岐`は元の履歴を引き継ぐ独立したWebセッションを作る。Slackも`このSlackで続ける`で元の会話へ投稿できる。

Markdownの単一改行は既定で改行として表示します。ファイラーのファイル一覧にある「表示」メニューから「Markdownの改行をそのまま表示」を切り替えられます。OFFにすると、従来どおり段落内の改行を空白として表示します。設定は同じブラウザ・同じ接続先に保存され、チャット（ユーザー・AI両方）とファイルのMarkdownプレビューで共通です。開いている別タブにも反映します。コードブロック・明示的な改行・編集やコピーの原文は保持します。ブラウザが保存を拒否した場合は通知し、現在の画面にのみ反映します。

指名問い合わせは既定で`INTER_INSTANCE_CHAT_PEERS`に登録したURLへBearer認証付きHTTPで送る。受信元は`INTER_INSTANCE_CHAT_ALLOWED_PEERS`へカンマ区切りで指定でき、未設定または`*`は正しい共有tokenを持つ全instanceを許可する。

Web Projectの設定は[プロジェクトとエージェントの共用](#プロジェクトとエージェントの共用)を参照してください。

同じサーバの `http://localhost:<WEB_CHAT_PORT>/workspace` は、設定済み `WORKSPACE_PATH` のbrowser/editor。ディレクトリを辿り、1 MiB以内のMarkdown・テキスト・JSON/JSONL/YAML/TOML、C/C++・Rust・Go、Astro・Vue・Svelte・Sass系を含む主要コード形式、ログ・diff・patch・TSV・CFGを開いて編集できる。Markdownプレビュー内の相対ファイルリンクは文書のあるフォルダを基準に開き、選択中のワークスペースを引き継ぐ。Markdownは編集とプレビューを切り替え、`Ctrl/Cmd+S`でも保存できる。上部の「ワークスペース」で作業場所を選択する。「表示」メニューから名前・更新日時の昇順／降順に並び替え、Markdown frontmatterの`tags`で絞り込める。iPadなどの2列表示では、チャットと同じ上部の「☰」ボタンでファイル一覧を開閉できる。編集中の内容と一覧の幅は開閉しても維持される。ファイル一覧の幅をドラッグまたは矢印キーで変えられ、スマートフォンではファイル一覧とエディタを画面単位で切り替える。Web Chatの回答にあるテキストファイル参照はこの画面の`/workspace?path=...`へ開き、`:12`または`#L12`の行指定があれば編集表示で該当行を選択する。編集表示では行番号をデフォルトで表示する。ヘッダーの`行番号`でオン／オフを切り替えられ、設定は同じブラウザに保存される。行番号がオンの間は長い行を折り返さず横スクロールで表示し、オフでは折り返す。Markdown・HTMLのプレビューには行番号を付けない。ヘッダーの`rawで開く`から従来の生ファイル配信も利用できる。コードブロックとインラインコード内の`MEDIA:`は説明用テキストとして扱い、メディアへ変換しない。

「ファイル」画面では、スマートフォンでもワークスペース選択欄の右にルートの絶対パスと「コピー」を表示する。パスや開いているファイルの名前を押すと、絶対パスの全文を確認できる。横の「コピー」を押すと、省略表示のままでも絶対パス全体をコピーできる。

`WORKSPACE_BROWSER_EXCLUDE=logs,skills,hooks,tmp/web-uploads` で一覧から非表示にするフォルダを指定できる。workspace相対パスの完全一致で、`hooks` は直下だけが対象（`src/hooks` は表示される）。末尾の `/` は省略可能。未設定・空欄なら除外なし。設定で隠れたフォルダ数を一覧に表示する。直接リンクでの閲覧・編集は引き続き可能。変更は再起動後に全workspaceへ適用される。

Chat / Files / Schedules / Monitor / Extensions / Settingsは共通ナビゲーションを使う。デスクトップでは左レール、モバイルでは下部ナビゲーションになり、Monitor / Extensions / Settings / `表示`は`その他`から開く。端末設定・ライト・ダークの選択はブラウザに保存される。

- hidden path、`.git`、`.xangi`、`.workspace_rag`、依存物、build/coverage成果物は一覧・読込・保存で拒否する（リンク先にも適用）
- symlinkは「リンク」とリンク先を一覧表示する。実体がワークスペース内ならrootからの相対パス、外なら絶対パスを表示する。内部の表示可能なファイル・ディレクトリだけ開け、ファイルは保存もできる。外部リンクは一覧から開かず、読込・保存も拒否する。リンク切れ・リンクループ・利用不可のリンクは状態を表示し、開く操作を無効にする
- ファイル作成・削除・rename・Git操作は行わず、既存の表示可能ファイルだけを保存する
- 読込時のSHA-256を保存時に照合し、外部更新があればHTTP 409で停止する。保存は同じdirectory内の一時fileからatomic renameする
- Web UI自体には認証がない。`WEB_CHAT_HOST=0.0.0.0`でLAN公開すると、Workspace画面も同じ範囲から読み書き可能になる

Workspace API:

- `GET /api/workspace/entries?path=<relative-directory>` — 直下の安全なdirectory/file一覧
- `GET /api/workspace/file?path=<relative-file>` — `{path, content, version, size, mtimeMs}`
- `PUT /api/workspace/file` — `{path, content, version}`。競合時は409

同じサーバの `http://localhost:<WEB_CHAT_PORT>/monitor` はセッションの監視・状態切替ページ。Sessionを「作業中」「完了」の2列に自動分類し、All / Chat / Webで絞り込める。エラーと中断は作業中カードの状態ラベルと色付きドットで区別する。Sessionに進捗カードがあれば、一覧カードへ現在工程と完了工程数、詳細へ未着手・現在・完了の全工程と補足を文字ラベル付きで表示する。正式な構造化取得口から利用枠を取得できたproviderを、現在のSession有無にかかわらず「AI利用量」に表示し、Codexは共通枠だけを表示する。対象はCodex、GitHub Copilot、Antigravity、Claude Codeで、取得できない値は推定しない。アカウント枠は60秒ごと、Sessionのcontext使用量はturn完了時に更新する。providerカードは折り畳め、不要なproviderは非表示にしてブラウザへ保存できる。カードを選ぶとまず詳細を表示し、バックエンド・モデル・effortと最後に確定したcontext使用量を確認できる。状態、Discord / Slackの会話先、完了ターン数、更新時刻、イベント履歴は常時表示し、チャンネル・スレッド・セッション等の内部IDは折りたたみに格納する。詳細の「会話を開く」から`/chat/<appSessionId>`へ移動する。完了Sessionは直近24時間を表示し、履歴から再開または分岐できる。初回取得後は`GET /api/sessions/stream`のSSEでturn開始・進捗カード・完了・context更新を受け取るため、セッション一覧を定期ポーリングしない。Codexはapp-server、GitHub Copilotは公式SDK、Antigravityは公式statusline JSONを使用する。Claude CodeのcontextはCLIのresult event、アカウント枠はCLI標準のstream-json制御要求（`get_usage`）を使用する。TUI解析・statusline設定は不要で、モデル呼び出し（枠の消費）も発生しない。この応答形式はCLI側でExperimental扱いのため、形式変更時はClaude Code枠が表示されなくなることがある。APIキー・Bedrock・Vertex経由ではアカウント枠が存在しないため表示されない。

Codex CLI（`exec`）では、通常の会話で応答をまとめて受け取る場合も、ストリーミングで受け取る場合も、完了後に会話のコンテキスト使用量を取得します。取得できない場合、ChatとMonitorには前回の確認値が残ります。初回は未取得です。

同じサーバの `http://localhost:<WEB_CHAT_PORT>/schedules` は予定管理ページ。「予定を追加」または一覧の「編集」でフォームを開く。`GET /api/schedules`で全プラットフォームの予定とスケジューラ状態を取得し、`POST /api/schedules`でWeb / Discord / Slack / Telegram予定を作成する。Web予定は`projectId`を任意指定でき、実行時に新しいWeb会話を作る。`PATCH /api/schedules/:id`は予定内容または有効状態を変更し、`DELETE /api/schedules/:id`は予定を削除する。

補足: 「AI利用量」の各アカウント枠は、バーの塗りで実使用率を示す。Codexのように期間長を公式データから取得できる枠と、Claude Codeのように枠の定義から期間長が確定する枠では、破線マーカーと数値で期間内の経過時間から求めた「目安」も示す。Claude Codeで表示する対象は5時間枠・週次枠・モデル別週次枠のみで、追加クレジット等の金額情報は表示しない。AntigravityはGeminiモデルとサードパーティモデルごとに5時間枠・週次枠をまとめて表示する。公式statuslineが期間長を返さず、未使用枠のリセット時刻が動くことがあるため、目安は推定表示しない。Agyがセッションの推定`cost`を返す場合だけSession詳細に推定利用料を表示し、xangi側では金額や通貨を推定しない。

AntigravityをMonitorへ接続するには、Antigravity TUIで `/statusline "/path/to/xangi/bin/xangi-antigravity-statusline" --data-dir "/absolute/path/to/state"` を一度実行する。このhelperは公式statusline JSONを`DATA_DIR/antigravity-status.json`へ原子的に保存し、quotaを含まない更新では最後に取得できた公式quotaを保持する。非公開APIや画面解析は行わない。

### スケジューラ

| 変数                | 説明                       | デフォルト |
| ------------------- | -------------------------- | ---------- |
| `SCHEDULER_ENABLED` | スケジューラ有効化         | `true`     |
| `STARTUP_ENABLED`   | スタートアップタスク有効化 | `true`     |

`SCHEDULER_ENABLED=false` は実行・一覧・追加・変更・削除の入口を無効にしますが、`schedules.json` は削除しません。再び `true` にして再起動すると、保存済みの有効な予定を再開します。

### 外部イベントストリーム（pull 型 SSE）

応答ライフサイクル（`turn.started` / `message.delta` / `turn.complete` / `turn.aborted` / `agent.error`）を SSE で配信する。consumer は `GET /api/events/stream` に接続して購読する。Web UIが無効のxangiは `XANGI_EVENTS_SERVER_ENABLED=true` を明示すると、Web UIやWorkspace編集を公開せずheadless companion APIとして利用できる。詳細は [外部イベントストリーム](events.md) を参照。

| 変数                   | 説明                                                                                      | デフォルト |
| ---------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| `XANGI_EVENTS_ENABLED` | `false` で SSE 配信を完全無効化（接続要求は 503）                                         | `true`     |
| `XANGI_EVENTS_SERVER_ENABLED` | Web UI無効時もheadless companion API用HTTPサーバを起動 | `false` |
| `XANGI_INSTANCE_ID`    | 送信元インスタンスの識別子。未指定なら `xangi-<hostname>-<sha1(DATA_DIR)[:6]>` で自動採番 | `auto`     |

### Pet / Device からの入力 (`POST /api/*/inbox`)

`xangi-pet` や Even G2 などの consumer 側 UI からテキストを 1 行投げ込むための書き込み endpoint。`/api/pet/inbox` / `/api/device/inbox` / `/api/terminal/inbox` を提供する。受理されたら 202 が即返り、応答は既存の events SSE 経由で broadcast される。Web Chatの回答候補が有効なら、生成候補は `GET /api/sessions/:id` の `replySuggestions` から取得できる。詳細とリクエスト形式は [外部イベントストリーム#Pet / Device からの入力経路](events.md#pet--device-からの入力経路-post-apiinbox) を参照。

Avatarを含む外部クライアントからの送信でも、会話で選択したAgent（またはProjectの既定Agent）のAI・モデル・推論設定・Local LLMモード・指示・ワークスペースを送信のたびに解決します。Agentのchatモードではツールを無効にします。

| 変数                         | 説明                                                                                                                                                 | デフォルト |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `XANGI_PET_INBOX_ENABLED`    | `false` で書き込み経路を完全無効化（503 を返す）                                                                                                     | `true`     |
| `XANGI_PET_INBOX_TOKEN`      | 設定時は `Authorization: Bearer <token>` 必須。未設定時は loopback + LAN (RFC1918) + Tailscale (CGNAT 100.64/10) からのみ許可 (グローバル IP は 403) | (未設定)   |
| `XANGI_DEVICE_INBOX_ENABLED` | `false` で device/terminal 書き込み経路を無効化（503 を返す）                                                                                        | `true`     |
| `XANGI_DEVICE_INBOX_TOKEN`   | device/terminal 用 token。未設定時は `XANGI_PET_INBOX_TOKEN` に fallback                                                                             | (未設定)   |

### Even Terminal 互換 API

Even G2 の公式ターミナルモード（`@evenrealities/even-terminal` 互換）から xangi Web Chat サーバを直接 host として使うための API。`/api/prompt` / `/api/events` / `/api/messages` などを提供する。詳細は [外部イベントストリーム#Even Terminal 互換 API](events.md#even-terminal-互換-api) を参照。

Even 側の provider 選択は `claude` / `codex` ラベルとして受け取るだけで、実際の backend は xangi の `AGENT_BACKEND` が決める。Even Terminal 経由だけ別 backend / model / Local LLM mode にしたい場合は `XANGI_EVEN_TERMINAL_BACKEND` / `XANGI_EVEN_TERMINAL_MODEL` / `XANGI_EVEN_TERMINAL_LOCAL_LLM_MODE` を使う。`CHANNEL_OVERRIDES` の `web-chat:<appSessionId>` 個別設定がある場合は、個別設定が専用 default より優先される。

| 変数                                 | 説明                                                                                                           | デフォルト                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `XANGI_EVEN_TERMINAL_TOKEN`          | Even Terminal 互換 API 専用 token。未設定時は `XANGI_DEVICE_INBOX_TOKEN` → `XANGI_PET_INBOX_TOKEN` に fallback | (未設定)                        |
| `XANGI_EVEN_TERMINAL_BACKEND`        | Even Terminal 経由だけのbackend default（組み込み、またはリンク済み拡張のbackend ID）                          | `AGENT_BACKEND`                 |
| `XANGI_EVEN_TERMINAL_MODEL`          | Even Terminal 経由だけの model default                                                                         | `AGENT_MODEL` / backend側の既定 |
| `XANGI_EVEN_TERMINAL_LOCAL_LLM_MODE` | Even Terminal 経由だけの Local LLM mode default (`agent` / `chat`)                                             | `LOCAL_LLM_MODE` / `agent`      |

### Terminal / Device セッション (`xangi tool terminal_session`)

`xangi tool terminal_session` は Web Chat セッションを作成し、外部 device / terminal 側が使う inbox URL と thread filter 付き events URL を表示する。Even G2 向けには alias として `xangi tool g2_session` も使える。

```bash
xangi tool terminal_session --base-url http://127.0.0.1:18888 --title "Terminal Session"
xangi tool g2_session --base-url http://127.0.0.1:18888 --title "Even G2 Terminal"
```

### GitHub App認証（オプション）

GitHub App設定があれば、`gh` CLI実行時にインストールトークンを自動生成。PATや `gh auth login` が不要に。

| 変数                          | 説明               |
| ----------------------------- | ------------------ |
| `GITHUB_APP_ID`               | GitHub App ID      |
| `GITHUB_APP_INSTALLATION_ID`  | インストールID     |
| `GITHUB_APP_PRIVATE_KEY_PATH` | 秘密鍵ファイルパス |

設定しなければ従来の `gh` 認証（`gh auth login` / `GH_TOKEN`）をそのまま使用。

**Docker環境:** 秘密鍵は `/secrets/github-app.pem` に自動マウントされます。`.env` にはホスト側のパスを設定してください。

**`gh` / `git` ラッパー:** GitHub App 認証が有効な場合、xangi は `/tmp/xangi-gh-wrapper/gh` と `/tmp/xangi-gh-wrapper/git` を生成し、AI エージェントに渡す `PATH` の先頭へ固定します。さらに `BASH_ENV` でも同じ設定を再適用するため、非対話 shell が起動時に `PATH` を組み直しても通常の `gh` / `git` に戻りにくくなります。

`gh` ラッパーは実行ごとに `/github-token` から短寿命の installation token を取得し、`GH_TOKEN` として本物の `gh` に渡します。`git` ラッパーは既存の `gh auth git-credential` を bypass し、GitHub HTTPS の credential 要求時だけ `/github-token` から取得した installation token を `x-access-token` ユーザーとして返します。SSH remote は対象外です。

**実行時確認:**

```bash
curl -i "$XANGI_TOOL_SERVER/github-token"
```

- `200 OK`: GitHub App 認証が有効
- `404 {"error":"GitHub App is not configured"}`: 実装不足ではなく、起動中プロセスに `GITHUB_APP_*` が未設定または未反映。`.env` 設定後に xangi を再起動してください
- `500`: 秘密鍵、App ID、Installation ID、GitHub API 呼び出しのいずれかで失敗

**セキュリティ:**

- 秘密鍵は起動時にメモリに読み込まれ、AIエージェントからはファイルとして直接アクセスできません
- トークン生成はtool-serverのHTTPエンドポイント（`/github-token`）経由で行われ、AIエージェントが取得できるのは短寿命のインストールトークン（1時間有効）のみです
- トークン生成に失敗した場合、PATへのフォールバックは行わずエラーになります

### OpenCode（`AGENT_BACKEND=opencode` 時）

OpenCode backend は `opencode run --format json --agent build` を使用し、JSONイベントをxangiのストリーミング応答とtool履歴へ変換します。`SKIP_PERMISSIONS=true`（既定）では非対話実行用の`--auto`を渡します。信頼できないworkspaceでは`SKIP_PERMISSIONS=false`を指定してください。

`AGENT_MODEL` はOpenCodeの`provider/model`形式で`--model`へ渡します。チャンネルのeffortは選択モデルの`none|minimal|low|medium|high|xhigh|max`のうち実在する標準variantを`--variant`へ、provider sessionは`--session`へ渡すため、xangiの同一セッションで会話をresumeできます。custom providerでは、使用するeffort名と同じmodel variantをOpenCode設定に定義してください。OpenCodeが終了コード0と同時にJSONの`error`イベントを返す場合も、xangiは成功扱いにせずエラーを通知します。

workspaceの`AGENTS.md`と`.agents/skills`の読み込みはOpenCode自身へ委譲します。custom providerやOpenAI互換endpointを使う場合は、設定ファイルの絶対pathを`OPENCODE_CONFIG`に指定できます。`xangi setup`でOpenAI互換ローカルLLMを選ぶと、この設定ファイルと`low` / `medium` / `high` / `max` variantを自動生成します。

### Cursor CLI（`AGENT_BACKEND=cursor` 時）

Cursor CLI backend は `cursor-agent` コマンドを使用します。非対話実行は `cursor-agent -p ... --output-format json`、ストリーミングは `--output-format stream-json --stream-partial-output` です。

Cursor CLI の自動化認証が必要な場合は `CURSOR_API_KEY` を設定してください。この値は Cursor CLI 子プロセスにのみ渡されます。

Cursor CLI backend は、非対話実行で workspace trust 待ちにならないよう、デフォルトで `--trust` を渡します。信頼できない workspace で実行する場合は `CURSOR_TRUST_WORKSPACE=false` を明示してください。

Cursor CLI backend は、Codex / Claude Code の `SKIP_PERMISSIONS=true` 既定と同じく、非対話運用で permission 待ちにならないよう、デフォルトで `--force` も渡します。通常の対話運用や信頼できない workspace では `CURSOR_FORCE=false` を明示してください。

### Grok CLI（`AGENT_BACKEND=grok` 時）

Grok CLI backend は xAI の `grok` コマンドを使用します。非対話実行は `grok --no-auto-update -p ... --output-format json`、ストリーミングは `--output-format streaming-json` です。

認証はローカルの `grok login`、または `XAI_API_KEY` に依存します。`XAI_API_KEY` は Grok CLI 子プロセスにのみ渡されます。

`SKIP_PERMISSIONS=true` 既定時は、非対話運用で tool approval 待ちにならないよう `--always-approve` を渡します。個人用・信頼済み workspace 前提の設定です。

### Antigravity CLI（`AGENT_BACKEND=antigravity` 時）

Google AI StudioのAPIキーで利用するには、xangiの `.env` または「接続とAPIキー」／ `xangi settings` に `GEMINI_API_KEY` を設定し、xangiを再起動してください。有効な設定値がなければ、従来どおりAgyの認証設定を使います。画面から保存したキーを一時的に使わない場合は、実行環境または `.env` に `GEMINI_API_KEY=` を明示して再起動してください。キーを指定した場合は、通常応答・ストリーミング・モデル一覧取得で、Agyにセッション限定の `--settings '{"modelProvider":"gemini"}'` と環境変数を渡します。Agyの保存済み設定は変更せず、認証失敗時にアカウントログインへ切り替えません。この設定には `--settings` とAPIキー認証に対応したAgyが必要です。 [Agy公式認証ガイド](https://antigravity.google/docs/install#using-a-gemini-api-key)

セットアップと `xangi rescue` でも保存済みキーを読み込み、同じ認証指定を使います。CLIでも `.env` の値を優先し、明示した空欄で保存済みキーを無効にできます。

APIで使うモデルを指定する場合は、`.env` に `ANTIGRAVITY_API_MODEL=gemini-3.5-flash-lite` のようにGemini APIのモデルIDを設定します。キーが有効な場合だけ、そのモデルをAgyへセッション限定で登録し、通常応答・ストリーミング・setup／rescueの既定として明示指定します。会話で選択したモデルがある場合はそちらを優先します。Agyの共有設定ファイルや起動アダプターは不要です。未指定時は従来のAgyモデル選択を維持します。Agy 1.6.2以降、Gemini APIキー利用時の既定モデルは推奨順位が最上位のGeminiモデルです。推奨モデルの変更による動作や料金の変化を避けたい場合は、利用できるモデルIDを明示してください。

モデル一覧にも指定モデルを含め、Discordでは既定モデルを25件の候補上限より先に表示します。他のモデルも名前の一部を入力して絞り込めます。無料キーで全モデルが使えるわけではありません。モデル別の[料金](https://aistudio.google.com/docs/pricing)とプロジェクトの利用上限を確認してください。無料枠が0のモデルは、キーを登録しても利用できません。

シェルから継承した `GEMINI_API_KEY` も対象です。キーが有効なとき、または既定バックエンドがAntigravityのときは、起動ログにAgyの認証方式を表示します。保存済みのキーを空欄の環境設定で無効にしている場合は、「接続とAPIキー」にその状態を表示します。

APIキーの利用枠・課金はGemini APIプロジェクトに紐づきます。キー設定時はMonitorでAgyの個人契約枠を取得せず、statuslineの個人契約枠も表示しません。キーを外せば従来の表示方法に戻ります。認証方式を切り替えた場合など、Agyが以前の会話を見つけられず、依頼の処理を始めていないと確認できた場合に限り、xangiは会話履歴を引き継がずに同じ依頼を1回だけ再実行し、回答にその旨を表示します。その他の理由で再開できない場合は、新規会話を開始してください。xangiで技術的に選べる認証方式がすべての契約で利用できるわけではありません。[公式FAQ](https://antigravity.google/docs/faq)と利用規約を確認してください。

Agy 1.5.7以降は、実行モードが未保存の場合、対応アカウントではヘッドレス実行もAutoで始まります。従来のDefaultを維持するには、`ANTIGRAVITY_MODE`を未指定にし、xangiと同じOSユーザーでAgyの `/config` → Agent Mode → Default を選びます（`agentMode: ""` が保存されます）。更新後は無人実行の代表タスクで権限の挙動を確認してください。`SKIP_PERMISSIONS=true`でも、保護対象コマンドや管理者ポリシーによる承認要件がなくなるわけではありません。

`/models antigravity` で「モデルIDで指定」と表示された場合は、一覧にあるモデルIDを選び、effortは未指定にしてください。Agy 1.6.0で確認した例は Gemini 4 Neon（`gemini-4-neon-xhigh`）と Hydrogen（`gemini-4-hydrogen-xhigh`）です。Low・Medium・Highも、対応するモデルID（例：`gemini-4-neon-high`）を選び、effortを未指定にすれば、その強度で実行できます。`agy --help` にある `none` / `xhigh` / `max` が全モデルで使えるとは限らないため、xangiのAntigravity向け独立effort設定は `low` / `medium` / `high` に限定しています。

[Agy 1.6.4](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.6.4)では、非対話セッションを `/resume` と `agy agentview` に表示するかを「Show Headless Sessions」（`showHeadlessSessions`、既定はオン）で選べます。オフでもID指定で再開できます。1.6.4以降に開始した非対話セッションは、対話CLIまたはACPでメッセージを送るまで、会話検索・ACPの `session/list`・Remote Controlの一覧と通知には出ません。xangiはID指定で再開するため設定変更は不要です。

1.6.0の共有サーバー（`--server`）はローカルの対話セッション専用で、`-p` との併用は拒否されます。xangiのためにサーバーを起動したり、共有設定を変更したりする必要はありません。macOS / Linuxでは次の任意テストで、明示指定の拒否と、共有設定 `off` / `attach` / `auto-start` でのJSON・stream-json出力後のサーバー状態を確認できます。一時HOMEとダミーキーで組み込みの `/config` を使い、モデルには依頼しません。

以下のテストには **Agy 1.6.0以降** が必要です。

```sh
XANGI_TEST_AGY_SHARED_SERVER="$(command -v agy)" npx vitest run tests/antigravity-shared-server.test.ts
```

タイムアウトの共通エラー通知は短文とし、途中回答を含めません。Discordの通常応答は途中回答を明示的に添え、2,000文字を超える場合は「…（以下省略）」を表示します。Telegramの通常応答は途中回答を分割して送ります。スケジュールやその他のコマンドの共通エラー通知は短文のみです。途中回答とJSONの生出力はErrorの通常のログ出力・JSON化には含めません。stderrの未知の `AGY_ERROR.reason` は診断用に保持するだけで、終了理由や再試行禁止とはみなしません。

Agy 1.5.0以降のprint timeoutは終了コード3の失敗として扱い、自動再試行しません。JSON / stream-jsonの `finished_reason: print_timeout` を通常エラーと区別し、返された途中回答と未完了の通知を一緒に表示します。最終本文が空のstreamでは受信済みの差分を残します。`AGY_ERROR` の `reason` と検証済み診断情報（終了タスク名が本文に含まれる場合はその情報も）を保持します。途中回答はチャット側の表示上限に従います。失敗した会話IDは診断用に保持しますが、新しいチャンネルの会話として自動登録・再開しません。

1.5.0はtimeout未指定時の隠れた30分制限を撤廃しましたが、xangiは引き続き明示的な `--print-timeout` と自身の実行期限を使います。旧版の終了コード0・`SUCCESS`＋途中回答は互換性のため従来の未完了通知付き回答として返します。

既定のprint timeoutの余裕は起動・終了処理のためのもので、途中回答の取得を保証するものではありません。MCP初期化などが余裕時間を超える環境では、`ANTIGRAVITY_PRINT_TIMEOUT`をさらに短く調整してください。明示した値はそのまま使用します。

Agy 1.1.28はprint timeout時に途中回答を返し、終了コード0・`SUCCESS`になる場合があります。xangiはstderrの `[agy] print timeout after ... with turn in progress; returning partial output` を終了時に確認し、本文と会話IDを保持して「時間上限に達したため未完了」と通知します。空本文でも通知を返します。非ゼロ終了、通常のエラー、最終resultの欠落は従来どおりエラーです。途中回答を受け取った場合は同じ会話で続きを依頼してください。自動再送はしません。

1.1.28からURL取得も既定では承認が必要です。無人実行で拒否された場合は未実行操作の通知を確認し、Agyの対話モードの権限設定・承認画面で必要なURLへのアクセスを許可してから再依頼してください。すべての権限を省略する設定へ自動変更はしません。設定後は同じ実行ユーザー・作業ディレクトリで目的のURLだけを読む依頼を試し、拒否されないことを確認してください。

1.1.28は一時的なAPIエラーを以前より長く再試行します。時間不足が続く場合はxangiの `TIMEOUT_MS` とAgyの `ANTIGRAVITY_PRINT_TIMEOUT` の両方を確認してください。後者が未指定なら、xangiの期限から30秒（短い処理では全体の10%）を差し引きます。xangi側の期限が先に到達するとプロセスが終了されるため、Agyの途中回答通知を必ず受け取りたい場合はAgy側を短めに設定し、終了処理の余裕を設けてください（例: `TIMEOUT_MS=1800000`、`ANTIGRAVITY_PRINT_TIMEOUT=1740s`）。余裕時間は環境に合わせて調整します。

Agy 1.1.27以降のJSON / stream-json最終結果に`denied_actions`がある場合、回答本文に権限不足で未実行となった操作の通知を追加します。`SUCCESS`でも本文が空なら、この通知を回答として返します。通知のためにタスクを再実行したり、権限を自動変更したりはしません。旧版でこのフィールドがない場合は従来どおりです。

個人ログインの場合、Agy 1.5.28以降では `agy login --status` で認証状態を確認できます。Raspberry PiなどにSSHで接続している場合は、接続先で `agy login --no-browser` を実行し、表示されたURLを手元のブラウザーで開き、認証コードを接続先の端末に入力します。xangiの認証状態の確認も `agy login --status` を優先し、旧版がコマンドまたはオプションを拒否した場合のみ `agy models` を使います。APIキー設定時は個人ログインを確認しません。

ChatとMonitorの会話別コンテキスト表示では、statuslineの `current_usage` の入力・出力・キャッシュ分を合計し、モデル容量に対する割合を表示します。`Agy 50%` などの値はAgyが報告した使用率です。1.5.30以降は自動圧縮の上限が基準となるため、モデル容量に対する割合とは異なる場合があります。使用率しかないときはトークン数を逆算しません。個人ログインのAgy 1.5.31以降（1.x）では、通常会話の完了時に新しい計測値がなければ、バックグラウンドでACPの `/usage` から会話の使用量を取得します。履歴の再生やモデル呼び出しは行いません。未対応の場合や取得失敗時は既存の表示を維持します。APIキー利用時やシークレット会話ではこの補完を行いません。
使用率だけを別のxangiに送る場合、旧版のMonitorではその会話のコンテキスト使用量が「未取得」と表示されます。

Chatのバーは先頭の割合と同じ基準です。トークン数がある場合はモデル容量に対する割合、ない場合は[Agyの報告値](https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.30)を示します。

statuslineの`conversation_title`は、`conversation_id`が一致する最新のAntigravityセッションへ補助情報として保存し、Monitor詳細の「AI側の会話名」に表示します。xangiのタイトルは上書きしません。反映は利用量取得時に行い、既存のstatusline設定をそのまま使用できます。実行モデルの記録がないときは、statuslineの `model.display_name` と `model.id` を「Agyの報告モデル」として補足します。1.6.4以降はIDと表示名が異なる場合があります。Autoで実際に使われたモデルを保証するものではなく、実行履歴は上書きしません。

Monitorは、Agy 1.5.22以降の `agy usage --output-format json` で会話を開始せずに利用量を取得します。旧版が `usage` サブコマンドを未対応として拒否した場合だけ、`agy --print /usage --output-format json` を使います。取得できなければstatuslineの保存値へフォールバックします。いずれも表示名ではなく枠IDで「Gemini共通枠」「Gemini 4 Argon」「Claude・GPT共通枠」を識別します。Agy 1.4.0の実出力で確認したArgonの `gemini-argon-wtu-weekly` は「専用枠」として週次使用率とリセット日時を表示し、5時間枠は補いません。公式説明ではProのArgonは別枠、Ultraでは大きなGemini枠に含まれます。プラン名から枠を推定せず、公式データに返った枠だけを表示します。未知の枠も消さずに残します。

1.1.27で追加された一時的なモデル相談`/model <name> <prompt>`は、対話CLI向けです。1.1.27の実機では`agy -p '/model <name> <prompt>' --output-format json`が`/model takes no arguments`（終了コード2）となるため、xangiのヘッドレス経路では未対応です。`--disable-slash-commands`の既定動作は維持します。

Antigravity CLI backend は Google Antigravity CLI の `agy` コマンドを使用します。インストールは `curl -fsSL https://antigravity.google/cli/install.sh | bash`、認証は `agy` の初回起動フローに従います。

非対話実行は `agy --print-timeout <timeout> --output-format json -p ...` です。構造化出力はAgy CLI 1.1.8で正式化され、xangiは1.1.12の実出力でも検証しています。最終JSONの `status`、`response`、`conversation_id` を利用し、`conversation_id` を provider session として返します。`ANTIGRAVITY_PRINT_TIMEOUT` で Agy 自身の print mode タイムアウトを設定できます。未指定時は xangi の実行タイムアウトから最大30秒（全体の10%を上限）を差し引いた値（通常 `1770s`）を使用します。`AGENT_MODEL` が設定されていれば `--model`、provider session があれば `--conversation` を渡します。作業ディレクトリが設定されている場合は、子プロセスの cwd と同じ場所を `--add-dir .` で明示します。

ストリーミングでは `--output-format stream-json` を使用します。`step_update.text_delta` を逐次表示し、`init` / `result` の `conversation_id` を provider session として保持します。tool の `ACTIVE` は進捗として通知します。tool 単体の `ERROR` は agent が回復できるため即座に会話全体を失敗させず、最終 `result` を待ちます。`tool_info.output` と `subagent_info` は互換性のため受理しますが、大容量または機密情報を含み得るtool出力をチャットへそのまま転送せず、子agentのconversation IDで親sessionを上書きしません。

Agy CLI 1.1.2から1.1.7までの先行実装も従来どおり互換対象です。1.1.2が`stream-json`指定を無視してプレーンテキストを返した場合、その出力を最終応答として採用し、プロンプトを再実行しません。`--output-format`を明確に未対応と報告するさらに古いAgyは、旧プレーン出力モードへ一度だけフォールバックします。判定結果はrunner内でキャッシュします。timeout、認証、quota、無効なmodelなど通常の実行エラーでは再実行しません。

Agy CLI 1.1.9以降はprint modeでもslash command・skillを展開します。xangiは各platformのcommand処理を正本にするため、`agy --help`を確認し、対応版には`--disable-slash-commands`を渡します。対応・未対応を確認できた結果はrunner内で保持します。help確認は5秒で打ち切り、timeout・起動失敗・異常終了時はフラグなしで今回の実行を続け、次回リクエストで再確認します。probe中にユーザーがStopした場合は今回の実行自体を中止し、実プロンプトを開始しません。実プロンプトをcapability確認のために再送することはありません。Agy側へ展開を委ねる場合は`ANTIGRAVITY_DISABLE_SLASH_COMMANDS=false`を設定します。

help確認が5秒でtimeoutした場合はSIGTERMを送り、さらに1秒後にSIGKILLへ昇格します。親プロセスがタイムアウト前に終了し、子孫だけがパイプを保持している場合も、終了済みとして扱います。親プロセスの終了を確認できれば、子孫がstdout/stderrを保持していても読み取りを破棄して確認を終了します。SIGKILL後も1秒以内に終了を確認できなければ、重複起動を避けるため再確認・実プロンプトとも開始せずエラーにします。

headless実行はMCP初期化完了後に`init`イベントを返します。`Streaming`ログの後、`init`前で長く待つ場合はAgyログとMCP serverの起動状態を確認してください。

`ANTIGRAVITY_MODE=accept-edits|auto|plan` でAgyの実行モードを明示できます。未指定時はAgyの設定を引き継ぎます。設定はバックエンドによらず起動時に検証・正規化し、不正値は警告して未指定扱いにします。`XANGI_CONFIG_STRICT=true` なら起動時にエラーにします。既存のhelp確認で `--mode` の対応も調べ、一時的な失敗では同じリクエスト内でhelpだけを1回再確認します。各確認は5秒で打ち切り、終了しないhelpプロセスは停止してから再試行します。未対応が確定した場合、2回とも確認に失敗した場合、Stopされた場合は実プロンプトを開始しません。実プロンプトを再送することはありません。Agy 1.3.2以降の `--dangerously-skip-permissions` はツールの承認だけを省略し、計画を自動承認しません。無人実行で計画レビューを避けたい場合は `ANTIGRAVITY_MODE=accept-edits` を選びます。`auto` は追加承認が必要な場合があり、`plan` はArtifact Review設定に従います。`auto` のツール審査を利用する場合は `SKIP_PERMISSIONS=false` も設定してください。`true` では承認省略フラグを渡しますが、Agy 1.5.2以降の保護対象や管理者ポリシーの制約は残ります。

Agy 1.4.3では、空のartifact情報によって通常ファイルの書き込み・編集が拒否される問題と、空ファイル作成の失敗が修正されています。旧版との互換性と他のartifact-pathエラーへの備えとして、xangiのworkspace書き込みガイダンスと一度だけのリカバリは維持します。

インストール・認証済みのAgyでworkspace書き込みを実機検証する場合は、リポジトリ直下で次を実行します。通常のテストでは実行されません。テスト開始前にランナーと同じ実行ファイルの`--version`を確認し、1.4.3未満・確認失敗・未確認のバージョン表記では、AIを呼び出さず理由を表示して失敗します。この検証はAI利用枠を消費し、Agy側に会話が保存される場合があります。既存のAgy認証・プラグイン・MCP設定を利用するため、信頼できるテスト環境で実行してください。`accept-edits`とツール承認の省略を使い、一時ディレクトリ内で新規作成・編集・空ファイル作成をJSON／stream-jsonの2回で確認し、xangiの書き込みリカバリが発動していないことも確認します。削除するのはテスト用一時ディレクトリだけで、Agy側の会話履歴・ログなどは削除しません。`DATA_DIR`は継承値を使うstatusline helperの保存先を一時領域に向けますが、保存先が明示指定されたhelperやimport済みのxangiモジュールを隔離するものではありません。プラグインやMCPを無効化するサンドボックスでもありません。

```bash
agy --version
XANGI_TEST_AGY_LIVE=true npx vitest run tests/antigravity-workspace.integration.test.ts
```

1.4.3実機の`agy --version`標準出力は`1.4.3`と末尾改行のみで、この出力をfixtureとして検証しています。実機テストは正式リリース版を対象とし、`1.5.0-beta`など新しい系列も含め、プレリリース版は意図的に受け付けません。

Agy が成功終了しても stdout が空の場合、stderr に出力された timeout・quota・認証などの詳細をエラーとして表示します。

Agy 1.6.6以降の非対話実行で認証が必要と明示された場合、ログイン方式では実行ユーザーで `agy login` を実行し、APIキー方式では `GEMINI_API_KEY` を確認してください。認証のタイムアウトだけでは未認証と判断しません。Agy 1.6.7の安全フィルターによる応答拒否は日本語で通知し、自動再送しません。

Agy 1.2.6以降は、stderrに構造化された `AGY_ERROR: { ... }` を出力して終了コード3で終了する場合があります。stdoutに利用可能なエラーがないときは、検証済みの `short_error` を表示し、`status`、`code_kind`、`error_code`、`retryable`、`error_id` をAntigravity専用の入れ子diagnostic metadataとして保持します。stdoutに有用なエラーがあればそちらを優先します。不正なmarkerと旧版のplain stderrは従来のfallbackを維持します。

スケジュール実行では `retryable: false` なら通信障害でも再試行しません。`true` または未指定の場合は従来の通信障害判定に従い、フラグだけで再送はしません。フラグの有無にかかわらず、ストリームでツール実行や回答本文を検出した後、workspace書き込みの復旧失敗時、タイムアウトや中断などの明示的な終了時は再送しません。Agy 1.6.4でプロキシへの接続が拒否された例では `finished_reason: "error"` が返るため、`retryable: true` でも再試行しません。

`SKIP_PERMISSIONS=true` 既定時は、非対話運用で permission 待ちにならないよう `--dangerously-skip-permissions` を渡します。個人用・信頼済み workspace 前提の設定です。

### GitHub Copilot CLI（`AGENT_BACKEND=github-copilot` 時）

GitHub公式の`copilot`コマンドを別途インストールし、対話画面の`/login`または`COPILOT_GITHUB_TOKEN`で認証します。xangiはCLI本体を同梱せず、`--output-format json --stream on`のJSONLを処理し、`result.sessionId`で会話を再開します。

`SKIP_PERMISSIONS=true`（既定）では、他のCLI backendと同じ非対話agent運用にするため`--yolo`を渡し、全tool・path・URLを許可します。個人用・信頼済みworkspaceだけで使用してください。`SKIP_PERMISSIONS=false`では`COPILOT_PERMISSION_MODE`が有効になり、既定の`read-only`は`view` / `glob` / `grep`だけ、`workspace-write`はさらに`edit` / `create`だけをモデルへ公開します。どちらの制限モードもshell、URL、MCP toolは公開せず、system temp directoryも禁止します。`COPILOT_MAX_AI_CREDITS`を設定するとsession単位のsoft limitをCLIへ渡します（最小30、未設定時は渡しません）。

### Local LLM（`AGENT_BACKEND=local-llm` 時）

| 変数                                    | 説明                                                                         | デフォルト                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `LOCAL_LLM_BASE_URL`                    | LLMサーバーURL                                                               | `http://localhost:11434`                                         |
| `LOCAL_LLM_MODE`                        | プリセット（`agent` / `chat`）                                               | `agent`                                                          |
| `LOCAL_LLM_TOOLS`                       | ツール実行                                                                   | `true`                                                           |
| `LOCAL_LLM_SKILLS`                      | スキル一覧注入                                                               | `true`                                                           |
| `LOCAL_LLM_XANGI_COMMANDS`              | XANGI_COMMANDS注入                                                           | `true`                                                           |
| `LOCAL_LLM_MODEL`                       | 使用するモデル名                                                             | -                                                                |
| `LOCAL_LLM_API_KEY`                     | APIキー（vLLM等で必要な場合）                                                | -                                                                |
| `LOCAL_LLM_THINKING`                    | Thinkingモデルの推論を有効にするか                                           | `false`                                                           |
| `LOCAL_LLM_REASONING_EFFORT`            | OpenAI互換APIへ送る既定`reasoning_effort`（チャンネル設定が優先）             | 未指定（provider既定）                                           |
| `LOCAL_LLM_MAX_TOKENS`                  | 最大トークン数（API 呼び出しの max_tokens）                                  | `8192`                                                           |
| `LOCAL_LLM_AGENT_STEPS`                 | 1ターンのagentic iteration上限。未指定/`0`ならモデル終了またはtimeoutまで継続 | 無制限                                                           |
| `LOCAL_LLM_NUM_CTX`                     | コンテキストウィンドウサイズ（Ollama用、context budget 逆算の基準）          | モデルのデフォルト                                               |
| `LOCAL_LLM_TEMPERATURE`                 | サンプリング温度（0 で決定的、agent モードの format drift を抑える時に有効） | モデルのデフォルト                                               |
| `LOCAL_LLM_CONTEXT_MAX_CHARS`           | 履歴の最大文字数（明示優先、未指定なら `LOCAL_LLM_NUM_CTX` から逆算）        | 自動計算                                                         |
| `LOCAL_LLM_SYSTEM_PROMPT_BUDGET_TOKENS` | system prompt が占める想定トークン数（逆算用）                               | `8000`                                                           |
| `LOCAL_LLM_OUTPUT_BUDGET_TOKENS`        | 1 リクエストの最大出力トークン（逆算用）                                     | `4096`                                                           |
| `LOCAL_LLM_SAFETY_MARGIN_TOKENS`        | 安全マージン（逆算用）                                                       | `1000`                                                           |
| `LOCAL_LLM_CONTEXT_KEEP_LAST`           | message/文字数上限で要約する際の保持件数の目安（token予算優先）                                       | `10`                                                             |
| `LOCAL_LLM_TOOL_RESULT_MAX_CHARS`       | 追加時に切り詰めるtool結果の最大文字数                                       | `4000`                                                           |
| `LOCAL_LLM_MAX_SESSION_MESSAGES`        | token推定以外のcompaction発火メッセージ数                                    | `50`                                                             |
| `LOCAL_LLM_COMPACTION_THRESHOLD_RATIO`  | `LOCAL_LLM_NUM_CTX`に対するbatch compaction発火比率                           | `0.30`                                                           |
| `LOCAL_LLM_COMPACTION_KEEP_TOKENS`      | 直近履歴のtoken予算（発火token数の半分以下、最新turnは分断しない）                                    | `NUM_CTX`の10%（2000〜12000）                                   |
| `LOCAL_LLM_COMPACTION_COOLDOWN_MS`      | 要約・checkpoint保存失敗後の再試行待ち時間                                   | `60000`                                                          |
| `LOCAL_LLM_IMAGE_ESTIMATE_TOKENS`       | compaction判定で使う画像1枚あたりのtoken概算                                  | `2048`                                                           |
| `LOCAL_LLM_TOOL_SEARCH_ENABLED`         | tool 遅延ロード機能（`tool_search`）を有効化                                 | `true`                                                           |
| `LOCAL_LLM_TOOL_SEARCH_LIMIT`           | `tool_search` が 1 回で返す最大ツール数                                      | `8`                                                              |
| `LOCAL_LLM_ALWAYS_LOADED_TOOLS`         | 常駐 tool 名（カンマ区切り）。ここに無い tool は deferred 扱い               | `read,write,edit,exec,glob,grep,send_file,web_fetch,tool_search` |
| `LOCAL_LLM_LOOP_SIMILAR` | 類似ループ判定（`on` / `off`）。完全一致3連続の判定は常に有効 | `on` |
| `LOCAL_LLM_LOOP_SIMILAR_THRESHOLD` | 類似度の閾値（0より大きく1以下） | `0.85` |
| `LOCAL_LLM_LOOP_SIMILAR_MATCH_COUNT` | 遮断までの過去の類似一致数（今回を含まない正の整数） | `2` |
| `LOCAL_LLM_LOOP_WINDOW` | 類似判定だけの履歴件数（一致数以上、最大1024） | `8` |
| `EXEC_TIMEOUT_MS`                       | execツールのタイムアウト（ミリ秒）                                           | `120000`                                                         |
| `WEB_FETCH_TIMEOUT_MS`                  | web_fetchツールのタイムアウト（ミリ秒）                                      | `15000`                                                          |
| `LOCAL_LLM_READ_MAX_BYTES`              | readツールのファイルサイズ上限（バイト）                                     | `524288`（512KB）                                                |
| `LOCAL_LLM_READ_JSON_MAX_BYTES`         | readツールでJSONを読むときの上限（バイト）                                   | `5120`（5KB）                                                    |
| `LOCAL_LLM_WRITE_MAX_BYTES`             | writeツールのコンテンツサイズ上限（バイト）                                  | `524288`（512KB）                                                |

ループ判定の設定はrunner作成時に読み込みます。数値が不正、または履歴件数が一致数未満なら、数値3項目をまとめて既定値へ戻します（`off`の指定は維持）。空値は各項目の既定値を使い、`LOCAL_LLM_LOOP_SIMILAR`は`off`以外なら有効です。同じtool内で比較し、`read`はworkspaceを基準に解決した対象パスの一致だけを数えます。存在するファイルのsymlinkも同じ対象として扱い、パスの数字・大文字小文字を一律に潰しません。異なるファイルの連続readは通ります。`exec`はコマンド全体の類似判定を維持するため、別ファイルへのコマンドが誤検知される場合は`LOCAL_LLM_LOOP_SIMILAR=off`で回避できます。完全一致3連続の保護とwrite/edit成功後の履歴リセットは維持されます。

ローカルのOpenAI互換サーバ（vLLM/SGLang）のハイブリッドQwen3モデルには、`LOCAL_LLM_THINKING`を`chat_template_kwargs.enable_thinking`として送ります。ストリーミング・非ストリーミング共通です。明示した`reasoning_effort`が優先され、`none`なら思考OFF、それ以外ならONになります。チャンネル・呼び出し単位のeffortは環境変数の既定値より優先します。モデル名が`qwen3`で始まる場合（名前空間付きも可）が対象で、`thinking`を含む名前は除外します。任意の別名ではサーバ側の設定が必要です。OpenRouter・Ollama・他モデル系統の挙動は変更しません。思考と回答は同じ出力トークン枠を使うため、ONにする場合は十分な枠で動作を検証してください。


### Slack

| 変数 | 説明 |
| ---------------------------------- | ---------------------------------------------------------------------------------- | ------- |
| `SLACK_BOT_TOKEN` | Slack Bot Token（xoxb-...） |
| `SLACK_USER_TOKEN` | 本人名義の `--as user` 操作用User OAuthアクセストークン（任意） |
| `SLACK_APP_TOKEN` | Slack App Token（xapp-...） |
| `SLACK_ALLOWED_USER` | 許可ユーザーID |
| `SLACK_AUTO_REPLY_CHANNELS` | メンションなしで応答するチャンネルID |
| `SLACK_REPLY_IN_THREAD` | スレッド返信するか（デフォルト: `true`） |
| `SLACK_REPLY_IN_CHANNELS` | スレッド返信が有効な場合でも、チャンネル直下に返信するチャンネルID（カンマ区切り） |
| `SLACK_COMPLETION_NOTIFY_AFTER_MS` | スレッド返信しないSlackターンで完了通知を出す最短経過時間（ms） | `10000` |
| `SLACK_REPLY_SUGGESTIONS` | 本人だけに候補を展開する `返信候補` ボタンを表示 | `false` |
| `SLACK_REPLY_SUGGESTIONS_COUNT` | 返信候補数（1〜5） | `3` |

## 複数インスタンスの運用

Gitなしmanaged版は、現在1つのOS userにつき1 instanceです。同じuserでinstallerを再実行すると既存instanceの更新・再設定になり、2個目は作りません。別のPCまたは別OS userならhome directory、config、state、workspace、serviceが分離されるため、それぞれ通常のinstall commandを実行できます。同一OS user内のnamed managed instanceは未対応です。

以下はGitのsource checkout、PM2、Dockerを使う開発者向けの複数instance運用です。Gitなしmanaged版へそのまま適用しないでください。

開発用と本番用など、**1台のマシンで xangi を複数同時に動かす**場合は、必ず `DATA_DIR` をインスタンスごとに分けること。デフォルトは `${WORKSPACE_PATH}/.xangi/` で、ここを共有すると `sessions.json` を取り合って書き潰し合い、新しく作ったセッションがもう一方の古い in-memory state で消去される事故が起きる（特に長時間プロセスがメモリ上の古いリストを保持しているとき）。

PM2 で複数起動する場合は、`XANGI_PROCESS_NAME` もインスタンスごとに一意にします。`DATA_DIR` は xangi 内部の状態領域、`XANGI_INSTANCE_ID` はイベントや inter-instance-chat 用の論理 ID、`XANGI_PROCESS_NAME` は PM2 / service 操作用の外側の名前です。通常は `XANGI_PROCESS_NAME` と `XANGI_INSTANCE_ID` を同じ値にしてかまいません。

### 推奨構成

```bash
# 本番
WORKSPACE_PATH=/home/user/ai-assistant-workspace
XANGI_INSTANCE_ID=xangi-prod
XANGI_PROCESS_NAME=xangi-prod
# DATA_DIR は省略 → /home/user/ai-assistant-workspace/.xangi/

# 開発（xangi-dev）
WORKSPACE_PATH=/home/user/ai-assistant-workspace
XANGI_INSTANCE_ID=xangi-dev
XANGI_PROCESS_NAME=xangi-dev
DATA_DIR=/home/user/xangi-dev/.xangi   # ← 明示的に分離
```

`WORKSPACE_PATH` 自体を共有しても OK（スキル・メモリは同じものを使いたい）。**`DATA_DIR` と `XANGI_PROCESS_NAME` を分離**すれば、状態ファイルと PM2 操作対象の衝突を避けられる。

### 起動時の排他制御

`DATA_DIR` は未作成なら起動時に作成され、その後 `proper-lockfile` で排他ロックされる。別の xangi プロセスが同じ `DATA_DIR` をすでに握っている場合や、権限不足などでロックを取得できない場合、sessions/settingsを保護するためxangiは起動を中止する。

```
Error: Another xangi process is using the same dataDir: /path/to/.xangi. Stop the other process or set a separate DATA_DIR.
```

このメッセージが出たら片方を停止するか、`DATA_DIR` を分離して再起動する。ロックを持たないまま外部接続やschedulerを開始することはない。

ロックは 30 秒ごとに mtime ハートビートで更新され、60 秒以上更新が止まれば stale 判定で次の起動時に強制取得される。crash や SIGKILL で残った lock はそのまま自動回収されるので手動削除は不要。

## 主なデータの保存先

以下の `DATA_DIR` は、未指定なら `<WORKSPACE_PATH>/.xangi` です。複数インスタンスでは、それぞれの `DATA_DIR` を読み替えてください。登録したワークスペースはAIの作業場所であり、会話履歴やエージェント設定の保存先ではありません。

| データ | 保存先 | 内容 |
| --- | --- | --- |
| ワークスペース登録 | `DATA_DIR/workspaces.json` | 名前・実際のフォルダのパス・既定のワークスペース・チャンネルとの対応 |
| プロジェクト・エージェント設定 | `DATA_DIR/project-catalog.json` | 共通指示、エージェントの基本指示・使用AI・ワークスペースID。両者を同じファイルに保存 |
| セッション一覧と関連付け | `DATA_DIR/sessions.json` | 会話ID、プラットフォーム、担当エージェント、プロジェクト、使用ワークスペースなど。会話本文は含まない |
| 会話本文 | `DATA_DIR/logs/sessions/<appSessionId>.jsonl` | 親・子とも各セッションの依頼、応答、エラー。子の会話も独立したWebセッションとして保存 |
| Local LLMの履歴圧縮 | `DATA_DIR/logs/session-compactions/<appSessionId>.jsonl` | 履歴を圧縮した場合の復元用チェックポイント。通常の会話画面には表示しない |
| 子エージェント・Agent Runの実行記録 | `DATA_DIR/agent-runs.json` | 実行ID、依頼、担当、状態、結果、`appSessionId`、実行したワークスペースなど |
| ツール実行の詳細ログ | `<実行したワークスペース>/logs/tool-trajectory/<appSessionId>.jsonl` | 有効化され、実際にログが生成された場合のツールイベント。会話本文とは別 |
| スケジュール・通知 | `DATA_DIR/schedules.json`、`DATA_DIR/trigger-receipts.json` | 予約定義とtriggerの配信記録 |
| Web・チャットの実行時設定 | `DATA_DIR/settings.json` | 返信候補やチャンネルごとの設定など |
| 拡張機能 | `DATA_DIR/extensions.json`、`DATA_DIR/extension-sources.json`、`DATA_DIR/extension-favorites.json` | 登録・取得元・左メニューのお気に入り |
| Antigravityの利用量 | `DATA_DIR/antigravity-status.json` | statusline連携を設定した場合の利用量スナップショット |
| 受信した添付ファイル | `DATA_DIR/media/attachments/` | 保存対象の添付ファイル。プラットフォームや保持期間の設定によって内容は異なる |

子への依頼を調べるときは、`agent-runs.json` の実行IDから `appSessionId` を確認し、同じIDの `logs/sessions/<appSessionId>.jsonl` を開きます。親と子の会話は別ファイルです。`agent-runs.json` の `trajectoryPath` は、詳細ログのファイルが実際に存在する場合だけ付きます。親の会話全体は子へ自動共有されません。

登録先ワークスペースの実ファイル（`AGENTS.md`、`skills/`、AIが作った成果物など）は、そのワークスペースのフォルダに残ります。拡張機能が独自に作る成果物や状態の保存先は各拡張の仕様を確認してください。起動設定や認証情報は上の一覧とは別で、source checkoutの `.env` またはmanaged版のconfig directoryで管理します。バックアップ時は稼働インスタンスの `DATA_DIR`、必要なワークスペース、起動設定をそれぞれ確認してください。

## セッションの保持期間

デフォルトでは**セッション履歴をすべて保持**する（`sessions.json` は 1 エントリ数百バイト程度のため、長期運用でも容量への影響は小さい）。

古いセッションを整理したい場合は `XANGI_SESSION_RETENTION_DAYS` に日数を設定すると、起動時に `updatedAt` 基準で剪定される。

```bash
XANGI_SESSION_RETENTION_DAYS=90    # 90日より古いセッションを起動時に剪定
XANGI_SESSION_RETENTION_DAYS=0     # 剪定しない（デフォルトと同じ）
```

なお、会話本文のトランスクリプト（`logs/sessions/`）とツール実行軌跡ログ（`logs/tool-trajectory/`、`TOOL_TRAJECTORY_LOG_RETENTION_DAYS` で別管理）は本設定の対象外。

## オプション

### AI CLIの許可確認

xangi は **デフォルトで AI の許可確認をスキップ**します（`SKIP_PERMISSIONS=true` 相当）。Discord/Slack/Web チャットからの呼び出しは非対話実行のため、許可プロンプトに答える人間がいないとタスクが待ち状態になるからです。

`SKIP_PERMISSIONS` は管理者が `.env` で設定します。チャット利用者が一時的に上書きする `!skip` と `/skip` はありません。

> **⚠️ セキュリティ注意:** 信頼できないワークスペースやマルチユーザー環境では `SKIP_PERMISSIONS=false` を明示し、利用するAI CLI自身のsandbox・permission設定を確認してください。

## トラブルシューティング

### 「Prompt is too long」エラー

**症状:** 特定のチャンネルで全てのメッセージに対して「❌ エラーが発生しました: Prompt is too long」と返される。

**原因:** セッションの会話履歴がClaude Code（Agent SDK）のコンテキスト上限を超えた。通常はAgent SDKが自動でコンテキストを圧縮するが、セッションが異常終了した場合など、状態が壊れて回復できなくなることがある。

**対処法:**

1. 該当チャンネルで `/new` コマンドを実行してセッションをリセットする
2. それでも解消しない場合は、xangiを再起動する（`./bin/xangi service restart`）

Remote workerはmacOSとLinux/WSL2で`xangi worker install --pair`・`restart`・`status`を利用できます。Linux/WSL2ではsystemd user managerが必要です。詳細は[remote workers](remote-workers.md)を参照してください。

### 実行モデルの確認と履歴

`runtime_settings backend --action status` と Web Chat の `/backend status` は、次の実行に使う設定と、その会話の直近の実行記録を分けて表示します。直近の実行には全バックエンド共通でeffort状態も表示します。providerが実効値を報告した場合はその値を、xangiが明示指定しただけの場合は未確認の設定値を、どちらも無い場合はバックエンド委任・実効値不明と表示します。設定名やエイリアスだけでは実際のモデルやeffortを確認したことにはなりません。

全バックエンドの実行ごとに、当時の指定モデルとeffort、確認できたモデル名とeffort、確認元、開始・更新時刻、完了・失敗状態を保存します。プロバイダーから取得できた値は「確認済み」、設定しか取得できなければ「設定値・実行未確認」、取得できなければ「不明」です。同じ実行中に複数モデルが報告された場合もすべて表示します。

Codexは対象turnのrollout、Grokはmain sessionの実行履歴、Antigravityはstreamで確認したeffort付きモデルIDから実効effortを取得します。Copilotの`auto`など、providerが実効値を返さない場合は推測せず不明と表示します。

Web Chat の会話内と Monitor の詳細にある「モデル実行履歴」で、turn ごとの記録を確認できます。過去の会話に記録がなければ「記録なし」と表示し、現在のデフォルト設定で過去のモデルを補完しません。導入前の実行を自動で復元する機能ではありません。

Codexの過去モデルに限り、元のrolloutが残っていれば `npx tsx scripts/recover-codex-model-history.ts --sessions /data/sessions.json --transcripts /data/logs/sessions --session APP_SESSION_ID` で復元候補をJSON表示できます（既定はdry-run、`--codex-home DIR`で保存先指定）。元のworkspace path、provider session、時刻が一致する証拠だけを採用します。適用する場合は対象xangiを停止してから `--apply-offline` を追加します。バックアップとatomic renameを使い `modelHistory` だけを更新し、会話の更新日時・タイトル・活動状態・トランスクリプトは変更しません。証拠のない実行は不明のままです。

通常の実行表示はモデル名と短いローカル日時（例: `2026/09/09 00:24`）に絞り、確認済み・完了の文言とchannel IDは省きます。設定値しか分からない場合の未確認注記は残ります。

Grokは実行したセッション・作業ディレクトリ・時間範囲に一致するネイティブのprimary turn記録からモデルを取得します。GitHub Copilotは応答メッセージのモデル情報も取得します。CursorのAuto実行で内部モデルが公開されない場合は、`Auto（自動選択・内部モデル不明）`と表示・保存します。過去の設定やキャッシュされたモデル候補を実モデルとして補完しません。

### 任意設定: インストール版のAntigravity利用量連携

同梱の `current/bin/xangi-antigravity-statusline` を使い、`--data-dir` には稼働中のxangiの実際の `DATA_DIR` を絶対pathで指定する。空白を含むpathは引用符で囲む。`current` 経由なら更新後も同じpathを使える。helperは同梱Nodeを優先する。既存のAntigravity statusline設定は確認してから変更する。設定後はAntigravityで利用枠データを受信するまでセッションを動かし、Monitorへの表示を確認する。この連携はxangiのMonitorにも利用量を表示したい人だけが行う任意設定。Antigravity自体の利用には不要で、未設定ならMonitorのカードは表示しない。Antigravity自身のstatuslineをONにするだけでは、この保存処理は実行されない。同梱helperは必要な人が個別にダウンロードせず設定できるように用意している。

## プロジェクトとエージェントの共用

チャットのサイドバーでプロジェクト名を選ぶと、その会話一覧を表示します。「すべての会話」で絞り込みを解除できます。プロジェクト見出しの「＋」で作成し、各行の「…」から直接設定画面を開き、名前・共通指示・担当を編集します。「プロジェクト」見出しを押すと一覧全体を開閉でき、閉じた状態は同じブラウザで再読み込み後も保持します。閉じても選択中のプロジェクトや会話の絞り込みは変わらず、「すべての会話」で解除できます。6件以上ある場合は「すべて表示」で一覧を展開できます。全体の設定はサイドバー下部の「全体設定」から開きます。

プロジェクトの上の「エージェント」は、見出しを押して一覧を開閉できます。開閉状態はブラウザに保存され、次に同じブラウザで開いたときも引き継がれます。担当を選ぶと、その担当の会話に絞り込めます。「＋ 新しい会話」で同じ担当と会話を始め、各行の歯車から個別設定を開けます。「アバター」の画像を選ぶとサイドバーとエージェント一覧に反映されます。画像が未設定の担当にはペットの静止画を表示し、素材がなければ名前の頭文字を出します。会話でのペット表示をオフにしても、一覧の静止画は表示します。「初期表示に戻す」でこの表示に戻せます。

設定の「会話にペットを表示」は担当ごとに保存し、既定はオンです。素材がある担当のペットは、Web UI で開いた会話のヘッダー中央に表示され、待機・考え中・応答中に合わせて動きます。OS の視差効果を減らす設定が有効な場合は静止表示になります。ペットが未登録なら担当設定の「作成を依頼」で、担当の Web 会話を開き、xangi に互換スプライトの作成を依頼できます。担当固有の素材はワークスペースの `assets/xangi-pets/<URLエンコードしたエージェントID>/pet.json` に置き、なければ xangi-pets と共通の `assets/xangi-pets/pet.json` を使います。

「すべての会話」の下の「会話の状態」で「すべて」（既定）・「未完了」・「完了」を選べます。プロジェクト・エージェント・検索・表示元の絞り込みと併用できます。再読み込みすると状態は「すべて」に戻ります。

PCではサイドバー右端をドラッグすると幅を変更でき、同じブラウザで再読み込み後も保持します。境界にフォーカスして左右キー（Shift併用で大きく変更）、Home／Endでも調整できます。ダブルクリックで標準幅に戻り、ドラッグ中のEscで変更を取り消します。画面を狭めても保存した幅は変わりません。モバイルでは従来どおり開閉して使います。

プロジェクトには会話をまとめ、共通指示に資料の説明やURLを書けます。新しい会話の担当にはAgentまたはTeamを選べます。会話を別のプロジェクトに移しても担当は変わりません。AI設定を個別に変更するには担当Agentを解除します。

詳しくは[プロジェクトとエージェントの共用](design.md#プロジェクトとエージェントの共用)を参照してください。

設定画面の「エージェント」で追加・編集・削除、名前・基本指示・使用モデルの確認ができます。プロジェクト画面の「エージェント設定」「ワークスペース設定」は、それぞれ設定画面の該当項目へ移動します。どの会話からでも同じエージェントを呼び出せます。

エージェントの削除に失敗した場合は、確認画面を閉じずに理由を表示します。Teamのリーダー・メンバーとして使用中の場合は、先にTeamの設定から外してください。確認画面ではキャンセルや再試行ができます。


### チャンネルの担当と設定の優先順位

全体設定の「エージェント」で、担当ごとにDiscordまたはSlackの作業チャンネルを1つ設定できます。「＋ 新しい会話」を選ぶと、指定した担当に作業チャンネルがある場合は入力欄に投稿先が表示され、最初の送信でスレッドが作られます。「担当指定なし」の場合は、Project内でも担当を付けずWeb内で会話を始めます。担当に作業チャンネルがない場合も、会話はWeb内で始まります。

WebとDiscord／Slackで同じ会話を続けられ、Webからの入力も作業チャンネルに表示されます。通常のメンション・自動応答設定が適用されます。Webから本文や添付を送れます（1回10件まで）。受付前の明確な入力エラーでは添付を保持し、受付後の通信切断では同じ受付IDを確認します。編集・削除の双方向同期には対応していません。

担当に専用Botを設定している場合は、そのBotでチャンネルを列挙し、スレッドを作成して返信します。専用Botの接続が無効・未接続・複数有効の場合は、設定を確認してください。Discordではチャンネルの閲覧、公開スレッド作成、スレッド内の送信権限が必要です。Slackではチャンネル候補を取得でき、Appがそのチャンネルに投稿できる必要があります。

「＋ 新しい会話」の隣の▾からシークレット会話を選べます。シークレットはWeb内だけで会話し、Projectの既定担当を引き継ぎません。「終了して破棄」で終了します。

チーム・子エージェントの会話は親と同じProjectに表示されます。一覧の「別ペインで開く」から親の会話と並べて確認できます。


Discord/Slackでは `/agent list`、`/agent status`、`/agent set <ID>`、`/agent reset` を使います。Discordのsetでは `id` オプションを選ぶと登録済みエージェントの候補が表示され、名前またはIDで絞り込めます。Webの設定画面でもプラットフォーム・チャンネル・担当を選択できます。Slackの `/agent` はSlack AppのSlash Commandsへの登録が必要です。

Agent指定時は、その担当のバックエンド・モデル・推論設定・ワークスペースをまとめて使用します。チャンネルの個別設定は保存したまま適用せず、解除すると元に戻ります。未指定値は全体既定または選択バックエンドの既定値を使用し、異なるバックエンドのモデル名は引き継ぎません。担当を指定したチャンネルでは、バックエンド・モデル・推論強度・Local LLMの動作モード・作業場所の変更をAgentに保存します。次の通常ターンでは新しい設定でセッションを開始し、前の通常会話の履歴を保持します。実行中のターン、シークレット会話、既存のProject会話と依頼スレッドの追加指示では従来のスナップショットを使用します。通知・自動応答・スレッドモードはチャンネル設定です。デフォルト担当のAIは全体設定、専用Discord Botでは、担当の作業チャンネルの `/backend set` からもAI設定を変更できます。

担当の設定・解除は処理中に拒否し、次の投稿から新しいセッションで開始します。投稿履歴・ファイルは削除しません。Discordのスレッドは親チャンネルの担当、Slackのスレッドは所属チャンネルの担当を使います。スレッド独自の担当設定はこの版では扱いません。Discord/Slackの担当の設定一式はセッション開始時に保存します。エージェント設定画面から直接編集した内容は、新しいセッションから適用します。予約実行にも担当の指示と作業場所を使用します。

`xangi agent delete <ID>` はWebと同じ削除ルールを使用します。チャンネルに設定中、未完了または実行中の会話から参照されている担当は削除できず、参照先を表示します。解除・会話完了後に削除しても会話本文と作業ファイルは残ります。

チャンネルの担当は `DATA_DIR/channel-agents.json` に保存します。Agentの管理はWeb Chatと同じcatalogを使用するため、Web ChatのHTTPサーバーが有効な構成で利用します。CLIからの設定確認は `xangi tool runtime_settings --name agent --action status --platform discord --channel CHANNEL_ID`、設定は `--action set --value AGENT_ID`、解除は `--action reset` です。実行中のAIから自身の担当を変更すると処理中として拒否されるため、Slash CommandかWeb設定画面を使用してください。

### 対話・CLIから設定を削除する

`xangi agent delete AGENT_ID`でエージェントを削除できます。ワークスペースとチームも以下で削除できます。まず一覧・詳細で対象を特定し、削除は対象IDで行うのが確実です。

```bash
xangi team list
xangi team show TEAM_ID
xangi team delete TEAM_ID
xangi agent list
xangi agent delete AGENT_ID
xangi workspace list
xangi workspace delete WORKSPACE_ID
```

Teamの削除は登録だけを消し、メンバーのAgent・Workspace・ファイルを保持します。Workspaceのdeleteは登録解除だけで、フォルダを削除しません。既定Workspace、Agent・会話・チャンネルで参照中のWorkspaceは解除できません。使用中のTeamやAgentも削除を拒否します。必要に応じて会話・担当設定を整理し、Team → Agent → Workspaceの順で不要な登録だけを外してください。参照を無理に消すためのフォルダ削除は不要です。

Teamは完全一致の名前も指定できますが、同名があればIDが必要です。WorkspaceはID指定です。子エージェントによる設定削除は禁止します。

### 対話からワークスペース・エージェント・チームを作成する

相談文のコマンドは、稼働サーバーが返す専用CLIの絶対パスを使います。PATH上に別バージョンのxangiがあっても切り替わりません。CLIを取得できなければ相談を開始せずエラーを表示します。

相談には一覧取得・作成コマンドと保存後の確認手順も渡します。作業場所を決める際は、候補と上位ディレクトリの指示ファイル（AGENTS.mdなど）やGitルートを確認します。登録だけで親の指示から隔離されるわけではなく、独立した用途では既存ワークスペース外の場所を提案します。親の指示を引き継ぐ場合は影響を説明して意図を確認します。これはAIへの手順案内で、登録APIによる一律拒否や隔離機能ではありません。

設定画面の各一覧で「AIと相談して作成」を押すと、拡張機能セットアップと同じ方式で新しい通常チャットへ移り、作成相談を自動送信します。AIと用途・名前・作業場所・構成を相談してから作成できます。「＋ 作成」は従来どおり手入力のフォームを開きます。

例えば「/absolute/path/to/docsを資料用として登録して。そこを使う執筆担当を作り、普段の担当と2名の資料チームにして」とAIへ依頼できます。AIは既存設定を確認し、名前・作業場所・メンバーなど不足する情報を対話で補います。登録した内容は設定画面にも表示されます。チームを作成しただけでは実行しません。

```bash
xangi workspace list
xangi workspace create --name 資料用 --path /absolute/path/to/docs
xangi workspace set-path WORKSPACE_ID --path /absolute/path/to/new-docs
xangi agent create --name 執筆担当 --workspace-id WORKSPACE_ID --prompt "出典を示す"
xangi agent update AGENT_ID --name "情報整理" --workspace-id WORKSPACE_ID
xangi agent list
xangi team create --name 資料チーム --members-json '[{"agentId":"AGENT_ID","role":"執筆"},{"agentId":"xangi:default","role":"確認"}]' --prompt "根拠を確認する"
xangi team show 資料チーム
```

IDは直前のコマンドの結果を使います。別のリーダーを指定する場合は `--leader-agent-id ID` を加えます。同じAgentをリーダーとメンバーの両方には指定できません。`--max-concurrency`（既定16）と `--serialize-workspaces true|false`（既定false）も画面と同じ設定です。コマンドはxangiが起動した会話内から実行し、稼働中の保存処理を使います。委譲された子Agentはこれらの設定を作成できません。途中の作成が失敗しても、先に保存した設定は残ります。取得済みIDを再利用して続けます。

`agent update AGENT_ID --name 名前 --workspace-id WORKSPACE_ID` で、指定した名前・ワークスペース割当だけを変更できます。どちらか一つだけでも指定できます。ID・指示・AI設定・Teamや拡張からのID参照は維持されます。既定のエージェントには `default` または `xangi:default` を指定します。子エージェントからの更新は拒否されます。変更先は `workspace list` にある登録済みIDを指定してください。新しい会話・依頼から変更先を使い、保存済みの会話は元のワークスペースを保持します。ファイルは移動しません。

`workspace set-path` は既定以外の登録パスを変更します。ID・Agentの参照・チャンネル割当は維持され、新しい会話から変更先を使います。保存済みの会話は元のパスを保持するため、変更先で作業するときは新しい会話を開始してください。移動先は登録時と同じ検査を通る既存ディレクトリが必要です。ファイルやGit worktreeの移動・修復は行いません。既定のパスは `WORKSPACE_PATH` で設定します。

ワークスペースの作成は既存フォルダの登録です。設定された登録可能範囲を守り、フォルダの新規作成・移動・削除は行いません。設定画面の3つの一覧は「＋ 作成」「編集」と、フォーム末尾の「キャンセル → 作成／保存」を共通化しています。ワークスペースの編集は表示名だけで、ID・パス・会話やAgentの参照は維持します。「登録解除」はファイルを残し、既定や使用中の登録は保護します。ワークスペースの登録解除・チーム削除に失敗した場合も、エージェント削除と同様に確認画面内に理由を表示し、キャンセルや再試行ができます。Agentの作業チャンネルの変更は、フォーム保存とは別に即時保存されます。

### エージェントへの依頼

親エージェントは、作業用ディレクトリを用意した後、CLIから担当を登録できます。編集の競合が予想される開発作業では、必要に応じて専用の `git worktree` とブランチを用意します。リポ内の `AGENTS.md` と必要なスキルは、担当の作業ディレクトリから読める場所へ親が準備します。同じWorkspaceや親配下のディレクトリも指定でき、共有・分離は作業内容に応じてAIが判断します。

```bash
xangi agent create --name "実装担当" --workspace /absolute/path/to/worktree --role "コードの実装とローカル検証"
```

`create` は既存ディレクトリをWorkspaceとして登録し、Agentだけを保存します。プロジェクトは不要です。返されたAgent IDを `xangi agent run AGENT_ID --task "..."` に使います。Git worktreeやスキルは親が準備します。親子のWorkspaceを別にすることは必須ではありません。別ディレクトリはOSレベルのファイルアクセス制限ではありません。

`xangi agent list` は接続先インスタンスの全エージェントを返します。どの会話でも `xangi agent run 担当ID --task "依頼内容と必要な背景"` で依頼できます。`--project` と `--project-name` は使いません。実行IDを控え、並行できる別作業がなければターンを終了します。完了時に元の会話へ結果が届きます。複数の子が動いていても完了した結果から届け、同時に未通知になっている結果はまとめます。手動確認は `status --id 実行ID`、同期実行時だけ `wait --id 実行ID` を使います。稼働中インスタンスのTool ServerとWeb Chatが必要です。

runは受付後に実行IDを返します。waitは最大25秒待ち、`succeeded` / `failed` になるまで同じIDで繰り返します。実行中の依頼をrunで再送しないでください。`status --id 実行ID` は即座に状態を返します。子には担当の指示・依頼文を渡します。親の会話全体は自動共有しないので、必要な背景を依頼に含めます。親は結果を確認して回答へ統合します。子からはdefaultへの問い合わせだけが可能で、その他の再委譲はできません。親ごとの同時依頼は既定16件です。`AGENT_MAX_CONCURRENT_REQUESTS` で1〜64の整数に設定できます。

プロジェクトの設定は名前・共通指示・新しい会話の担当Agent／Teamです。エージェントは名前・ワークスペース・基本指示・使用AIを設定します。

プロジェクトは共通指示・関連する会話と成果物をまとめる単位です。キャラクターの外見や音声はAvatarで設定し、Avatarの会話にはエージェントだけを使います。会話開始時の担当を保存します。通常会話・子への依頼は、その担当自身のワークスペースを使います。親や呼び出し元の作業場所で上書きしません。担当なしの実行のみ、呼び出し元が作業場所を指定できます。

### デフォルトのエージェントへの問い合わせ

設定画面の「エージェント」に既定マーク付きのデフォルト担当を表示します。名前・作業場所・作業チャンネルと、全体の既定のバックエンド・モデル・推論強度を編集できます。改名してもID `xangi:default` とチャンネルの紐付けは維持します。選んだ作業場所はデフォルト担当と担当未指定の新規会話へ適用し、既存会話の作業場所とチャンネル個別設定は保持します。デフォルト担当は削除できません。Discord/Slackの作業チャンネルを1つ設定すると、問い合わせ用スレッドをそこへ作ります。

`xangi agent list`には予約済みの宛先`xangi:default`も表示します。`xangi agent run default --task "質問と必要な背景"`（`run xangi:default`も可）で問い合わせられます。インスタンスのデフォルトの作業場所・AI設定で新しい会話を開始します。呼び出し元の設定や既存の親の会話履歴は引き継ぎません。結果は既存の完了通知と`status` / `wait`で受け取れます。回答は参考情報であり、ユーザーの承認ではありません。

委譲された子もdefaultへの問い合わせと自分の依頼結果の取得ができます。子は`wait`で回答を受け取り、自分の作業結果に反映してから完了してください。問い合わせを受けたdefaultからの再委譲、および他の宛先への多段委譲は禁止です。同じ担当にも別の仕事を同時依頼できます。同時実行数の制限は受付中の依頼も含みます。`inter_chat_ask`は別のxangiインスタンス専用で、この機能のための設定追加は不要です。

selfの既定は `--context fresh` です。`--context history` を明示すると、最後の完了回答までのxangi保存済み会話を最新200件以内でコピーします。古いメッセージの省略を表示し、48000文字を超えるコピーは拒否します。現在の未完了ターン、providerのツール履歴・推論・内部状態は引き継がず、起動後の親の変更も同期しません。完全なprovider forkではありません。並行編集では別worktreeを登録し、selfに `--workspace-id ID` を指定できます。

別の仕事には別の `--request-id KEY` を使います。同じ依頼の再送では同じキーを指定すると既存の実行を返します（受付中は同じキーでの再確認を案内します）。キーの使い回しによる内容・設定の変更は拒否します。キーなしの呼び出しは毎回新規依頼です。

### エージェントの実行設定

エージェントのワークスペースは通常会話と委譲先の両方で使用します。親のワークスペースは引き継ぎません。未設定の既存エージェントはdefaultを使用するため、必要な作業場所をエージェント編集画面で選択してください。Webでは設定変更後の実行から、Discord/Slackでは新しいセッションから変更した作業場所を使用します。プロジェクトには作業場所を設定しません。

local-llmを選ぶとAgent（ツールを使って作業）/Chat（会話のみ）とLocal LLMの推論強度を設定できます。空欄はxangiの既定設定を使用します。推論強度はモデル側が対応する値を選んでください。これらは通常のeffortとは別項目で、保存後の通常会話と委譲に反映します。Agent指定中は担当の動作モードを使用します。


### 拡張のお気に入り

同じタブで直前に読み込んだお気に入りは先に表示し、バックグラウンドで最新の登録情報へ更新します。ブラウザの保存領域を使えない場合はAPIから読み込みます。本体内で開いた拡張の「xangiホーム」は本体のナビゲーションと重複するため隠し、拡張を単独で開いた場合は残します。

拡張を開いても本体のサイドバーを表示したまま切り替えられます。お気に入り欄はスクロールバーを表示せず、ホイール・タッチ・キーボードでスクロールできます。お気に入り表示は全拡張の稼働確認を待たず、登録情報から読み込みます。停止中の拡張は一覧で状態を確認してください。

画面のある拡張は、インストール後に「☆ お気に入り」で登録できます。拡張一覧の「お気に入り」で名前を選ぶと開きます。設定は同じxangiに接続する端末で共有されます。

- 上下ボタンで並べ替え、「編集」で表示名を変更します。空欄で保存すると、先頭の `xangi-` を省いた標準名に戻ります。
- 「サイドバー表示」をオフにすると、PCの左メニューとスマホの「その他」から非表示になります。一覧からは引き続き開けます。
- 登録の解除も一覧で行えます。拡張を開けない場合は、拡張一覧で状態を確認してください。

<a id="agent-command-guidance"></a>

エージェントへの依頼手順には、稼働中の本体に付属するCLIの絶対パスを渡します。ログインシェルでPATHが変わっても別のxangiへ切り替わりません。

詳しくは[外部入力のAgent設定](design.md#外部入力のagent設定)を参照してください。

### 会話のファイル変更とHTMLプレビュー

Web Chatでは、編集ツールの通知に含まれるファイルだけを確認します。会話開始・終了時のフォルダ全体走査はありません。普通の会話、読み取り、シェル通知だけでは変更観測のためのファイル読み取りを行いません。Discord・Slackの返信やHistoryには変更一覧を表示しません。

- Local LLMのwrite/editは実行直前の通知から対象を比較します。Claude Code（通常CLI/persistent）、Cursor、Grok、Antigravity、GitHub Copilotは、既存のツール通知に認識可能な編集名とパスが含まれる場合だけ同じ比較を使います。外部CLIの通知は編集後に届くことがあるため、変更前の取得や全変更の収録は保証しません。
- Codex exec/app-serverの成功済みfile-change通知は、比較用の内容がなくても変更パスを表示します。app-serverが返す差分、OpenCodeの成功済みツール結果に含まれる単一ファイルの差分は再利用します。差分がない場合は省略理由を表示し、行数を推定しません。失敗・処理中の通知から変更を断定しません。
- Extension backendも共通callbackに編集対象または成功済み変更を渡せば表示できます。通知を提供しないbackend、通知のないシェル経由の変更、作業フォルダ外・別マシンだけの変更は収集しません。検出できない範囲を全体走査で補うことはありません。
- 対象の比較は最初の編集通知受信時と実行終了時（失敗・取消を含む）です。外部エディタ等の変更が混ざる可能性があり、AIだけの編集を証明するものではありません。同時に同じ対象を観測した場合は併記します。過去の実行へ遡って差分を生成しません。
- 対象は最大100ファイル、読み取りは合計16 MiB・1ファイル128 KiBまでです。差分は1ファイル8,000文字・合計約160,000文字まで。backend差分は128 Ki文字を超える場合は全文を省略します。対象の読み取り失敗や上限超過だけを「一部確認不可」とし、編集対象のない会話には警告を出しません。
- シンボリックリンク、秘密ファイル、依存・ビルド・内部ログ/状態ディレクトリを除外し、既知の認証情報パターンを伏せます。パスとリンクは作業フォルダ/接続先からの相対表記です。
- HTMLの追加・変更カードは現在の保存内容をsandboxでプレビューできます。過去のHTML復元ではなく、外部通信・別ファイルのCSS/JS/画像・親画面へのアクセスは禁止します。

Gitの認証情報ファイル（`.git-credentials`）は階層を問わず対象外です。通常ファイルのURLに含まれるユーザー名・パスワードも、差分生成前に伏せます。

YAMLの複数行値（ブロック・引用符付き）とAWSの認証項目も、値全体を差分生成前に伏せます。

### PWAの戻る・進む

共通ナビの矢印でブラウザ標準の履歴を戻る・進むできます。チャットのセッション切り替えも履歴へ追加し、ブラウザの戻る操作と同じ画面を復元します。独自のURL履歴や履歴用ストレージは作りません。Navigation API対応ブラウザでは移動先がない側を無効にします。非対応ブラウザでは矢印を有効のままにし、移動先がなければ標準History APIが何もせず終了します。

### Webの文書添付

会話の添付から「プレビュー」「原本をダウンロード」を選べます。テキスト・Markdown・CSVは本文、PDF・Word（doc/docx）・PowerPoint（ppt/pptx）・Excel（xls/xlsx）・OpenDocument・RTFはページ表示に対応します。ページ送りとページ番号指定、スマホでも閉じられる全画面表示を備えています。Excelなどは印刷レイアウトでの閲覧で、編集・再計算・動画やアニメーションの再生はしません。その他の形式も原本をダウンロードできます。

PDFにはPoppler（`pdfinfo` / `pdftoppm`）、Office文書には加えてLibreOfficeがサーバー側に必要です。外部の文書閲覧サービスには送信しません。変換ツールがない、破損、パスワード保護などの場合は理由を表示し、原本のダウンロードを残します。画像・音声・動画・HTMLにも対応します。

プレビューは100MB以下、テキスト表示は先頭2MBです（省略を明示）。原本のダウンロードにはこのサイズ制限はありません。会話に実際に添付された`/tmp`ファイルも取得できます。閲覧時のコピーと変換結果は`DATA_DIR/document-previews`へ保存されます。未閲覧の一時ファイルを自動で保管する機能ではないため、長期保存する成果物は作業フォルダへ保存してください。使用しなくなったプレビューキャッシュはサービス停止中に削除できます。

### OpenRouterで複数モデルのエージェントを使う

`openrouter`は独立したバックエンドです。既存の`local-llm`（Qwen等）のURL・APIキー・生成設定を変えずに併用できます。モデルごとに「エージェント」を作成し、バックエンドを`openrouter`、モデルを一覧から選びます。モデルIDは保存必須で、自動ルーターは対象外です。動作モードはAgent（ツール利用）とChat（会話のみ）を選択できます。

1. アカウント側の設定案内: OpenRouterの[Privacy設定](https://openrouter.ai/settings/privacy)で **OpenRouter Use of Inputs/OutputsをOFF** にし、[Observability設定](https://openrouter.ai/settings/observability)で **Private Input & Output LoggingをOFF** にします。
2. xangiの「設定 → 接続設定」で **OpenRouter APIキー** を保存します。キーの値は画面・取得APIへ返しません。`.env`の`OPENROUTER_API_KEY`でも設定できます。
3. 設定を反映するためxangiを再起動します。`ALLOWED_BACKENDS`を明示している場合は`openrouter`も追加します。既定の`AGENT_BACKEND`や`LOCAL_LLM_*`は変更不要です。
4. エージェント画面で、名前・作業場所・基本指示を設定し、OpenRouterとモデルを選んで保存します。これをモデルごとに繰り返します。新規会話の担当に選ぶか、既存のAgent依頼機能で利用できます。

「設定 → OpenRouterの起動設定」で **学習利用禁止**（`OPENROUTER_NO_TRAINING`）と **ZDR**（`OPENROUTER_ZDR`）を個別にON/OFFできます。どちらも既定ONです。環境変数も明示的な`false`だけをOFFとして扱い、未指定・空欄・不正な値はONを維持します。変更は再起動後に反映します。

全推論リクエスト（ツール往復、最終回答、要約を含む）に、学習利用禁止ONなら`provider.data_collection="deny"`、OFFなら`"allow"`を送ります。ZDRはON/OFFを`provider.zdr`へ送り、`provider.require_parameters=true`は常に有効です。選んだ条件に合う提供先がなければエラーで終了します。OFFにしてもOpenRouterアカウント側・Guardrails側のより厳しい制限は解除できません。別モデルやローカルモデルへ自動で切り替えたり、選択した制約を自動で外して再送したりしません。OpenRouter本体のデータ利用設定と、下流提供先の制限は別です。xangi自身のローカル会話履歴は従来どおり保存します。

Discordの`/backend`では`type: openrouter`を選び、`model`欄に`gemini`や`google/`と入力して候補を絞ります。空欄の候補は先頭25件だけで、全モデルの一覧ではありません。

エージェント編集の「OpenRouterの推論強度」は、モデルの`reasoning.supported_efforts`に合わせて候補を絞り、公開されたモデル既定値も表示します。推論必須モデルでは`none`を除外します。情報がない場合は既定設定だけを表示し、取得失敗時に全候補へ戻しません。モデル変更時は非対応になった選択を解除し、明示値の保存時にも最新情報と照合します。Agent側で未指定なら共通の`OPENROUTER_REASONING_EFFORT`を使用し、それも未指定ならeffortを送らず提供先の既定動作になります。汎用CLIの`--effort`とは別の設定で、OpenRouterでは`--effort`は使えません。

モデル一覧は公開APIのツール対応モデルを表示します。一覧への掲載は、現在ZDRの接続先が利用できることや、そのモデルのxangiでの実動作を保証しません。料金・対応機能・提供先は変わるため、利用時に確認してください。APIキーをDiscord等の会話へ貼らないでください。

参考: [OpenRouterデータ利用](https://openrouter.ai/docs/guides/privacy/data-collection)、[提供先の制限](https://openrouter.ai/docs/guides/routing/provider-selection)。


### Team（メンバーの編成）

同じAgentを複数の担当枠へ追加できます。`team show` が返す `memberId` で、`--assignments-json '[{"memberId":"担当枠ID","task":"独立した仕事"}]'` を指定します。

設定の「チーム」または対話でメンバーと共通指示を登録します。リーダー未指定なら呼び出し元の会話が分担・統合を担当し、指定した場合はそのAgentが担当します。

- Agentの「基本指示」に専門性・得意分野・普段の振る舞いをまとめます。
- チーム内の「担当」は任意です。空欄なら依頼時にリーダーが分担します。Agentの指示をコピーせず、そのチーム固有の担当が必要な場合だけ入力します。
- チームの共通指示と、今回の前提・担当作業はそれぞれ子に渡されます。子は親の会話全体を知りません。

Teamはチャンネルへ割り当てず、呼び出し元から `team run` で選びます。登録内容はWeb設定画面か`xangi team list/show`で確認します。Agentのチャンネル割当はDiscord・Slackを通して0〜1か所です。別のチャンネルへ移すには現在の割当を解除します。処理中の割当変更は拒否します。

Web UIのエージェント一覧と編集画面には現在の作業チャンネルを表示します。編集画面からDiscord/Slackのチャンネルを選択して設定・解除できます。変更時は現在の紐づきを解除してから新しいチャンネルを選びます。この操作はAgentの基本設定の保存とは別に即時保存されます。処理中の変更は拒否し、失敗時は設定を保持します。重複割当エラーにも現在のプラットフォームとチャンネルID（Discordではチャンネル参照）を表示します。名前を取得できない設定先はIDで表示します。

Teamメンバーへは共通指示、呼び出し時の共通背景、個別の担当作業を渡します。リーダー用のTeam起動指示と親セッションの会話履歴は自動転送しません。必要な前提は呼び出し元が `--task` にまとめてください。

割当済みAgentへ単独またはTeamで依頼すると、設定先チャンネルに依頼ごとの作業スレッドを作成します。本文の途中出力と実行中ツール名を間引いて表示し、結果と作業スレッドのURLを呼び出し元へ返します。未設定なら従来の独立セッションで実行します。スレッド作成に失敗した依頼は実行せず失敗を返します。途中の送信失敗は実行結果を保持して `workDeliveryError` に記録し、呼び出し元にも伝えます。

作業スレッド名は担当作業の最初の文から最大36文字の見出しを作り、モデル名や依頼IDは含めません。開始投稿は担当名・チーム名と、文ごとに箇条書きへ整えた担当作業を表示します。Teamの会話履歴・内部手順・メンバーID一覧は表示せず、実行用の指示はそのまま保持します。単独依頼はプラットフォーム情報を除いて表示します。担当作業の条件は省略しません。Discordの親投稿に収まらない場合はスレッド内へ案内します。作業中はStopと既存の延長・残り時間表示を子Agentの実行へ接続します。延長の可否と上限はバックエンド設定に従います。完了結果のCloseは押した本人だけをスレッドから退出させ、終了済みの子AgentセッションをMonitorの完了へ移します。追加指示の実行中・待機中は作業を閉じず、その旨を表示します。履歴は保持し、後から追加指示を送ると同じセッションを再開します。処理を中止する場合はStopを使います。

Slackの子Agentも通常応答と同じ処理中・完了ボタンを使います。Stop・延長・残り時間更新は子Agentの実行先へ接続し、Closeは終了済みの子セッションを完了にします。実行中や追加指示待ちは閉じません。Close後もHistoryボタンを保持し、後から同じ履歴で再開できます。履歴の抽出と最終本文の除外はDiscord・Slackで共通です。

通常応答・スラッシュコマンド・子Agentの完了ボタンとHistoryの紐づけを共通化しています。Historyが有効な設定では、途中経過・ツール履歴がある応答にHistoryを表示します。単独依頼・Team・追加指示は共通の履歴記録処理を通り、実行ごとに異なる履歴IDを持ちます。以前の応答のHistoryは後の追加指示と混ざらず、再起動後も保存ログから表示できます。

作業スレッドへ許可されたユーザーがテキストを投稿すると追加指示として保存し、現在の応答終了後に同じセッションで順番に処理します。実行中処理の即時中断・割込みではありません。完了後や再起動後も、保存済みセッションがあれば同じスレッドから継続できます。再起動で中断された処理は失敗として保持し、新しい追加指示で継続します。完了後のTeamメンバーへの追加指示も元の呼び出し元へ結果を返し、Team全体を再実行しません。botの投稿や許可されないユーザーは受け付けません。追加指示は1件20000文字、待機20件までで、添付は未対応です。

メンバーは1〜64名、同時実行数は既定16・1〜64です。同じチームの複数会話で上限を共有します。通常は同じ作業場所でも並列実行し、必要なら「同じ作業場所では順番に実行する」を選びます。単独Agent実行との排他は対象外です。親会話のAgent／Team依頼の合計上限も既定16で、`AGENT_MAX_CONCURRENT_REQUESTS`（1〜64）で変更できます。

`xangi tool help team` で使い方を確認し、`xangi team list`、`xangi team show NAME_OR_ID` で編成を確認します。リーダーは必要な前提を整理してから `xangi team run NAME_OR_ID --task "共通背景・根拠・仮定" --assignments-json '[{"agentId":"ID","task":"独立して完結できる仕事"}]'` で全員に一括依頼します。必須情報が足りなければ起動前に質問します。担当の抜け・重複・空の仕事は起動前に拒否し、受理したメンバーは上限の範囲で並列開始します。

受付IDで `xangi team status --id RUN_ID` / `wait --id RUN_ID`（最大25秒）を使います。再送せず同じIDを確認し、完了通知後は呼び出し元が結果をまとめます。進捗・部分結果・失敗はAgent Runへ保存します。停止は子へ伝え、待機中の担当は起動しません。結果は依頼元のみ取得でき、重複依頼・許可のない子からの再委譲・使用中の編成削除を拒否します。

Teamの結果を検収し、報告内容をまとめたら `xangi team close --id RUN_ID` で依頼元・各ラウンド・メンバーのセッションを履歴を保持して閉じます。追依頼や検収が残る場合は閉じません。実行中・結果配信中・追加指示待ちが一つでもあれば、全体を変更せず拒否します。依頼元の会話からのみ実行でき、繰り返し実行可能です。既に存在しないセッションは結果に明示します。

`xangi agent logs --id RUN_ID` は単独Agentの行動ログを取得します。`xangi team logs --id RUN_ID` は同じ読み取り処理で各メンバーを集約します。保存ログは複製しません。依頼元の会話のみ取得でき、Teamでは `--member RUN_OR_AGENT_ID` で絞り込めます。ツール別回数、記録された検索語・URL、エラー・明示的な再試行、元ログのファイルと行番号を返します。`--offset N --limit N` はメンバーごとのイベントページ（既定20、最大100）で、集計は全体です。欠落・破損ログは警告を返します。入力のないタイミングログ、シェル内部の検索・取得、未記録の再試行は不明であり、検索結果に載ったURLを閲覧済みとみなしません。Grokはprovider session全体のnative履歴を補完に使います。1ファイル32 MiBを超えるログは読み込まず警告します。

詳しくは[Team（メンバーの編成）](design.md#teamメンバーの編成)を参照してください。

メンバーの `xangi:default` は全体の既定AI設定・defaultワークスペースで動く独立担当です。呼び出し元を指すものではありません。メンバー間通信や依存タスクの受け渡し、反復改善は行いません。

AIタイトル生成は本文と並行し、最大60秒でタイトル専用処理だけを停止します。非ストリーミング表示でも準備完了通知を渡し、命名を開始します。失敗時は元のタイトルを保持し、必要なら `/retitle` で再生成できます。


### 子Agentの経過確認と結果通知

モニターの既存の「作業中／完了」カードで、直接依頼・Teamの実行・担当枠を確認できます。子は独立したカードとして会話の終了状態に従って分類し、通常の完了／再開操作が使えます。カード内にTeam名・親へのリンク・結果通知状態を表示します。親カードの子一覧は初期状態で折り畳み、状態別の件数を表示します。依頼要約は子の詳細を選んだときに表示します。完了カードには通常の期間フィルターが適用され、親が表示範囲外でも子カードから親の会話を開けます。子の成功と親の取りまとめ完了は別で、結果確認待ちの子は確認・採用後に終了します。

Discord・Slackの予定処理からAgent・Teamへ依頼した場合も、その予定処理の会話で結果確認を続けます。同じ投稿先で進行中の通常会話へ結果を混ぜず、会話の選択も切り替えません。ユーザーが予定の履歴を明示的に終了・アーカイブした場合は自動再開しません。Webの予定からの依頼は、その予定が作ったWeb会話へ戻ります。

Discord・Slack・Web・LINE・Telegramでは、子が完了すると依頼した親のセッションで結果確認と応答を再開します。予定実行とは別の経路を使います。待機中に親を終了・削除したり、同じ投稿先で別の会話へ切り替えたりした場合は自動再開せず、再試行上限後に結果と再開失敗を通知します。親セッションを特定する情報のない旧依頼も同様です。配送先の未接続が確定している場合は保存済み結果の投稿だけを再試行し、AI処理は繰り返しません。配送成否が不明な場合は重複投稿を避けて自動再送しません。

LINE・Telegramの子完了も共通会話サービスで依頼元を再開します。通常メッセージと同じキューを通し、予定実行は別の新規セッションへ分離します。LINEの生成ファイルはWeb履歴で確認し、Telegramは既存のmedia設定に従います。WebからLINE・Telegramへ直接入力する機能を追加するものではありません。

xangi本体が未通知の完了・失敗と実行中の依頼を定期確認します。Slackでは元のチャンネルとスレッドへ通知します。親が処理中なら次の確認まで待ち、AIの待機ターンは消費しません。通知処理は初回を含め最大3回試行し、上限後はAIを介さず結果と通知失敗を1回送信します。それも失敗した場合はログと実行記録に未通知状態を残します。試行回数と経過報告時刻を保存し、再起動後も引き継ぎます。

`.env` の `AGENT_PARENT_CHECK_INTERVAL_MS` は確認・再試行間隔（既定30000ミリ秒）、`AGENT_PARENT_PROGRESS_INTERVAL_MS` は実行中の経過報告間隔（既定180000ミリ秒）です。どちらも1000〜86400000の整数で、変更後は再起動が必要です。経過報告は確認タイミングで送るため、実際の間隔は確認間隔に丸められます。進捗率は推測せず実行中／実行待ちと経過時間を報告します。

Discordでは親の回答末尾に、子Agentごとの担当名・依頼名・成否・作業時間を表示します。Teamの各メンバーも対象です。作業時間は実行開始から終了までで、実行待ちや親の取りまとめ時間は含みません。作業スレッドがあれば依頼名から開けます。`COMPLETION_SHOW_ELAPSED=false` で非表示にできます。

詳しくは[子Agentの経過確認と結果通知](design.md#子agentの経過確認と結果通知)を参照してください。

### Local LLMの不完全なツール呼び出し

Local LLMのツール利用中は、推論ごとにシステム指示、ツール定義、画像、履歴の合計を見積もります。回答用の予約枠が足りなければ、送信用のコピーで古いツール結果から先頭と末尾を残して短縮し、残りに合わせて出力上限を調整します。途中の情報が省略されるため、必要な箇所は範囲を絞って再取得してください。ツール処理中にサーバーがコンテキスト超過を明示した場合は、さらに短縮できるときだけ同じ推論を再試行します。サーバーの実効上限と `LOCAL_LLM_NUM_CTX` は合わせてください。

Local LLMのツール生成が出力上限に達した場合、または必須引数が欠けた場合、その応答内のツールは一切実行しません。出力上限に達し、回答用の余裕が足りないか入力トークン数が不明な場合は、再試行用の履歴だけで古いツール結果から順に先頭と末尾を残して短縮します。取得済みの情報を使った短い回答や小さい範囲の編集を最大2回促し、回復しなければ失敗として停止します。既に成功した過去の変更は保持されます。`incomplete_generation`ログに終了理由・入力と出力のトークン数・不足引数を記録します。

再生成・ステップ上限・終了時チェック・疑似ツール呼び出しの補正は、人間の発言と区別した内部指示として扱います。OpenAI互換APIとOllamaへ送る時だけ会話順を保って `user` に変換し、基本の `system` 指示は先頭に維持します。途中の `system` を許可しないQwen等でも、再生成を継続できます。内部指示は現在のセッション内で区別されますが、既存の履歴復元は中間ツールメッセージと同様にこれを復元しません。

## シークレットモード（極力ログを残さない会話）

DiscordとWebは`/secret on|off|status`を共通コマンドとして提供します。Discordではmodeが必須です。

会話を通常の履歴として保存したくないときに使います。完全な無記録・匿名化・AI提供元のゼロ保持を保証する機能ではありません。

- Telegram / LINE: 同じ会話先で `/secret on` を送信し、開始メッセージを確認してから内容を送ってください。`/secret status` で確認、`/secret off` で終了します。`/new` など明示的な会話リセットも終了操作です。切り替えコマンドと機密内容を一緒に送らないでください。
- Discord: `/secret on`で開始、`/secret status`で確認、`/secret off`で終了します。開始確認後に内容を送ります。自然文による操作も維持しています。
- Slack: `/secret on` で専用スレッドを作成します。開始確認後、そのスレッドへ返信してください。チャンネル本体への投稿には適用しません。`/secret off/status` は同じ利用者がそのチャンネルで開始したスレッドが対象です。Slack App側にコマンドの登録が必要です（[Slack設定](slack-setup.md)）。
- Web: サイドバーの「シークレット」で新規会話を作成します。会話上部の表示でモードを確認できます。`/secret on|off|status`もコマンドパレットから選べます。「完了」または「削除」でメモリ内の会話を破棄します。ペイン・ブラウザタブを閉じるだけではサーバー側の会話は終了しません。

Discord / Slack / Telegram / LINEで終了した後は、次の通常メッセージを受け取った時点で通常セッションを作成します。終了操作だけでは空の通常セッションを作成しません。

Discord・Slackでは開始時も通常セッションを経由せず、直接シークレットを作成します。会話がない状態での状態確認・終了操作ではセッションを作りません。通常メッセージとして送るコマンド・対応する日本語の依頼も同様です。既存の通常会話の履歴は保持します。Discordの切り替え・確認は送信先の会話に適用し、操作だけで新しいスレッドは作りません。Slackの通常メッセージによる状態確認・終了も送信先の会話が対象で、スラッシュコマンドは専用スレッドを対象とします。

Discordではシークレット中もスレッドモードの設定に従います。チャンネル本体でシークレットを開始してから投稿すると、自動作成したスレッドにもシークレット状態を引き継ぎます。スレッド名は本文から作らず「シークレット」にします。親チャンネルと各スレッドは独立した会話で、終了操作は実行した会話先だけに適用します。既存スレッドのモードは変更しません。スレッドモードがOFFの場合やスレッド作成に失敗した場合は、元のシークレット会話で応答します。

- Web API: `POST /api/sessions` のJSONに `"secret": true` を指定します。以後は返された `sessionId` を指定してください。`POST /api/chat` の切り替えコマンドは `secret` SSEイベントで新しい `appSessionId` を返します。
- Even Terminal: `/api/prompt` の `/secret on/off/status`、または新規作成時の `"secret": true` に対応します。返された新しい `sessionId` を使用します。
- device / pet inbox: `"secret": true` で新規作成、または既存のシークレット `appSessionId` を指定します。応答は返された会話専用のevents URLで受け取れます。

### Slackの通常投稿・自然文で操作する

Slack Appへのスラッシュ登録を使わず、通常のメッセージとして `@xangi /secret on` を送ることもできます。`@xangi` はBotへの実際のメンションです。メンションを取り除いた本文がコマンドとして処理されます。Botが開始確認を返した会話先で次の内容を送ってください。スレッド返信設定が有効ならそのスレッド、無効ならチャンネルの会話が対象です。既存スレッドへ送る場合も同様です。

**すべてのスラッシュコマンドがメンション経由で使えるわけではありません。** Slackの通常投稿で明示的に処理するものは次のとおりです。

- `@xangi /secret on|off|status`: シークレット切り替え・確認。
- `@xangi /new`: その会話をリセット。`!new`、`new` も対応。
- `@xangi /stop`: その会話の処理を停止。`!stop`、`stop` も対応。
- `@xangi !delete [ts]`: Bot投稿の削除。通常投稿では `/delete` ではなく `!delete`（引数なしなら `delete` も可）。

`/settings`、`/backend`、`/agent`、`/workspace`、`/skill`、`/schedule`、`/help`、`/autoreply`、`/threadmode`はSlack Appに登録したスラッシュコマンドを使用します。旧`/models`、`/restart`、`/delete`は受付しません。メンション後にこれらを書いても、専用処理にはならず通常のAI入力です。通常投稿で有効なコマンドも、権限・Botの応答条件を満たす必要があります。

シークレット操作は自然文でも指定できます。Slackでは、例えば次のようにメンション付きで単独の依頼を送ります。

- `@xangi シークレットにして` / `@xangi シークレットモードを開始してください`
- `@xangi シークレットを終了して` / `@xangi シークレットモードを解除してください`
- `@xangi 今シークレット？` / `@xangi シークレットの状態を教えて`

Discord・Telegram・LINE・Web・Web APIのchat・Even Terminalでも同じ自然文を認識します。AIの判断や返事ではなく、xangi本体が定型の依頼を検出して実行します。引用・否定・説明文・機密本文を混ぜたメッセージでは切り替えません。開始確認を待ってから別メッセージで内容を送ってください。操作依頼自体は開始前の通常モードで受信され、記録される場合があります。自然文はあらゆる言い換えに対応するものではなく、上記の表現または `/secret` を使ってください。

### 保存を抑止する範囲

xangiの会話JSONL・圧縮チェックポイント・セッション本文/タイトル/利用量・ツール実行ログ・監視履歴・ターン計測をディスクへ保存しません。AIによるタイトル生成、全体向けイベント配信も抑止します。応答表示用の接続（WebのSSE、会話IDを指定した端末SSE）は通常どおり利用できます。

会話はサーバープロセスのメモリ内にだけ保持し、終了・サーバー再起動で失われます。再起動後、外部チャットの次の会話は通常モードです。継続用履歴は直近20件・最大約64,000文字、画面用履歴は最大100件・約256,000文字に制限します。AIの思考過程・ツール結果全体は再送せず、各ターンで新しいバックエンド実行を使うため、通常のresumeと完全には同じ動作になりません。

終了後にDiscord/Slackからシークレット発言が再取得されないよう、その会話先の**自動履歴先読みを以後も停止**します。このための会話先IDだけは `sessions.json` に保持します（本文・シークレットセッションIDは含めません）。通常のxangi会話ログによる継続には影響しません。LINE/Telegramのアイドルリセットはシークレット中には行いません。

### AIバックエンド

| バックエンド | シークレット時の対応 |
| --- | --- |
| Codex | `exec --ephemeral`。保存済みセッションをresumeせず、LINEのapp-server設定時もexecを使用 |
| Claude Code | 非常駐の `-p --no-session-persistence`。auto memory・hooksの設定は変更しない |
| Cursor | xangi非保存＋毎ターン新規実行。確認したCLIに会話単位の非保存スイッチなし。サービスのPrivacy Modeはアカウント側設定で、xangiから変更しない |
| Grok | xangi非保存＋毎ターン新規実行。確認したCLIに会話単位の非保存スイッチなし。CLIの会話履歴、サービス側の保持は残り得る。Grok CLIの `/privacy`・ZDRは利用者/アカウント側設定 |
| Antigravity | xangi非保存＋毎ターン新規実行、`--log-file` をOSの破棄先に指定。CLIログ以外の会話・artifactは残り得る |
| GitHub Copilot | xangi非保存＋毎ターン新規実行、`--log-level none`、`--no-remote`、`--no-remote-export`。CLIのセッション履歴は残り得る |
| OpenCode | xangi非保存＋毎ターン新規実行、起動プロセス限定のinline configで `share: disabled`。ローカルDB・CLIログは残り得る |
| Local LLM | xangiの会話・ツール・圧縮ログを抑止。Ollama/vLLM等の接続先サーバーに共通の非保存指定はないため、サーバーの設定は変更しない |
| OpenRouter | xangi非保存。リクエストごとに `provider.data_collection: deny` と `provider.zdr: true` を強制し、通常設定で緩めていても適用。対応経路がなければ失敗し、保持ありへ切り替えない |
| 拡張AIバックエンド | 共通抑止に加えリクエストへ `secret: true` を付与。拡張側が尊重するかはその実装次第 |

チーム実行は独立した子タスクに記録が残るため、このモードでは単体AIを選んでください。

### 残る可能性のあるもの

Discord等の投稿、AI提供元/CLI/SDK/管理者hookの記録、既存ログ、添付・生成ファイル、OSのswap・クラッシュダンプ、外部ツールが保存したデータは対象外です。プロセス稼働状況など本文を含まない運用情報も残る場合があります。既存ログは削除しません。

AIへ記録禁止の追加指示は送りません。日記・memory・FACT・外部検索インデックス等への自動記録やファイル書き込みは、利用者の指示・AGENTS.md・スキル・AI側のauto memory等の設定に従って行われ、内容が残る場合があります。記録の許可・停止は利用者が管理してください。

ワークスペースの `UserPromptSubmit`（入力補足）・`Stop`（終了判定）フックも通常と同じ設定・適用条件で動作します。シークレットを理由に無効化せず、フック自身が行う保存・外部送信は抑止しません。Claude Codeのauto memory・hooksも設定を上書きしません。ファイル書き込みを隔離するsandboxではなく、明示的なファイル作成や外部操作の結果も残ります。CLIの非保存オプションに非対応の場合は実行エラーにし、保存ありの通常実行へ自動で切り替えません。

参考: [Codex CLI](https://developers.openai.com/codex/cli/reference)、[Claude Code CLI](https://code.claude.com/docs/en/cli-reference)、[Claude Code settings](https://code.claude.com/docs/en/settings-reference)。

AI別の確認資料: [Cursor CLI設定](https://cursor.com/docs/cli/reference/configuration)、[Grok CLI](https://docs.x.ai/build/cli/reference)、[Grok ZDR](https://docs.x.ai/developers/faq/security)、[Antigravity CLI](https://www.antigravity.google/docs/cli/reference/)、[Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)、[OpenCode設定](https://opencode.ai/docs/config/)、[OpenRouter ZDR](https://openrouter.ai/docs/guides/features/zdr)。2026-10-09時点のCLI help/公式資料を確認。未確認の非保存フラグは付与しません。

既定担当と通常担当は同じモデル選択・詳細設定フォームを使い、名前・作業場所・AI設定を一つの「保存」で更新します。通常担当は「デフォルト担当の設定を使う」を選べます。既定担当のAI保存に失敗した場合は保存済みの項目を表示し、入力を残して再試行できます。

<a id="agent-self-delegation"></a>

通常会話から `xangi agent run self --task "依頼内容と必要な背景"` で、親の担当指示・実効AI設定・作業場所を引き継いだ独立セッションを起動できます。同じAgentへの複数の仕事は並列に動きます。`default` は従来どおりインスタンス既定の設定で新規起動します。親のproviderセッションは再開しません。子からの再委譲は明示許可したTeamへの一段委譲を除き禁止です。

local-llmとOpenRouterのシェル実行は、現在の会話ID・プラットフォーム・担当の作業場所をxangi CLIへ自動で渡します。`xangi agent run`で会話IDを手動指定する必要はありません。


### 設定画面でチームのリーダーを指定する

設定 → チーム → 作成または編集の「リーダー（任意）」でAgentを選び、保存します。「指定なし（呼び出し元が担当）」が既定です。リーダーと同じAgentも、独立した子セッションとして作業メンバーに追加できます。既存チームの動作は未指定のまま変わりません。解除して保存すると、次の依頼から呼び出し元が分担・統合を担当します。

リーダー指定済みチームは `xangi team run TEAM_ID --task '依頼内容'` だけで呼べます。呼び出し元がメンバーごとの依頼や `--allow-teams-json` を渡す必要はありません。リーダーは自身のAI設定・指示・Workspaceで動き、そのチームのメンバーだけへ `team run --assignments-json` で作業を渡します。分担、結果の確認、修正依頼、統合はリーダーが担当します。指定なしのチームでは従来どおり全員分の `--assignments-json` が必要です。

リーダーは各ラウンドの `--assignments-json` に必要なメンバーだけを1名以上指定できます。例えば制作担当4名の完了を待ち、次に審査担当1名だけを呼びます。指定しなかったメンバーは起動せず、累計起動数も選択人数だけ加算します。空配列・重複ID・チーム外ID・空の担当作業は拒否します。現在のラウンドが完了するまでは次を起動できません。リーダー未指定の通常の呼び出しは、従来どおり全員分の担当指定が必要です。明示的な `agent run --allow-teams-json` で委譲されたリーダーも部分選択できます。

詳しくは[設定画面でチームのリーダーを指定する](design.md#設定画面でチームのリーダーを指定する)を参照してください。

### リーダーからTeamへの一段委譲

親が登録済みのリーダーへ依頼する際、呼び出せるTeam IDを明示します。これは今回の依頼だけの許可で、Agentの恒久設定は変更しません。

```bash
xangi agent run LEADER_ID --task '調査・実装・レビューを進めて結果をまとめて' --allow-teams-json '["WORK_TEAM_ID","REVIEW_TEAM_ID"]' --delegation-max-members 32 --delegation-timeout-ms 3600000
```

リーダーは `team show` で編成を確認し、`team run` の `--assignments-json` で全員へ具体的な独立作業を渡します。同時に走らせるTeamは1件です。同じ実行IDで `team wait` を繰り返し、作業→レビュー→修正の各結果を取り込んで統合します。リーダーが先に応答を終えた場合も、実行基盤が未完了のTeamを待って結果を渡し、統合を続けさせます。子Teamの完了通知から別のリーダーターンは起動しません。

許可外Teamと担当メンバーからの再委譲（defaultへの問い合わせも含む）は拒否します。親やリーダーと同じAgent設定でも別セッションとして起動でき、子へ再委譲権限は渡しません。停止・失敗・共通期限で配下へ停止を伝え、待機担当は起動しません。終了した依頼の委譲権限は再利用できません。必要なら親から新しく依頼します。

同時実行枠は元の会話で共有し、リーダーと配下の担当メンバーを数えます。Teamの集約用実行は追加枠に数えません。`AGENT_MAX_CONCURRENT_REQUESTS` は2以上が必要です。累計メンバー起動数は失敗したバッチも含め、既定64・指定範囲1〜256。共通期限は受付時から既定 `TIMEOUT_MS`（未設定なら60分）、指定範囲1秒〜10時間で、子や追加ラウンドごとにリセットしません。厳密な金額上限やストリーム途中のトークン予算停止は非対応です。これらの制限はxangi経由の依頼に適用し、任意シェルプロセスのサンドボックスにはなりません。

親は子の結果を確認・採用後に `xangi agent close --id RUN_ID` でセッションを終了します。履歴と結果は保持されます。追加作業が必要なら終了せず、親が停止した場合も確認待ちのまま残します。実行中・追加指示待ち・別会話の依頼は終了できません。
モニターでは、応答済みで未終了の子を「結果確認待ち」、失敗した子を「失敗・確認待ち」と表示します。

### 初期化時のリソース競合を避ける

対応する拡張のmanifestには、例えば `"startup": {"exclusiveGroup": "gpu", "timeoutSeconds": 120}` を指定する。利用者は `XANGI_EXTENSIONS_FILE`（指定なしならDATA_DIR等から決まる `extensions.json`）の対象拡張レコードで `startup` を上書きできる。再linkや更新でも上書き設定を保持する。

- CPU運用等で不要なら `"startup": null`。
- 別GPUなら `"startup": {"exclusiveGroup": "gpu:1", "timeoutSeconds": 180}`。このラベルはGPUを選択しないので、モデル側のデバイス設定も別途そろえる。
- `startup` を省略するとmanifestの既定値を使う。

グループの指定は、healthのstartup状態を報告できる拡張にだけ行う。旧拡張へ指定すると完了が分からずタイムアウトする。設定変更は次の起動要求から有効で、すでに開始した初期化を移動しない。タイムアウト後はstatusの理由と所有元拡張を確認し、所有元の初期化完了を待つか明示的に停止してから、blockedになった拡張へstartを再要求する。自動再試行は行わない。

タイムアウト後でも、status/doctorで初期化完了を確認すると古いタイムアウト表示とグループ予約が解除される。検索等の処理が正常なら、表示を直すためだけの再起動は不要。初期化失敗は失敗として表示し、初期化中やhealth未取得では予約を維持する。

### 配布版の設定保存先と更新

Mac配布版の追加設定は `~/Library/Application Support/xangi/config/runtime.env`、Linux/WSL配布版は `${XDG_CONFIG_HOME:-~/.config}/xangi/runtime.env` に保存します。Web画面の起動設定も同じファイルを使い、初回起動で空ファイルを作成します。`WEB_CHAT_PORT=18889` のような指定は、本体・CLIの既定接続先・doctor・インストール時の起動確認で共有されます。ポート変更は再起動後に反映されます。CLIの `--url` 等による明示的な接続先指定は優先されます。

`runtime.env` に `WEB_CHAT_PORT` がない場合、install/updateまたはサービス起動時に渡された有効な環境変数 `WEB_CHAT_PORT` を同ファイルへ保存します。保存済みの値は上書きせず、以後のサービス再起動も同じポートを使います。配布ディレクトリの `.env` やLaunchAgentファイル自体からの自動移行は行いません。追加設定は `runtime.env` に記入してください。

`doctor` は確認先URLと設定ファイルを表示します。checkoutでは`service start/restart`と同じ対象checkoutの`.env`をdotenv形式で読み、保存値、18888の順でポートを決定します。呼び出し元の`XANGI_ENV_PATH`や`WEB_CHAT_PORT`は診断先へ継承しません。配布版のinstallはサービス起動後に設定を再読込してhealthを確認するため、起動時に保存したポートも使用します。updateはservice起動・health確認を行いません。

初期設定の `xangi.json` が管理するbackend、model（設定済みの場合）、workspace、Web Chat有効化と公開範囲、および配布版のstate保存先は、`runtime.env` より優先します。それ以外の追加設定は `runtime.env` を使います。接続情報は引き続き `config/secrets.json`、会話別設定は `state/settings.json` に保存します。`secrets.json` は既存環境変数に値がない項目を補います。

Git checkout/Dockerでは引き続き `XANGI_ENV_PATH`（未指定時は起動ディレクトリの `.env`）を使い、保存と本体起動の読込先を一致させます。配布版ではローダーが `XANGI_ENV_PATH` を上記の永続ファイルへ固定します。

### 端末向け拡張を本体と同じポートで使う

対応する拡張のクライアントには、接続先として `http://<xangi-host>:<xangi-port>/api/devices/<extension-id>` と、その拡張が発行する端末トークンを設定します。別ポートの公開は不要です。利用者端末から到達できる本体URLを使い、HTTPSが必要なクライアントではHTTPSの本体URLを使ってください。

拡張がmanifestの `deviceIngress` と端末認証・転送処理に対応していることが前提です。既存拡張すべてに自動適用されるものではありません。拡張のstatus/doctorで起動を確認し、401の場合は端末トークン、接続失敗の場合は本体と拡張の対応版・登録・起動状態を確認してください。開発者向けの宣言例と認証仕様は[設計](design.md#端末向け拡張の共通http入口)を参照してください。

個人用端末は各自のxangi・専用トークンを使い、xangiと同じ外部ポートでTailnet内限定のHTTPSを提供します。例えばTailscale Serveで `https://<host>:18888/` を `http://127.0.0.1:18888` へ転送し、`https://<host>:18888/<short-path>` を `http://127.0.0.1:18888/api/devices/<extension-id>` へ転送します。端末用Bearer・query・POST本文・SSEを保持します。既存Serve設定を保存・確認し、同ポートのTCP転送をHTTPSへ切り替える場合は、外部のHTTPクライアントもHTTPSへ変更します。内部loopbackのHTTPは変わりません。短いパスはプロキシ側の別名で、本体APIの追加ではありません。Funnelはインターネット公開であり、この構成には不要です。他の公開経路は変更しません。同じポートでServeとFunnelをパス別の公開範囲に分けることはできません。

チャットの「＋ 新規」横のメニューで、通常／シークレット会話と新規会話の担当を選べます。担当設定はメニュー内にまとめ、会話一覧を広く表示します。

スマートフォンでもChatの会話上部に「完了して閉じる」を表示します。Monitorから開いた会話や、一覧の検索・絞り込みに含まれない会話も完了できます。実行中は中断の確認が表示されます。通常の会話は履歴が残り、シークレット会話は破棄されます。タブの「×」はペインを閉じるだけで、会話を完了しません。

### Codex の再試行待ち表示

Codex が 429（リクエスト制限）や通信エラーで再試行すると、Discord・Slack・Telegram・Web の途中表示に理由を表示します。CLI が待機時間を通知した場合は「再試行までN秒」、時刻を過ぎても応答がなければ「応答待ち」と表示します。本文やツール実行が再開すると解除され、最終回答には混ざりません。

app-server と exec の両経路で、Codex の retry 診断から理由・待機秒数だけを抽出します。診断本文や認証情報は表示しません。429そのものを回避する変更ではなく、再試行回数・待機時間・タイムアウトはCodexと既存設定に従います。Stopは従来どおり使えます。

app-server の最終失敗では429、401/403、5xxの区別を表示します。LINEは途中表示の編集に対応していないため、待機秒数表示は対象外です。Webの待機状態は接続中の送信画面に表示され、再読込後の復元は対象外です。

### 実行中の質問への回答（試験対応）

追加設定なしで、Codexの質問にWeb・Discord・Slackから回答できます。既定で有効です。`AGENT_USER_INPUT=false` で無効化できます。設定変更の反映にはプロセスの再起動が必要です。

- Web: 会話の処理中に専用フォームが表示されます。選択肢、自由入力、キャンセルに対応します。再読込しても受付中の質問を取得できます。
- Discord: 質問文と選択肢に続く各回答ボタンからフォームを開き、選択肢の番号または自由入力を送ります。複数選択は番号をカンマ区切りで入力します。全問への回答後に処理を続行します。
- Slack: 「回答する」で全問のフォームを開きます。選択肢の番号または自由入力を送り、複数選択は番号をカンマ区切りで入力します。フォームをキャンセルすると質問を取り消します。回答後は質問文と回答内容を投稿に残します。未回答で終了した場合は取り消し・期限切れと分かる表示にします。

Discord・Slackはそのターンを依頼した本人だけが回答できます。Webは既存のWebアクセス境界を使用します。回答期限は `AGENT_USER_INPUT_TIMEOUT_MS` で指定できます（ミリ秒、既定 `600000`＝10分、`1000`〜`86400000`）。例えば `AGENT_USER_INPUT_TIMEOUT_MS=120000` で2分です。不正な値は既定値を使います。設定変更後の再起動が必要で、既存の実行タイムアウトが先に来れば終了します。回答前の選択はありません。停止・終了・再起動した質問や、別会話の質問には回答できません。質問・回答はメモリ上だけで管理し、プロセス再起動で復元しません。

Codexの非同期質問（`request_user_input_async`）も回答フォームへ表示します。回答時に実行中なら同じターンへ渡し、すでにターンが終わっていれば同じ会話で続行します。回答待ちのフォームはターン終了だけでは閉じません。

「設定」の起動時設定にある「質問への回答待ち」で、回答期限・期限切れ時の動作・自動回答文を保存できます。保存後の反映には再起動が必要です。期限切れ時の動作は次の2つです。

- `AGENT_USER_INPUT_TIMEOUT_ACTION=reply`（既定）: 自動回答文をAIへ渡して続行します。
- `AGENT_USER_INPUT_TIMEOUT_ACTION=stop`: 自動回答文を送らず、作業を停止します。

`AGENT_USER_INPUT_TIMEOUT_MESSAGE` は自由記述の自動回答文です。Web設定では改行を含め4000文字まで入力でき、空欄なら既定文を使います。環境変数へ直接指定するときは、例えば `AGENT_USER_INPUT_TIMEOUT_MESSAGE="今は回答できません。調査結果だけ報告してください。"` と書けます。Web設定が保存する `json:` 形式は、改行・引用符を保持するための内部形式です。

既定文は「ユーザーは今回答できない状況」として、手元の情報から仮定を明示し、許可済みの作業を続けるようAIへ通知します。独自の自動回答文も、利用者本人の回答とは区別して渡します。未回答を選択肢の選択や承認として扱いません。質問フォームのキャンセルや実行の停止は、引き続き明示的な停止として扱います。期限と動作・回答文は質問の受付開始時に固定し、途中では変更しません。

Codexは通常会話の質問対応時にapp-serverへ接続し、`features.default_mode_request_user_input=true` を指定します。ツール実行の承認要求は自動承認しません。質問キャンセル時はCodexのターンを停止します。Discord・Slackでは「停止しました」と表示し、実行中の操作ボタンを取り除きます。Discordの残り時間は本文の到着が止まっていても定期更新します。途中の本文は表示更新待ちの間に届いた分もまとめて反映します。

対象は通常のWeb・Discord・Slack会話です。シークレット、スケジュール、スラッシュコマンド、外部セッションの遠隔入力など、回答者を確定できない経路は対象外です。Claude Code・Copilot・OpenCodeなどへの質問連携は含みません。Claude Codeの実行方式・ツール設定は従来どおりです。

仕様参照: [Codex App Server](https://developers.openai.com/codex/app-server)。追加のSDK依存はありません。


### Web入力の受付と通信切断からの復帰

通常のWeb会話とDiscord/Slack連携会話では、送信前に受付IDを保存し、サーバーが受付記録を永続化してHTTP 202を返します。AIの応答完了は待ちません。画面を閉じる・受付応答が途切れるだけでは処理を止めず、同じ受付IDで状態を確認します。受付確認中は文章や写真を入力欄へ戻しません。受付前の明確な入力エラーだけを修正用に戻し、受付後のAI処理失敗は履歴上の失敗として扱います。シークレット会話と既存の制御コマンドは専用経路を維持します。

DiscordではAI処理完了後、Webからの本文・入力写真を元チャットへ投稿し、その後に回答・出力ファイルを投稿します。本文の「ユーザー（Web）」「AI：エージェント名」で発言者を区別します。エージェント未選択時は作業ディレクトリ名を使い、Botアカウント名は変更しません。Web利用者の個人名は共有認証から推測しません。AI処理失敗・中断時は完了時配送を行いません。Slackは従来どおり結果だけを投稿します。Webと元チャットでは同じ会話ID、AI文脈、workspace、チャネル設定を使い、同じ実行先への同時入力は二重起動せず拒否します。元チャットが未接続でも既存会話の結果はWebに保存され、AIを再実行せず配送だけを再試行できます。Discordでは元の本文・添付も配送に含みます。外部投稿の成否が不明な場合は自動再投稿しません。新規連携会話の作成にも受付IDを使い、作成応答の欠落で別スレッドを重複作成しないようにします。

再起動後は、受付済みで未開始の処理だけを再開し、実行中だった処理は中断扱いにして自動再実行しません。通常会話の受付・配送記録は`DATA_DIR/conversation-turns`、会話作成記録は`DATA_DIR/conversation-creations`へ保存します。シークレット会話はこれらへ保存しません。ブラウザ側の未確定な送信はsessionStorageへ保持し、同じタブでの再読込に復帰します。無関係なDiscordとSlackの会話を自動で統合する機能ではありません。

### 自動実行の起点と一覧の分類

`POST /api/sessions` は `executionOrigin: "automation"` を指定すると自動実行の起点を保存します。省略時は手動のWeb会話です。`parentAppSessionId` に既存の親会話IDを指定すると、親が自動実行ならその分類を引き継ぎます。子エージェント会話も親の起点を引き継ぎ、本体のWeb予定で新規作成した会話も自動実行になります。既存会話を予定の送信先にしただけでは、その会話全体の起点を書き換えません。

会話一覧とモニターは `executionOrigin` と既存の `scope: "scheduler"` を共通判定します。古い会話のタイトルだけから自動実行とは推測せず、起点を保存していない既存のMail会話はWebに残ります。会話を削除したり、保存済み分類を一括変更したりしません。モニターの完了期間や状態表示は、種類の分類とは別の条件です。
