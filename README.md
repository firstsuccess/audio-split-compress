# もんじゃ音声ファイル分割・圧縮サービス

録音の文字起こし前処理に使う無料の静的Webツールです。MP3とAAC-LCのM4Aをブラウザ内で圧縮または無劣化分割し、個別ファイルやZIPで保存できます。日本語・英語・簡体字中国語に対応します。

- 公開サービス [first-success.com/portfolio/audio-split-compress/](https://first-success.com/portfolio/audio-split-compress/)
- ソースコード [firstsuccess/audio-split-compress](https://github.com/firstsuccess/audio-split-compress)

## 起動とビルド

Node.js 22.12以降を使用します。

```sh
npm ci
npm run dev
npm run build
npm run preview
npm run release
```

`dist/`の中身、または`audio-split-compress.zip`を公開先の`audio-split-compress/`に展開します。ZIPを展開すると直下に`index.html`が置かれます。JavaScriptとCSSのパスは相対指定です。HTTPSと標準のJavaScript MIME設定で配信してください。

公開用ZIPは `npm run release` で作成します。対応ソースとして`licenses/application-source.zip`と`licenses/lamejs-source.zip`を同梱しています。エンコーダーの差し替えと再ビルドの手順は[第三者ライセンス](THIRD_PARTY_LICENSES.md)を参照してください。リポジトリ公開後の文言は`src/main.js`の`published`を切り替えてビルドします。

## 使用ライブラリ

MP4Box.js 2.6.0、@breezystack/lamejs 1.2.7、mpg123-decoder 1.0.3、fflate 0.8.4、Vite 8.4.4。LAMEの出力を全ビットレートで24 kHzに固定する設定をビルド時に適用します。

## 最低限のテスト

Windows Chrome 159で人工音声を処理し、Windows Edge 159で短いMP3の圧縮とダウンロードを確認しました。出力の独立デコード・形式・継続時間はローカルのFFmpeg・FFprobeでも確認しました。

| No. | 確認内容 | 結果 |
| --- | --- | --- |
| 1–3 | MP3 32・48 kbps、AAC 64 kbpsの圧縮のみ | 各1ファイル。24 kHz・モノラル・指定CBR |
| 4–5 | MP3 CBR・VBRの無劣化分割 | CBRは全フレーム一致、最大358.992秒。VBRは安全に分割できない旨を表示 |
| 6–7 | AACの無劣化分割、圧縮＋分割 | 最大358.955秒・358.944秒。圧縮前後のサンプル数・識別音と、無劣化分割のAACサンプル列を確認 |
| 8 | MP3の圧縮＋分割 | 最大358.944秒。両ファイルを結合したデコード後のサンプル数を確認 |
| 9 | 約60分のAACの両分割モード | 最大3,598.933秒・3,598.944秒。余り、AACサンプル列、圧縮版のデコード総サンプル数と識別音を確認 |
| 10–13 | ZIP、破損入力、キャンセルと再実行、3言語 | ZIP名と各ファイルの内容一致、エラー表示、再実行、入力選択の維持を確認 |
| 14–15 | カウンター失敗と通信 | モックが503を返す同一ページで圧縮・保存に成功。静的ファイルの取得とモックへのPOSTのみを観測 |

iPhone・iPad・Android・macOS実機および実際のボイスメモ由来ファイルは未検証です。AAC-LCの人工音声で代替しました。

## 既知の制約

- MP3無劣化分割は、ビットリザーバーが閉じ、デコーダーの履歴をリセットできる無音フレームがある境界に限ります。上限を超えるXing・Info・VBRI付きMP3など、境界を保証できない場合は圧縮＋分割を案内します。
- M4Aは単一トラックのAAC-LCを対象とします。連続タイムスタンプと単一の通常編集に対応し、特殊な編集やフラグメント構造は対象外です。AACの分割境界ではプリロール用のサンプルを含め、編集リストで再生区間から除外します。
- 入力は最大1 GiBです。Web Audioの一括デコードは推定メモリ量に応じて制限します。一括デコード中にキャンセルした場合、ブラウザ内部のデコードは完了まで継続する場合があります。ZIPはモバイル判定時80 MiB、その他350 MiBを超えると個別保存をご案内します。
- 20 MBは見積もりの注意表示に用いる参考値です。添付上限は利用先で確認してください。処理の成否は端末のメモリとブラウザのデコード機能に依存します。

## アクセスカウンター

本番URLでページを開いた際に、既存の`POST /api/counter.php?app=audio-split-compress`を1回呼び出します。本番で同識別子が未登録の場合は公開前に既存API側の手順に従って登録してください。識別子の登録状態と本番APIの応答は未確認です。

GPL-3.0-or-later。Copyright (c) 2026 First Success G.K.