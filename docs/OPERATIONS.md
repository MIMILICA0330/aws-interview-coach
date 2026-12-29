# DC English Coach 運用手順書

データセンター業務の日常英会話を練習するアプリ（DC English Coach）の、カード追加・録音づくり・公開の手順です。
人が読んでも、Codex などの AI エージェントが読んでも同じ作業ができるように書いています。

- 公開ページ: https://mimilica0330.github.io/aws-interview-coach/
- 合言葉のゲート: `access.js`（本格的な認証ではなく、誤って開かれないための簡易なものです）

---

## 1. 全体のしくみ

| ファイル | 役割 |
|---|---|
| `index.html` | 画面の骨組み。読み込むファイルに `?v=dcNN` を付けています |
| `app.js` | アプリ本体（画面の切り替え・再生・連続ヒヤリングなど） |
| `content.js` | **会話カードのデータ**（`window.CATEGORIES` と `window.DEFAULT_CARDS`） |
| `styles.css` / `fixes.css` | 見た目 |
| `sw.js` | オフライン用（サービスワーカー）。毎回サーバーに最新かを確かめてから使います |
| `audio/` | 録音（MP3）。`{カードid}-{q,a,qja,aja}-{文章のハッシュ}.mp3`、連続ヒヤリング用の `track-{en,ja,mix}-*.mp3`、無音の `silence-*.mp3` |
| `audio-files.js` | 用意できている録音の一覧（**自動生成。手で編集しない**） |
| `audio-tracks.js` | 連続ヒヤリング用の音声と、各カードの開始・終了の秒数（**自動生成。手で編集しない**） |
| `tools/generate_audio.py` | Gemini で録音を作り、上の2つの一覧と連続ヒヤリング用の音声を作り直すスクリプト |
| `tools/check_cards.js` | カードのデータの確認 |
| `tools/check_audio.py` | 録音の確認 |

### 公開の流れ
1. 作業用のブランチで変更してコミットする
2. `main` ブランチに push すると、GitHub Pages が自動で公開する（1〜5分）
3. iPhone の Safari では、タブを閉じて URL を開き直すと確実に新しい版になる
   （アプリは、3時間以上たってから画面に戻ったときにも自動で読み込み直します）

---

## 2. 会話カードを追加・修正する

### 2-1. カードの形
`content.js` の `window.DEFAULT_CARDS` に、次の形で追加します。

```js
{
  id: "bbu-arrival",                 // 半角小文字・数字・ハイフン。全カードで重複しないこと
  title: "当日、サプライヤーが到着した",   // カードの見出し（日本語）
  category: "BBU搬入（ストックルーム）",   // window.CATEGORIES のどれか
  partner: "BBUサプライヤー（ドライバー）", // 話し相手の役割
  question: "Hi, we're here with the battery delivery.",  // 相手のセリフ（英語）
  questionJa: "こんにちは、バッテリーの納品に来ました。",
  answer: "Welcome. Please check in at the security desk with your photo ID first. Your names are on the visitor list.",
  answerJa: "ようこそ。まず警備受付で、写真付きの身分証を見せて受付してください。お名前は来訪者リストに載っています。",
  keyPhrases: ["check in at the security desk with your photo ID", "Your names are on the visitor list"],
  scene: "当日、サプライヤーが到着した場面です。",
  tip: "事前登録してあることを伝えると、相手も安心して受付できます。",
  followUps: ["Thanks. Where should we park the truck?（ありがとうございます。トラックはどこに停めればいいですか？）"]
}
```

### 2-2. 書き方のルール
- **英語は短く、現場で本当に言う自然な言い方**にする。返答（answer）は1〜3文。
- **keyPhrases は answer の中の文字と完全に一致**させる（赤太字にする部分）。
- 日本語（title / scene / tip / 訳）は、**専門用語を平易な日本語に言い換え**、です・ます調にする。英語の言い回しの意味を tip で説明する。
- **機密情報を入れない**：施設名・施設番号・社内システム名・実在の人名は書かない。一般的な用語にとどめる。
- 数字の例（重さ・時間・件数）は、一般的な例として自然な値にする。

### 2-3. カテゴリ（シリーズ）を増やすとき
- `window.CATEGORIES` の**一番後ろに追加**する。
  カード番号（例：`023-001`）は「カテゴリの順番-カテゴリ内の順番」で自動で付くため、途中に入れると既存カードの番号がずれる。
- 1シリーズ8〜12枚くらいで、「準備 → 本番 → 後片付け・報告」のように流れに沿って並べると練習しやすい。

### 2-4. 確認
```bash
node tools/check_cards.js
```
「問題はありません。」と出ればOK。

> 録音がまだないカードも、アプリではスマホの読み上げ音声で再生できます（連続ヒヤリングでは録音ができるまで飛ばされます）。

---

## 3. 録音（音声）を作る

### 3-1. 準備（最初の1回）
- `ffmpeg`、`python3`（`requests` ライブラリ）、`node` が使えること
- **Gemini の API キー**を環境変数 `GEMINI_API_KEY` に設定する
  （Google AI Studio で作成。リクエストのヘッダー `x-goog-api-key` で送られます）
- ネットワークで `generativelanguage.googleapis.com` に接続できること

### 3-2. 作る
```bash
python3 tools/generate_audio.py --dry-run   # 作る予定の件数だけ表示
python3 tools/generate_audio.py             # 足りない録音を作る
```
- カードごとに4つ作る：`q`（相手・英語）、`a`（返答・英語）、`qja` / `aja`（日本語訳）
- 声：相手は `Charon`、自分は `Achernar`（`VOICES`）。モデルは `gemini-3.8-flash-tts`（`DEFAULT_MODEL`）
- **英語を先に**、日本語訳を後に作る
- 最後に自動で次を行う：
  - `audio-files.js` を書き出す
  - 連続ヒヤリング用の音声を、聞き方ごとに1本ずつ作り直し、`audio-tracks.js` を書き出す
    - `en`：英語のみ／`ja`：英語のあとに日本語訳をまとめて／`mix`：1文ごとに英語→日本語訳を交互に／`reverse`：1文ごとに日本語訳→英語を交互に（返答の英語の前に3秒考える）
    - 聞き方の並びは `tools/generate_audio.py` の `TRACK_LAYOUTS`、画面の選択肢は `app.js` の `LISTEN_MODES`（キーの名前をそろえる）
  - 使われなくなった古い録音を消す（連続ヒヤリング用の音声は、ひとつ前の版を1回分残す）
- 文章を直したカードは、ファイル名のハッシュが変わるので、自動でその分だけ作り直される

### 3-3. 1日の上限
- Gemini の今の契約（Tier 1）では、**1モデルあたり1日約100件まで**（再試行の分も数えられるようで、実際は80〜90件程度）。
- 上限に達すると、スクリプトは**それまでの分を保存してきれいに止まる**。翌日（日本時間17時ごろにリセット）にもう一度実行すれば続きから作る。

### 3-4. 確認（必ず行う）
```bash
python3 tools/check_audio.py
```
「問題はありません。」と出ればOK（全件を調べるので数分かかる）。

### 3-5. 既存の録音に雑音が残る場合

末尾の判定は、MP3の末尾からではなく先頭から20msずつ区切ります。端数による判定のずれを避け、短い無音の後の大きな雑音を検出します。小さな息や語尾を切らない条件は `tools/test_tail_noise.py` で確認できます。

```bash
python3 tools/test_tail_noise.py
python3 tools/repair_audio.py          # 検出のみ
python3 tools/repair_audio.py --apply  # 既存の録音を修復
python3 tools/generate_audio.py --tracks-only
python3 tools/check_audio.py
```

音声を修復したら `AUDIO_CACHE` と `TRACK_VERSION` も更新してください。

### 3-6. 注意
- **`generate_audio.py` を同時に2つ動かさない**。先に終わったほうが、もう一方の作った録音を「不要」と判断して消してしまう。
- 連続ヒヤリング用の音声の作り方を変えたら、`TRACK_VERSION` を1つ上げる。
- 作成済みの録音を作り直した（中身を差し替えた）ときは、`app.js` の `AUDIO_CACHE` の番号を1つ上げる（端末に保存された古い音声を捨てさせるため）。

---

## 4. アプリ本体を変更したとき

変更を確実に iPhone に届けるため、次を更新する。
1. `app.js` の `APP_VERSION`（設定画面の下に「アプリの版」として表示される）
2. `index.html` の `?v=dcNN` の番号（すべて同じ番号に揃えて1つ上げる）
3. `sw.js` の `CACHE_NAME` の番号と、`app.js` の `navigator.serviceWorker.register("sw.js?v=...")` の番号

確認：
```bash
node --check app.js && node --check sw.js
node tools/check_listening.js  # 各モードの連続音声と読み上げの順番を確認
```

---

## 5. なぜこういう作りになっているか（**変更しないこと**）

iPhone で実際に起きた問題への対策です。「複雑だから簡単にしよう」と元に戻すと、問題が再発します。

| 作り | 理由 |
|---|---|
| 連続ヒヤリングは、**全カードを1本につなげた音声を流し続け、カードの切り替えは再生位置を動かすだけ**（`app.js` の `trackPlayer` / `syncTrack`） | iPhone は、画面を押した瞬間以外にアプリが新しく音を鳴らし始めるのを止める。1文ずつ再生を始める作りでは、2つ目以降が鳴らなかった |
| 録音を作るとき、**最後の約0.2秒の雑音を切り取る**（`trim_tail_noise`。MP3にした後の音で判定） | Gemini の音声は、すべての録音の最後に大きな「ザッ」という雑音が付く。Gemini から届いたままの音では見分けにくく、MP3にした後なら確実に見分けられる |
| 連続ヒヤリング用の音声に、**30Hz・約-52dBの聞こえない重低音を全体に敷く**（`KEEPALIVE_*`） | 有線イヤホンの変換アダプターは、完全な無音が続くと休み、次の言葉の頭が欠ける |
| 各録音の**先頭に0.3秒の無音** | 再生を始めた直後に出だしが欠けないようにするため |
| 録音は**ファイル名に文章のハッシュ**を入れ、アプリも同じ計算（`textHash`）をして一致するものだけ使う | 文章を直したのに古い音声が流れるのを防ぐ |
| 連続ヒヤリング用の音声は**ひとつ前の版を1回分残す**／再生に失敗したら最新か確かめて**自動で読み込み直す**／**3時間以上たって画面に戻ったら自動で読み込み直す** | Safari のタブを開きっぱなしにすると、前日の（消えた）音声ファイルを探して再生できなかった |
| サービスワーカーは、毎回サーバーに最新かを確かめる（`cache: "no-cache"`）。`audio/` はサービスワーカーを通さない | 古い内容が残り続けるのを防ぐ。iPhone の音声再生はサービスワーカー経由と相性が悪い |
| 録音がないカードは、端末の読み上げ音声で再生する | 自分で追加したカード（アプリの「＋追加」）は録音がないため |

---

## 6. よくある作業の流れ（まとめ）

```bash
# 1) content.js にカードを追加（必要なら CATEGORIES の一番後ろにカテゴリを追加）
node tools/check_cards.js

# 2) 録音を作る（API キーが必要。上限に達したら翌日もう一度）
python3 tools/generate_audio.py
python3 tools/check_audio.py

# 3) 作業ブランチにコミットし、公開する
git add -A
git commit -m "Add <シリーズ名> conversation series"
git push origin HEAD                # 作業ブランチ
git push origin HEAD:main           # 公開（GitHub Pages が自動で更新）
```
