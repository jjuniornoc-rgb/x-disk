# Gera assets/icon.png (512x512) e assets/icon.ico (16-256): mascote Gatinho menta 3D do x-Disk.
import io
import math
import os
import struct
from PIL import Image, ImageDraw, ImageFilter

S = 1024
AQUI = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(AQUI, '..', 'assets')
os.makedirs(OUT, exist_ok=True)


def cubic_bezier(p0, p1, p2, p3, steps=48):
    pts = []
    for i in range(steps):
        t = i / steps
        mt = 1.0 - t
        x = (mt**3) * p0[0] + 3 * (mt**2) * t * p1[0] + 3 * mt * (t**2) * p2[0] + (t**3) * p3[0]
        y = (mt**3) * p0[1] + 3 * (mt**2) * t * p1[1] + 3 * mt * (t**2) * p2[1] + (t**3) * p3[1]
        pts.append((x, y))
    return pts


def cat_silhouette(scale=1.0, dx=0.0, dy=0.0):
    segs = [
        ((512, 238), (578, 238), (632, 182), (680, 134)),
        ((680, 134), (732, 84),  (790, 124), (820, 250)),
        ((820, 250), (864, 412), (912, 526), (894, 654)),
        ((894, 654), (874, 800), (744, 896), (512, 896)),
        ((512, 896), (280, 896), (150, 800), (130, 654)),
        ((130, 654), (112, 526), (160, 412), (204, 250)),
        ((204, 250), (234, 124), (292, 84),  (344, 134)),
        ((344, 134), (392, 182), (446, 238), (512, 238)),
    ]
    pts = []
    for p0, p1, p2, p3 in segs:
        pts.extend(cubic_bezier(p0, p1, p2, p3, 56))
    cx, cy = 512.0, 512.0
    return [((x - cx) * scale + cx + dx, (y - cy) * scale + cy + dy) for (x, y) in pts]


def radial_mint_gradient(size):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    px = img.load()
    lx, ly = size * 0.34, size * 0.28
    max_d = size * 0.78
    stops = [
        (0.00, (232, 255, 245)),
        (0.30, (176, 248, 218)),
        (0.64, (98, 222, 174)),
        (0.86, (50, 180, 132)),
        (1.00, (30, 142, 102)),
    ]

    def sample(t):
        t = max(0.0, min(1.0, t))
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if t <= t1:
                u = (t - t0) / (t1 - t0)
                return tuple(int(c0[k] + (c1[k] - c0[k]) * u) for k in range(3))
        return stops[-1][1]

    for y in range(size):
        dy = y - ly
        for x in range(size):
            dx = x - lx
            d = math.hypot(dx, dy) / max_d
            d = min(1.0, d + max(0.0, (y - size * 0.66) / (size * 0.92)) * 0.20)
            px[x, y] = sample(d) + (255,)
    return img


def soft_layer(size, rgb, draw_fn, blur=0, max_alpha=255, clip_mask=None):
    """Desenha cor sólida com máscara de alfa desfocada separadamente (zero halo cinza)."""
    m = Image.new('L', (size, size), 0)
    draw_fn(ImageDraw.Draw(m))
    if blur > 0:
        m = m.filter(ImageFilter.GaussianBlur(blur))
    if max_alpha < 255:
        m = m.point(lambda a: int(a * max_alpha / 255))
    if clip_mask is not None:
        m = Image.composite(m, Image.new('L', (size, size), 0), clip_mask)
    layer = Image.new('RGBA', (size, size), rgb + (0,))
    layer.putalpha(m)
    return layer


def main():
    canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))

    # 1) Máscara nítida (supersampling 2x -> 1x para borda perfeita sem halo)
    mask_hi = Image.new('L', (S * 2, S * 2), 0)
    pts_hi = [(x * 2, y * 2) for (x, y) in cat_silhouette(scale=0.96, dy=12)]
    ImageDraw.Draw(mask_hi).polygon(pts_hi, fill=255)
    mask = mask_hi.resize((S, S), Image.LANCZOS)

    # 2) Corpo com gradiente 3D menta
    body = radial_mint_gradient(S)
    body.putalpha(mask)
    canvas.alpha_composite(body)

    # 3) Brilho especular suave no topo-esquerdo (sem halo)
    canvas.alpha_composite(soft_layer(
        S, (255, 255, 255),
        lambda d: (d.ellipse((195, 200, 465, 480), fill=255), d.ellipse((245, 155, 345, 265), fill=230)),
        blur=52, max_alpha=95, clip_mask=mask,
    ))

    # 4) Sombra interna suave na base
    canvas.alpha_composite(soft_layer(
        S, (14, 96, 68),
        lambda d: d.ellipse((140, 745, 884, 965), fill=255),
        blur=50, max_alpha=85, clip_mask=mask,
    ))

    # 5) Orelhas internas rosa pastel suave (sem halo cinza)
    def draw_ears(d):
        cx = 512
        for side in (-1, 1):
            d.polygon([(cx + side * 204, 212), (cx + side * 246, 316), (cx + side * 144, 302)], fill=255)

    canvas.alpha_composite(soft_layer(S, (248, 214, 226), draw_ears, blur=7, max_alpha=245, clip_mask=mask))

    # 6) Bochechas rosadinhas suaves
    def draw_cheeks(d):
        d.ellipse((222, 668, 334, 724), fill=255)
        d.ellipse((690, 668, 802, 724), fill=255)

    canvas.alpha_composite(soft_layer(S, (246, 178, 200), draw_cheeks, blur=16, max_alpha=175, clip_mask=mask))

    # 7) Olhinhos escuros verticais em pílula (fiéis à referência)
    def draw_eye_shadow(d):
        for cx in (414, 610):
            d.rounded_rectangle((cx - 46, 476, cx + 46, 688), radius=46, fill=255)

    canvas.alpha_composite(soft_layer(S, (18, 92, 66), draw_eye_shadow, blur=10, max_alpha=65, clip_mask=mask))

    def draw_eyes(d):
        for cx in (414, 610):
            d.rounded_rectangle((cx - 42, 468, cx + 42, 676), radius=42, fill=255)

    canvas.alpha_composite(soft_layer(S, (20, 25, 38), draw_eyes, blur=1, max_alpha=255, clip_mask=mask))

    png = canvas.resize((512, 512), Image.LANCZOS)
    png.save(os.path.join(OUT, 'icon.png'))
    salvar_ico_windows(canvas, os.path.join(OUT, 'icon.ico'))
    print('ok: assets/icon.png e assets/icon.ico gerados')


def salvar_ico_windows(canvas: Image.Image, dst_path: str) -> None:
    """Grava .ico no formato nativo do Windows: DIB/BMP 32bpp BGRA ate 128px e PNG para 256px."""
    tamanhos = [16, 24, 32, 48, 64, 128, 256]
    blobs: list[tuple[int, bytes]] = []
    for sz in tamanhos:
        im = canvas.resize((sz, sz), Image.LANCZOS).convert('RGBA')
        if sz == 256:
            buf = io.BytesIO()
            im.save(buf, format='PNG')
            blobs.append((sz, buf.getvalue()))
            continue
        # BITMAPINFOHEADER (40 bytes): altura dobrada (imagem XOR + mascara AND)
        header = struct.pack('<IiiHHIIiiII', 40, sz, sz * 2, 1, 32, 0, sz * sz * 4, 0, 0, 0, 0)
        # DIB e bottom-up em BGRA
        r, g, b, a = im.split()
        bgra = Image.merge('RGBA', (b, g, r, a)).transpose(Image.FLIP_TOP_BOTTOM).tobytes()
        and_stride = ((sz + 31) // 32) * 4
        and_mask = b'\x00' * (and_stride * sz)
        blobs.append((sz, header + bgra + and_mask))

    dir_header = struct.pack('<HHH', 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    entries = bytearray()
    for sz, data in blobs:
        dim = 0 if sz >= 256 else sz
        entries += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    with open(dst_path, 'wb') as f:
        f.write(dir_header)
        f.write(entries)
        for _, data in blobs:
            f.write(data)


if __name__ == '__main__':
    main()
