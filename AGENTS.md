# AGENTS.md

このリポジトリは、データセンター業務の日常英会話を練習するアプリ「DC English Coach」です（GitHub Pages で公開する静的な Web アプリ）。
作業を始める前に、必ず **`docs/OPERATIONS.md`** を読んでください。手順と、変更してはいけない作りの理由が書いてあります。

## 利用者について
- 利用者はエンジニアではありません。説明は**日本語（です・ます調）**で、専門用語は平易な日本語に言い換えてください。
- 一時しのぎではなく、根本的でシンプルな解決策を選んでください。

## よくある作業
- **会話カードの追加・修正**：`content.js` を編集 → `node tools/check_cards.js`
- **録音（音声）づくり**：`python3 tools/generate_audio.py` → `python3 tools/check_audio.py`
  （環境変数 `GEMINI_API_KEY`、`ffmpeg`、`generativelanguage.googleapis.com` への接続が必要。1日の上限あり）
- **公開**：`main` ブランチに push すると GitHub Pages が自動で更新します

## 守ること
- 新しいカテゴリは `window.CATEGORIES` の**一番後ろ**に追加する（途中に入れると既存カードの番号がずれる）。
- `audio-files.js` と `audio-tracks.js` は自動生成。**手で編集しない**。
- `tools/generate_audio.py` を**同時に2つ動かさない**（後片付けの処理が、もう一方の作った録音を消してしまう）。
- 連続ヒヤリングの「1本の音声を流して再生位置を動かす」作り、録音の最後の雑音の切り取り、聞こえない重低音、自動の読み込み直しは、iPhone で実際に起きた問題への対策です。**簡単にするために元に戻さない**（理由は `docs/OPERATIONS.md` の5章）。
- 機密情報（施設名・施設番号・社内システム名・実在の人名）をカードに書かない。
- アプリ本体を変えたら、`APP_VERSION`、`index.html` の `?v=` 番号、`sw.js` の `CACHE_NAME` を更新する。
- `tools/__pycache__/` などの一時ファイルはコミットしない。
