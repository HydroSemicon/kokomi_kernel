from pathlib import Path
import json,subprocess,hashlib,re,sys
from PIL import Image,ImageDraw
import pypdf,pdfplumber
from io import BytesIO
out=Path(__file__).resolve().parents[1]
tmp=out.parents[1]/'tmp/pdfs/kernel-textbook'
sys.path.insert(0,str(tmp/'deps'))
from fontTools.ttLib import TTFont
pdf=out/'kokomi_kernel_architecture_ja.pdf'
r=json.loads((tmp/'build-report.json').read_text('utf8'))
n=r['pages']
if '--render' in sys.argv:
    subprocess.run(['pdftoppm','-r','110','-png',str(pdf),str(tmp/'p')],check=True)
    def sheet(items,cols,rows,w,h,key):
        for k,item in enumerate(items):
            i=k%(cols*rows)
            if not i: canvas=Image.new('RGB',(cols*w,rows*h),'#ddd')
            page=item if key=='all' else item['page']
            im=Image.open(tmp/f'p-{page:0{len(str(n))}}.png')
            if key!='all':
                a,b=item['x'],item['y']
                im=im.crop(tuple(round(x*110/72) for x in (a-4,841.89-b-item['height']-4,a+item['width']+4,841.89-b+4)))
            im.thumbnail((w-4,h-16))
            x,y=i%cols*w,i//cols*h
            canvas.paste(im,(x,y+14))
            ImageDraw.Draw(canvas).text((x,y),str(page),'black')
            if i==cols*rows-1 or k==len(items)-1:canvas.save(tmp/f'{key}{k//(cols*rows)}.png')
    sheet(list(range(1,n+1)),6,5,161,238,'all')
    sheet(r['diagram_regions'],3,3,434,313,'fig')
reader=pypdf.PdfReader(pdf)
assert len(reader.pages)==n
def flatten(tree):
    for x in tree:
        if isinstance(x,list):yield from flatten(x)
        else:yield (x.title,reader.get_destination_page_number(x)+1)
assert list(flatten(reader.outline))==[(x['title'],x['page']) for x in r['outline']]
fonts={};links=[];ids={p.indirect_reference.idnum:i for i,p in enumerate(reader.pages,1)}
for i,p in enumerate(reader.pages,1):
    for a in p.get('/Annots',[]):
        dest=a.get_object().get('/Dest')
        if dest:links.append((i,ids[dest[0].idnum]))
    for f in p['/Resources']['/Font'].values():
        f=f.get_object();name=str(f['/BaseFont'])
        if 'Noto' in name and name not in fonts:
            fonts[name]=TTFont(BytesIO(f['/FontDescriptor']['/FontFile2'].get_data()))['OS/2'].usWeightClass
assert set(fonts.values())=={400,700}
texts=[]
with pdfplumber.open(pdf) as doc:
    for i,p in enumerate(doc.pages,1):
        s=''.join(c['text'] for c in p.chars)
        assert s and not any(v in s for v in ('�','[[','[cite:','図図','表表','(cid:')),i
        assert all('NotoSansJP' in c['fontname'] and 0<=c['x0']<c['x1']<=p.width and 0<=c['top']<c['bottom']<=p.height for c in p.chars),(i,set(c['fontname'] for c in p.chars))
        texts.append(s)
        p.close()
toc={target for page,target in links if 3<=page<r['locations']['part1']}
assert all(x['page'] in toc for x in r['outline'])
assert len(r['references_used'])==20 and len(r['diagram_regions'])==22
assert all((tmp/f'p-{i:0{len(str(n))}}.png').exists() for i in range(1,n+1))
report={k:r[k] for k in ('head','pages','figures','tables','paragraph_characters_by_part','references_used','outline')}
report.update(sha256=hashlib.sha256(pdf.read_bytes()).hexdigest(),rendered_pages=n,render_dpi=110,embedded_fonts=fonts,internal_links=len(links),outline_and_toc_targets_checked=True)
(out/'kernel_guide_validation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
print(n,len(links),len(fonts))
