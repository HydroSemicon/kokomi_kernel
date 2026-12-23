"""Continuous Japanese textbook. All diagram content comes from figures.json.

Run from repository root: python -B output/pdf/build_kernel_guide.py
After reviewing changed implementation: add --capture-sources first.
"""
from pathlib import Path
import argparse
import hashlib
import html
import io
import json
import math
import os
import re
import subprocess
import sys

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Flowable, Frame, KeepTogether, PageBreak, PageTemplate,
    Paragraph, Spacer, Table, TableStyle, NextPageTemplate,
)
from reportlab.platypus.tableofcontents import TableOfContents

HERE = Path(__file__).resolve().parent
OUT = HERE.parent
ROOT = OUT.parents[1]
TMP = ROOT / 'tmp/pdfs/kernel-textbook'
PDF = OUT / 'kokomi_kernel_architecture_ja.pdf'
MANIFEST = OUT / 'kernel_guide_sources.json'
DATE = '2026-12-22'
FONT = Path(os.environ.get('FONT_PATH', 'C:/Windows/Fonts/NotoSansJP-VF.ttf'))
PAGE_W, PAGE_H = A4
MARGIN = 57
WIDTH = PAGE_W - 2*MARGIN
INK = colors.HexColor('#20303B')
BLUE = colors.HexColor('#243E54')
TEAL = colors.HexColor('#186976')
GRAY = colors.HexColor('#5E6D77')
RULE = colors.HexColor('#BCC8CE')
PALE = colors.HexColor('#F3F6F7')
FONT_METADATA = {}

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True, encoding='utf-8').strip()

def source_inventory():
    paths = {ROOT / p for p in ['AGENTS.md', 'README.md', 'package.json', 'package-lock.json',
        'config.json', 'alice.js', 'control_prompt.md', '.env.example', '.gitignore',
        '.github/workflows/test.yml', 'dashboard/index.html', 'dashboard/styles.css']}
    for folder in ['src','dashboard','test','tools']:
        paths.update((ROOT/folder).rglob('*.js'))
    return {p.relative_to(ROOT).as_posix(): {'sha256':digest(p),'lines':len(p.read_text(encoding='utf-8').splitlines())}
            for p in sorted(paths) if p.exists()}

def snapshot():
    return {'date':DATE, 'branch':git('branch','--show-current'), 'head':git('rev-parse','HEAD'),
            'scope':'Current working tree, including tracked and untracked implementation changes; no runtime/private data read.',
            'source_files':source_inventory(), 'working_tree_status':git('status','--short').splitlines()}

def ensure_fonts():
    TMP.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0,str(TMP/'deps'))
    try:
        from fontTools.ttLib import TTFont as ToolsFont
        from fontTools.varLib.instancer import instantiateVariableFont
    except ImportError as exc:
        raise RuntimeError('Install fonttools, or install into tmp/pdfs/kernel-textbook/deps.') from exc
    if not FONT.exists():
        raise FileNotFoundError(f'Noto Sans JP variable TrueType font required: {FONT}')
    original = ToolsFont(FONT)
    cmap = original.getBestCmap()
    FONT_METADATA.update({'family':'Noto Sans JP', 'original_sha256':digest(FONT),
                          'license':'SIL Open Font License 1.1', 'weights':{}})
    for weight, style, alias in [(400,'Regular','JP'),(700,'Bold','JPBold')]:
        target = TMP/f'NotoSansJP-{style}.ttf'
        if not target.exists():
            font=instantiateVariableFont(ToolsFont(FONT),{'wght':weight},inplace=True,optimize=True)
            for platform,encoding,language in [(3,1,0x409),(1,0,0)]:
                for name_id,value in [(1,'Noto Sans JP'),(2,style),(4,f'Noto Sans JP {style}'),
                    (6,f'NotoSansJP-{style}'),(16,'Noto Sans JP'),(17,style)]:
                    font['name'].setName(value,name_id,platform,encoding,language)
            font.save(target)
        pdfmetrics.registerFont(TTFont(alias,str(target)))
        FONT_METADATA['weights'][style]={'weight':weight,'sha256':digest(target)}
    pdfmetrics.registerFontFamily('JP',normal='JP',bold='JPBold',italic='JP',boldItalic='JPBold')
    return cmap

def style(name,size,leading,**kw):
    options=dict(fontName='JP',fontSize=size,leading=leading,textColor=INK,
                 wordWrap='CJK',allowWidows=0,allowOrphans=0)
    options.update(kw)
    return ParagraphStyle(name,**options)

ST = {
    'body':style('body',10.6,18.4,firstLineIndent=10.6,spaceAfter=8),
    'part':style('part',24,37,fontName='JPBold',textColor=BLUE,spaceAfter=24),
    'chapter':style('chapter',21,32,fontName='JPBold',textColor=BLUE,spaceAfter=19,keepWithNext=True),
    'section':style('section',13.1,22,fontName='JPBold',textColor=BLUE,spaceBefore=15,spaceAfter=9,keepWithNext=True),
    'subsection':style('subsection',11,19,fontName='JPBold',spaceBefore=9,spaceAfter=6,keepWithNext=True),
    'caption':style('caption',8.8,14.2,textColor=GRAY,spaceAfter=14),
    'table':style('table',9.1,14.5),
    'tablehead':style('tablehead',9.1,14.5,fontName='JPBold',textColor=BLUE),
    'small':style('small',9.1,15.2,spaceAfter=8),
    'question':style('question',10,17.4,leftIndent=15,firstLineIndent=-15,spaceAfter=8),
    'equation':style('equation',11.1,21,alignment=TA_CENTER,spaceBefore=8,spaceAfter=12),
    'figure':style('figure',9.1,13.3,alignment=TA_CENTER),
    'figlabel':style('figlabel',8,11.4,textColor=GRAY,alignment=TA_CENTER),
    'reference':style('reference',9.7,16.4,spaceAfter=12),
}

def p(text,kind='body'):
    return Paragraph(inline(text),ST[kind])

REFS = json.loads((HERE/'references.json').read_text(encoding='utf-8'))
FIGURES = json.loads((HERE/'figures.json').read_text(encoding='utf-8'))
TABLES = json.loads((HERE/'tables.json').read_text(encoding='utf-8'))
REF_NUM = {ref['key']:i+1 for i,ref in enumerate(REFS)}
LABELS = {}
FIG_NUM = {}
TAB_NUM = {}
USED_REFS = set()
DIAGRAM_AUDIT = []
DIAGRAM_REGIONS = []

def inline(text):
    value=html.escape(text).replace('\n','<br/>')
    def cite(match):
        key=match.group(1)
        if key not in REF_NUM: raise ValueError(f'Unknown reference: {key}')
        USED_REFS.add(key)
        return f'<link href="#ref-{key}" color="#186976">[{REF_NUM[key]}]</link>'
    value=re.sub(r'\[cite:([^\]]+)\]',cite,value)
    def xref(match):
        key=match.group(1)
        if key not in LABELS: raise ValueError(f'Unknown cross-reference: {key}')
        return f'<link href="#{key}" color="#186976">{html.escape(LABELS[key])}</link>'
    value=re.sub(r'\[\[([^\]]+)\]\]',xref,value)
    value=re.sub(r'\*\*(.+?)\*\*',r'<b>\1</b>',value)
    return value

def heading_label(title,anchor):
    if anchor.startswith('s') and re.match(r'^\d+\.\d+', title): return '§'+title.split('　')[0]
    if anchor.startswith('ch'): return re.match(r'第\d+章',title).group(0)
    if anchor.startswith('app') and len(anchor)==4: return '付録'+anchor[-1]
    return title

def read_blocks():
    sources=sorted((HERE/'chapters').glob('*.md'))
    text='\n\n'.join(path.read_text(encoding='utf-8').strip() for path in sources)+'\n'
    (OUT/'kernel_guide_ja.md').write_text('<!-- Generated reading copy. Edit textbook/chapters/*.md. -->\n\n'+text,encoding='utf-8')
    blocks=[]
    for block in re.split(r'\n\s*\n',text):
        block=block.strip()
        if not block: continue
        match=re.fullmatch(r'(#{1,4}) (.+?) \{#([^}]+)\}',block)
        if match:
            level=len(match.group(1)); title=match.group(2); anchor=match.group(3)
            LABELS[anchor]=heading_label(title,anchor)
            blocks.append(('heading',level,title,anchor))
        elif block.startswith('@'):
            command,_,arg=block.partition(' ')
            blocks.append((command[1:],arg))
        else:
            blocks.append(('paragraph',re.sub(r'\s*\n\s*','',block)))
    chapter=''; figures={}; tables={}
    for block in blocks:
        if block[0]=='heading' and block[1]==2:
            m=re.match(r'第(\d+)章',block[2])
            chapter=m.group(1) if m else block[3][-1].upper()
        if block[0] in ['figure','table']:
            counter=figures if block[0]=='figure' else tables
            counter[chapter]=counter.get(chapter,0)+1
            number=f'{chapter}.{counter[chapter]}'
            target=FIG_NUM if block[0]=='figure' else TAB_NUM
            target[block[1]]=number
            LABELS[('fig:' if block[0]=='figure' else 'tab:')+block[1]]=('図' if block[0]=='figure' else '表')+number
    return blocks,sources

def anchor_paragraph(text,anchor,kind):
    par=p(text,kind)
    par._anchor=anchor
    return par

class Diagram(Flowable):
    def __init__(self,key):
        super().__init__()
        self.key=key;self.data=FIGURES[key]
        self.width=WIDTH;self.height=self.data['height']*WIDTH/480

    def wrap(self,aw,ah):
        return self.width,self.height

    def draw(self):
        c=self.canv;d=self.data;h=d['height']
        x,y=c.absolutePosition(0,0)
        DIAGRAM_REGIONS.append({'figure':self.key,'page':c.getPageNumber(),'x':x,'y':y,'width':self.width,'height':self.height})
        c.saveState();c.scale(WIDTH/480,WIDTH/480)
        self.c=c;self.h=h
        kind=d['type']
        if kind=='graph':self.graph(d)
        elif kind=='flow':self.flow(d)
        elif kind=='sequence':self.sequence(d)
        else:getattr(self,kind)()
        c.restoreState()

    def text(self,x,y,w,text,kind='figure'):
        par=p(text,kind);_,height=par.wrap(w,1000)
        par.drawOn(self.c,x,self.h-y-height)
        if y<0 or y+height>self.h+0.1 or x<0 or x+w>480.1:
            raise ValueError(f'Diagram text out of bounds: {self.key} {text}')
        DIAGRAM_AUDIT.append({'figure':self.key,'text':text,'x':x,'top':y,'w':w,'h':height,'page':self.canv.getPageNumber()})
        return height

    def line(self,points,dashed=False,arrow=True,color=TEAL):
        c=self.c;c.setStrokeColor(color);c.setFillColor(color);c.setLineWidth(.9)
        c.setDash(3,2) if dashed else c.setDash()
        path=c.beginPath();path.moveTo(points[0][0],self.h-points[0][1])
        for x,y in points[1:]:path.lineTo(x,self.h-y)
        c.drawPath(path)
        c.setDash()
        if arrow:
            x,y=points[-1];px,py=points[-2]
            angle=math.atan2(-(y-py),x-px)
            endy=self.h-y
            path=c.beginPath();path.moveTo(x,endy)
            for a in [angle+2.65,angle-2.65]:path.lineTo(x+5*math.cos(a),endy+5*math.sin(a))
            path.close();c.drawPath(path,stroke=0,fill=1)

    def box(self,x,y,w,h,text):
        c=self.c;c.setStrokeColor(RULE);c.setFillColor(PALE);c.setLineWidth(.7)
        c.rect(x,self.h-y-h,w,h,stroke=1,fill=1)
        par=p(text,'figure');_,ph=par.wrap(w-13,1000)
        if ph>h-10:raise ValueError(f'Node text overflow {self.key}: {text}')
        self.text(x+6.5,y+(h-ph)/2,w-13,text)

    def graph(self,d):
        nodes={node[0]:node[1:] for node in d['nodes']}
        def point(spec):
            x,y,w,h,_=nodes[spec[0]]
            return {'top':(x+w/2,y),'bottom':(x+w/2,y+h),'left':(x,y+h/2),'right':(x+w,y+h/2)}[spec[1]]
        for edge in d['edges']:
            self.line([point(edge['from']),*edge.get('via',[]),point(edge['to'])],edge.get('dashed',False))
        for node in nodes.values():self.box(*node)
        for edge in d['edges']:
            if 'label' in edge:
                x,y=edge['labelAt'];w=min(145,max(42,len(edge['label'])*8+8))
                par=p(edge['label'],'figlabel');_,ph=par.wrap(w,1000)
                self.c.setFillColor(colors.white);self.c.rect(x-w/2,self.h-y-ph,w,ph,fill=1,stroke=0)
                self.text(x-w/2,y,w,edge['label'],'figlabel')
        for x,y,text in d.get('notes',[]):self.text(max(0,x-48),y,96,text,'figlabel')

    def flow(self,d):
        steps=d['steps'];n=len(steps);bh=43;gap=(d['height']-12-n*bh)/(n-1)
        for i,text in enumerate(steps):
            y=6+i*(bh+gap)
            if i:self.line([(240,y-gap),(240,y)])
            self.box(65,y,350,bh,text)

    def sequence(self,d):
        n=len(d['lanes']);xs=[(i+.5)*480/n for i in range(n)]
        for x,name in zip(xs,d['lanes']):
            self.box(x-480/n/2+4,3,480/n-8,34,name)
            self.line([(x,41),(x,d['height']-8)],dashed=True,arrow=False,color=RULE)
        gap=(d['height']-62)/len(d['messages'])
        for i,msg in enumerate(d['messages']):
            a,b,text,*options=msg;y=61+i*gap
            dashed=bool(options and options[0])
            if a==b:
                x=xs[a];direction=1 if x<360 else -1
                self.line([(x,y),(x+direction*35,y),(x+direction*35,y+9),(x,y+9)],dashed)
                w=min(160,480/n+20);tx=max(0,min(480-w,x-w/2))
            else:
                self.line([(xs[a],y+8),(xs[b],y+8)],dashed)
                w=abs(xs[b]-xs[a])-8;tx=min(xs[a],xs[b])+4
            par=p(text,'figlabel');_,ph=par.wrap(w,1000)
            if ph>gap-3:raise ValueError(f'Sequence label overflow: {self.key}: {text}')
            self.c.setFillColor(colors.white);self.c.rect(tx,self.h-y-1,w,ph,fill=1,stroke=0)
            self.text(tx,y-ph,w,text,'figlabel')

    def axes(self,x=45,y=165,w=400,height=125):
        self.line([(x,y-height),(x,y),(x+w,y)],arrow=False,color=GRAY)
        return x,y,w,height

    def freshness(self):
        x,y,w,hh=self.axes(y=152,height=110)
        for t in [0,5,10,15,20]:
            xx=x+w*t/20;self.line([(xx,y),(xx,y+4)],arrow=False,color=GRAY)
            self.text(xx-12,y+7,24,str(t),'figlabel')
        end=x+w*15/20
        self.line([(x,63),(end,63)],arrow=False)
        self.line([(end,63),(x+w,63)],dashed=True,arrow=False,color=GRAY)
        self.line([(end,35),(end,155)],dashed=True,arrow=False,color=RULE)
        self.text(60,36,220,'測定値32℃は履歴として残る','figlabel')
        self.text(85,94,200,'現在の利用：known','figure')
        self.text(352,94,108,'stale\n現在値は不明','figure')
        self.text(190,183,200,'最後の観測からの経過時間（秒）','figlabel')

    def needs(self):
        x,y,w,hh=self.axes(y=162,height=124)
        self.text(0,7,100,'必要度 0〜1','figlabel')
        for v in [0,.5,1]:self.text(10,y-v*hh-5,28,str(v),'figlabel')
        for t in [0,2,4,6,8]:self.text(x+w*t/8-12,y+7,24,str(t),'figlabel')
        values1=[.2,.3,.4,.5,.6,0,.1,.2,.3]
        values2=[.2,.3,.4,.5,.6,.45,.3,.2,.3]
        for values,dash,col in [(values1,False,TEAL),(values2,True,GRAY)]:
            self.line([(x+w*i/8,y-v*hh) for i,v in enumerate(values)],dash,False,col)
        self.line([(x+w*4/8,25),(x+w*4/8,163)],True,False,RULE)
        self.text(173,8,175,'時刻4で相互作用が始まる','figlabel')
        self.text(60,181,180,'実線：直後に戻す','figlabel')
        self.text(257,181,210,'破線：徐々に減らす／横軸：時間','figlabel')

    def stability(self):
        x,y,w,hh=self.axes(y=171,height=135)
        # Plot error -2 to 2. Zero is in the middle.
        zero=y-hh/2
        self.line([(x,zero),(x+w,zero)],True,False,RULE)
        for val in [-2,0,2]:self.text(8,zero-val*hh/4-6,29,str(val),'figlabel')
        for k in [0,2,4,6,8]:self.text(x+w*k/8-12,y+6,24,str(k),'figlabel')
        for mult,dash,col in [(.5,False,TEAL),(-.5,True,GRAY),(-1.1,False,BLUE)]:
            points=[(x+w*k/8,zero-(mult**k)*hh/4) for k in range(9)]
            self.line(points,dash,False,col)
        self.text(0,8,80,'誤差 e_k','figlabel')
        self.text(48,194,128,'青緑：倍率0.5','figlabel')
        self.text(182,194,145,'破線：倍率-0.5','figlabel')
        self.text(329,194,145,'紺：倍率-1.1','figlabel')
        self.text(180,213,180,'横軸：更新回数 k','figlabel')

    def touch(self):
        x=83;w=365
        for yy,label,ends in [(69,'終了を受信',True),(137,'報告が途絶',False)]:
            self.text(0,yy-9,75,label,'figlabel')
            self.line([(x,yy),(x+w,yy)],False,False,RULE)
            stop=x+w*(10 if ends else 30)/40
            self.line([(x,yy),(stop,yy)],False,False,TEAL)
            self.line([(stop,yy),(x+w,yy)],not ends,False,GRAY)
            self.text(95,yy-29,100,'接触中：true','figlabel')
            self.text(stop+4,yy+7,min(165,470-stop-4),'false（終了）' if ends else 'stale（不明）','figlabel')
        for t in [0,10,20,30,40]:self.text(x+w*t/40-12,174,24,str(t),'figlabel')
        self.text(178,192,230,'接触開始からの経過時間（秒）','figlabel')

class BookDoc(BaseDocTemplate):
    def __init__(self,path):
        super().__init__(str(path),pagesize=A4,leftMargin=MARGIN,rightMargin=MARGIN,
                         topMargin=66,bottomMargin=59,title='ソーシャルロボットの基本概念とKokomi Kernel',
                         author='Kokomi Kernel 学習資料',pageCompression=1,allowSplitting=1)
        frame=Frame(MARGIN,59,WIDTH,PAGE_H-125,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)
        self.addPageTemplates([PageTemplate(id='book',frames=[frame],onPage=self.page_header)])
        self.locations={};self.outline=[];self.chapter_title='';self.part_title=''

    def beforeDocument(self):
        self.locations={};self.outline=[];self.chapter_title='';self.part_title=''
        DIAGRAM_AUDIT.clear()
        DIAGRAM_REGIONS.clear()

    def page_header(self,canv,doc):
        if doc.page==1:return
        canv.saveState();canv.setFont('JP',8);canv.setFillColor(GRAY)
        title=self.chapter_title or 'ソーシャルロボットの基本概念とKokomi Kernel'
        # Running titles are updated after the previous page; chapter-open pages
        # use no running title, avoiding the preceding chapter's name.
        canv.drawString(MARGIN,PAGE_H-36,'ソーシャルロボットの基本概念とKokomi Kernel')
        canv.setStrokeColor(RULE);canv.setLineWidth(.4);canv.line(MARGIN,PAGE_H-44,PAGE_W-MARGIN,PAGE_H-44)
        canv.drawCentredString(PAGE_W/2,32,str(doc.page))
        canv.drawRightString(PAGE_W-MARGIN,32,'2026.12.22 作業ツリー版')
        canv.restoreState()

    def afterFlowable(self,flowable):
        if hasattr(flowable,'_anchor'):
            key=flowable._anchor;self.canv.bookmarkPage(key);self.locations[key]=self.page
        if hasattr(flowable,'_heading'):
            level,title,key=flowable._heading
            self.canv.addOutlineEntry(title,key,level,closed=(level==0))
            self.notify('TOCEntry',(level,title,self.page,key))
            self.outline.append({'level':level,'title':title,'anchor':key,'page':self.page})
            if level==0:self.part_title=title
            if level==1:self.chapter_title=title

IMPLEMENTATION = [
 ('全体の接続','alice.js','const ConversationService'),
 ('観測の正規化','src/behavior/observation.js','export function createObservation'),
 ('状態更新と鮮度','src/behavior/state-store.js','export class StateStore'),
 ('世界の導出','src/behavior/world-model.js','export class WorldModel'),
 ('必要度','src/behavior/drive-system.js','export class DriveSystem'),
 ('行動候補','src/behavior/spontaneous-behavior.js','export class SpontaneousBehaviorEngine'),
 ('文脈構成','src/behavior/context-composer.js','export class ContextComposer'),
 ('許可と結果','src/behavior/action-gate.js','export class ActionGate'),
 ('観測の永続化','src/behavior/event-store.js','export class EventStore'),
 ('音声接続','src/live/eleven-session-service.js','export class ElevenSessionService'),
 ('音声ツールの定義','src/live/eleven-agent.js','export function kernelTool'),
 ('音声の中継','src/live/eleven-media.js','export function mountElevenMedia'),
 ('ブラウザーの音声','dashboard/eleven-client.js','export class ElevenBrowserClient'),
 ('会話共通の管理','src/live/session-service.js','export class LiveSessionService'),
 ('委任と制御','src/live/kernel-bridge.js','export class LiveKernelBridge'),
 ('Responsesの監査','src/live/responses-backend.js','export class ResponsesBackend'),
 ('構造検証','src/protocol/llm-response.js','export class LlmResponseProtocol'),
 ('会話の記録','src/live/conversation-store.js','export class ConversationStore'),
 ('記憶の根拠復元','src/live/memory-wire.js','export function restoreMemoryEvidence'),
 ('記憶の抽出','src/live/memory-extractor.js','export class MemoryExtractor'),
 ('記憶の検索','src/memory/memory-store.js','export class MemoryStore'),
 ('社会状態','src/social/social-state-store.js','export class SocialStateStore'),
 ('身体と話し方','src/live/body-context.js','export function bodyContext'),
 ('知覚の中継','src/perception/console-monitors.js','export function mountConsoleMonitorRoutes'),
 ('姿勢のデコード','dashboard/pose-worker.js','export function decodePose'),
 ('姿勢の表示','dashboard/pose-monitor.js','export class PoseMonitor'),
 ('咳の受理','src/perception/cough-service.js','export class CoughDetectionService'),
 ('外部咳検出器','src/perception/beats-cough-bridge.js','export class BeatsCoughBridge'),
 ('外部Vision管理','src/perception/deepsort-service.js','export class DeepSortService'),
]

def implementation_rows():
    rows=[['対象','ファイルと入口']]
    result=[]
    for topic,path,symbol in IMPLEMENTATION:
        lines=(ROOT/path).read_text(encoding='utf-8').splitlines()
        hits=[i+1 for i,line in enumerate(lines) if symbol in line]
        if not hits:raise ValueError(f'Missing implementation reference: {path} {symbol}')
        line=hits[0]
        rows.append([topic,f'{path}:{line}\n{symbol}'])
        result.append({'topic':topic,'path':path,'symbol':symbol,'line':line})
    return rows,result

def book_table(rows,widths=None):
    widths=widths or [1/len(rows[0])]*len(rows[0])
    cells=[]
    for i,row in enumerate(rows):
        cells.append([p(str(cell), 'tablehead' if i==0 else 'table') for cell in row])
    table=Table(cells,colWidths=[WIDTH*w for w in widths],repeatRows=1,hAlign='LEFT')
    table.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('BACKGROUND',(0,0),(-1,0),PALE),
         ('LINEBELOW',(0,0),(-1,0),.7,BLUE),('LINEBELOW',(0,1),(-1,-1),.3,RULE),
         ('LEFTPADDING',(0,0),(-1,-1),6),('RIGHTPADDING',(0,0),(-1,-1),6),
         ('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
    return table

def make_story(blocks,baseline):
    story=[]
    story.extend([Spacer(1,125),p('ソーシャルロボットの基本概念と','chapter'),
                  p('Kokomi Kernel','part'),Spacer(1,16),p('大学学部生のための独習用専門教科書','section'),
                  Spacer(1,48),p('知覚・動機づけ・制御・相互作用・記憶の基礎理論と、現在の実装を学ぶ。','body'),
                  Spacer(1,52),p('2026年12月22日 作業ツリー版\n未コミットの実装変更を含む','small'),PageBreak()])
    # Preface precedes hierarchical contents. All page numbers are PDF page numbers.
    toc_added=False
    for block in blocks:
        kind=block[0]
        if kind=='heading':
            _,level,title,anchor=block
            if anchor=='part1' and not toc_added:
                story.extend([PageBreak(),p('目次','chapter')])
                toc=TableOfContents()
                toc.levelStyles=[style('toc0',11.2,20,fontName='JPBold',textColor=BLUE,spaceBefore=10),
                    style('toc1',10.2,18,leftIndent=12,firstLineIndent=0,spaceBefore=5),
                    style('toc2',9.1,15.5,leftIndent=25,firstLineIndent=0,spaceBefore=0)]
                toc.dotsMinLevel=0
                story.extend([toc,PageBreak()]);toc_added=True
            elif level<=2 and anchor!='preface':story.append(PageBreak())
            format_kind=('part' if level==1 and anchor not in ['preface'] else
                         'chapter' if level<=2 else 'section' if level==3 else 'subsection')
            par=anchor_paragraph(title,anchor,format_kind)
            outline_level=0 if level==1 else 1 if level==2 else 2
            par._heading=(outline_level,title,anchor)
            story.append(par)
        elif kind=='paragraph':story.append(p(block[1]))
        elif kind=='equation':story.append(p(block[1],'equation'))
        elif kind=='question':
            number,question=block[1].split('|',1)
            story[-1].keepWithNext=True
            story.append(p(f'{number}　{question}','question'))
        elif kind=='figure':
            key=block[1];d=FIGURES[key]
            caption=anchor_paragraph(f'図{FIG_NUM[key]}　{d["caption"]}','fig:'+key,'caption')
            story.append(KeepTogether([Spacer(1,5),Diagram(key),Spacer(1,6),caption]))
        elif kind=='table':
            key=block[1];d=TABLES[key]
            cap=anchor_paragraph(f'表{TAB_NUM[key]}　{d["caption"]}','tab:'+key,'caption')
            cap.keepWithNext=True
            story.extend([cap,book_table(d['rows'],d.get('widths')),Spacer(1,13)])
        elif kind=='implementationtable':
            rows,_=implementation_rows();story.extend([book_table(rows,[.26,.74]),Spacer(1,12)])
        elif kind=='snapshot':
            dirty=[]
            for path in baseline['source_files']:
                if any(line[3:].replace('\\','/')==path for line in baseline['working_tree_status']):dirty.append(path)
            table=[['項目','基準'],['日付',DATE],['ブランチ',baseline['branch']],['HEAD',baseline['head']],
                   ['対象',f"公開可能なコード・設定・テスト {len(baseline['source_files'])}ファイル"],
                   ['未コミットの実装変更','、'.join(dirty) or '対象なし']]
            story.extend([book_table(table,[.22,.78]),Spacer(1,12)])
        elif kind=='bibliography':
            for index,ref in enumerate(REFS,1):
                label=f'[{index}] {ref["author"]} ({ref["year"]}). {ref["title"]}. {ref["publication"]}'
                par=anchor_paragraph(label,'ref-'+ref['key'],'reference');par.keepWithNext=True
                story.append(par)
                url=html.escape(ref['url'],quote=True)
                # Short, human-readable link; do not set a long raw URL in a narrow column.
                link=Paragraph(f'<link href="{url}" color="#186976">公開資料・書誌へのリンク</link>',ST['small'])
                link.keepWithNext=True;story.append(link)
                story.append(p('確認範囲：'+ref['checked'],'small'))
        else:raise ValueError(f'Unknown manuscript command: {block}')
    return story

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--capture-sources',action='store_true');parser.add_argument('--draft',action='store_true')
    args=parser.parse_args()
    current=snapshot()
    if args.capture_sources:
        MANIFEST.write_text(json.dumps(current,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
        print(f'Captured {len(current["source_files"])} implementation files at {current["head"]}')
        return
    baseline=json.loads(MANIFEST.read_text(encoding='utf-8'))
    if any(current.get(k)!=baseline.get(k) for k in ['branch','head','source_files']):
        raise RuntimeError('Implementation changed. Review manuscript and capture the new source snapshot before building.')
    cmap=ensure_fonts()
    blocks,source_paths=read_blocks()
    rendered_refs=[{k:ref[k] for k in ['author','year','title','publication','checked']} for ref in REFS]
    text=''.join(path.read_text(encoding='utf-8') for path in source_paths)+json.dumps(FIGURES,ensure_ascii=False)+json.dumps(TABLES,ensure_ascii=False)+json.dumps(rendered_refs,ensure_ascii=False)
    missing=sorted({c for c in text if not c.isspace() and ord(c) not in cmap})
    if missing:raise RuntimeError(f'Font coverage missing: {ascii(missing)}')
    target=TMP/'draft.pdf' if args.draft else PDF
    doc=BookDoc(target)
    doc.multiBuild(make_story(blocks,baseline),maxPasses=8)
    _,impl=implementation_rows()
    counts={};part='front'
    for block in blocks:
        if block[0]=='heading' and block[3] in ['part1','part2','part3','appendices']:part=block[3]
        if block[0]=='paragraph':counts[part]=counts.get(part,0)+len(block[1])
    report={'date':DATE,'pages':doc.page,'head':baseline['head'],'outline':doc.outline,'locations':doc.locations,
            'figures':FIG_NUM,'tables':TAB_NUM,'paragraph_characters_by_part':counts,
            'references_used':sorted(USED_REFS),'implementation_references':impl,'diagram_text':DIAGRAM_AUDIT,'diagram_regions':DIAGRAM_REGIONS,
            'source_paths':[path.relative_to(ROOT).as_posix() for path in source_paths], 'font':FONT_METADATA}
    (TMP/'build-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    if not args.draft:
        baseline.update({'font':FONT_METADATA,'readings':REFS,'document':{'title':'ソーシャルロボットの基本概念とKokomi Kernel',
            'pages':doc.page,'chapters':14,'figures':len(FIG_NUM),'tables':len(TAB_NUM),
            'manuscript_sha256':digest(OUT/'kernel_guide_ja.md'),'pdf_sha256':digest(PDF),
            'paragraph_characters_by_part':counts,'source_paths':report['source_paths']},
            'implementation_references':impl})
        MANIFEST.write_text(json.dumps(baseline,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'pages':doc.page,'figures':len(FIG_NUM),'tables':len(TAB_NUM),'characters':counts},ensure_ascii=False))

if __name__=='__main__':main()
