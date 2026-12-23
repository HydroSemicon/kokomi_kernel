# 教科書の編集と再生成

編集対象は chapters の Markdown 原稿である。01-foundations.md に第1章と第2章を収め、以降はファイル名の番号順に読む。図の配置と内容は figures.json、表は tables.json、文献と確認範囲は references.json にある。上位の kernel_guide_ja.md は生成物であり、直接編集すると再生成時に上書きされる。

Python 3.12、Git、Poppler の pdftoppm と NotoSansJP-VF.ttf を用意する。Windows の標準フォントディレクトリ以外では環境変数 FONT_PATH でフォントを指定する。リポジトリのルートで次を実行する。

```powershell
python -m pip install reportlab fonttools pillow pypdf pdfplumber
python -B output/pdf/build_kernel_guide.py
python -B output/pdf/textbook/validate.py --render
```

実装の参照対象、ブランチまたはコミットが変わると生成は停止する。該当する本文、図表、付録の参照位置、build.py の日付を見直し、必要なテストを実施した後で、生成前に次のコマンドで照合用の記録を更新する。

```powershell
python -B output/pdf/build_kernel_guide.py --capture-sources
```

検証用画像と組版記録は tmp/pdfs/kernel-textbook に出力される。all で始まる画像で全体を、fig で始まる画像で図を、p- で始まる画像で個別ページを確認する。自動検証の結果は output/pdf/kernel_guide_validation.json に保存される。図や文献の数を変更した場合は validate.py の期待値も再検討する。検証は通常の Python 実行で行い、assert を無効にする最適化オプションは使用しない。
