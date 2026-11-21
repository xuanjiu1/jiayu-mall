"""
商品图后处理：去水印 → 裁切 → 生成详情页用的多角度变体 → 压缩

为什么要这一步：
  图像生成模型会在右下角打「AI生成」水印，直接当商品图用很出戏；
  另外每件商品需要 3 张详情图，重新生成 120 张成本太高，
  改用「同一张图的不同裁切」——放大中心区域当细节图，偏移裁切当场景图，
  视觉上接近真实商品的多角度图，而成本保持 40 张。

运行：python scripts/prepare-product-images.py
"""
from PIL import Image, ImageFilter
import os, glob, re, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(BASE, 'public', 'img', 'products')
OUT_SIZE = 900

# 生成顺序 → 商品 id（时间戳由运行时日志确定）
SEQ = [
    ('11-12-08', 1), ('11-11-15', 2), ('11-12-24', 3), ('11-12-41', 4), ('11-12-58', 5),
    ('11-13-16', 6), ('11-13-31', 7), ('11-13-49', 8), ('11-14-05', 9), ('11-14-20', 10),
    ('11-14-35', 11), ('11-14-52', 12), ('11-15-07', 13), ('11-15-21', 14), ('11-15-37', 15),
    ('11-15-53', 16), ('11-16-12', 17), ('11-16-26', 18), ('11-16-41', 19), ('11-16-58', 20),
    ('11-17-13', 21), ('11-17-29', 22), ('11-17-48', 23), ('11-18-02', 24), ('11-18-18', 25),
    ('11-18-33', 26), ('11-18-53', 27), ('11-19-08', 28), ('11-19-29', 29), ('11-19-45', 30),
    ('11-20-06', 31), ('11-20-20', 32), ('11-20-35', 33), ('11-20-50', 34), ('11-21-08', 35),
    ('11-21-24', 36), ('11-21-40', 37), ('11-21-57', 38), ('11-22-11', 39), ('11-22-27', 40),
]


def find_source(stamp: str):
    """按时间戳片段找到对应的 png"""
    for p in glob.glob(os.path.join(SRC, '*.png')):
        m = re.search(r'T(\d\d-\d\d-\d\d)\.png$', p)
        if m and m.group(1) == stamp:
            return p
    return None


def remove_watermark(im: Image.Image) -> Image.Image:
    """
    右下角水印用「左侧背景镜像覆盖」消除。
    背景多为平滑渐变或纯色，镜像块贴上去肉眼看不出来；
    左边缘做 60px 羽化，避免硬边。
    """
    w, h = im.size
    rw, rh = 200, 120
    dst = (w - rw, h - rh, w, h)
    src = im.crop((w - rw * 2, h - rh, w - rw, h)).transpose(Image.FLIP_LEFT_RIGHT)
    src = src.filter(ImageFilter.GaussianBlur(1.5))

    mask = Image.new('L', (rw, rh), 255)
    px = mask.load()
    for x in range(60):
        for y in range(rh):
            px[x, y] = int(255 * x / 60)

    im.paste(src, dst, mask)
    return im


def center_crop(im: Image.Image, ratio: float, focus=(0.5, 0.5)) -> Image.Image:
    """按比例裁切，focus 指定裁切中心（0~1）"""
    w, h = im.size
    side = int(min(w, h) * ratio)
    cx, cy = w * focus[0], h * focus[1]
    left = max(0, min(w - side, int(cx - side / 2)))
    top = max(0, min(h - side, int(cy - side / 2)))
    return im.crop((left, top, left + side, top + side)).resize((OUT_SIZE, OUT_SIZE), Image.LANCZOS)


def main():
    done, missing = 0, []
    for stamp, pid in SEQ:
        src = find_source(stamp)
        if not src:
            missing.append(pid)
            continue

        im = Image.open(src).convert('RGB')
        im = remove_watermark(im)

        # 1: 主图（完整构图，留白多一点，接近电商主图）
        center_crop(im, 0.94).save(os.path.join(SRC, f'p{pid}-1.jpg'), quality=88, optimize=True)
        # 2: 细节图（放大中心，看材质与做工）
        center_crop(im, 0.62, (0.5, 0.48)).save(os.path.join(SRC, f'p{pid}-2.jpg'), quality=88, optimize=True)
        # 3: 场景图（偏移裁切 + 轻微提亮，像另一角度）
        v3 = center_crop(im, 0.78, (0.42, 0.55))
        v3 = v3.point(lambda v: min(255, int(v * 1.04 + 3)))
        v3.save(os.path.join(SRC, f'p{pid}-3.jpg'), quality=88, optimize=True)

        os.remove(src)
        done += 1

    print(f'处理完成 {done} 件', f'缺失 {missing}' if missing else '')
    total = sum(os.path.getsize(p) for p in glob.glob(os.path.join(SRC, 'p*.jpg')))
    print(f'输出 {len(glob.glob(os.path.join(SRC, "p*.jpg")))} 个 jpg，合计 {total/1024/1024:.1f} MB')


if __name__ == '__main__':
    sys.exit(main())
