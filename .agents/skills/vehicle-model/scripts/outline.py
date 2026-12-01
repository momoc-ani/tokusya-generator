"""从裁好的正侧视参考图读取沿车长的上轮廓，输出可嵌入车型资料的归一化点。"""

import argparse
import json
import sys
from collections import deque
from statistics import median

from PIL import Image, ImageChops, ImageOps


def largest_component(mask):
    """保留最大连通车身，排除图纸边缘独立的标尺、虚线和文字。"""
    width, height = mask.size
    pixels = bytearray(mask.tobytes())
    largest = []
    for seed in range(len(pixels)):
        if not pixels[seed]:
            continue
        pixels[seed] = 0
        queue = deque([seed])
        component = []
        while queue:
            pos = queue.popleft()
            component.append(pos)
            x, y = pos % width, pos // width
            for nx, ny in ((x-1, y), (x+1, y), (x, y-1), (x, y+1)):
                if 0 <= nx < width and 0 <= ny < height:
                    idx = ny * width + nx
                    if pixels[idx]:
                        pixels[idx] = 0
                        queue.append(idx)
        if len(component) > len(largest):
            largest = component
    if not largest:
        raise ValueError("没有提取到前景，请核对裁剪和背景颜色")
    result = bytearray(len(pixels))
    for idx in largest:
        result[idx] = 255
    return Image.frombytes("L", (width, height), bytes(result))


def read_roofline(filename, front):
    """从透明底或白底侧视图取车头至车尾的上包络，保持地面与最高点基准。"""
    with Image.open(filename) as source:
        image = source.convert("RGBA")
    image.thumbnail((1050, 650))
    if front == "right":
        image = ImageOps.mirror(image)
    background = Image.new("RGBA", image.size, "white")
    background.alpha_composite(image)
    red, green, blue = background.convert("RGB").split()
    darkest = ImageChops.darker(ImageChops.darker(red, green), blue)
    mask = largest_component(darkest.point(lambda value: 255 if value < 220 else 0))
    mask = mask.crop(mask.getbbox())
    width, height = mask.size
    if width < 48 or height < 16:
        raise ValueError("侧视轮廓分辨率不足，请使用较大的侧视图")
    tops = [mask.crop((x, 0, x+1, height)).getbbox() for x in range(width)]
    roofline = []
    for step in range(41):
        x = round(step * (width-1) / 40)
        near = tops[max(0, x-2):min(width, x+3)]
        y = median(col[1] for col in near if col)
        roofline.append([step/40, round(1-y/(height-1), 4)])
    # 采样点可能落在最高点两旁，统一回到资料给定的整车高度。
    peak = max(y for _, y in roofline)
    return [[x, round(y/peak, 4)] for x, y in roofline]


def main():
    """解析图像与朝向参数，向标准输出写 JSON，便于组合车型资料。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("--front", choices=("left", "right"), required=True)
    args = parser.parse_args()
    try:
        points = read_roofline(args.image, args.front)
    except (OSError, ValueError) as error:
        parser.exit(1, f"轮廓提取失败：{error}\n")
    print(json.dumps(points))
    print(f"已提取 {len(points)} 个车身侧视截面", file=sys.stderr)


if __name__ == "__main__":
    main()
