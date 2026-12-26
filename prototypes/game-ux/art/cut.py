# Cuts the Command Center out of a frame so ground marks can be laid under it.
from PIL import Image, ImageDraw, ImageFilter, ImageChops
B='prototypes/game-ux/backdrops/'
def cut(src,out,box,W):
    im=Image.open(B+src+'.webp').convert('RGB'); k=im.width/W; b=[int(v*k) for v in box]; c=im.crop(b); h,s,v=c.convert('HSV').split()
    g=Image.new('L',c.size); 
    H,S,V=h.load(),s.load(),v.load(); G=g.load()
    for y in range(c.height):
        for x in range(c.width):
            sand=10<=H[x,y]<=30 and S[x,y]>105 and V[x,y]>62
            G[x,y]=0 if sand else 255
    n=lambda a:max(3,int(a*k)|1)
    g=g.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.MaxFilter(n(5))).filter(ImageFilter.MinFilter(n(5)))
    ImageDraw.floodfill(g,(c.width//2,int(c.height*.62)),200) if g.getpixel((c.width//2,int(c.height*.62)))==255 else None
    m=g.point(lambda a:255 if a==200 else 0); o=ImageChops.invert(m); o=ImageChops.add(o,Image.new('L',o.size,0)); ImageDraw.floodfill(o,(0,0),100); m=o.point(lambda a:0 if a==100 else 255)
    M=m.load(); P=[(x,y) for y in range(int(c.height*.3),c.height) for x in range(c.width) if M[x,y]]; ys={}
    for x,y in P: a=ys.setdefault(y,[x,x]); a[0]=min(a[0],x); a[1]=max(a[1],x)
    Q=sorted({(x,y) for y,a in ys.items() for x in a})
    def half(pts):
        o=[]
        for p in pts:
            while len(o)>1 and (o[-1][0]-o[-2][0])*(p[1]-o[-2][1])-(o[-1][1]-o[-2][1])*(p[0]-o[-2][0])<=0: o.pop()
            o.append(p)
        return o[:-1]
    ImageDraw.Draw(m).polygon(half(Q)+half(Q[::-1]),fill=255)
    m=m.filter(ImageFilter.GaussianBlur(.6*k)); c.putalpha(m); c.save(B+out+'.webp',quality=90); return c
def shift():
    for z,box in (('desktop',(530,280,760,480)),('phone',(60,262,300,520))):
        im=Image.open(B+f'rts-end-{z}.webp').convert('RGB'); k=im.width/(1280 if z=='desktop' else 390); a,s,v=im.convert('HSV').split(); H,S,V=a.load(),s.load(),v.load()
        for y in range(int(box[1]*k),int(box[3]*k)):
            for x in range(int(box[0]*k),int(box[2]*k)):
                if (H[x,y]<=12 or H[x,y]>236) and S[x,y]>70: H[x,y]=128; S[x,y]=int(S[x,y]*.6)
        Image.merge('HSV',(a,s,v)).convert('RGB').save(B+f'rts-lost-{z}.webp',quality=88)
if __name__=='__main__':
    P=[cut('hex-opening-desktop','cut-hex-desktop',(250,300,425,465),1280),cut('hex-opening-phone','cut-hex-phone',(110,325,280,480),390),cut('rts-opening-desktop','cut-rts-desktop',(540,275,745,475),1280),cut('rts-opening-phone','cut-rts-phone',(95,295,320,510),390)]
    shift(); W=Image.new('RGB',(1500,760),(255,0,255)); x=0
    for p in P: p.thumbnail((360,360)); W.paste(p,(x,0),p); x+=370
    d=Image.open(B+'rts-lost-desktop.webp'); d=d.crop([int(v*d.width/1280) for v in (520,260,780,480)]).resize((420,355)); W.paste(d,(0,380)); q=Image.open(B+'rts-lost-phone.webp'); W.paste(q.crop([int(v*q.width/390) for v in (0,340,280,600)]).resize((400,371)),(450,380)); W.save('.agent/cut.png')
