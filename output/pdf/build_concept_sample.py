from pathlib import Path
import hashlib
import html
import json
import math
import re
import subprocess

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Flowable, Paragraph, Spacer

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
TMP = ROOT / "tmp" / "pdfs" / "concept-sample"
DATE = "2026-12-17"
PDF = OUT / "sociable_robot_concepts_sample_ja.pdf"
SOURCE = OUT / "sociable_robot_concepts_sample_ja.md"
MANIFEST = OUT / "sociable_robot_concepts_sample_sources.json"
REPORT = TMP / "layout.json"
W, H = A4
LEFT = 48
CW = W - 96
TOP = H - 59
BOTTOM = 96

NAVY = colors.HexColor("#20374B")
INK = colors.HexColor("#263440")
MUTED = colors.HexColor("#596B78")
TEAL = colors.HexColor("#176E7A")
LINE = colors.HexColor("#C8D6DC")
PALE = colors.HexColor("#F0F5F6")
WARM = colors.HexColor("#FAF5EB")
pdfmetrics.registerFont(TTFont("Japanese", "C:/Windows/Fonts/meiryo.ttc", subfontIndex=0))
pdfmetrics.registerFont(TTFont("JapaneseBold", "C:/Windows/Fonts/meiryob.ttc", subfontIndex=0))
pdfmetrics.registerFontFamily("Japanese", normal="Japanese", bold="JapaneseBold", italic="Japanese", boldItalic="JapaneseBold")
ST = {
    "body": ParagraphStyle("body", fontName="Japanese", fontSize=10.5, leading=17.3,
                           textColor=INK, wordWrap="CJK", spaceAfter=7),
    "heading": ParagraphStyle("heading", fontName="JapaneseBold", fontSize=19, leading=28,
                              textColor=NAVY, wordWrap="CJK", spaceAfter=13),
    "h2": ParagraphStyle("h2", fontName="JapaneseBold", fontSize=11.8, leading=19,
                         textColor=NAVY, wordWrap="CJK", spaceBefore=8, spaceAfter=5),
    "caption": ParagraphStyle("caption", fontName="Japanese", fontSize=8.3, leading=12,
                              textColor=MUTED, wordWrap="CJK", spaceAfter=8),
    "reference": ParagraphStyle("reference", fontName="Japanese", fontSize=7.6, leading=11.2,
                                textColor=MUTED, wordWrap="CJK"),
}

READINGS = {
    "book": {
        "label": "Breazeal（2002）Designing Sociable Robots〔出版社による紹介〕",
        "title": "Designing Sociable Robots", "author": "Cynthia Breazeal", "year": 2002,
        "url": "https://mitpress.mit.edu/9780262524315/designing-sociable-robots/",
    },
    "framework": {
        "label": "MIT Kismet資料「全体構造」", "title": "The framework",
        "url": "https://groups.csail.mit.edu/lbr/sociable/kismet.html",
    },
    "socializing": {
        "label": "MIT Kismet資料「人との相互作用の調整」", "title": "Socializing with people",
        "url": "https://groups.csail.mit.edu/lbr/sociable/regulating-interaction.html",
    },
    "homeostasis": {
        "label": "MIT Kismet資料「恒常性による調整」", "title": "Homeostatic regulation mechanisms",
        "url": "https://groups.csail.mit.edu/lbr/sociable/homeostatic-regulation.html",
    },
    "motivation": {
        "label": "Breazeal（1998）動機づけと相互作用の研究",
        "title": "A Motivational System for Regulating Human-Robot Interaction",
        "url": "https://web.media.mit.edu/~cynthiab/Papers/BreazealAAAI98.pdf",
    },
    "emotions": {
        "label": "MIT Kismet資料「感情」", "title": "Emotions",
        "url": "https://groups.csail.mit.edu/lbr/sociable/emotions.html",
    },
    "attention": {
        "label": "MIT Kismet資料「視覚的注意」", "title": "Visual attention",
        "url": "https://groups.csail.mit.edu/lbr/sociable/visual-attention.html",
    },
    "behavior": {
        "label": "MIT Kismet資料「行動システム」", "title": "The behavior system",
        "url": "https://groups.csail.mit.edu/lbr/sociable/behavior.html",
    },
    "brooks": {
        "label": "Brooks（1991）表現に依存しない知能の設計, pp.139-140",
        "title": "Intelligence without representation",
        "url": "https://people.csail.mit.edu/brooks/papers/representation.pdf",
    },
    "feedback": {
        "label": "Åström・Murray, Feedback Systems（フィードバックの教科書）第1章",
        "title": "Feedback Systems: An Introduction for Scientists and Engineers, Chapter 1",
        "url": "https://www.cds.caltech.edu/~murray/books/AM08/pdf/am08-intro_28Sep12.pdf",
    },
    "longterm": {
        "label": "Breazeal（2004）人とロボットの相互作用, §IV-A, p.183",
        "title": "Social Interactions in HRI: The Robot View",
        "url": "https://arl.human.cornell.edu/879Readings/Breazeal2004.pdf",
        "author_page": "https://www.media.mit.edu/publications/social-interactions-in-hri-the-robot-view-2/",
    },
}

CAPTIONS = {
    "interaction": "図1　身体の制約を含む相互作用の概念図。人の反応を含む関係は破線で示す。以降の発話も、実際の生成結果ではなく説明用の例である。",
    "perception": "図2　人物の存在と名前の識別を分けて保持する例。画像処理は外部サービスが担い、カーネルは時刻と出所のある報告を受け取る。",
    "world": "図3　32℃の測定から会話の材料を作る経路。値を保持する段階と、設定に従って意味を分類する段階を区別する。",
    "freshness": "図4　温度の更新が止まった場合。期限切れの測定値が残っていても、現在の温熱の判断には用いない。",
    "motivation": "図5　一般的な温度調節の循環と、現在の必要度・候補生成の範囲。上下は同一の実装経路ではない。",
    "expression": "図6　外部の内部状態信号から話し方の指示を作る例。言語モデルが実際に表す声の特徴は、別に評価する必要がある。",
    "attention": "図7　カメラ質問の二つの入口と、その後の情報の流れ。同じ発言からの確認はまとめて扱う。赤いカップは説明用の場面設定。",
    "feedback": "図8　操作案、実行予定、実行結果を区別する経路。ここでの成功はコントローラーの受理までを示す。",
    "memory": "図9　原文から採用済み記憶を作り、後の会話で利用する例。抽出・照合・検索の各結果は条件付きであり、常にこの結果になるとは限らない。",
    "cough": "図10　検出を有効にした会話中の処理例。声かけの文章と人の反応は例示であり、破線部分は人を含む相互作用の想定である。",
}


def inline(text):
    text = html.escape(text)
    return re.sub(r"\*\*(.*?)\*\*", r"<b>\1</b>", text)


def para(text, style="body"):
    return Paragraph(inline(text), ST[style])


class Figure(Flowable):
    def __init__(self, kind):
        super().__init__()
        self.kind = kind
        self.width = CW
        self.height = {"interaction": 151, "perception": 155, "world": 151, "freshness": 166,
                       "motivation": 190, "expression": 157, "attention": 220,
                       "feedback": 203, "memory": 210, "cough": 193}[kind]

    def draw(self):
        c = self.canv
        h = self.height
        scale = CW / 500
        c.saveState()
        c.scale(scale, 1)

        def node(x, y, w, hh, title, subtitle="", decision=False, conceptual=False):
            c.setStrokeColor(LINE)
            c.setFillColor(WARM if decision else PALE)
            c.setLineWidth(0.8)
            c.setDash(3, 2) if conceptual else c.setDash()
            if decision:
                path = c.beginPath()
                path.moveTo(x+w/2, y+hh)
                path.lineTo(x+w, y+hh/2)
                path.lineTo(x+w/2, y)
                path.lineTo(x, y+hh/2)
                path.close()
                c.drawPath(path, fill=1, stroke=1)
            else:
                c.roundRect(x, y, w, hh, 5, stroke=1, fill=1)
            c.setDash()
            padding = 25 if decision else 12
            q = Paragraph(inline(title), ParagraphStyle("nt", fontName="JapaneseBold", fontSize=9.1,
                          leading=12, textColor=NAVY, alignment=1, wordWrap="CJK"))
            sw = w-padding
            _, qh = q.wrap(sw, hh)
            sub = Paragraph(inline(subtitle), ParagraphStyle("ns", fontName="Japanese", fontSize=8.1,
                            leading=10.8, textColor=INK, alignment=1, wordWrap="CJK")) if subtitle else None
            sh = sub.wrap(sw, hh)[1] if sub else 0
            block = qh + (3+sh if sub else 0)
            if block > hh - (8 if not decision else 13):
                raise ValueError(f"Node too small: {self.kind}: {title}, {block}/{hh}")
            base = y + (hh-block)/2
            q.drawOn(c, x+padding/2, base+(sh+3 if sub else 0))
            if sub:
                sub.drawOn(c, x+padding/2, base)

        def arrow(points, dashed=False, label="", label_at=None):
            c.setLineWidth(1.1)
            c.setStrokeColor(MUTED if dashed else TEAL)
            c.setDash(3, 2) if dashed else c.setDash()
            p = c.beginPath()
            p.moveTo(*points[0])
            for xy in points[1:]:
                p.lineTo(*xy)
            c.drawPath(p)
            c.setDash()
            (x1,y1),(x2,y2) = points[-2:]
            a=math.atan2(y2-y1,x2-x1)
            z=4.5
            c.line(x2,y2,x2-z*math.cos(a-.48),y2-z*math.sin(a-.48))
            c.line(x2,y2,x2-z*math.cos(a+.48),y2-z*math.sin(a+.48))
            if label:
                x,y=label_at or ((x1+x2)/2, (y1+y2)/2+5)
                c.setFillColor(MUTED)
                c.setFont("Japanese", 7.7)
                c.drawCentredString(x,y,label)

        def note(text, x, y, size=8):
            c.setFont("Japanese",size)
            c.setFillColor(MUTED)
            c.drawString(x,y,text)

        k=self.kind
        if k=="interaction":
            node(22,94,208,49,"人がカップを示す","カメラの端にあり、一部が見えない",conceptual=True)
            node(270,94,208,49,"ロボットが画像を確認する","何が見えるかを判断する")
            node(270,12,208,49,"見えにくさを伝える","「少し中央に見せてください」（例）")
            node(22,12,208,49,"人が持ち方を変える","次に得られる画像が変わる",conceptual=True)
            arrow([(230,119),(270,119)])
            arrow([(374,94),(374,61)])
            arrow([(270,36),(230,36)],dashed=True)
            arrow([(126,61),(126,94)],dashed=True,label="再び見せる",label_at=(164,76))
        elif k=="perception":
            node(0,101,138,46,"カメラ画像","画像の中に人物が写る")
            node(175,101,150,46,"外部Vision","人物を検出し、追跡する")
            node(362,101,138,46,"観測の報告","番号7／名前は未確認")
            arrow([(138,124),(175,124)])
            arrow([(325,124),(362,124)])
            node(362,10,138,51,"状態として保持","時刻・出所・確信度")
            node(0,10,290,51,"確認できることの範囲","人物の観測はある。誰かは未確認。")
            arrow([(431,101),(431,61)])
            arrow([(362,36),(290,36)])
        elif k=="world":
            node(0,98,150,47,"センサーの測定","32℃／10:00:00")
            node(175,98,150,47,"状態として保持","32℃＋単位・時刻・由来")
            node(350,98,150,47,"規則で分類","31℃以上 → hot（暑い）")
            arrow([(150,121),(175,121)])
            arrow([(325,121),(350,121)])
            node(45,10,410,50,"Liveへ定性的な状態を共有","「部屋は暑い？」という問いに答える材料になる")
            arrow([(425,98),(425,77),(250,77),(250,60)])
        elif k=="freshness":
            node(0,109,150,47,"最後の温度観測","10:00:00に32℃")
            node(177,99,146,67,"観測から15秒以内？",decision=True)
            node(350,109,150,47,"10秒後：期限内","known／測定値を使える")
            arrow([(150,132),(177,132)])
            arrow([(323,132),(350,132)],label="はい",label_at=(337,143))
            node(177,9,146,49,"16秒後：期限切れ","stale／古い値は保持")
            node(350,9,150,49,"現在の温熱は不明","世界モデルはunknown")
            arrow([(250,99),(250,58)],label="いいえ",label_at=(274,77))
            arrow([(323,34),(350,34)])
            note("前提：その後の更新なし",0,39)
        elif k=="motivation":
            note("一般的な温度調節の例（概念）",0,181)
            node(0,122,140,43,"温度を測る","目標との差を調べる",conceptual=True)
            node(180,122,140,43,"冷暖房を調整する","温度へ働きかける",conceptual=True)
            node(360,122,140,43,"温度が変わる","結果を再び測る",conceptual=True)
            arrow([(140,143),(180,143)],dashed=True)
            arrow([(320,143),(360,143)],dashed=True)
            arrow([(430,122),(430,108),(70,108),(70,122)],dashed=True)
            note("現在のカーネルの例（実装）",0,84)
            node(0,15,112,53,"温熱：暑い","32℃ → hot")
            node(129,15,112,53,"必要度0.9","優先順位の材料")
            node(258,15,112,53,"調整の検討候補","すぐに操作しない")
            node(387,15,112,53,"自動送信は無効","同梱設定の既定値")
            for x in (112,241,370):
                arrow([(x,41),(x+17,41)])
        elif k=="expression":
            node(0,103,150,47,"外部の内部状態信号","intoxication（酔い）= 0.5")
            node(175,103,150,47,"値を保持する","更新時刻も保持")
            node(350,103,150,47,"話し方用に分類","現在値は「軽い酔い」")
            arrow([(150,126),(175,126)])
            arrow([(325,126),(350,126)])
            node(350,10,150,53,"Liveへ話し方を指示","少しゆっくり／語尾を柔らかく")
            node(0,10,285,53,"音声会話での表出","声の変化が人にどう伝わるかは評価の対象")
            arrow([(425,103),(425,63)])
            arrow([(350,36),(285,36)])
        elif k=="attention":
            node(150,183,200,31,"人「これ何？」")
            node(40,126,180,39,"文字起こしから質問を検出","カメラ質問の定型に一致")
            node(280,126,180,39,"Liveが確認を委譲","身体側の仕事として依頼")
            arrow([(250,183),(250,175),(130,175),(130,165)])
            arrow([(250,175),(370,175),(370,165)])
            node(150,69,200,39,"カメラ画像を一枚取得","同じ発言の確認をまとめる")
            arrow([(130,126),(130,116),(250,116),(250,108)])
            arrow([(370,126),(370,116),(250,116),(250,108)])
            node(40,8,180,42,"Responsesで画像を確認","赤いカップを説明する例")
            node(280,8,180,42,"Liveへ説明を返す","「カップに見えます」（応答例）")
            arrow([(250,69),(250,60),(130,60),(130,50)])
            arrow([(220,29),(280,29)])
        elif k=="feedback":
            node(0,148,145,45,"人の依頼","「LEDを青にして」")
            node(170,148,145,45,"モデルの操作案","色を青にするという提案")
            node(340,140,145,61,"形式・許可などの検査",decision=True)
            arrow([(145,171),(170,171)])
            arrow([(315,171),(340,171)])
            node(340,71,145,45,"実行予定を保存・送信","カーネル → 機体")
            node(170,71,145,45,"コントローラーの返答","HTTP受理／例外など")
            node(0,71,145,45,"結果を保存","成功・失敗などを記録")
            arrow([(412,140),(412,116)],label="許可",label_at=(432,124))
            arrow([(340,94),(315,94)])
            arrow([(170,94),(145,94)])
            node(0,7,315,39,"Liveへ確認結果を戻す","実行結果を会話の材料にする")
            node(340,7,145,39,"不許可なら送信しない","拒否の理由を記録")
            arrow([(72,71),(72,46)])
            arrow([(485,171),(497,171),(497,27),(485,27)],label="不許可",label_at=(468,126))
            arrow([(340,27),(315,27)])
        elif k=="memory":
            node(0,156,155,45,"ユーザーの原文を保存","「紅茶が好き。覚えて」")
            node(173,156,154,45,"モデルが記憶候補を提案","「ユーザーは紅茶が好き」")
            node(345,156,155,45,"根拠を原文へ対応付ける","カーネルが参照を復元")
            arrow([(155,178),(173,178)])
            arrow([(327,178),(345,178)])
            node(345,82,155,45,"別の依頼で本文を照合","原文が候補を支持するか")
            node(173,82,154,45,"採用条件を確認","明示性・矛盾などを検査")
            node(0,82,155,45,"条件を通れば採用済み","元の発言との対応を残す")
            arrow([(422,156),(422,127)])
            arrow([(345,104),(327,104)])
            arrow([(173,104),(155,104)])
            node(0,7,500,46,"後日の関連検索 → 会話の材料へ","「私が好きな飲み物は？」／記憶が選ばれた場合の応答例：「紅茶ですね」")
            arrow([(77,82),(77,53)])
        elif k=="cough":
            node(0,140,145,45,"近くの咳らしい音の報告","誰が咳をしたかは未特定")
            node(173,140,154,45,"古さ・重複などを検査","有効な新しい報告を扱う")
            node(350,132,135,61,"反応間隔が経過？",decision=True)
            arrow([(145,162),(173,162)])
            arrow([(327,162),(350,162)])
            node(350,63,135,43,"Responsesへ依頼","短い声かけの案")
            node(173,63,154,43,"Liveへ返す","「大丈夫？ 少し休む？」（例）")
            node(0,63,145,43,"人が応答する","「話を続けよう」（例）",conceptual=True)
            arrow([(417,132),(417,106)],label="経過",label_at=(439,116))
            arrow([(350,85),(327,85)])
            arrow([(173,85),(145,85)],dashed=True)
            node(0,6,327,33,"人の返答を受けて会話を続ける（想定）",conceptual=True)
            arrow([(72,63),(72,39)],dashed=True)
            node(350,6,135,33,"間隔内は観測のみ記録")
            arrow([(485,162),(497,162),(497,22),(485,22)])
        c.restoreState()


def source_snapshot():
    paths = [ROOT / x for x in ("AGENTS.md", "README.md", "package.json", "config.json", "alice.js", "control_prompt.md")]
    paths += sorted((ROOT/"src").rglob("*.js"))
    paths += sorted((ROOT/"dashboard").glob("*.js"))
    paths += sorted((ROOT/"test").glob("*.js"))
    return {
        "date": DATE,
        "branch": subprocess.check_output(["git","branch","--show-current"],cwd=ROOT,text=True).strip(),
        "head": subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,text=True).strip(),
        "scope": "Current working tree, including any uncommitted implementation changes",
        "source_files": {p.relative_to(ROOT).as_posix(): {
            "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            "lines": len(p.read_text(encoding="utf-8-sig").splitlines()),
        } for p in paths},
        "readings": READINGS,
    }


def implementation_refs(raw):
    result=[]
    for ref in raw.split(" | "):
        file, _, symbol = ref.partition("@")
        path=ROOT/file
        lines=path.read_text(encoding="utf-8-sig").splitlines()
        hits=[i for i,line in enumerate(lines,1) if line.strip().startswith(symbol)]
        if not hits:
            hits=[i for i,line in enumerate(lines,1) if symbol in line]
        if not hits:
            raise ValueError(f"Missing source reference: {ref}")
        result.append(f"{file}:{hits[0]}")
    return "実装参照（リポジトリ基準）: "+" / ".join(result)


def page_blocks(title, body):
    blocks=[para(title,"heading")]
    reading=[]
    refs=""
    lines=body.strip().splitlines()
    i=0
    while i<len(lines):
        text=lines[i].strip()
        if not text:
            i+=1
            continue
        if text.startswith("@reading "):
            reading=text[9:].split()
            i+=1
        elif text.startswith("@implementation "):
            refs=implementation_refs(text[16:])
            i+=1
        elif text.startswith("@figure "):
            key=text[8:]
            blocks += [Spacer(1,4),Figure(key),Spacer(1,5),para(CAPTIONS[key],"caption")]
            i+=1
        elif text.startswith("## "):
            blocks.append(para(text[3:],"h2"))
            i+=1
        else:
            paragraph=[text]
            i+=1
            while i<len(lines) and lines[i].strip() and not lines[i].startswith(("## ","@")):
                paragraph.append(lines[i].strip())
                i+=1
            blocks.append(para("".join(paragraph)))
    readings="概念の参照: "+" / ".join(
        f'<link href="{html.escape(READINGS[key]["url"],quote=True)}" color="#176E7A">{html.escape(READINGS[key]["label"])}</link>'
        for key in reading)
    footers=[]
    if reading:
        footers.append(Paragraph(readings,ST["reference"]))
    footers.append(para(refs,"reference"))
    return blocks,footers


def main():
    TMP.mkdir(parents=True,exist_ok=True)
    snapshot=source_snapshot()
    if MANIFEST.exists():
        previous=json.loads(MANIFEST.read_text(encoding="utf-8"))
        for key in ("source_files","branch","head"):
            if previous[key]!=snapshot[key]:
                raise ValueError("Implementation changed since the source snapshot; review before updating the manifest")
    raw=SOURCE.read_text(encoding="utf-8")
    sections=re.findall(r"^# ([^\n]+)\n(.*?)(?=^# |\Z)",raw,re.M|re.S)
    if len(sections)!=10:
        raise ValueError("Expected exactly ten main pages")
    pages=[]
    for index,(title,body) in enumerate(sections,1):
        blocks,footers=page_blocks(title,body)
        y=TOP
        placements=[]
        for block in blocks:
            height=block.wrap(CW,H)[1]
            y-=block.getSpaceBefore()+height
            placements.append((block,y))
            y-=block.getSpaceAfter()
        footer_height=sum(f.wrap(CW,100)[1]+3 for f in footers)
        minimum=max(BOTTOM, 30+footer_height+15)
        pages.append({"title":title,"placements":placements,"footers":footers,
                      "content_bottom":round(y,2),"required_bottom":round(minimum,2)})
    failures=[{"page":i+1,"title":p["title"],"bottom":p["content_bottom"],"minimum":p["required_bottom"]}
              for i,p in enumerate(pages) if p["content_bottom"]<p["required_bottom"]]
    REPORT.write_text(json.dumps({"pages":[{k:v for k,v in p.items() if k not in ("placements","footers")} for p in pages],
                                 "overflow":failures},ensure_ascii=False,indent=2),encoding="utf-8")
    if failures:
        print(json.dumps(failures,ensure_ascii=True))
        raise ValueError("Content exceeds page area; revise the text or figure without shrinking body text")
    c=canvas.Canvas(str(PDF),pagesize=A4)
    c.setTitle("ソーシャルロボットの基本概念とKokomi Kernel：主要10項目の試作版")
    c.setAuthor("Codex")
    c.setSubject("一般概念を中心とした解説。2026-12-17の実装に対応。")
    for index,page in enumerate(pages,1):
        c.setFillColor(MUTED)
        c.setFont("Japanese",8.1)
        c.drawString(LEFT,H-25,"ソーシャルロボットの基本概念とKokomi Kernel")
        c.drawRightString(W-LEFT,H-25,"文体確認用・試作版  /  "+DATE)
        c.setStrokeColor(LINE)
        c.line(LEFT,H-36,W-LEFT,H-36)
        key="page_"+str(index)
        c.bookmarkPage(key)
        c.addOutlineEntry(page["title"],key,level=0)
        for block,y in page["placements"]:
            block.drawOn(c,LEFT,y)
        footer_height=sum(f.wrap(CW,100)[1]+3 for f in page["footers"])
        fy=30+footer_height
        c.setStrokeColor(LINE)
        c.line(LEFT,fy+8,W-LEFT,fy+8)
        for f in page["footers"]:
            hh=f.wrap(CW,100)[1]
            fy-=hh
            f.drawOn(c,LEFT,fy)
            fy-=3
        c.setFillColor(MUTED)
        c.setFont("Japanese",7.4)
        c.drawString(LEFT,16,"参照実装: "+snapshot["head"][:12]+"  /  架空の例を使用")
        c.drawRightString(W-LEFT,16,f"{index} / 10")
        c.showPage()
    c.save()
    MANIFEST.write_text(json.dumps(snapshot,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps({"output":str(PDF),"pages":10,"source_files":len(snapshot["source_files"]),
                      "characters":len(raw),"branch":snapshot["branch"]},ensure_ascii=True))


if __name__=="__main__":
    main()
