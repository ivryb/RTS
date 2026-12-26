from PIL import Image, ImageDraw, ImageFilter, ImageChops, ImageEnhance
import math, random
O='prototypes/game-ux/backdrops/'
def column(w,h,f):
    c=Image.new('RGB',(1,h)); [c.putpixel((0,y),tuple(int(v) for v in f(y))) for y in range(h)]; return c.resize((w,h))
def sky(im):
    w,h=im.size; bg=im.getpixel((w//2,4))
    d=ImageChops.difference(im,Image.new('RGB',im.size,bg)); r,g,b=d.split(); f=ImageChops.lighter(ImageChops.lighter(r,g),b).point(lambda v:255 if v<7 else 0)
    for x in range(0,w,w//24):
        if f.getpixel((x,0))==255: ImageDraw.floodfill(f,(x,0),128)
    f=f.point(lambda v:255 if v==128 else 0); hor=f.getbbox()[3]
    mask=f.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.1))
    top=(120,137,150); low=(214,204,186)
    S=column(w,h,lambda y:[a*(1-t)+b*t for t in [min(1,y/hor)**.9] for a,b in zip(top,low)])
    random.seed(4); n=Image.new('L',(6,30)); n.putdata([random.randrange(256) for _ in range(180)]); n=n.resize((w,h),Image.BICUBIC).point(lambda v:v//9)
    S=Image.composite(Image.new('RGB',im.size,(232,226,214)),S,n)
    im=ImageEnhance.Brightness(im).enhance(1.16)
    H=column(w,h,lambda y:[math.exp(-((y-hor)/(h*.07))**2)*46]*3).convert('L')
    im=Image.composite(Image.new('RGB',im.size,(214,196,170)),im,H)
    return Image.composite(S,im,mask)
def grain(im):
    n=Image.effect_noise(im.size,2.6); return ImageChops.add(im,Image.merge('RGB',(n,n,n)),1,-128)
for g,src in (('hex','art/workbench/backdrops/hex-%s-%s.png'),('rts','art/workbench/art/rts-%s-%s.png')):
    for k in ('menu','load'):
        for z in ('desktop','phone'):
            im=Image.open(src%(k,z)).convert('RGB')
            if g=='hex': im=sky(im)
            if z=='phone': e=round(im.width/130); im=im.crop((e,0,im.width-e,im.height))
            im=ImageEnhance.Color(im).enhance(.86)
            W=1920 if z=='desktop' else 780
            im=im.resize((W,int(im.height*W/im.width)),Image.LANCZOS); im=grain(im); im.save(f'{O}{g}-{k}-{z}.webp',quality=90)
W=Image.new('RGB',(1930,1210+860))
for i,(g,k) in enumerate([('rts','menu'),('rts','load'),('hex','menu'),('hex','load')]):
    W.paste(Image.open(f'{O}{g}-{k}-desktop.webp').resize((960,600)),((i%2)*970,(i//2)*610)); W.paste(Image.open(f'{O}{g}-{k}-phone.webp').resize((390,844)),(i*480,1222))
W.save('.agent/hero.jpg',quality=88)
