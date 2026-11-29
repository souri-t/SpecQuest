# SpecQuest

Gitリポジトリの仕様書とソースコードから4択のQuestを作り、回答をきっかけに気づいた認識差異や違和感を記録するローカルアプリです。

## 起動

Docker EngineとDocker Compose 2.24以降がある環境で、このディレクトリから起動します。

```sh
docker compose up --build -d
```

ブラウザーで [SpecQuest](http://127.0.0.1:4173) を開きます。初回は注文管理のサンプルQuestが表示されます。ホスト側のポートを変更する場合は `SPECQUEST_PORT=4180 docker compose up -d` のように指定します。

```sh
docker compose ps
docker compose logs app
docker compose down
```

通常の停止・再作成では、名前付きボリュームにリポジトリの取得データ、SQLiteの記録、Codex認証が残ります。SQLiteとGitデータは `data`、Codex認証は `codex` のボリュームに保存します。

## GitからQuestを作る

「管理」でプロジェクトを作成し、「リポジトリを管理」からGit URLを登録します。画面上部のプロジェクト欄で、リポジトリ、Quest、Discovery Logの表示をまとめて切り替えられます。同じGit URLを別のプロジェクトにも登録できます。以前のデータは「既定プロジェクト」に引き継がれます。

1. 「リポジトリ」でHTTPSのGit URLを登録します。非公開リポジトリには、取得・更新のたびにGitのユーザー名と読み取り用トークンを入力します。
2. ブランチやコミットを選び、ファイルまたはフォルダを指定します。既定ブランチから始まります。履歴に表示されない取得済みコミットは、完全なSHAを指定できます。「Gitを更新」でリモートから最新状態を取得します。
3. 選択したファイルの全文をプレビューします。Markdown、UTF-8テキスト、テキスト付きPDF、Word（.docx）、主要言語のソースコードと設定ファイルを同時に選択できます。PDFの根拠はページ番号、Wordの根拠は抽出テキスト上の行番号です。資料がCodexで一度に処理できる量を超えた場合は、ファイルを絞って再度解析してください。
4. 送信プレビューで解析モデルと推論レベルを選べます。初期値はGPT-6 Luna・低です。資料をCodexへ送信すると、文書上の仕様、実装上の挙動、不一致、判断材料不足を整理した結果と、最大5問の出題案を取得します。引用と回答を確認して、出題する問題を承認します。
5. Questの回答後、認識状態を4種類から選びます。どの選択肢でもコメントは任意です。認識差異の場合は自分の認識を入力します。コメントはQuestの振り返りから読み返せます。認識差異と違和感はDiscovery Logに登録され、出題時のコミットと引用も残ります。

### 問題に図を添える

出題案で「図を追加」または「図を編集」を選び、MermaidまたはPlantUMLの記述と図の説明を入力します。「プレビュー」で表示を確認し、「図を反映」してから問題を承認します。Git内の `.mmd`・`.mermaid`・`.puml`・`.plantuml` も解析対象に選べます。

図は表示時に記述からSVGを生成します。保存するのは図の記述と説明です。Mermaidはブラウザー内、PlantUMLはDockerコンテナ内で描画するため、図の描画に外部サービスは不要です。サンプルQuestの第1問でMermaid、第2問でPlantUMLを試せます。

Gitでは対象コミットのファイルを読み取り、コードやGitフックは実行しません。シンボリックリンク、サブモジュール、Git LFSの実体、画像のみのPDF、8 MiBを超えるファイル、依存フォルダや既知の資格情報ファイルは取り込み対象外です。非公開リポジトリのトークンはGit接続時にだけ使用します。

登録済みリポジトリの画面にある「解析対象の除外設定」から、たとえば `test/` を追加して解析資料から除外できます。この設定はプロジェクト内の全リポジトリに共通で、「管理」からも編集できます。初期値は `.gitignore`、`package-lock.json`、`*.log`、`docs/internal.md`、`src/generated/` です。ファイル名と拡張子は全フォルダに適用され、パスとフォルダはリポジトリのルートから指定します。保存すると取得済みコミットのファイル一覧、プレビュー、解析と再試行に適用されます。リポジトリ単位で保存済みのルールは、プロジェクト単位にまとめて引き継ぎます。

## Codexの認証

AI解析を初めて使うときは、コンテナのCodex CLIを認証します。

```sh
docker compose exec app codex login --device-auth
docker compose exec app codex login status
```

端末に表示された手順で認証します。必要に応じて、ChatGPTアカウントまたはワークスペースの設定で[デバイスコードによるログイン](https://learn.chatgpt.com/docs/auth?surface=cli)を有効にします。

GPT-6 Lunaを推論 `low`、標準速度で使用します。認証の有効性やモデルの利用枠は、ログインしたアカウントに従います。資料のプレビューから解析を開始したときや、Discovery Logで下書き生成を選んだときに、対象の内容をCodexに送ります。

## Discovery LogからIssueに投稿する

GitHub、GitLab、GiteaのIssueに対応します。リポジトリを選び、「Issue連携設定」でサービスを指定します。自社ホストでAPIが標準のパスと異なる場合は、同じホストのHTTPS APIベースURLを入力します。たとえばサブパス上のGitLabでは `https://git.example/team-tools/api/v4` を指定できます。

1. 対象リポジトリのIssueに書き込めるトークンを、リポジトリごとにサーバーの環境変数へ設定します。変数名は `SPECQUEST_ISSUE_TOKEN_` で始めます。Docker Composeでは、このディレクトリの `.env.issues` に `SPECQUEST_ISSUE_TOKEN_TEAM_REPO=...` の形式で設定し、`docker compose up --build -d` で反映します。ローカル実行では `node --env-file=.env.issues build/server/index.js` でも読み込めます。
2. 「Issue連携設定」に変数名を入力して保存します。SQLiteには接続設定と変数名が保存され、トークン値はサーバー環境から読み込みます。Git取得時の読み取り用トークンとCodexのログインは、それぞれの用途で使います。
3. Discovery Logで発見事項を開き、「Issueに書き込む」を選びます。下書きを編集するか、Codexに発見事項と根拠を送って下書きを作ります。接続やキーが未設定でも下書きはコピーできます。
4. 投稿先と本文を確認し、「Issueを作成」または「コメントを投稿」を押します。既存Issueへの追記では、表示されたリポジトリ内のIssue番号を指定します。投稿後は発見事項からIssueを開けます。通信が途切れたときは「投稿結果を確認」で、作成済みのIssueやコメントを探せます。

## 開発と検証

フロントエンドはReact／MUI、APIはExpressで、どちらもTypeScriptで実装しています。ローカルの開発にはNode.js 22.13以降、Git、Popplerの `pdftotext` が必要です。統合テストはさらにOpenSSLとzipを使用します。
Dockerを使わずにPlantUMLの描画を確認するときは、Java 17以降とGraphvizを用意し、`SPECQUEST_PLANTUML_JAR` にPlantUML JARのパスを指定します。

```sh
npm ci
npm run build
npm test
npm start
```

Viteで画面を開発するときは、別のターミナルで `npm start` と `npm run dev` を実行します。テストは一時的なHTTPSのGitリポジトリとCodexのテスト用応答を使うため、モデルの利用枠を消費しません。
